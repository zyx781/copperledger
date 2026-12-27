import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildConnectivity } from '../src/verdict/connect.js';
import { parseGerber } from '../src/gerber/parse.js';
import { gerberToPrims, regularPolygon } from '../src/gerber/toPrims.js';
import { gerberConnectivity, joinNetsOntoGerber, compareShorts, irPoursAreRealCopper } from '../src/gerber/connectivity.js';
import { realizePrim, shapeDist } from '../src/verdict/shapes.js';

const HEAD = ['%FSLAX45Y45*%', '%MOMM*%', 'G01*', '%LPD*%'];

/**
 * 造一份 Gerber：twoFlashes 决定第二层是否也有同一个 flash（用于验证贯通连接）。
 * @param {{withBottom?:boolean, padAp?:string, trackAp?:string}} [o]
 */
function gbr(o = {}) {
  const padAp = o.padAp ?? '%ADD10C,0.50000*%';
  const trackAp = o.trackAp ?? '%ADD11C,0.30000*%';
  const top = [...HEAD, padAp, trackAp, 'D10*',
    'X0Y0D03*', 'X100000Y0D03*',
    'D11*', 'X0Y0D02*', 'X100000Y0D01*',
    'M02*'].join('\n');
  const bottom = [...HEAD, padAp, trackAp, 'D10*',
    ...(o.withBottom ? ['X0Y0D03*'] : []),
    'M02*'].join('\n');
  return { top, bottom };
}

test('图元化：圆/矩形/正多边形 flash、圆光圈 draw、region', () => {
  const text = [...HEAD, '%ADD10C,0.5*%', '%ADD11R,1.0X2.0*%', '%ADD12P,2.0X6*%', '%ADD13C,0.3*%',
    'D10*', 'X0Y0D03*',
    'D11*', 'X100000Y0D03*',
    'D12*', 'X200000Y0D03*',
    'D13*', 'X0Y100000D02*', 'X500000Y100000D01*',
    'G36*', 'X0Y0D02*', 'X100000Y0D01*', 'X100000Y100000D01*', 'X0Y100000D01*', 'X0Y0D01*', 'G37*',
    'M02*'].join('\n');
  const g = parseGerber(text);
  const t = gerberToPrims(g, 1);
  assert.equal(t.meta.flashes, 3);
  assert.equal(t.meta.draws, 1);
  assert.equal(t.meta.regions, 1);
  const pads = t.prims.filter((p) => p.kind === 'pad');
  assert.deepEqual(pads[0].shapeMm, ['ELLIPSE', 0.5, 0.5, 0]);
  assert.deepEqual(pads[1].shapeMm, ['RECT', 1, 2, 0]);
  assert.equal(pads[2].polyAbsoluteMm.length, 6, '正六边形应有 6 个顶点');
  const tr = t.prims.find((p) => p.kind === 'track');
  assert.equal(tr.width, 0.3);
  const pour = t.prims.find((p) => p.kind === 'pour');
  assert.equal(pour.poly.length, 4);
  // 翻出来的图元必须能被判定层实化
  for (const p of t.prims) assert.ok(realizePrim(p, [1, 2]).shapes.length > 0, `未实化: ${p.kind}`);
});

test('正多边形：外接圆直径与边数决定顶点', () => {
  const sq = regularPolygon(0, 0, 2, 4, 45); // 对角线 2 的正方形 → 面积 2
  assert.equal(sq.length, 4);
  let s = 0;
  for (let i = 0; i < sq.length; i++) {
    const a = sq[i], b = sq[(i + 1) % sq.length];
    s += a.x * b.y - b.x * a.y;
  }
  assert.ok(Math.abs(Math.abs(s) / 2 - 2) < 1e-9);
});

test('Gerber 连通：同层 flash 与线连成一体', () => {
  const g = gbr();
  const r = gerberConnectivity([
    { name: 'a.GTL', parsed: parseGerber(g.top) },
    { name: 'a.GBL', parsed: parseGerber(g.bottom) },
  ]);
  // 顶层的两个焊盘由一条线相连 → 1 个连通体；底层空 → 不会凭空产生
  assert.equal(r.meta.components, 1);
  assert.equal(r.meta.copperLayerIds.length, 2);
});

test('Gerber 连通：跨层同坐标同孔径的 flash 视为贯通', () => {
  const g = gbr({ withBottom: true });
  const r = gerberConnectivity([
    { name: 'a.GTL', parsed: parseGerber(g.top) },
    { name: 'a.GBL', parsed: parseGerber(g.bottom) },
  ]);
  assert.equal(r.meta.throughConnections, 1, '应识别出 1 处贯通连接');
  // (0,0) 那个焊盘扩到全部铜层；顶层的另一个焊盘仍只在顶层
  const through = r.board.prims.find((p) => p.raw?.through);
  assert.ok(through);
  assert.deepEqual(through.layerIds, r.meta.copperLayerIds);
});

/** 最小版图：一个焊盘、一条同网络走线、一块覆铜轮廓 */
function tinyIr({ pourAsFill = false } = {}) {
  const sq = (cx, cy, s = 0.5) => [
    { x: cx - s / 2, y: cy - s / 2 }, { x: cx + s / 2, y: cy - s / 2 },
    { x: cx + s / 2, y: cy + s / 2 }, { x: cx - s / 2, y: cy + s / 2 },
  ];
  const pourPoly = [{ x: -5, y: -5 }, { x: 5, y: -5 }, { x: 5, y: 5 }, { x: -5, y: 5 }];
  return {
    irVersion: 1, project: 'tiny', units: 'mm',
    layers: [{ id: 1, name: 'Top', kind: 'copper' }, { id: 2, name: 'Bottom', kind: 'copper' }],
    nets: [], outline: null,
    exportMeta: { channel: pourAsFill ? 'epro2-offline' : 'editor' },
    prims: [
      { uid: 1, id: 'p1', kind: 'pad', net: 'A', layerIds: [1], locked: false, x: 0, y: 0, rotation: 0, shapeMm: ['ELLIPSE', 0.5, 0.5, 0], polyAbsoluteMm: null },
      { uid: 2, id: 't1', kind: 'track', net: 'A', layerIds: [1], locked: false, width: 0.3, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
      { uid: 3, id: 'p2', kind: 'pad', net: 'B', layerIds: [1], locked: false, x: 1, y: 0, rotation: 0, shapeMm: ['ELLIPSE', 0.5, 0.5, 0], polyAbsoluteMm: null },
      { uid: 4, id: 'pour', kind: 'pour', net: 'A', layerIds: [1], locked: false, name: '', priority: 0, poly: pourPoly, holes: pourAsFill ? [] : undefined },
    ],
    rules: [],
  };
}

test('覆铜轮廓不能当铜贴合（否则造出假短路）', () => {
  assert.equal(irPoursAreRealCopper(tinyIr()), false, '编辑器通道的覆铜是轮廓');
  assert.equal(irPoursAreRealCopper(tinyIr({ pourAsFill: true })), true, '离线通道的覆铜是填充');

  const g = gbr();
  const r = gerberConnectivity([
    { name: 'a.GTL', parsed: parseGerber(g.top) },
    { name: 'a.GBL', parsed: parseGerber(g.bottom) },
  ]);
  // 轮廓版：覆铜不参与贴合，A/B 两个网络都贴在同一个连通体上（它们确实由线相连）
  const outline = joinNetsOntoGerber(tinyIr(), r);
  assert.equal(outline.pourGeometryUsable, false);
  assert.ok(outline.outlinesSkipped > 0, '应报告排除了几个覆铜轮廓');
  // 填充版：同样参与比较，但覆铜不再是把整个岛包住的轮廓
  const fill = joinNetsOntoGerber(tinyIr({ pourAsFill: true }), r);
  assert.equal(fill.pourGeometryUsable, true);
  assert.equal(fill.outlinesSkipped, 0);
});

test('网络贴合：同一连通体里出现两个网络 → 报出来', () => {
  const g = gbr();
  const r = gerberConnectivity([
    { name: 'a.GTL', parsed: parseGerber(g.top) },
    { name: 'a.GBL', parsed: parseGerber(g.bottom) },
  ]);
  const j = joinNetsOntoGerber(tinyIr(), r);
  // tinyIr 的 A 焊盘与 B 焊盘由一条 A 网络的线连着 → Gerber 侧它们就是一个连通体
  assert.ok(j.multiNet.length >= 1);
  assert.deepEqual(j.multiNet[0].nets, ['A', 'B']);
  assert.equal(j.matched, 3, '有网络的图元（两个焊盘 + 一条线）都应配上');
});

test('短路对照：只在 Gerber 出现、只在版图出现，分别列出', () => {
  const irConn = { shorts: [{ nets: ['A', 'B'] }] };
  const join = { multiNet: [{ nets: ['A', 'B'] }, { nets: ['C', 'D'] }] };
  const c = compareShorts(irConn, join);
  assert.equal(c.irShortPairs, 1);
  assert.equal(c.gerberJoinPairs, 2);
  assert.deepEqual(c.confirmedByGerber, ['A|B']);
  assert.deepEqual(c.onlyInIr, []);
  assert.deepEqual(c.onlyInGerber, ['C|D']);
});

test('短路对照：版图报的短路在 Gerber 里找不到 → 记入 onlyInIr', () => {
  const c = compareShorts({ shorts: [{ nets: ['X', 'Y'] }] }, { multiNet: [] });
  assert.deepEqual(c.onlyInIr, ['X|Y']);
  assert.equal(c.confirmedByGerber.length, 0);
});

test('判词：实化后的 Gerber 图元与版图图元的间距可算（两套几何能对话）', () => {
  const g = parseGerber(gbr().top);
  const t = gerberToPrims(g, 1);
  const pad = t.prims.find((p) => p.kind === 'pad');
  const tr = t.prims.find((p) => p.kind === 'track');
  const a = realizePrim(pad, [1]);
  const b = realizePrim(tr, [1]);
  assert.ok(shapeDist(a.shapes[0], b.shapes[0]) <= 0, '焊盘与相连的走线必须判为接触');
});
function flashLayer(layer, aperture = 'C,1', xy = 'X0Y0', attrs = []) {
  const parsed = parseGerber([...HEAD, ...attrs, '%ADD10' + aperture + '*%', 'D10*', xy + 'D03*', 'M02*'].join('\n'));
  return {name: 'L' + layer, layer, parsed};
}

test('F198 只连接有同形焊环的层，不在移除焊环的内层造铜', () => {
  const inner = {name:'in',layer:101,parsed:parseGerber([...HEAD,'%ADD10C,0.1*%','D10*',
    'X-100000Y40000D02*','X100000Y40000D01*','M02*'].join('\n'))};
  const layers = [flashLayer(2), inner, flashLayer(1)];
  const {board,meta} = gerberConnectivity(layers);
  assert.equal(meta.throughConnections,1);
  assert.equal(meta.partialThroughConnections,1);
  assert.equal(meta.components,2);
  assert.deepEqual(board.prims.filter(p=>p.kind==='pad').map(p=>[p.raw.plotLayer,p.layerIds]),[[2,[1,2]],[1,[1,2]]]);
  // 内层确有焊环时仍须连上横穿焊环的走线。多文件同层只能计一次。
  const all = gerberConnectivity([...layers,flashLayer(101)]);
  assert.equal(all.meta.partialThroughConnections,0);
  assert.equal(all.meta.components,1);
  assert.deepEqual(all.board.prims[0].layerIds,[1,2,101]);
});

test('F198 异形、不同光圈参数和相邻坐标不推定跨层', () => {
  for (const [a,b] of [['C,1','R,1X1'],['C,1','O,1X1'],['P,1X4X45','P,1X6X45'],['P,1X4X45','P,1X4X15'],['C,1','C,1X0.2']]) {
    const r = gerberConnectivity([flashLayer(1,a),flashLayer(2,b)]);
    assert.equal(r.meta.throughConnections,0,a+' '+b);
    assert.equal(r.meta.components,2);
  }
  assert.equal(gerberConnectivity([flashLayer(1),flashLayer(2,'C,1','X1Y0')]).meta.components,2);
});

test('F198 正反面同形表贴焊盘保持独立，光圈用途以定义时为准', () => {
  for (const attr of ['%TA.AperFunction,SMDPad,CuDef*%','G04 #@! TA.AperFunction,SMDPad,CuDef*']) {
    const front = flashLayer(1,'C,1','X0Y0',[attr,'%TD.P*%']);
    assert.equal(front.parsed.apertures.get(10).smdPad,true);
    assert.equal(gerberConnectivity([front,flashLayer(2)]).meta.components,2);
    for (const end of ['%TD*%','%TD.AperFunction*%','%TA.AperFunction,ComponentPad*%']) {
      const reset = flashLayer(1,'C,1','X0Y0',[attr,end]);
      assert.equal(gerberConnectivity([reset,flashLayer(2)]).meta.components,1);
    }
  }
});

test('F204 WasherPad 是非金属化孔垫环，保留每层铜而不推定贯通，属性清除后不污染下一光圈',()=>{
  for (const attr of ['%TA.AperFunction,WasherPad*%','G04 #@! TA.AperFunction,WasherPad*']) {
    const ring=layer=>flashLayer(layer,'C,6','X0Y0',[attr,'%TD.P*%']);
    const normal=flashLayer(2,'C,6');
    assert.equal(ring(1).parsed.apertures.get(10).washerPad,true);
    for (const pair of [[ring(1),ring(2)],[ring(1),normal]]) {
      const {board,meta}=gerberConnectivity(pair);
      assert.deepEqual([meta.throughConnections,meta.components,meta.prims],[0,2,2]);
      assert.deepEqual(board.prims.map(p=>p.layerIds),[[1],[2]]);
    }
    for (const end of ['%TD*%','%TD.AperFunction*%','%TA.AperFunction,ViaPad*%']) {
      const reset=flashLayer(1,'C,6','X0Y0',[attr,end]);
      assert.equal(gerberConnectivity([reset,normal]).meta.throughConnections,1);
    }
  }
});

test('F217 · Gerber 快速计数与保留逐对证据的铜层得到相同接触数', () => {
  const { prims } = gerberToPrims(parseGerber(gbr().top), 1);
  const ir = { prims, layers: [{ kind: 'copper', id: 1 }] };
  const quick = buildConnectivity(ir, { full: true });
  const detailed = buildConnectivity({ ...ir, reviewLines: [] }, { full: true });
  assert.equal(quick.summary.contactPairs, 2);
  assert.deepEqual({ ...quick.summary, multiNetGraphics: 0, unnamedPadContacts: 0 }, detailed.summary);
  assert.deepEqual(quick.components, detailed.components);
});
