import test from 'node:test';
import assert from 'node:assert/strict';

import { buildConnectivity } from '../src/verdict/connect.js';
import { realizePrim, padToShape, shapeDist } from '../src/verdict/shapes.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
  { id: 15, name: 'Inner1', kind: 'copper' },
  { id: 16, name: 'Inner2', kind: 'copper' },
];

let uid = 0;
const track = (net, x0, y0, x1, y1, w = 0.254, layer = 1) => ({
  uid: ++uid, id: 't' + uid, kind: 'track', net, layerIds: [layer], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});
const via = (net, x, y, d = 0.6) => ({
  uid: ++uid, id: 'v' + uid, kind: 'via', net, layerIds: [1, 2], locked: false,
  x, y, diameter: d, hole: d / 2,
});
const pad = (net, x, y, w = 1, h = 1, layer = 1, rotation = 0, type = 'RECT') => ({
  uid: ++uid, id: 'p' + uid, kind: 'pad', net, layerIds: [layer], locked: false,
  x, y, rotation, padNumber: '', shape: [type, w, h, 0], shapeMm: [type, w, h, 0],
  polyAbsoluteMm: null,
});
const pour = (net, pts, layer = 1) => ({
  uid: ++uid, id: 'z' + uid, kind: 'pour', net, layerIds: [layer], locked: false,
  name: 'P', priority: 0, fillMethod: 'solid', lineWidthMm: 0.2, poly: pts,
});

const ir = (prims) => ({ project: 'test', layers: LAYERS, nets: [], prims, rules: [] });

test('同网两段走线相接 → 一个连通体，无短路', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('N1', 0, 0, 10, 0),
    track('N1', 10, 0, 20, 0),
  ]));
  assert.equal(r.summary.components, 1);
  assert.equal(r.summary.shorts, 0);
  assert.equal(r.summary.openNets, 0);
});

test('异网两段走线交叉 → 报短路，并列出双方网络', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('A', 0, 0, 10, 10),
    track('B', 0, 10, 10, 0),
  ]));
  assert.equal(r.summary.shorts, 1);
  assert.deepEqual(r.shorts[0].nets, ['A', 'B']);
});

test('走线端点落在同网焊盘上 → 连通；落在异网焊盘上 → 短路', () => {
  uid = 0;
  const ok = buildConnectivity(ir([track('N', 0, 0, 5, 0), pad('N', 5, 0, 2, 2)]));
  assert.equal(ok.summary.components, 1);
  assert.equal(ok.summary.shorts, 0);

  uid = 0;
  const bad = buildConnectivity(ir([track('N', 0, 0, 5, 0), pad('M', 5, 0, 2, 2)]));
  assert.equal(bad.summary.shorts, 1);
});

test('两层各有走线，靠过孔桥接 → 连通；去掉过孔 → 变成未连接', () => {
  uid = 0;
  const withVia = buildConnectivity(ir([
    track('N', 0, 0, 10, 0, 0.254, 1),
    track('N', 10, 0, 10, 10, 0.254, 2),
    via('N', 10, 0),
  ]));
  assert.equal(withVia.summary.components, 1);
  assert.equal(withVia.summary.openNets, 0);

  uid = 0;
  const noVia = buildConnectivity(ir([
    track('N', 0, 0, 10, 0, 0.254, 1),
    track('N', 10, 0, 10, 10, 0.254, 2),
  ]));
  assert.equal(noVia.summary.components, 2);
  assert.equal(noVia.summary.openNets, 1);
  assert.equal(noVia.opens[0].net, 'N');
});

test('插件焊盘（layer 12）跨全部铜层', () => {
  uid = 0;
  const p = pad('N', 0, 0, 2, 2, 12);
  const r = realizePrim(p, [1, 2, 15, 16]);
  assert.deepEqual(r.layers.sort((a, b) => a - b), [1, 2, 15, 16]);
});

test('焊盘落在覆铜多边形内 → 判为连通（当前假设，不扣反焊盘）', () => {
  uid = 0;
  const square = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
  const r = buildConnectivity(ir([pour('GND', square), pad('GND', 10, 10, 1, 1)]));
  assert.equal(r.summary.components, 1);
  assert.ok(r.assumptions.some((s) => s.includes('反焊盘')));
});

test('孤立走线 → 报悬空；孤立焊盘不算悬空', () => {
  uid = 0;
  const r = buildConnectivity(ir([track('X', 0, 0, 5, 0), pad('Y', 100, 100)]));
  assert.equal(r.summary.floating, 1);
  assert.equal(r.floating[0].kind, 'track');
});

test('无网络名的相邻图元不产生短路，但计入无名连通体', () => {
  uid = 0;
  const r = buildConnectivity(ir([track('', 0, 0, 10, 0), track('', 10, 0, 20, 0)]));
  assert.equal(r.summary.shorts, 0);
  assert.equal(r.summary.unnamedGroups, 1);
});

test('旋转矩形焊盘的形状覆盖旋转后的范围', () => {
  const p = pad('N', 0, 0, 10, 2, 1, 90);
  const s = padToShape(p);
  assert.equal(s.type, 'poly');
  const bb = s.bbox;
  assert.ok(Math.abs((bb.maxY - bb.minY) - 10) < 1e-6, `旋转 90° 后高度应为 10，实际 ${bb.maxY - bb.minY}`);
  assert.ok(Math.abs((bb.maxX - bb.minX) - 2) < 1e-6, `旋转 90° 后宽度应为 2，实际 ${bb.maxX - bb.minX}`);
});

test('形状间距：圆与胶囊可正确算净间距', () => {
  const p = pad('N', 5, 0, 2, 2);
  const t = track('M', 0, 0, 10, 0);
  const a = realizePrim(p, [1, 2]);
  const b = realizePrim(t, [1, 2]);
  const d = shapeDist(a.shapes[0], b.shapes[0]);
  // 焊盘是 2×2 的矩形，走线半宽 0.127，走线穿过焊盘中心 → 必然重叠
  assert.ok(d <= 0, `应重叠，实际 ${d}`);
});

test('健壮性：NaN 坐标的图元记为不可实化，不许把整块板的连通重建带崩', () => {
  // 2026-12-09 由 KiCad QA 语料打出：某块板的几何里带非有限坐标，
  // suggestCellSize 读到 null 包围盒 → 整轮 57 块板的扫描在第一块就崩了。
  // 正确行为：该图元记 unresolved/unrealized，其余图元照常判。
  uid = 0;
  const bad = {
    uid: ++uid, id: 'bad', kind: 'track', net: 'N1', layerIds: [1], locked: false,
    width: 0.254, points: [{ x: Number.NaN, y: 0 }, { x: 1, y: 0 }],
  };
  const r = buildConnectivity(ir([
    pad('N1', 0, 0),
    bad,
    pad('N1', 0.4, 0),
    track('N2', 20, 20, 30, 20),
    pad('N2', 20, 20),
  ]));
  assert.ok(r.summary.unrealized >= 1, '必须记一条不可实化');
  const rec = (r.unrealized ?? []).find((u) => u.uid === bad.uid);
  assert.ok(rec, 'unrealized 里应点名那个图元');
  assert.match(rec.reason, /非有限|几何/);
  // 其余图元照常工作：N2 自成一体，且不能因为一条坏图元凭空造出短路
  assert.equal(r.summary.shorts, 0);
  assert.ok(r.summary.components >= 1);
});

/*
 * 同网微米级缝隙（F52）：网表说连通、铜其实差几微米。
 * 实测两块官方板：jlc-x86 EXP_A_RX_4_DP 0.005613 mm、jlc-ra6e2 P212 0.000853 mm。
 * 这类缝隙不违反任何 DRC 规则（同网不查间距），必须单独报出来。
 */
test('同网微缝隙：两段同网走线差 5.6µm → microgaps 记一条并给量级', () => {
  uid = 0;
  // 中心线距 0.100863mm，半宽和 = 0.0508 + 0.04445 = 0.09525 → 净间隙 0.005613mm
  const r = buildConnectivity(ir([
    track('DP', 0, 0, 2, 0, 0.1016),
    track('DP', 0, 0.100863, 2, 0.100863, 0.0889),
  ]));
  assert.equal(r.summary.microgaps, 1, `应报 1 处微缝隙，实际 ${r.summary.microgaps}`);
  const m = r.microgaps[0];
  assert.equal(m.net, 'DP');
  assert.ok(Math.abs(m.gapMm - 0.005613) < 1e-6, `间隙应为 0.005613mm，实际 ${m.gapMm}`);
  assert.equal(m.a.kind, 'track');
  assert.equal(m.b.kind, 'track');
  // 它们仍然算"未连接"——微缝隙不是连上
  assert.ok(r.summary.openNets >= 1);
  assert.equal(r.summary.shorts, 0);
});

test('同网微缝隙：异网 5.6µm 不算 microgap（不许把短路嫌疑混进同网缝隙）', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('A', 0, 0, 2, 0, 0.1016),
    track('B', 0, 0.100863, 2, 0.100863, 0.0889),
  ]));
  assert.equal(r.summary.microgaps, 0);
});

test('同网微缝隙：缝隙 0.05mm（>MICROGAP 10µm）不报 microgap，只算未连接', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('A', 0, 0, 2, 0, 0.2),
    track('A', 0, 0.3, 2, 0.3, 0.2),
  ]));
  assert.equal(r.summary.microgaps, 0);
  assert.ok(r.summary.openNets >= 1);
});