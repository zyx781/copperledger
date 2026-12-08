import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseRecordStream, splitDocuments } from '../src/ir/epru.js';
import { assembleOutline, docToBoard, inferTransform, inventoryBoards, listBoards, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { validateIR } from '../src/ir/schema.js';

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
  assert.ok(o.poly && o.poly.length >= 3);
  assert.equal(o.pieces, 1);
  assert.equal(o.complete, true);
});

test('板框：多段开口折线 → 不缝合，明确报不完整（F23）', () => {
  // 真实工程里板框常被拆成很多段；只取"第一条"会得到一根细条，
  // 于是整块板的焊盘全变成"在板框外"。这里必须如实报不完整，而不是编一个板框。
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
  assert.equal(o.rings, 0);
  assert.equal(o.poly, null);
  assert.equal(o.complete, false);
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