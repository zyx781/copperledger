import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkKeepouts, KEEPOUT_SAMPLE_MM } from '../src/verdict/keepout.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];

const square = (x0, y0, x1, y1) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

const pourAt = (net, pts, layer = 1) => ({
  uid: 1, id: 'pour1', kind: 'pour', net, layerIds: [layer], locked: false,
  name: 'P1', priority: 0, poly: pts, approxErrMm: 0,
});
const trackAt = (net, x0, y0, x1, y1, w = 0.2, layer = 1) => ({
  uid: 2, id: 'trk1', kind: 'track', net, layerIds: [layer], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});

const irWith = (prims, keepouts) => ({
  project: 'keepout-test', layers: LAYERS, nets: [], prims, rules: [], keepouts,
});

const keepout = (polys, layerIds = [1]) => ({
  id: 'k1', name: 'PROHIBIT', regionType: 'PROHIBIT', prohibits: ['COPPER'],
  layerIds, polys, approxErrMm: 0,
});

test('禁布区：覆铜压进禁铺区 → 报违规，并给出采样点比例与位置', () => {
  const ir = irWith(
    [pourAt('GND', square(0, 0, 10, 10))],
    [keepout([square(4, 4, 6, 6)])],
  );
  const r = checkKeepouts(ir, {});
  assert.equal(r.summary.keepouts, 1);
  assert.equal(r.summary.violations, 1);
  const v = r.violations[0];
  assert.equal(v.kind, 'pour');
  assert.equal(v.net, 'GND');
  assert.ok(v.pointsInside >= 4, `应有多点落在区域内，实际 ${v.pointsInside}`);
  assert.ok(v.at.x >= 4 && v.at.x <= 6 && v.at.y >= 4 && v.at.y <= 6, `位置应在区域内，实际 ${v.at.x},${v.at.y}`);
});

test('禁布区：覆铜完全在区域外 → 0 违规（不许把"没压进去"报成违规）', () => {
  const ir = irWith(
    [pourAt('GND', square(0, 0, 3, 3))],
    [keepout([square(4, 4, 6, 6)])],
  );
  const r = checkKeepouts(ir, {});
  assert.equal(r.summary.violations, 0);
});

test('禁布区：层不重叠 → 不报（区域只在 Bottom，覆铜在 Top）', () => {
  const ir = irWith(
    [pourAt('GND', square(0, 0, 10, 10), 1)],
    [keepout([square(4, 4, 6, 6)], [2])],
  );
  assert.equal(checkKeepouts(ir, {}).summary.violations, 0);
});

test('禁布区：MULTI 层区域对任意铜层都生效', () => {
  const ir = irWith(
    [pourAt('GND', square(0, 0, 10, 10), 2)],
    [keepout([square(4, 4, 6, 6)], [1, 2])],
  );
  assert.equal(checkKeepouts(ir, {}).summary.violations, 1);
});

test('禁布区：默认只判覆铜；走线要判必须显式 scope=all（语义未确认）', () => {
  const ir = irWith(
    [trackAt('SIG', 0, 5, 10, 5)],
    [keepout([square(4, 4, 6, 6)])],
  );
  assert.equal(checkKeepouts(ir, {}).summary.violations, 0, '默认 scope=pour 不判走线');
  const all = checkKeepouts(ir, { scope: 'all' });
  assert.equal(all.summary.violations, 1);
  assert.equal(all.summary.scope, 'all');
  assert.ok(all.assumptions.some((x) => x.includes('scope=all')));
});

test('禁布区：没有 keepouts 的 IR → 0 区域、0 违规、不崩', () => {
  const r = checkKeepouts({ project: 'x', layers: LAYERS, prims: [pourAt('A', square(0, 0, 1, 1))] }, {});
  assert.equal(r.summary.keepouts, 0);
  assert.equal(r.summary.violations, 0);
});

test('禁布区：采样步长是常量，且结论里写明"采样判定不能反证没有违规"', () => {
  assert.equal(KEEPOUT_SAMPLE_MM, 0.05);
  const r = checkKeepouts(irWith([pourAt('GND', square(0, 0, 1, 1))], [keepout([square(0, 0, 2, 2)])]), {});
  assert.ok(r.assumptions.some((x) => x.includes('不能反证')));
});