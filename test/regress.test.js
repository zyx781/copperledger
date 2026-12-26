import test from 'node:test';
import assert from 'node:assert/strict';

import { regress, keyOf } from '../src/verdict/regress.js';

/** 造一条已分类判词 */
const item = (cls, errorType, x, y, extra = {}) => ({
  cls, errorType, rule: 'copperThickness1oz',
  positionMm: { x, y },
  requiredMm: 0.102, engineActualMm: 0,
  measuredMm: 0,
  primA: { uid: 1, kind: 'track', net: 'GND' },
  primB: { uid: 2, kind: 'track', net: 'VCC' },
  evidence: 'e',
  ...extra,
});

/** 造一份 verdict 报告 */
const report = (items) => ({
  project: 'P',
  items,
  counts: {},
  realCount: items.filter((i) => i.cls === 'real-short' || i.cls === 'real-clearance').length,
});

test('判词同一性键：只依赖规则/类型/坐标，不依赖引擎对象 id', () => {
  const a = item('real-short', 'Safe Spacing', 1.234, -5.678);
  const b = { ...a, primA: { uid: 99, kind: 'track', net: 'X' }, evidence: 'changed' };
  assert.equal(keyOf(a), keyOf(b), '对象 id 与证据文本不参与同一性');

  // 坐标按 0.01mm 量化：1.2341 与 1.234 落在同一格
  const c = item('real-short', 'Safe Spacing', 1.2341, -5.678);
  assert.equal(keyOf(a), keyOf(c));

  // 跨格即视为不同判词
  const d = item('real-short', 'Safe Spacing', 1.24, -5.678);
  assert.notEqual(keyOf(a), keyOf(d));

  // 错误类型参与同一性
  const e = item('real-short', 'Different Rule', 1.234, -5.678);
  assert.notEqual(keyOf(a), keyOf(e));
});

test('修好：真实违规消失 → fixed 计数，结论 PASS', () => {
  const before = report([item('real-short', 'Safe Spacing', 1, 2), item('real-clearance', 'Safe Spacing', 3, 4)]);
  const after = report([]);
  const r = regress(before, after);
  assert.equal(r.diff.fixed, 2);
  assert.equal(r.diff.introduced, 0);
  assert.equal(r.verdict, 'pass');
});

test('改坏：新增真实违规 → introduced 计数，结论 FAIL', () => {
  const before = report([]);
  const after = report([item('real-clearance', 'Safe Spacing', 3, 4)]);
  const r = regress(before, after);
  assert.equal(r.diff.fixed, 0);
  assert.equal(r.diff.introduced, 1);
  assert.equal(r.verdict, 'fail');
});

test('可豁免项的增加不算改坏', () => {
  const before = report([]);
  const after = report([item('same-net-contact', 'Safe Spacing', 1, 1), item('engine-noise', 'Safe Spacing', 2, 2)]);
  const r = regress(before, after);
  assert.equal(r.diff.waivableAdded, 2);
  assert.equal(r.diff.introduced, 0);
  assert.equal(r.verdict, 'pass');
});

test('同一位置分类改变：可豁免 → 真实，视为漏判并判 FAIL', () => {
  const before = report([item('same-net-contact', 'Safe Spacing', 5, 5)]);
  const after = report([item('real-short', 'Safe Spacing', 5, 5)]);
  const r = regress(before, after);
  assert.equal(r.diff.reclassified, 1);
  assert.equal(r.details.becameReal.length, 1);
  assert.equal(r.verdict, 'fail');
});

test('同一位置分类改变：真实 → 可豁免，严格模式不判 PASS（R03）', () => {
  // 旧版把「真实 → 可豁免」当成"没引入新问题"，于是 verdict = pass。
  // 但真实违规消失有两种完全不同的原因：真修好了，或者工具改成睁一只眼。
  // 后者正是 R01 那个 bug 的形状（更近的同网走线把异网违规盖掉 → 自动豁免），
  // 所以严格模式下必须 fail，逼人确认"这条到底是怎么消失的"。
  const before = report([item('real-short', 'Safe Spacing', 5, 5)]);
  const after = report([item('same-net-contact', 'Safe Spacing', 5, 5)]);
  const r = regress(before, after);
  assert.equal(r.diff.reclassified, 1);
  assert.equal(r.details.becameWaivable.length, 1);
  assert.equal(r.verdict, 'fail');
  assert.match(r.failures.join('；'), /不算修好/);

  // 宽松模式（strict:false）仍把它当"不是新增"，但要标明范围
  const loose = regress(before, after, null, null, { strict: false });
  assert.equal(loose.verdict, 'pass');
  assert.equal(loose.scope.strict, false);
});

test('未变判词计入 unchanged', () => {
  const same = item('connectivity', 'No Connection', 7, 8);
  const r = regress(report([same]), report([{ ...same }]));
  assert.equal(r.diff.unchanged, 1);
  assert.equal(r.diff.fixed, 0);
  assert.equal(r.diff.introduced, 0);
});

test('连通性摘要变化进入 connDiff', () => {
  const cb = { summary: { shorts: 2, openNets: 10, floating: 1, components: 100 } };
  const ca = { summary: { shorts: 0, openNets: 4, floating: 0, components: 120 } };
  const r = regress(report([]), report([]), cb, ca);
  assert.deepEqual(r.connDiff.shorts, { before: 2, after: 0 });
  assert.deepEqual(r.connDiff.openNets, { before: 10, after: 4 });
});

test('没有连通报告时 connDiff 为 null，且结论必须声明只覆盖判词通道（R04）', () => {
  const r = regress(report([]), report([]));
  assert.equal(r.connDiff, null);
  assert.equal(r.scope.connectivity, false);
  assert.deepEqual(r.scope.missing, ['connectivity']);
  assert.match(r.scope.note, /不覆盖连通性/);

  // 要求连通通道而不给 → incomplete，不能报 pass
  const strictConn = regress(report([]), report([]), null, null, { requireConn: true });
  assert.equal(strictConn.verdict, 'incomplete');
  assert.deepEqual(strictConn.scope.missing, ['connectivity']);
});

test('连通对照拒绝单边报告、缺失字段和非法计数，即使没开 requireConn', () => {
  const v = report([]);
  const c = { summary: { shorts: 0, openNets: 0, floating: 0, components: 1 } };
  assert.throws(() => regress(v, v, c), /--conn-after/);
  assert.throws(() => regress(v, v, null, c), /--conn-before/);
  for (const field of Object.keys(c.summary)) {
    for (const bad of [undefined, null, -1, '0', 0.5, Infinity, NaN]) {
      const partial = { summary: { ...c.summary, [field]: bad } };
      assert.throws(() => regress(v, v, c, partial), new RegExp('summary.' + field));
    }
  }
});

test('未知分类和被截断的判词不能计为修复', () => {
  const v = report([item('real-short', 'Safe Spacing', 1, 2)]);
  assert.throws(() => regress(v, { items: [{}] }), /cls/);
  assert.throws(() => regress(v, { items: [{ cls: 'unknown' }] }), /cls/);
  assert.throws(() => regress(v, { ...v, items: [] }), /realCount/);
  assert.throws(() => regress(v, { engine: { violations: 1 }, items: [] }), /engine.violations/);
});

test('输入不是 verdict 报告时必须报错，不能安静地判 PASS（F25）', () => {
  // 旧版把 drc.json / ir.json 传进来时，items 不存在 → 得出「修好 0 / 新增 0 / PASS」。
  // 一个以诚实为前提的工具，绝不能在最关键的门禁上对错误输入说 PASS。
  assert.throws(() => regress({ violations: [] }, report([])), /缺少 items 数组/);
  assert.throws(() => regress(report([]), { prims: [] }), /缺少 items 数组/);
  assert.throws(() => regress(null, report([])), /缺少 items 数组/);
});
