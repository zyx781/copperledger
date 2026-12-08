import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyViolations } from '../src/verdict/classify.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];

let uid = 0;
const track = (net, x0, y0, x1, y1, w = 0.254, layer = 1) => ({
  uid: ++uid, id: 't' + uid, kind: 'track', net, layerIds: [layer], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});
const pad = (net, x, y, w = 1, h = 1, layer = 1) => ({
  uid: ++uid, id: 'p' + uid, kind: 'pad', net, layerIds: [layer], locked: false,
  x, y, rotation: 0, padNumber: '', shape: ['RECT', w, h, 0], shapeMm: ['RECT', w, h, 0],
  polyAbsoluteMm: null,
});

const ir = (prims) => ({ project: 'test', layers: LAYERS, nets: [], prims, rules: [] });

/** 构造一条 Safe Spacing 判词。位置用 mil（与引擎一致），clearance/minDistance 用 DRC 单位 */
const violation = (opts) => ({
  ruleName: 'copperThickness1oz',
  errorType: opts.errorType ?? 'Safe Spacing',
  layerIds: opts.layerIds ?? [1],
  position: { x: opts.xMil, y: opts.yMil },
  obj1Type: opts.obj1Type ?? 'Track',
  obj2Type: opts.obj2Type ?? 'Track',
  obj1: 'a', obj2: 'b',
  clearance: opts.clearance,
  minDistance: opts.minDistance,
  explanation: 'x',
  globalIndex: 'e1',
});

const drc = (violations) => ({ totalCount: violations.length, drcState: 'failed', violations });
const MIL = 1 / 0.0254;

test('单位换算：DRC 的 clearance / minDistance 以 0.254mm 为单位', () => {
  uid = 0;
  // 两条异网走线，边缘间距 0.05mm，要求 0.102mm
  const prims = [track('A', 0, 0, 10, 0), track('B', 0, 0.304, 10, 0.304)];
  const r = classifyViolations(ir(prims), drc([
    violation({ xMil: 5 * MIL, yMil: 0.152 * MIL, clearance: 0.40157, minDistance: 0.19685 }),
  ]));
  const it = r.items[0];
  assert.ok(Math.abs(it.requiredMm - 0.102) < 1e-5, `要求值应约 0.102，实际 ${it.requiredMm}`);
  assert.ok(Math.abs(it.engineActualMm - 0.05) < 1e-5, `引擎实测应约 0.05，实际 ${it.engineActualMm}`);
  assert.equal(it.cls, 'real-clearance');
  assert.ok(Math.abs(it.measuredMm - 0.05) < 1e-6, `独立测量应也是 0.05，实际 ${it.measuredMm}`);
});

test('异网接触 → real-short', () => {
  uid = 0;
  const r = classifyViolations(ir([track('A', 0, 0, 10, 0), track('B', 0, 0.1, 10, 0.1)]), drc([
    violation({ xMil: 5 * MIL, yMil: 0.05 * MIL, clearance: 0.40157, minDistance: 0 }),
  ]));
  assert.equal(r.items[0].cls, 'real-short');
  assert.equal(r.realCount, 1);
});

test('同网接触 → same-net-contact（可豁免）', () => {
  uid = 0;
  const r = classifyViolations(ir([track('GND', 0, 0, 10, 0), track('GND', 0, 0.1, 10, 0.1)]), drc([
    violation({ xMil: 5 * MIL, yMil: 0.05 * MIL, clearance: 0.40157, minDistance: 0 }),
  ]));
  assert.equal(r.items[0].cls, 'same-net-contact');
  assert.equal(r.waivableCount, 1);
  assert.equal(r.realCount, 0);
});

test('几何实测已满足要求 → engine-noise，且必须有正向证据', () => {
  uid = 0;
  // 边缘间距 0.15mm > 要求 0.102mm
  const prims = [track('A', 0, 0, 10, 0), track('B', 0, 0.404, 10, 0.404)];
  const r = classifyViolations(ir(prims), drc([
    violation({ xMil: 5 * MIL, yMil: 0.202 * MIL, clearance: 0.40157, minDistance: 0.59055 }),
  ]));
  assert.equal(r.items[0].cls, 'engine-noise');
  assert.match(r.items[0].evidence, /≥ 要求/);
});

test('找不到图元对 → unexplained，而不是硬判成噪声', () => {
  uid = 0;
  const r = classifyViolations(ir([track('A', 0, 0, 10, 0)]), drc([
    violation({ xMil: 900 * MIL, yMil: 900 * MIL, clearance: 0.40157, minDistance: 0 }),
  ]));
  assert.equal(r.items[0].cls, 'unexplained');
  assert.equal(r.waivableCount, 0, 'unexplained 不应被算进可豁免');
});

test('未连接类判词单独归类，不参与真实违规计数', () => {
  uid = 0;
  const r = classifyViolations(ir([pad('N', 0, 0)]), drc([
    { ruleName: 'Common', errorType: 'No Connection', layerIds: [1], position: { x: 0, y: 0 }, obj1Type: 'SMD Pad', obj1: 'x' },
  ]));
  assert.equal(r.items[0].cls, 'connectivity');
  assert.equal(r.realCount, 0);
});

test('网表不一致类判词单独归类', () => {
  uid = 0;
  const r = classifyViolations(ir([pad('N', 0, 0)]), drc([
    { ruleName: 'Import Changes', errorType: 'Netlist Error', layerIds: [], position: { x: 0, y: 0 }, obj1Type: 'Schematic Netlist', obj2Type: 'PCB Netlist' },
  ]));
  assert.equal(r.items[0].cls, 'netlist-mismatch');
});

test('走线碰到异网焊盘 → real-short，且能指出是哪两个图元', () => {
  uid = 0;
  const prims = [track('L_A', 0, 0, 10, 0), pad('VM', 5, 0.1, 1, 1)];
  const r = classifyViolations(ir(prims), drc([
    violation({ xMil: 5 * MIL, yMil: 0, clearance: 0.59843, minDistance: 0, obj2Type: 'SMD Pad' }),
  ]));
  const it = r.items[0];
  assert.equal(it.cls, 'real-short');
  assert.equal(it.primA.net, 'L_A');
  assert.equal(it.primB.net, 'VM');
});