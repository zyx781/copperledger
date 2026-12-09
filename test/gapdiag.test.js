import test from 'node:test';
import assert from 'node:assert/strict';

import { buildConnectivity } from '../src/verdict/connect.js';
import { CONTACT_TOL, MICROGAP_MM, NEAR_MISS_MM, MISSING_VIA_TOL_MM } from '../src/verdict/shapes.js';

/**
 * 断口诊断（F57）：连通重建现在对每个被拆开的网络给出"差多少、属于哪一类、现场在哪"。
 * 这套判据原来只在语料归因工具里（tools/attribute-splits.mjs），日常判板的人看不到。
 */

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];

let uid = 0;
const track = (net, x0, y0, x1, y1, w = 0.2, layer = 1) => ({
  uid: ++uid, id: 't' + uid, kind: 'track', net, layerIds: [layer], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});
const via = (net, x, y, d = 0.6) => ({
  uid: ++uid, id: 'v' + uid, kind: 'via', net, layerIds: [1, 2], locked: false,
  x, y, diameter: d, hole: d / 2,
});
const pad = (net, x, y, w = 0.6, h = 0.6, layer = 1) => ({
  uid: ++uid, id: 'p' + uid, kind: 'pad', net, layerIds: [layer], locked: false,
  x, y, rotation: 0, padNumber: '', shape: ['RECT', w, h, 0], shapeMm: ['RECT', w, h, 0],
  polyAbsoluteMm: null,
});

const ir = (prims) => ({ project: 'test', layers: LAYERS, nets: [], prims, rules: [] });
const onlyOpen = (r) => {
  assert.equal(r.summary.openNets, 1, '这块合成板应恰好有 1 个断网');
  return r.opens[0];
};

test('同层差 5µm → microgap，并给出精确量级', () => {
  uid = 0;
  const open = onlyOpen(buildConnectivity(ir([
    track('N1', 0, 0, 10, 0),
    track('N1', 0, 0.205, 10, 0.205), // 中心距 0.205 − 两个半宽 0.2 = 5 µm
  ])));
  assert.equal(open.gap.verdict, 'microgap');
  assert.equal(open.gap.gapMm, 0.005);
});

test('十个微米以上就不是 microgap（阈值不许模糊）', () => {
  uid = 0;
  const open = onlyOpen(buildConnectivity(ir([
    track('N1', 0, 0, 10, 0),
    track('N1', 0, 0.211, 10, 0.211), // 净距 11 µm
  ])));
  assert.notEqual(open.gap.verdict, 'microgap');
  assert.ok(open.gap.gapMm > MICROGAP_MM);
  assert.equal(open.gap.verdict, 'near-miss'); // 11 µm 落进可疑带
});

test('两条走线端点重合却在不同层 → missing-via（缺过孔）', () => {
  uid = 0;
  const open = onlyOpen(buildConnectivity(ir([
    track('N2', 0, 0, 10, 0, 0.2, 1),
    track('N2', 10, 0, 20, 0, 0.2, 2), // 端点 (10,0) 与上一条完全相同，但没有过孔
  ])));
  assert.equal(open.gap.verdict, 'missing-via');
  assert.equal(open.gap.crossLayerEndpointMm, 0);
  assert.equal(open.gap.gapMm, null); // 同层没有任何可比形状对 → 必须是 null，不是 0
  assert.deepEqual(open.gap.where, { x: 10, y: 0 });
});

test('放上过孔就不断网（missing-via 只在该缺孔时出现）', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('N2', 0, 0, 10, 0, 0.2, 1),
    via('N2', 10, 0),
    track('N2', 10, 0, 20, 0, 0.2, 2),
  ]));
  assert.equal(r.summary.openNets, 0);
});

test('孤立焊盘差 0.15mm → pad-unreached（未布通的子类，不占用可疑带）', () => {
  uid = 0;
  const open = onlyOpen(buildConnectivity(ir([
    pad('N3', 0, 0, 0.6, 0.6),          // 半边 0.3
    track('N3', 0.55, 0, 5, 0),         // 0.55 − 0.1 − 0.3 = 0.15
  ])));
  assert.ok(Math.abs(open.gap.gapMm - 0.15) < 1e-9);
  assert.equal(open.gap.verdict, 'pad-unreached');
});

test('毫米级断口 → not-routed，gapMm 是精确形状距离而不是包围盒近似', () => {
  uid = 0;
  const open = onlyOpen(buildConnectivity(ir([
    track('N4', 0, 0, 1, 0),      // 半宽 0.1
    track('N4', 2.5, 0, 4, 0),    // 端点间距 1.5 − 0.1 − 0.1 = 1.3
  ])));
  assert.equal(open.gap.verdict, 'not-routed');
  assert.ok(Math.abs(open.gap.gapMm - 1.3) < 1e-9);
  assert.ok(open.gap.gapMm > NEAR_MISS_MM);
});

test('同一网络被拆成三组也照样给诊断（取最近的组对）', () => {
  uid = 0;
  const open = onlyOpen(buildConnectivity(ir([
    track('N5', 0, 0, 1, 0),
    track('N5', 2, 0, 3, 0),
    track('N5', 40, 0, 41, 0),
  ])));
  assert.equal(open.gap.verdict, 'not-routed');
  assert.ok(Math.abs(open.gap.gapMm - 0.8) < 1e-9); // 1.0→2.0 之间：1.0 − 0.1 − 0.1
  assert.deepEqual([open.gap.pair.a, open.gap.pair.b].sort(), ['track#t1', 'track#t2']);
});

test('summary.openGaps 按类别计数', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('A', 0, 0, 10, 0), track('A', 0, 0.205, 10, 0.205),   // microgap
    track('B', 0, 20, 10, 20, 0.2, 1), track('B', 10, 20, 20, 20, 0.2, 2), // missing-via
  ]));
  assert.equal(r.summary.openNets, 2);
  assert.deepEqual(r.summary.openGaps, { microgap: 1, 'missing-via': 1 });
});

test('几何已接触的铜永远先被合并，不会掉进断网诊断里（contact-separated 是兜底哨兵）', () => {
  uid = 0;
  const r = buildConnectivity(ir([
    track('N6', 0, 0, 10, 0),
    track('N6', 10, 0, 20, 0),
  ]));
  assert.equal(r.summary.openNets, 0);
  assert.equal(r.summary.openGaps['contact-separated'], undefined);
});

test('阈值常量之间的关系被钉住（改一个必须同时想清楚另一个）', () => {
  assert.ok(CONTACT_TOL < MICROGAP_MM);
  assert.ok(MICROGAP_MM < NEAR_MISS_MM);
  assert.ok(MISSING_VIA_TOL_MM < MICROGAP_MM);
});