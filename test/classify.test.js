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

test('网络身份缺失时保留几何证据，短路或间距不足均需复核', () => {
  for (const [name,y] of [['',0.1],['   ',0.304]]) {
    const result = classifyViolations(ir([track('A',0,0,10,0),track(name,0,y,10,y)]),
      drc([violation({xMil:5*MIL,yMil:0.1*MIL,clearance:0.40157})]));
    assert.equal(result.items[0].unresolvedReason,'missing-net-identity');
    assert.equal(result.items[0].cls,'unexplained');
    assert.equal(result.realCount,0);
    assert.equal(result.waivableCount,0);
    assert.ok(Number.isFinite(result.items[0].measuredMm));
  }
});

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
  // 正向证据必须是"距离区间的下界都≥要求"，只说"实测 ≥ 要求"不够（审查 Q2）
  assert.match(r.items[0].evidence, /下界已达要求/);
  assert.match(r.items[0].evidence, /真实距离区间/);
  assert.ok(r.items[0].epsMm >= 0 && r.items[0].epsMm < 1e-6, '直线图元的误差界应当是计算噪声量级');
  assert.ok(r.items[0].decision.lowerMm >= r.items[0].requiredMm);
});

test('实测值落在误差界内、区间跨越阈值 → unresolved，不许判"满足"', () => {
  uid = 0;
  // 边缘间距 0.100mm，要求 0.102mm；两侧各带 0.002mm 圆弧近似误差 → ε = 0.004mm
  // 区间 [0.096, 0.104] 跨过 0.102：既不能判满足，也不能判违规
  const a = { ...track('A', 0, 0, 10, 0), approxErrMm: 0.002 };
  const b = { ...track('B', 0, 0.354, 10, 0.354), approxErrMm: 0.002 };
  const r = classifyViolations(ir([a, b]), drc([
    violation({ xMil: 5 * MIL, yMil: 0.177 * MIL, clearance: 0.40157, minDistance: 0.3937 }),
  ]));
  const it = r.items[0];
  assert.equal(it.cls, 'unexplained');
  assert.equal(it.unresolvedReason, 'interval-straddles-threshold');
  assert.equal(r.waivableCount, 0, '跨阈的未裁定绝不能被算进可豁免');
  assert.ok(it.decision.lowerMm < it.requiredMm && it.decision.upperMm >= it.requiredMm);
  assert.ok(Math.abs(it.epsMm - 0.004) < 1e-6, `ε 应约 0.004，实际 ${it.epsMm}`);
});

test('误差界建立不起来（最坏情况下）→ unresolved，而不是当 0', () => {
  uid = 0;
  // 未知图元类型：历史 IR 的兜底推断返回 null
  const weird = { uid: 99, kind: 'mystery', net: 'A', layerIds: [1], x: 0, y: 0 };
  const r = classifyViolations({
    project: 'p', layers: [{ id: 1, kind: 'copper' }],
    prims: [weird, track('B', 0, 0.304, 10, 0.304)],
  }, drc([
    violation({ xMil: 5 * MIL, yMil: 0.152 * MIL, clearance: 0.40157, minDistance: 0.4094, obj1Type: 'Track' }),
  ]));
  // 未知图元实化不出来 → 没有可解释的对象对，同样必须是未裁定
  assert.equal(r.items[0].cls, 'unexplained');
  assert.equal(r.waivableCount, 0);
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

// ── 板边类判词（F94）────────────────────────────────────────────
//
// 引擎对"铜/孔离板框太近"报 `Safe Spacing`，对象对的一侧是 `Board Outline`。
// 这一类的要求值是**板边安全间距**（本机实测 1.18 DRC 单位 = 0.2997 mm），
// 与异网间距不是同一条规则，所以必须单独成类，不能落进 unexplained。

const outlineIr = (prims, size = 20) => ({
  ...ir(prims),
  outline: { polys: [[{ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size }]] },
});
const boardEdgeViolation = (opts) => ({
  ruleName: 'safeClearance',
  errorType: 'Safe Spacing',
  layerIds: opts.layerIds ?? [1],
  position: { x: opts.xMil, y: opts.yMil },
  obj1Type: 'Board Outline',
  obj2Type: opts.otherType,
  clearance: opts.clearance,
  minDistance: opts.minDistance,
});

test('板边类判词：走线离板框太近 → board-edge（要求值是板边安全间距）', () => {
  uid = 0;
  // 板框 y=0 那条边，走线在 y=0.02 mm（半宽 0.127 已越界）→ 实测离框 0
  const prims = [track('A', 2, 0.02, 8, 0.02)];
  const r = classifyViolations(outlineIr(prims), drc([
    boardEdgeViolation({ xMil: 5 * MIL, yMil: 0.02 * MIL, otherType: 'Track', clearance: 1.18, minDistance: 0.1299 }),
  ]));
  const it = r.items[0];
  assert.equal(it.cls, 'board-edge');
  assert.ok(Math.abs(it.requiredMm - 0.2997) < 1e-3, `要求值应约 0.2997，实际 ${it.requiredMm}`);
  assert.equal(it.subkind, 'edge-too-close');
  assert.equal(it.primA.kind, 'track');
  assert.equal(r.counts['board-edge'], 1);
  assert.equal(r.realCount, 1, '板边违规必须计入真实违规与 CI 门禁');
});

test('板边类判词：图元已在板框外 → board-edge 且标注 outside-outline', () => {
  uid = 0;
  const prims = [track('A', 2, -1.5, 8, -1.5)];
  const r = classifyViolations(outlineIr(prims), drc([
    boardEdgeViolation({ xMil: 5 * MIL, yMil: -1.5 * MIL, otherType: 'Track', clearance: 1.18, minDistance: 0 }),
  ]));
  const it = r.items[0];
  assert.equal(it.cls, 'board-edge');
  assert.equal(it.subkind, 'outside-outline');
  // 中心线在 y=−1.5，线半宽 0.127 → 铜边离板框 1.373 mm
  assert.ok(it.measuredMm > 1.3 && it.measuredMm < 1.45, `实测离框应约 1.373，实际 ${it.measuredMm}`);
});

test('板边类判词：实测离板框已满足要求 → engine-noise（不是 board-edge）', () => {
  uid = 0;
  // 离框 2 mm，要求 0.2997 mm：引擎这条不成立
  const prims = [track('A', 2, 2, 8, 2)];
  const r = classifyViolations(outlineIr(prims), drc([
    boardEdgeViolation({ xMil: 5 * MIL, yMil: 2 * MIL, otherType: 'Track', clearance: 1.18, minDistance: 2 }),
  ]));
  assert.equal(r.items[0].cls, 'engine-noise');
});

test('板边类判词：IR 没有板框时保持 unresolved，并写明"没进 IR 不是没有"', () => {
  uid = 0;
  const r = classifyViolations(ir([track('A', 2, 0.02, 8, 0.02)]), drc([
    boardEdgeViolation({ xMil: 5 * MIL, yMil: 0.02 * MIL, otherType: 'Track', clearance: 1.18, minDistance: 0.1299 }),
  ]));
  const it = r.items[0];
  assert.equal(it.cls, 'unexplained');
  assert.equal(it.unresolvedReason, 'no-outline-in-ir');
  assert.match(it.evidence, /没进 IR，不是没有/);
});
