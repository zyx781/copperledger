import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseRecordStream, splitDocuments } from '../src/ir/epru.js';
import { docToBoard, inferTransform, inventoryBoards, listBoards, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { assembleOutline, outlineArea, pointInOutline, stitchLoops } from '../src/ir/outline.js';
import { area } from '../src/geom/poly.js';
import { summarizeIr } from '../src/gerber/reconcile.js';
import { circle, capsule, regionContainsPoint, realizePrim, shapeDist } from '../src/verdict/shapes.js';
import { compactPrim } from '../src/web/model.js';
import { boardSvg } from '../src/report/html.js';
import { validateIR } from '../src/ir/schema.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { contactWarnings } from '../src/verdict/contactRisks.js';

/** 造一行记录（DOCHEAD 没有 id） */
const rec = (type, id, body, ticket = 1) =>
  `{"type":"${type}","ticket":${ticket}${id === undefined ? '' : `,"id":${JSON.stringify(id)}`}}||${JSON.stringify(body)}|`;

/**
 * 造一个最小工程：一块 PCB + 一个两脚封装。
 *
 * 封装焊盘局部坐标 (±100, 0)，器件放在原点、旋转 90°。
 * 正确旋向下：焊盘1 → (0, +100)，焊盘2 → (0, −100)（数据坐标 y 向下，角度取正）。
 * 于是"网络 A 的走线从 (0,100) 出发""网络 B 的走线从 (0,−100) 出发"。
 * 用错的旋向会把两个焊盘对调 —— 焊盘落点跑到异网走线上，打分必须能看出来。
 *
 * @param {{angle?:number, layerId?:number}} [opts]
 */
function makeProject(opts = {}) {
  const angle = opts.angle ?? 90;
  const layerId = opts.layerId ?? 1;
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'fp1' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec('PAD', 'e1', { netName: '', layerId: 12, num: '1', centerX: -100, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),
    rec('PAD', 'e2', { netName: '', layerId: 12, num: '2', centerX: 100, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),

    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb1' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec('NET', '["NET","A"]', {}),
    rec('NET', '["NET","B"]', {}),
    // 板框：矩形，y 为上边沿、高度沿 −y
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -1000, 1000, 2000, 2000, 0, 0] }),
    rec('COMPONENT', 'c1', { layerId, x: 0, y: 0, angle, locked: false, attrs: {} }),
    rec('ATTR', 'c1a1', { parentId: 'c1', key: 'Footprint', value: 'fp1' }),
    rec('ATTR', 'c1a2', { parentId: 'c1', key: 'Designator', value: 'R1' }),
    rec('PAD_NET', '["PAD_NET","c1","1","e1"]', { padNet: 'A', padLen: 0 }),
    rec('PAD_NET', '["PAD_NET","c1","2","e2"]', { padNet: 'B', padLen: 0 }),
    rec('PAD_NET', '["PAD_NET","c1","","e9"]', { padNet: '', padLen: 0 }),
    // 两条走线：各自从"角度取正"时该网络焊盘的落点出发
    // （place()：局部 (−100,0) 绕原点转 +90° → (0,−100)，所以网络 A 在下方）
    rec('LINE', 't1', { layerId: 1, netName: 'A', width: 10, startX: 0, startY: -100, endX: 500, endY: -100, locked: false }),
    rec('LINE', 't2', { layerId: 1, netName: 'B', width: 10, startX: 0, startY: 100, endX: -500, endY: 100, locked: false }),
  ];
  const docs = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const map = new Map(docs.map((d) => [d.uuid, d]));
  return { docs, map };
}

test('PCB 文档清单：识别出 PCB 并统计图元', () => {
  const { docs } = makeProject();
  const boards = listBoards(docs);
  assert.equal(boards.length, 1);
  assert.equal(boards[0].uuid, 'pcb1');
  assert.equal(boards[0].components, 1);
  assert.equal(boards[0].tracks, 2);
  assert.equal(pickBoardDoc(docs).uuid, 'pcb1');
  assert.equal(pickBoardDoc(docs, 'nope'), null);
});

test('封装实例化：焊盘按器件位置与角度落到板级坐标', () => {
  const { docs, map } = makeProject();
  const pcb = docs.find((d) => d.docType === 'PCB');
  const { board } = docToBoard(pcb, map, { transform: { rotSign: 1, mirror: 'none' } });
  assert.deepEqual(validateIR(board), []);
  const pads = board.prims.filter((p) => p.kind === 'pad');
  assert.equal(pads.length, 2);
  const a = pads.find((p) => p.net === 'A');
  const b = pads.find((p) => p.net === 'B');
  // 局部 (−100,0) 逆时针 90°（数据坐标）→ (0,−100)？两种旋向各得其一，这里只验"两个焊盘相对原点的位置"
  assert.ok(Math.abs(Math.abs(a.x) + Math.abs(a.y) - 100 * 0.0254) < 1e-9, `焊盘 A 落点异常 ${a.x},${a.y}`);
  assert.ok(Math.abs(Math.abs(b.x) + Math.abs(b.y) - 100 * 0.0254) < 1e-9, `焊盘 B 落点异常 ${b.x},${b.y}`);
  // 两个焊盘必须分居原点两侧
  assert.ok(a.y * b.y < 0 || a.x * b.x < 0);
  assert.equal(a.rotation, 90);
});

test('变换反推：能挑出让焊盘落在同网铜上的那个旋向', () => {
  const { docs, map } = makeProject();
  const pcb = docs.find((d) => d.docType === 'PCB');
  const { board } = docToBoard(pcb, map, {});
  assert.equal(board.exportMeta.transformSearch.confident, true);
  assert.equal(board.exportMeta.transform.rotSign, 1);
  const top = board.exportMeta.transformSearch.stage1;
  assert.ok(top[0].score > top[1].score, `两个旋向得分应有差距：${JSON.stringify(top.map((t) => t.score))}`);
  assert.equal(top[0].score, 1);
});

test('变换反推：没有底层器件时镜像轴取 none，且不因此判为不置信', () => {
  const { docs, map } = makeProject();
  const pcb = docs.find((d) => d.docType === 'PCB');
  const { board } = docToBoard(pcb, map, {});
  assert.equal(board.exportMeta.transform.mirror, 'none');
  assert.equal(board.exportMeta.transformSearch.bottomComponents, 0);
});

test('inferTransform 是纯函数：给定假设集合打分，不改输入', () => {
  const { docs, map } = makeProject();
  const pcb = docs.find((d) => d.docType === 'PCB');
  const copper = [
    { uid: 1, kind: 'track', net: 'A', layerIds: [1], width: 0.254, points: [{ x: 0, y: 2.54 }, { x: 10, y: 2.54 }] },
  ];
  const r = inferTransform({
    instances: [
      { comp: { layerId: 1, x: 0, y: 0, angle: 90 }, cid: 'c1', designator: 'R1', fpUuid: 'fp1', binds: [{ padId: 'e1', padNum: '1', net: 'A' }], fpPads: new Map([['e1', { centerX: -100, centerY: 0, padAngle: 0, layerId: 12, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 } }]]), bottom: false },
    ],
    padsFor: (list) => list.flatMap((it) => it.binds.map((b) => ({ kind: 'pad', net: b.net, x: 0, y: 2.54, layerIds: [12], shapeMm: ['ELLIPSE', 1, 1] }))),
    copper,
    outline: null,
    copperLayers: [1, 2],
  });
  assert.equal(r.best.rotSign, 1);
  assert.equal(r.stage1.length, 2);
  void docs; void map; void pcb;
});

test('板框：一条闭合折线 → 完整', () => {
  const { docs } = makeProject();
  const pcb = docs.find((d) => d.docType === 'PCB');
  const o = assembleOutline(pcb, 1);
  assert.equal(o.polys.length, 1);
  assert.ok(o.polys[0].length >= 3);
  assert.equal(o.pieces, 1);
  assert.equal(o.complete, true);
});

test('板框：多段开口折线能接续成闭合环（F27）', () => {
  // 真实工程里板框常被拆成很多段。上一版不缝合 → 只取面积最大的一段当板框；
  // 现在按端点接续，三段首尾相连就该接成一个闭合环。
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-frag' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: [0, 0, 'L', 1000, 0] }),
    rec('POLY', 'b2', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: [1000, 0, 'L', 1000, 1000] }),
    rec('POLY', 'b3', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: [1000, 1000, 'L', 0, 0] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const o = assembleOutline(ds[0], 1);
  assert.equal(o.pieces, 3);
  assert.equal(o.openSegments, 3);
  assert.equal(o.stitchedLoops, 1, '三段首尾相连应接成一个闭合环');
  assert.equal(o.polys.length, 1);
  assert.equal(o.complete, true);
  // 三角形的面积：两直角边 25.4mm 与 25.4mm
  const a = Math.abs(area(o.polys[0]));
  assert.ok(Math.abs(a - (25.4 * 25.4) / 2) < 0.5, `面积应约为 ${(25.4 * 25.4) / 2}，实际 ${a}`);
});

test('板框：接不上的多段 → 报缝隙大小与位置，不编一个板框出来', () => {
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-open' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: [0, 0, 'L', 1000, 0] }),
    rec('POLY', 'b2', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: [1000, 0, 'L', 1000, 1000] }),
    // 缺了最后一段，回不到起点
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const o = assembleOutline(ds[0], 1);
  assert.equal(o.polys.length, 0);
  assert.equal(o.complete, false);
  assert.equal(o.openChains.length, 1);
  assert.ok(o.openChains[0].gapMm > 20, `缝隙应约为 35.9mm，实际 ${o.openChains[0].gapMm}`);
  assert.equal(o.openChains[0].at.x, 25.4); // 1000 mil = 25.4 mm
});

test('板框：一个文档里多条轮廓 → 全部保留，判定按"落在任一轮廓内"', () => {
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-multi' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', 0, 1000, 1000, 1000, 0, 0] }),
    rec('POLY', 'b2', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', 2000, 1000, 1000, 1000, 0, 0] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const o = assembleOutline(ds[0], 1);
  assert.equal(o.polys.length, 2, '两条互不相连的轮廓都要保留');
  // 两个矩形各 25.4×25.4 mm
  assert.ok(Math.abs(outlineArea({ polys: o.polys }) - 2 * 25.4 * 25.4) < 1);
  const ol = { polys: o.polys };
  assert.equal(pointInOutline(ol, { x: 12.7, y: 12.7 }), true, '第一个轮廓内');
  // 第二个轮廓：x 2000..3000 mil = 50.8..76.2 mm
  assert.equal(pointInOutline(ol, { x: 63.5, y: 12.7 }), true, '第二个轮廓内');
  assert.equal(pointInOutline(ol, { x: 100, y: 100 }), false, '两块之外');
  assert.equal(pointInOutline(null, { x: 0, y: 0 }), null, '没有板框时必须是 null，不是 false');
});

test('缝合：一簇端点接了三段 → 判歧义，不猜', () => {
  // 三条线共用一个端点，无法确定该接谁
  const loops = stitchLoops([
    [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    [{ x: 0, y: 0 }, { x: -10, y: 0 }],
    [{ x: 0, y: 0 }, { x: 0, y: 10 }],
  ]);
  assert.equal(loops.ambiguous.length, 1);
  assert.equal(loops.ambiguous[0].degree, 3);
  assert.equal(loops.loops.length, 0);
});

test('缝合：面积近 0 的回路判退化并丢弃（两条重合的平行线）', () => {
  const loops = stitchLoops([
    [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    [{ x: 0, y: 0.001 }, { x: 10, y: 0.001 }],
  ]);
  assert.equal(loops.loops.length, 0);
  assert.ok(loops.degenerate.length >= 1);
});

test('板框：layerId 11 上的普通 POLY（polyType=NORMAL）也算板框——官方样本就是这么画的', () => {
  // 2026-12-09：嘉立创官方样本 ESP32S31.epro2 的板框是
  //   POLY { layerId: 11, polyType: "NORMAL", path: ["R",0,1521.4961,1496.063,1523.622,0,118.1102] }
  // 只按 polyType==="BOARD_OUTLINE" 过滤会把它整块丢掉，报"没有可用的 BOARD_OUTLINE"。
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-normal-poly' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline Layer', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'NORMAL', path: ['R', 0, 1000, 1000, 1000, 0, 0] }),
    // 丝印层上的 POLY 不能被当成板框
    rec('POLY', 's1', { layerId: 3, netName: '', width: 4, polyType: 'NORMAL', path: ['CIRCLE', 0, 1000, 100] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const o = assembleOutline(ds[0], 1);
  assert.equal(o.polys.length, 1, '只认板框层那一条，丝印圆不算板框');
  assert.ok(Math.abs(outlineArea({ polys: o.polys }) - 25.4 * 25.4) < 1);
  const { board } = docToBoard(ds[0], new Map(), {});
  assert.ok(board.outline, '板框必须被识别到');
  assert.ok(!board.exportMeta.warnings.some((w) => w.includes('没有可用的 BOARD_OUTLINE')));
});

test('板框：完全没有 BOARD_OUTLINE → 报缺失，板框外统计给 null 而不是 0', () => {
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-noline' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('PAD', 'p1', { netName: 'A', layerId: 12, num: '1', centerX: 0, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'RECT', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds[0], new Map(), {});
  assert.equal(board.outline, null);
  assert.ok(board.exportMeta.warnings.some((w) => w.includes('没有可用的 BOARD_OUTLINE')));
  const inv = inventoryBoards(ds, new Map(), {});
  assert.equal(inv[0].offBoardPads, null, '没有板框时不能报 0 个板框外焊盘');
  assert.equal(inv[0].outlineComplete, false);
});

test('铜几何：铜层上的 POLY 是一块带网络的铜，必须建模（官方"全类型测试工程"写法）', () => {
  // 2026-12-09：嘉立创官方 full-objects.epro2 / viewer_fulltest.epro2 里有
  //   POLY { layerId: 1, netName: "SIG1", polyType: "NORMAL", path: [200,2100,'L',400,2100,400,2000,200,2000] }
  //   POLY { layerId: 2, netName: "SIG2", path: [1200,2100,'L',1400,2050,'ARC',45,1500,2100] }
  // 这两块铜之前被整块忽略，于是"0 短路 / 100% 一致"只覆盖了被建模的部分。
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-poly' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline Layer', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -1000, 1000, 3000, 3000, 0, 0] }),
    rec('POLY', 'g1', { layerId: 1, netName: 'SIG1', width: 0, polyType: 'NORMAL', path: [200, 2100, 'L', 400, 2100, 400, 2000, 200, 2000] }),
    rec('POLY', 'g2', { layerId: 2, netName: 'SIG2', width: 0, polyType: 'NORMAL', path: [1200, 2100, 'L', 1400, 2050, 'ARC', 45, 1500, 2100] }),
    // 丝印层上的 POLY 不是铜
    rec('POLY', 's1', { layerId: 3, netName: '', width: 4, polyType: 'NORMAL', path: ['R', 500, 2050, 500, 80, 0, 0] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds[0], new Map(), {});
  const polys = board.prims.filter((p) => p.raw?.from === 'POLY');
  assert.equal(polys.length, 2, '只收铜层上的两条，丝印那条不算');
  assert.deepEqual(polys.map((p) => p.net).sort(), ['SIG1', 'SIG2']);
  assert.deepEqual(polys.map((p) => p.layerIds[0]).sort(), [1, 2]);
  assert.equal(board.exportMeta.copperPolys, 2);
  for (const p of polys) {
    assert.equal(p.kind, 'track');
    assert.ok(p.points.length >= 3, '多段折线至少 3 点');
    assert.notDeepEqual(p.points[0], p.points.at(-1), '开口折线不可补上闭合边');
    assert.equal(p.width, 0.254);
    assert.equal(p.raw.defaultWidthMil, 10);
  }
  assert.equal(polys[0].points.length, 4);
  const g2 = board.prims.find((p) => p.raw?.from === 'POLY' && p.net === 'SIG2');
  assert.ok(g2.approxErrMm > 0, '含圆弧的 POLY 必须带近似误差上界，而不是 0');
});

test('批量盘点：按规模排序，并带上连通摘要', () => {
  const { docs, map } = makeProject();
  const inv = inventoryBoards(docs, map, {});
  assert.equal(inv.length, 1);
  assert.equal(inv[0].uuid, 'pcb1');
  assert.equal(inv[0].byKind.track, 2);
  assert.equal(inv[0].routable, true);
  assert.equal(inv[0].outlineComplete, true);
  assert.ok(inv[0].sizeMm.w > 0);
});

test('离线通道：板框外焊盘被单独统计，而不是混进连通结论', () => {
  const { docs, map } = makeProject();
  const pcb = docs.find((d) => d.docType === 'PCB');
  // 把一个板级焊盘放到板框外面（板框 x∈[−1000,1000], y∈[−1000,1000] mil）
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb2' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -1000, 1000, 2000, 2000, 0, 0] }),
    rec('PAD', 'p1', { netName: 'A', layerId: 12, num: '1', centerX: 0, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'RECT', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),
    rec('PAD', 'p2', { netName: 'B', layerId: 12, num: '1', centerX: 5000, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'RECT', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds.find((d) => d.docType === 'PCB'), map, {});
  assert.equal(board.exportMeta.offBoard.pads, 1);
  assert.equal(board.exportMeta.offBoard.bySource.PAD, 1);
  assert.ok(board.exportMeta.warnings.some((w) => w.includes('板框外')));
  void pcb;
});

// ---- F60：圆形铜 / 圆形禁布区 / 未知记号 ----

test('铜几何：`CIRCLE` 写法的圆铜必须建模，且带近似误差上界（F60）', () => {
  // x86 真实写法：POLY { layerId: 1, netName: 'GND', width: 15, polyType: 'NORMAL', path: ['CIRCLE', cx, cy, r] }
  // 以前这 9 块圆形铜整块消失，只留一个 tok:CIRCLE 在 exportMeta 里。
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-circle' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline Layer', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -2000, 2000, 4000, 4000, 0, 0] }),
    rec('POLY', 'c1', { layerId: 1, netName: 'GND', width: 15, polyType: 'NORMAL', path: ['CIRCLE', 0, 0, 100] }),
    rec('FILL', 'c2', { layerId: 2, netName: 'GND', width: 0.2, fillStyle: 'SOLID', path: [['CIRCLE', 500, 500, 50]] }),
    // 丝印层上的圆不是铜
    rec('POLY', 'c3', { layerId: 3, netName: '', width: 4, polyType: 'NORMAL', path: ['CIRCLE', 0, 0, 80] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds[0], new Map(), {});
  const circles = board.prims.filter((p) => p.raw?.from === 'POLY' || p.raw?.from === 'FILL');
  assert.equal(circles.length, 2, '铜层上的两个圆要收，丝印那个不算');
  assert.deepEqual(board.exportMeta.unparsedTokens, [], '不能再有未识别记号');
  assert.equal(board.exportMeta.parseFail.paths, 0);
  for (const c of circles) {
    const ring = c.raw.from === 'POLY' ? c.points.slice(0,-1) : c.poly;
    assert.ok(ring.length >= 8, '圆必须被离散成多点环');
    assert.ok(c.approxErrMm > 0 && c.approxErrMm < 0.01, `近似误差必须如实带上界，实际 ${c.approxErrMm}`);
  }
  // 半径换算：r=100 mil → 2.54 mm
  const poly = circles.find((c) => c.raw.from === 'POLY');
  assert.equal(poly.kind, 'track');
  assert.equal(poly.width, 15 * .0254);
  assert.deepEqual(poly.points.at(-1), poly.points[0]);
  const ring = poly.points.slice(0, -1);
  const cx = ring.reduce((n, q) => n + q.x, 0) / ring.length;
  const cy = ring.reduce((n, q) => n + q.y, 0) / ring.length;
  for (const q of ring) {
    assert.ok(Math.abs(Math.hypot(q.x - cx, q.y - cy) - 2.54) < 2e-3, '半径应为 2.54 mm');
  }
});

test('禁布区：`CIRCLE` 写法的圆形禁铜区要收成 keepout（F60）', () => {
  // 官方样本 x86/esp32s31/tspi3m 里的过孔反焊盘就是这么写的，共 202 个
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-region-circle' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec('LAYER', '["LAYER",12]', { layerType: 'MULTI', layerName: 'Multi', use: true }),
    rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline Layer', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -2000, 2000, 4000, 4000, 0, 0] }),
    rec('REGION', 'r1', { layerId: 12, regionType: 'PROHIBIT', prohibitType: ['COPPER'], name: 'k', path: [['CIRCLE', 0, 0, 60]] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds[0], new Map(), {});
  assert.equal(board.keepouts.length, 1, '圆形禁铜区必须进 keepouts');
  assert.equal(board.keepouts[0].polys.length, 1);
  assert.equal(board.keepouts[0].layerIds.length, 2, 'layerId 12 = 多层，对两个铜层都生效');
  assert.deepEqual(board.exportMeta.unparsedTokens, []);
});

test('未识别记号：铜路径解析不出环时必须出 warning，而不是只留个 token 名字（F60）', () => {
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-unparsed' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline Layer', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -2000, 2000, 4000, 4000, 0, 0] }),
    // 编一个还不认识的记号：路径整条读不出环
    rec('POLY', 'x1', { layerId: 1, netName: 'GND', width: 15, polyType: 'NORMAL', path: ['ELLIPSE', 0, 0, 100, 50] }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds[0], new Map(), {});
  assert.equal(board.prims.filter((p) => p.raw?.from === 'POLY').length, 0);
  assert.deepEqual(board.exportMeta.unparsedTokens, ['tok:ELLIPSE']);
  assert.equal(board.exportMeta.parseFail.paths, 1);
  assert.equal(board.exportMeta.parseFail.droppedRings, 1, '这条路径一个环都没解析出来');
  const w = board.exportMeta.warnings.find((x) => x.includes('未识别记号'));
  assert.ok(w, '必须有一条 warning 把"铜没进 IR"说出来');
  assert.ok(w.includes('POLY:tok:ELLIPSE'), `warning 要指出是哪类记录哪个记号：${w}`);
  assert.ok(w.includes('不是"这块板没有这块铜"'), 'warning 必须点明"没读到"≠"没有"');
});

// ---- F61：没有 Footprint 属性的器件，焊盘整批消失 ----
// 官方 H610 有 604/1060 个器件属于这种情况、1477/6529 个焊盘没进 IR，
// 而在此之前这件事在任何一行输出里都不存在——"焊盘 5052"被当成这块板的全部焊盘。

test('焊盘覆盖率：没有 Footprint 属性的器件，其焊盘必须计入缺口并出 warning（F61）', () => {
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'fp1' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('PAD', 'p1', { netName: '', layerId: 12, num: '1', centerX: -100, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),
    rec('PAD', 'p2', { netName: '', layerId: 12, num: '2', centerX: 100, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),

    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-cov' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -2000, 2000, 4000, 4000, 0, 0] }),
    // 器件 1：有 Footprint 属性 → 两个焊盘正常生成
    rec('COMPONENT', 'c1', { layerId: 1, x: 0, y: 0, angle: 0, locked: false, attrs: {} }),
    rec('ATTR', 'c1a1', { parentId: 'c1', key: 'Footprint', value: 'fp1' }),
    rec('ATTR', 'c1a2', { parentId: 'c1', key: 'Designator', value: 'R1' }),
    rec('PAD_NET', '["PAD_NET","c1","1","p1"]', { padNet: 'A', padLen: 0 }),
    rec('PAD_NET', '["PAD_NET","c1","2","p2"]', { padNet: 'B', padLen: 0 }),
    // 器件 2：只有 Device、没有 Footprint（H610 的 604 个器件就是这样）→ 两个焊盘凭空消失
    rec('COMPONENT', 'c2', { layerId: 1, x: 500, y: 0, angle: 0, locked: false, attrs: { 'Channel ID': '$x' } }),
    rec('ATTR', 'c2a1', { parentId: 'c2', key: 'Designator', value: 'R2' }),
    rec('ATTR', 'c2a2', { parentId: 'c2', key: 'Device', value: 'dev2' }),
    rec('PAD_NET', '["PAD_NET","c2","1","p1"]', { padNet: 'A', padLen: 0 }),
    rec('PAD_NET', '["PAD_NET","c2","2","p2"]', { padNet: 'B', padLen: 0 }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds.find((d) => d.docType === 'PCB'), new Map(ds.map((d) => [d.uuid, d])), {});
  const m = board.exportMeta.instance;

  assert.equal(m.components, 2);
  assert.equal(m.componentsNoFootprintAttr, 1);
  assert.equal(m.padBindings, 4, '声明侧：4 个 PAD_NET 绑定');
  assert.equal(m.padInstances, 2, '实际只生成了器件 1 的 2 个焊盘');
  assert.equal(m.padBindingsNoFootprint, 2, '缺口要归因到"没有 Footprint 属性"');
  assert.equal(m.padCoverage, 0.5);

  const w1 = board.exportMeta.warnings.find((x) => x.includes('没有 Footprint 属性'));
  assert.ok(w1, '必须点名"没有 Footprint 属性"');
  assert.ok(w1.includes('2 个焊盘一个都没进 IR'), `缺口数量要写出来：${w1}`);
  assert.ok(w1.includes('不是"这些器件没有焊盘"'), '必须点明"没读到"≠"没有"');

  const w2 = board.exportMeta.warnings.find((x) => x.includes('焊盘覆盖率'));
  assert.ok(w2, '必须有一条覆盖率 warning');
  assert.ok(w2.includes('50.0%') && w2.includes('声明 4') && w2.includes('实际进 IR 2'), `覆盖率要带分子分母：${w2}`);
});

test('焊盘覆盖率：焊盘全部到位时为 100%，且不出覆盖率 warning', () => {
  const { docs, map } = makeProject();
  const { board } = docToBoard(docs.find((d) => d.docType === 'PCB'), map, {});
  const m = board.exportMeta.instance;
  assert.equal(m.padBindings, 2, '两条有效 PAD_NET（第 3 段为空的那条不算）');
  assert.equal(m.padInstances, 2);
  assert.equal(m.padCoverage, 1);
  assert.equal(m.componentsNoFootprintAttr, 0);
  assert.ok(!board.exportMeta.warnings.some((x) => x.includes('焊盘覆盖率')), '不该有覆盖率 warning');
  assert.ok(!board.exportMeta.warnings.some((x) => x.includes('没有 Footprint 属性')));
});

test('焊盘覆盖率：封装里找不到 padId 时，缺口要归到「绑定未解析」而不是消失（F59/F61）', () => {
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'fp1' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('PAD', 'p1', { netName: '', layerId: 12, num: '1', centerX: -100, centerY: 0, padAngle: 0, hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL' }),

    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb-cov2' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true }),
    rec('POLY', 'b1', { layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE', path: ['R', -2000, 2000, 4000, 4000, 0, 0] }),
    rec('COMPONENT', 'c1', { layerId: 1, x: 0, y: 0, angle: 0, locked: false, attrs: {} }),
    rec('ATTR', 'c1a1', { parentId: 'c1', key: 'Footprint', value: 'fp1' }),
    rec('PAD_NET', '["PAD_NET","c1","1","p1"]', { padNet: 'A', padLen: 0 }),
    // 绑定指向封装里不存在的 padId（封装文档版本不符时就是这样）
    rec('PAD_NET', '["PAD_NET","c1","2","p9"]', { padNet: 'B', padLen: 0 }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(ds.find((d) => d.docType === 'PCB'), new Map(ds.map((d) => [d.uuid, d])), {});
  const m = board.exportMeta.instance;
  assert.equal(m.padBindings, 2);
  assert.equal(m.padInstanceUnresolved, 1);
  assert.equal(m.padInstances, 1);
  assert.equal(m.padCoverage, 0.5);
  assert.ok(board.exportMeta.warnings.some((x) => x.includes('找不到对应 PAD')));
  assert.ok(board.exportMeta.warnings.some((x) => x.includes('焊盘覆盖率 50.0%')));
});

function boardWithPoured(parts, pour = {}) {
  const lines = [
    rec('DOCHEAD', undefined, { docType:'PCB', uuid:'pour' }),
    rec('LAYER', '["LAYER",1]', { layerType:'TOP', layerName:'Top', use:true }),
    rec('POUR', 'z', { netName:'A', layerId:1, ...pour }),
    rec('POURED', '["POURED","z"]', { pourFill:parts }),
  ];
  const ds = splitDocuments(parseRecordStream(lines.join('\n')).records);
  return docToBoard(ds[0],new Map(),{}).board;
}

test('F207 POURED 独立填充记录各自带孔，保留原填充编号和内层铜', () => {
  const ring = k=>[-k,-k,'L',-k,k,k,k,k,-k,-k,-k];
  const big = { id:'a',fill:true,path:[ring(10),ring(8)] };
  const island = { id:'b',fill:true,path:[ring(6),ring(5)] };
  const inner = { id:'c',fill:true,path:[ring(5.5)] };
  for (const parts of [[big,island,inner],[inner,island,big]]) {
    const board = boardWithPoured(parts);
    const p = board.prims.filter(t=>t.kind==='pour');
    assert.deepEqual(p.map(t=>[t.id,t.raw.fillId,t.holes.length]).sort(),[['z','a',1],['z','b',1],['z','c',0]]);
    const meta = board.exportMeta.pours;
    assert.deepEqual([meta.rings,meta.shells,meta.holes,meta.pendingStrokes],[5,3,2,0]);
  }
});

test('F207 线宽无效的开放描边和空心闭环不填实，显式提示剩余覆盖范围', () => {
  const board = boardWithPoured([
    {id:'l',fill:false,strokeWidth:0,path:[[0,0,'L',1,0]]},
    {id:'r',fill:false,strokeWidth:-1,path:[[0,0,'L',5,0,5,5,0,5,0,0]]},
  ]);
  assert.equal(board.exportMeta.pours.pendingStrokes,2);
  assert.ok(board.exportMeta.warnings.some(w=>w.includes('2 条 POURED')));
  assert.equal(board.prims.filter(t=>t.kind==='pour').length,0);
});

test('F207 待核描边进入连通警告，独立于接触对和短路，旧 IR 不推断零条', () => {
  const board=boardWithPoured([{id:'l',fill:false,path:[[0,0,'L',1,0]]}]);
  const c=buildConnectivity(board);
  assert.equal(c.summary.pendingPourStrokes,1);
  assert.equal(c.summary.pendingPourContacts,0);
  assert.equal(c.summary.shorts,0);
  assert.ok(contactWarnings(c).some(s=>s.includes('1 条待核覆铜描边')));
  for (const invalid of [-1,0.5,'0',null,Number.MAX_SAFE_INTEGER+1]) {
    board.exportMeta.pours.pendingStrokes=invalid;
    assert.ok(validateIR(board).some(m=>m.includes('pendingStrokes')));
    assert.throws(()=>buildConnectivity(board),/描边数量无效/);
  }
  delete board.exportMeta.pours.pendingStrokes;
  assert.equal(buildConnectivity(board).summary.pendingPourStrokes,undefined);
});

test('F209 删除板只进入原始清单，按板号、默认选板和盘点都不能捞回', () => {
  const { docs, map } = makeProject();
  const d = pickBoardDoc(docs);
  const flag = isDelete => ({ hdr: { type: 'DELETE_DOC', id: 'DELETE_DOC' }, body: { isDelete } });
  const archived = { ...d, uuid: 'old', records: [...d.records, ...d.records, flag(true)] };
  const mixed = [archived, ...docs];
  assert.equal(listBoards(mixed)[0].deleted, true);
  assert.equal(pickBoardDoc(mixed), d);
  assert.equal(pickBoardDoc(mixed, 'old'), null);
  assert.equal(pickBoardDoc([archived]), null);
  assert.deepEqual(inventoryBoards(mixed, map).map(b => b.uuid), [d.uuid]);
  assert.equal(pickBoardDoc([{ ...archived, uuid: d.uuid }, d], d.uuid), d);
  const restored = { ...d, records: [...d.records, flag(true), flag(false)] };
  assert.equal(pickBoardDoc([restored]), restored);
});

test('F210 丝印与阻焊填充单列，保留铜面、槽孔和未识别层的独立计数', () => {
  const layer = (id, layerType) => rec('LAYER', JSON.stringify(['LAYER', id]), { layerType, use: true });
  const lines = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'fills' }),
    layer(1, 'TOP'), layer(3, 'TOP_SILK'), layer(6, 'BOT_SOLDER_MASK'), layer(7, 'UNKNOWN'),
    ...[1, 3, 6, 7, 8, 12].map(layerId => rec('FILL', 'f' + layerId, {
      layerId, path: [['CIRCLE', 0, 0, 50]], fillStyle: 'SOLID',
    })),
  ];
  const [d] = splitDocuments(parseRecordStream(lines.join('\n')).records);
  const { board } = docToBoard(d, new Map());
  assert.deepEqual(board.exportMeta.nonCopperFills, [
    { id: 'f3', layerId: 3, type: 'TOP_SILK' },
    { id: 'f6', layerId: 6, type: 'BOT_SOLDER_MASK' },
  ]);
  assert.equal(board.exportMeta.slotFillsSkipped, 1);
  assert.deepEqual(board.prims.map(p => p.id), ['f1', 'f7', 'f8']);
  assert.equal(buildConnectivity(board).summary.unrealized, 2);
});

test('F211 嘉立创 USB2.18 的 1 单位辐条为 0.254 mm，圆端和边缘均可接触', () => {
  const board=boardWithPoured([{id:'e6096',fill:false,strokeWidth:1,path:[[-127.02,158,'L',-132.015,158]]}]);
  const [p]=board.prims;
  assert.deepEqual(validateIR(board),[]);
  assert.deepEqual([p.kind,p.stroke,p.net,p.width,p.geometrySource,p.raw.fillId,p.raw.pathIndex],
    ['pour',true,'A',.254,'filled','e6096',0]);
  assert.equal(board.exportMeta.pours.pendingStrokes,0);
  assert.equal(buildConnectivity(board).summary.pendingPourStrokes,0);
  const {shapes:[s]}=realizePrim(p,[1]);
  assert.equal(s.type,'capsule');
  assert.equal(s.r,.127);
  assert.ok(shapeDist(s,circle({x:-33.63087,y:40.132},0)) < -.0279);
  assert.ok(shapeDist(s,circle({x:-33.7,y:40.132},0)) > .04);
  assert.equal(compactPrim(p).t,'pour');
  assert.equal(compactPrim(p).w,.254);
  assert.match(boardSvg(board),/class="pour-stroke"[^>]*stroke-linecap="round"/);
  for (const mutation of [{width:0},{geometrySource:'outline'},{poly:[]},{points:[p.points[0]]}]) {
    assert.ok(validateIR({...board,prims:[{...p,...mutation}]}).length);
  }
});

test('F211 独立子路径不搭桥，沿折线拐角和显式闭环描边，内部保持空白', () => {
  const b=boardWithPoured([{id:'x',fill:false,strokeWidth:1,path:[
    [0,0,'L',5,0,5,5,0,5,0,0], [10,0,'L',15,0,15,5],
  ]}]);
  assert.deepEqual([b.exportMeta.pours.strokes,b.exportMeta.pours.strokePaths],[1,2]);
  assert.deepEqual(b.prims.map(p=>p.raw.pathIndex),[0,1]);
  const conn=buildConnectivity(b);
  assert.equal(conn.summary.components,2);
  assert.equal(conn.summary.unrealized,0);
  const [closed,open]=b.prims.map(p=>realizePrim(p,[1]).shapes);
  assert.equal(closed.length,4);
  assert.equal(open.length,2);
  assert.ok(closed.every(s=>shapeDist(s,circle({x:.635,y:.635},.1))>.4));
  assert.ok(open.every(s=>shapeDist(s,circle({x:3.175,y:.635},.1))>.4));
  assert.ok(open.some(s=>shapeDist(s,circle({x:3.81,y:.635},.01))<0));
});

test('F211 空心圆弧按原旋向离散，跨网接触遵循填充铜口径', () => {
  const b=boardWithPoured([{id:'arc',fill:false,strokeWidth:.5,path:[[0,0,'ARC',180,4,0]]}]);
  const [curve]=b.prims;
  assert.ok(curve.approxErrMm>0 && curve.approxErrMm<=.002);
  const shapes=realizePrim(curve,[1]).shapes;
  assert.ok(shapes.some(s=>shapeDist(s,circle({x:.508,y:-.508},0))<0));
  assert.ok(shapes.every(s=>shapeDist(s,circle({x:.508,y:0},0))>.4));
  b.prims.push({kind:'track',uid:2,id:'t2',net:'B',layerIds:[1],points:[{x:.45,y:-.508},{x:.57,y:-.508}],width:.1});
  assert.equal(buildConnectivity(b).summary.shorts,1);
  b.prims[1].layerIds=[2];
  assert.equal(buildConnectivity(b).summary.shorts,0);
});

test('F211 不猜测无效描边的半条路径或线宽，不闭合断开的子路径', () => {
  const ok=[0,0,'L',1,1];
  const bad=[[0,0,'L'],[0,0,'L',0,0],[0,0,'ARC',360,0,0],[0,0,'M',2,2],[0,0,'L',1,1,'Z'],[1,1,'L',null,2]];
  const parts=bad.map((p,i)=>({id:String(i),fill:false,strokeWidth:1,path:[ok,p]}));
  parts.push({id:'s',fill:false,strokeWidth:'1',path:[ok]},{id:'empty',fill:false,strokeWidth:1,path:[]});
  const b=boardWithPoured(parts);
  assert.equal(b.prims.length,0);
  assert.equal(b.exportMeta.pours.pendingStrokes,parts.length);
  assert.equal(buildConnectivity(b).summary.pendingPourStrokes,parts.length);
});

const solidPour = (fineness) => ({width: .2, pourType: {pourType: 'SOLID', fineness}});
const pourSquare = (x, size=10) => [x,0,'L',x+size,0,x+size,size,x,size,x,0];

test('F212 实心覆铜外沿和孔边按细度的半径延伸，不用模板宽度或热辐条单位', () => {
  const part = {id:'shell', fill:true, strokeWidth:0, path:[pourSquare(0),[2,2,'L',8,2,8,8,2,8,2,2]]};
  const b=boardWithPoured([part],solidPour(8));
  const [p]=b.prims;
  assert.deepEqual(validateIR(b),[]);
  assert.equal(b.exportMeta.pours.outlinedFills,1);
  assert.equal(p.edgeWidth,.2032);
  assert.equal(p.raw.finenessMil,8);
  const [s]=realizePrim(p,[1]).shapes;
  assert.equal(s.bbox.minX,-.1016);
  const left = circle({x:-.302,y:1},.1), inner = circle({x:.808,y:1},.1);
  assert.ok(Math.abs(shapeDist(left,s)-.1004)<1e-9);
  assert.ok(Math.abs(shapeDist(s,inner)-.0984)<1e-9);
  assert.equal(shapeDist(inner,s),shapeDist(s,inner));
  const line = capsule({x:.65,y:.8},{x:.65,y:1.2},.05);
  assert.ok(shapeDist(s,line)<0);
  assert.ok(regionContainsPoint(s,{x:-.1,y:.3}));
  assert.ok(regionContainsPoint(s,{x:.6,y:1}));
  assert.ok(!regionContainsPoint(s,{x:1,y:1}));
  assert.ok(!regionContainsPoint(s,{x:-.09,y:-.09})); // 圆角外
  assert.equal(compactPrim(p).edgeWidth,.2032);
  assert.ok(validateIR({...b,prims:[{...p,edgeWidth:-.2}]}).length);
});

test('F212 两片实心铜的间距同时扣除两侧半径，扫描包围盒也须包含边界铜', () => {
  const parts=[0,10.75].map((x,i)=>({id:String(i),fill:true,strokeWidth:0,path:[pourSquare(x)]}));
  const b=boardWithPoured(parts,solidPour(8));
  const [p,q]=b.prims;
  const [s,t]=b.prims.map(p=>realizePrim(p,[1]).shapes[0]);
  assert.ok(Math.abs(shapeDist(s,t) - (.75*.254-.2032))<1e-10);
  assert.equal(buildConnectivity(b).summary.components,1);
  q.net='B';
  assert.equal(buildConnectivity(b).summary.shorts,1);
  p.edgeWidth=0;
  assert.equal(buildConnectivity(b).summary.shorts,0);
  assert.equal(buildConnectivity(b).summary.components,2);
});

test('F212 零细度不外扩，缺失或非法细度不猜值，线填充不套用实心设置', () => {
  const part={id:'x',fill:true,strokeWidth:0,path:[pourSquare(0)]};
  for (const value of [0,null,-1,'8']) {
    const b=boardWithPoured([part],solidPour(value));
    assert.equal(b.prims[0].edgeWidth,undefined);
    assert.equal(b.exportMeta.pours.pendingStrokes,value===0?0:1);
  }
  const grid=boardWithPoured([part],{pourType:{pourType:'GRID_LINE',fineness:8}});
  assert.equal(grid.prims[0].edgeWidth,undefined);
});

test('F212 制造区域面积只计填充，另列 D01 描边路径，外接框含圆端', () => {
  const b=boardWithPoured([
    {id:'reg',fill:true,strokeWidth:0,path:[pourSquare(0)]},
    {id:'line',fill:false,strokeWidth:1,path:[[10,5,'L',12,5]]},
  ],solidPour(8));
  const top=summarizeIr(b).get(1);
  assert.equal(top.pours,1);
  assert.equal(top.pourStrokePaths,1);
  assert.equal(top.areaPourMm2,6.4516);
  assert.equal(top.bbox.minX,-.1016);
  assert.equal(top.bbox.maxX,12*.254+.127);
});

test('F214 保留泪滴闭合路径、旋向和网名，断开的路径不能变成填充铜', () => {
  const lines=[
    rec('DOCHEAD',undefined,{docType:'PCB',uuid:'td'}),
    rec('LAYER','["LAYER",1]',{layerType:'TOP',use:true}),
    rec('TEARDROP','td1',{layerId:1,netName:'N',path:[0,0,'L',100,0,'ARC',90,100,100,'L',0,0],refs:['a','b']}),
    rec('TEARDROP','td2',{layerId:1,path:[0,0,'L',100,0,50,40]}),
    rec('TEARDROP','td3',{layerId:1,path:[0,0,'L',10,0,'???',10,10,0,0]}),
    rec('TEARDROP','td4',{layerId:3,path:[0,0,'L',10,0,10,10,0,0]}),
    rec('TEARDROP','td5',{layerId:1,path:[0,0,'L',10,0,10,10,0,0,'L']}),
    rec('TEARDROP','td6',{layerId:1,path:[0,0,'L',10,0,10,10,'ARC',360,0,0]}),
    rec('TEARDROP','td7',{layerId:1,path:['ARC',50,0,0,'L',10,0,10,10,0,0]}),
  ];
  const [d]=splitDocuments(parseRecordStream(lines.join('\n')).records);
  const {board}=docToBoard(d,new Map());
  assert.deepEqual(validateIR(board),[]);
  const [p]=board.prims;
  assert.equal(board.prims.length,1);
  assert.deepEqual([p.kind,p.id,p.net,p.layerIds,p.raw.refs],['teardrop','td1','N',[1],['a','b']]);
  assert.equal(board.exportMeta.teardropsModeled,1);
  assert.equal(board.exportMeta.teardropsSkipped,6);
  assert.ok(board.exportMeta.warnings.some(w=>w.includes('6 个泪滴未建模')));
  assert.ok(p.poly.some(t=>t.x>2.54));
  assert.ok(p.approxErrMm>0 && p.approxErrMm<=.002);
  assert.equal(compactPrim(p).t,'teardrop');
  assert.equal(summarizeIr(board).get(1).pours,0);
  assert.equal(summarizeIr(board).get(1).teardrops,1);
  board.prims.push({kind:'track',uid:2,id:'t',net:'other',layerIds:[1],points:[{x:1,y:.3},{x:2,y:.3}],width:.05});
  assert.equal(buildConnectivity(board).summary.shorts,1);
  assert.ok(validateIR({...board,prims:[{...p,poly:[{}, {}, {}]}]}).length>0);
});

test('F215 板级画布原点只登记到元数据，不改变板坐标或套用封装原点',()=>{
  const read=cs=>{
    const lines=[rec('DOCHEAD',undefined,{docType:'PCB',uuid:'origin'}),
      rec('LAYER','["LAYER",1]',{layerType:'TOP',use:true}),
      rec('LINE','l1',{layerId:1,netName:'N',startX:100,startY:200,endX:200,endY:200,width:5}),
      ...cs.map((c,i)=>rec('CANVAS','c'+i,c))];
    const [doc]=splitDocuments(parseRecordStream(lines.join('\n')).records);
    return docToBoard(doc,new Map()).board;
  };
  const c={originX:-45,originY:1809},b=read([c]);
  assert.deepEqual(b.exportMeta.canvasOriginMm,{x:-45*.0254,y:1809*.0254});
  assert.deepEqual(b.prims,read([]).prims);
  assert.equal(b.prims.length,1);
  for(const cs of [[],[c,c],[{...c,originY:'1809'}]]) {
    const meta=read(cs).exportMeta;
    assert.equal(meta.canvasOriginMm,undefined);
    assert.equal(!!meta.canvasOriginInvalid,cs.length>0);
  }
});

const shell216=[0,0,'L',400,0,400,400,0,400,0,0];
const void216=[100,200,'ARC',1800,300,200,'ARC',1800,100,200];
const zone216=paths=>({id:'Z',netName:'GND',width:0,path:paths});
function plane216(fills,x=200){
  const lines=[
    rec('DOCHEAD',undefined,{docType:'PCB',uuid:'plane'}),
    rec('LAYER','["LAYER",1]',{layerType:'TOP',use:true}),
    rec('LAYER','["LAYER",2]',{layerType:'BOTTOM',use:true}),
    rec('LAYER','["LAYER",15]',{layerType:'PLANE',use:true,layerName:'PWR'}),
    rec('VIA','V',{netName:'SIG',centerX:x,centerY:200,viaDiameter:16,viaHoleDiameter:8}),
    rec('POLY','DIV',{layerId:15,netName:'SIG',polyType:'NORMAL',path:shell216,width:10}),
    ...fills.map(parts=>rec('LAYER_FILL','["LAYER_FILL",15]',{fill:parts})),
  ];
  const [d]=splitDocuments(parseRecordStream(lines.join('\n')).records);
  const b=docToBoard(d,new Map()).board;
  assert.deepEqual(validateIR(b),[]);
  return b;
}

test('F216 内电层对应保存的平面，圆弧角度按十分之一度，分割线不产生铜',()=>{
  const filled=[[zone216([shell216,void216])]];
  const b=plane216(filled);
  assert.deepEqual(b.exportMeta.planes,{modeled:1,holes:1,pendingLayers:[]});
  assert.equal(b.prims.length,2);
  assert.deepEqual(b.prims.find(p=>p.kind==='via').layerIds,[1,2,15]);
  const z=b.prims.find(p=>p.kind==='pour');
  assert.equal(z.net,'GND');
  assert.equal(z.raw.from,'LAYER_FILL');
  assert.ok(Math.abs(area(z.holes[0])-Math.PI*2.54**2)<.003);
  assert.equal(buildConnectivity(b).summary.shorts,0);
  assert.equal(buildConnectivity(plane216(filled,30)).summary.shorts,1);
  assert.equal(buildConnectivity(plane216([[zone216([shell216])]])).summary.shorts,1);
});

test('F216 缺填充、重复声明、开放、跨界、自交和无效孔均整层待核，保留过孔',()=>{
  const z=zone216([shell216]);
  const options=[[],[[]],[[z],[z]],[[z,z]],[[{...z,width:1}]],[[{...z,path:null}]],
    [[zone216([[0,0,'L',5,0,5,2]])]],[[zone216([shell216,[0,0,'L',60,50,60,20,0,0]])]],
    [[zone216([shell216,void216,void216])]],[[zone216([shell216,[500,500,'L',600,500,600,600,500,500]])]],
    [[zone216([[0,0,'L',300,300,0,300,400,0,0,0]])]],[[zone216([shell216,[1,1,'ARC',3600,1,1]])]]];
  for(const data of options){
    const b=plane216(data),c=buildConnectivity(b);
    assert.deepEqual(b.prims.map(t=>t.kind),['via']);
    assert.deepEqual(b.exportMeta.planes.pendingLayers,[15]);
    assert.equal(c.summary.pendingPlaneLayers,1);
    assert.ok(contactWarnings(c).some(s=>s.includes('内电层')));
    assert.ok(b.exportMeta.warnings.some(s=>s.includes('内电层')));
  }
  const bad=plane216([]);
  bad.exportMeta.planes.pendingLayers=[null];
  assert.ok(validateIR(bad).some(s=>s.includes('planes')));
});

test('F216 平面允许在避空中重新加铜，后续孔不得误擦先前的铜',()=>{
  const add={...zone216([[170,170,'L',230,170,230,230,170,230,170,170]]),id:'inner',netName:'SIG'};
  const b=plane216([[zone216([shell216,void216]),add]]);
  assert.equal(b.exportMeta.planes.modeled,2);
  assert.equal(buildConnectivity(b).summary.shorts,0);
  assert.equal(plane216([[add,zone216([shell216,void216])]]).exportMeta.planes.modeled,0);
});

function stroke221(path, width, extra = {}) {
  const doc = { uuid:'J', records:[
    {hdr:{type:'LAYER', id:'["LAYER",1]'}, body:{layerType:'TOP', use:true}},
    {hdr:{type:'POLY', id:'stroke'}, body:{layerId:1, netName:'A', polyType:'NORMAL', width, path, ...extra}},
  ]};
  return docToBoard(doc, new Map()).board;
}
function touches221(prim, x, y) {
  const point = circle({x:x*.0254, y:y*.0254}, .000001);
  return realizePrim(prim, [1]).shapes.some(s => shapeDist(s, point) <= 0);
}

test('F221 · 信号层两点线、未封口折线与弧都按实际线宽，不增加首尾弦', () => {
  const b = stroke221([0,0,'L',100,0], 6);
  const [l] = b.prims;
  assert.deepEqual(validateIR(b), []);
  assert.equal(l.points.length, 2);
  assert.ok(touches221(l, 50, 2.99));
  assert.ok(!touches221(l, 50, 3.01));
  const [u] = stroke221([0,0,'L',100,0,100,100,0,100], 6).prims;
  assert.ok(!touches221(u, 0, 50));
  assert.ok(!touches221(u, 50, 50));
  assert.ok(touches221(u, 100, 50));
  for (const token of ['ARC','CARC']) {
    const [arc] = stroke221([0,50,token,-180,0,-50], 8).prims;
    assert.ok(touches221(arc, 50, 0));
    assert.ok(!touches221(arc, -50, 0));
    assert.ok(!touches221(arc, 0, 0));
    assert.ok(arc.approxErrMm > 0 && arc.approxErrMm <= .0001);
  }
});

test('F221 · 铜层矩形及圆保留闭合线，内部走线不短路，压到边线仍检出', () => {
  for (const path of [['CIRCLE',0,0,100], ['R',-100,100,200,200,0,0]]) {
    const b = stroke221(path,10);
    const [p] = b.prims;
    assert.ok(!touches221(p,0,0));
    assert.ok(touches221(p,-100,0));
    assert.ok(touches221(p,0,-100));
    b.prims.push({kind:'track',uid:2,id:'line',net:'B',layerIds:[1],width:.1,
      points:[{x:0,y:0},{x:2,y:0}]});
    assert.equal(buildConnectivity(b).summary.shorts,0);
    b.prims[1].points[1].x = 3;
    assert.equal(buildConnectivity(b).summary.shorts,1);
    assert.equal(summarizeIr(b).get(1).pours,0);
  }
});

test('F221 · 未知命令、宽度缺失及未确认的类型不能生成虚构的闭合实铜', () => {
  const path = [0,0,'L',100,0,100,100,0,100];
  for (const b of [stroke221(path, undefined), stroke221(path, -1),
    stroke221(path, 10, {polyType:'OTHER'}), stroke221([...path, 'UNKNOWN', 20,20],10)]) {
    assert.equal(b.prims.length,0);
    assert.equal(b.exportMeta.pendingPolys,1);
    assert.ok(b.exportMeta.warnings.some(w=>w.includes('没进 IR，不是没有')));
  }
});

test('F224 槽孔保留独立几何，大圆角按指定弦高细分，嵌套开口不补成闭环',()=>{
  const records=[
    rec('DOCHEAD',undefined,{docType:'PCB',uuid:'slots'}),
    ...[['R',-1562.5,742.5,173.2283,1100,0,236.2205],['CIRCLE',10,20,30],[0,0,'L',10,10,0,10]]
      .map((path,i)=>rec('FILL','s'+i,{layerId:12,path:[path],width:1,fillStyle:'SOLID'}))
  ];
  const [doc]=splitDocuments(parseRecordStream(records.join('\n')).records);
  const {board,meta}=docToBoard(doc,new Map());
  assert.equal(board.prims.length,0);
  assert.equal(meta.slotFillsSkipped,3);
  assert.equal(meta.cutouts.length,2);
  assert.ok(meta.cutouts[0].approxErrMm>0 && meta.cutouts[0].approxErrMm<=0.0001);
  assert.ok(Math.abs(meta.cutouts[1].circle.diameter-1.524)<1e-9);
  assert.ok(meta.warnings.some(t=>t.includes('槽孔 s2')&&t.includes('没进 IR')));
});
test('F226 只登记铜层的文字与图片，不把丝印或图片边框当铜',()=>{
  const data=[rec('DOCHEAD',undefined,{docType:'PCB',uuid:'graphics'}),
    rec('LAYER','["LAYER",1]',{layerType:'TOP',use:true}),
    rec('LAYER','["LAYER",3]',{layerType:'TOP_SILK',use:true}),
    rec('STRING','a',{layerId:1}),rec('IMAGE','b',{layerId:1}),rec('STRING','s',{layerId:3})];
  const [doc]=splitDocuments(parseRecordStream(data.join('\n')).records);
  const {board,meta}=docToBoard(doc,new Map());
  assert.deepEqual(meta.copperGraphics,[{id:'a',layer:1,group:'Text'},{id:'b',layer:1,group:'Image'}]);
  assert.equal(board.prims.length,0);
});

test('F227 开链从自由端接续，不因文件从中间一段开始就拆链，也不扩大接缝容差',()=>{
  const [a,b,c,d]=[[0,0],[5,0],[5,5],[0,0.0648]].map(([x,y])=>({x,y}));
  const t=stitchLoops([[b,c],[b,a],[d,c]]);
  assert.equal(t.loops.length,0);
  assert.deepEqual(t.openChains.map(x=>x.gapMm),[0.0648]);
  const line={hdr:{type:'POLY'},body:{layerId:11,path:[0,0,'L',100,0]}};
  const q=assembleOutline({records:[line]});
  assert.equal(q.complete,false);
  assert.deepEqual(q.openChains.map(x=>x.gapMm),[2.54]);
  assert.equal(q.polys.length,0);
});

test('F227 仅封装有加工线，按原点、镜像和旋转还原范围，不虚构板面积',()=>{
  const {docs,map}=makeProject({layerId:2});
  const pcb=docs.find(d=>d.docType==='PCB'),fp=map.get('fp1');
  pcb.records=pcb.records.filter(r=>r.hdr.type!=='POLY');
  fp.records.find(r=>r.hdr.type==='CANVAS').body.originX=20;
  fp.records.push({hdr:{type:'POLY',id:'edge'},body:{layerId:11,path:[20,0,'L',120,0]}});
  const {board}=docToBoard(pcb,map,{transform:{rotSign:1,mirror:'x'}});
  assert.equal(board.outline,null);
  const t=board.exportMeta.outlineTrace;
  assert.equal(t.partial,true);
  assert.equal(t.footprintEdges[0].component,'c1');
  assert.equal(t.bounds.minY,-2.54);
  assert.deepEqual(t.gapsMm,[2.54]);
  assert.deepEqual(validateIR(board),[]);
});

test('F228 精确折返、空结果与无效填充分别记录，窄三角和弧不归入折返',()=>{
  const inspect=(parts,path)=>boardWithPoured(parts,{path}).exportMeta.pours.unfilled[0];
  const line=[0,0,'L',1,0,0,0];
  assert.deepEqual(inspect([],[line]),{id:'z',name:'',layer:1,net:'A',state:'empty',retraced:true});
  assert.equal(inspect(null,[line]).state,'invalid');
  for(const path of [[[0,0,'L',1,0,0,1e-8,0,0]],[[0,0,'ARC',90,1,0,0]],[line,line],[[0,0,'L',1,0,0,1e-8]]])
    assert.equal(inspect([],path).retraced,false);
});
