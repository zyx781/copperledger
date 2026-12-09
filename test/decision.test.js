/**
 * 三段判定的测试。
 *
 * 核心断言只有一条，但它是整个项目最容易写反的地方：
 *   **只有 d̂ − ε ≥ C 才能说"满足"**（要求值 + ε 的方向），
 *   绝不能是 d̂ ≥ C − ε（要求值 − ε 的方向）。
 *
 * 第一组用例直接复刻审查意见里给的那个反例：
 *   C = 0.20、ε = 0.01、d̂ = 0.205 → 真实距离下界 0.195 < 0.20，必须 unresolved。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decideClearance, pairEpsMm, decisionToClass, legacyApproxErrMm } from '../src/verdict/decision.js';
import { primApproxErrMm } from '../src/verdict/shapes.js';

test('审查反例：C=0.20、ε=0.01、d̂=0.205 必须是 unresolved，不是 safe', () => {
  const d = decideClearance({ dHatMm: 0.205, epsMm: 0.01, requiredMm: 0.2 });
  assert.equal(d.state, 'unresolved');
  assert.equal(d.reason, 'interval-straddles-threshold');
  assert.ok(d.lowerMm < 0.2 && d.upperMm >= 0.2);
  assert.notEqual(decisionToClass(d), 'engine-noise');
});

test('方向正确：d̂ − ε ≥ C 才 safe；d̂ + ε < C 才 violation', () => {
  const safe = decideClearance({ dHatMm: 0.211, epsMm: 0.01, requiredMm: 0.2 });
  assert.equal(safe.state, 'safe');
  assert.ok(safe.lowerMm >= 0.2);

  const bad = decideClearance({ dHatMm: 0.189, epsMm: 0.01, requiredMm: 0.2 });
  assert.equal(bad.state, 'violation');
  assert.ok(bad.upperMm < 0.2);

  // 边界：恰好等于 C 的实测值，在 ε>0 时既不能算 safe 也不能算 violation
  const edge = decideClearance({ dHatMm: 0.2, epsMm: 0.01, requiredMm: 0.2 });
  assert.equal(edge.state, 'unresolved');

  // ε = 0（解析形状）时，d̂ 恰等于 C 算满足（真实距离等于要求值，不违反规则）
  const exact = decideClearance({ dHatMm: 0.2, epsMm: 0, requiredMm: 0.2 });
  assert.equal(exact.state, 'safe');
});

test('误差界缺失（null）时一律 unresolved，绝不当 0 用', () => {
  const d = decideClearance({ dHatMm: 5, epsMm: null, requiredMm: 0.2 });
  assert.equal(d.state, 'unresolved');
  assert.equal(d.reason, 'no-error-bound');
  assert.equal(d.lowerMm, null);

  const nan = decideClearance({ dHatMm: NaN, epsMm: 0.01, requiredMm: 0.2 });
  assert.equal(nan.state, 'unresolved');
});

test('实测已接触优先判 contact；区间可能覆盖 0 时单独标出来', () => {
  const c = decideClearance({ dHatMm: 0, epsMm: 0.004, requiredMm: 0.102 });
  assert.equal(c.state, 'contact');
  assert.ok(c.contactPossible);

  // 实测 0.05、ε 0.004：不可能是接触，但可以证明违规（上界 0.054 < 0.102）
  const v = decideClearance({ dHatMm: 0.05, epsMm: 0.004, requiredMm: 0.102 });
  assert.equal(v.state, 'violation');
  assert.equal(v.contactPossible, false);
});

test('没有要求值 → unresolved（不许假设一个默认间距）', () => {
  const d = decideClearance({ dHatMm: 0.05, epsMm: 0.001, requiredMm: null });
  assert.equal(d.state, 'unresolved');
  assert.equal(d.reason, 'no-required');
});

test('性质测试：safe 蕴含 下界≥C，violation 蕴含 上界<C，其余必是 unresolved', () => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let i = 0; i < 5000; i++) {
    const C = 0.05 + rnd() * 0.5;
    const eps = rnd() * 0.02;
    const dHat = C - 0.05 + rnd() * 0.1;
    const d = decideClearance({ dHatMm: dHat, epsMm: eps, requiredMm: C });
    if (d.state === 'safe') {
      assert.ok(d.lowerMm >= C, `safe 但下界 ${d.lowerMm} < C ${C}`);
    } else if (d.state === 'violation') {
      assert.ok(d.upperMm < C, `violation 但上界 ${d.upperMm} ≥ C ${C}`);
    } else if (d.state === 'contact') {
      assert.ok(dHat <= 1e-6);
    } else {
      // unresolved：区间必须真的跨阈（否则是判据写错了）
      const straddles = d.lowerMm < C && d.upperMm >= C;
      assert.ok(straddles, `unresolved 但区间 [${d.lowerMm}, ${d.upperMm}] 没跨 ${C}`);
    }
  }
});

test('历史 IR 的误差兜底：弧走线 0.4 mm、覆铜 0.01 mm、直线/焊盘/过孔 0、未知返回 null', () => {
  assert.equal(legacyApproxErrMm({ kind: 'track', raw: { from: 'ARC' } }), 0.4);
  assert.equal(legacyApproxErrMm({ kind: 'track', raw: { from: 'LINE' } }), 0);
  assert.equal(legacyApproxErrMm({ kind: 'pour', raw: { from: 'POURED' } }), 0.01);
  assert.equal(legacyApproxErrMm({ kind: 'pad' }), 0);
  assert.equal(legacyApproxErrMm({ kind: 'via' }), 0);
  assert.equal(legacyApproxErrMm({ kind: 'mystery' }), null);
});

test('椭圆 / 圆角焊盘的多边形近似误差被算进来', () => {
  // 椭圆 2×1：rx=1, ry=0.5 → ρmax = 1/0.5 = 2 → 偏差 ≈ 2·(1−cos(π/24)) ≈ 0.0171
  const ell = { kind: 'pad', shapeMm: ['ELLIPSE', 2, 1, 0] };
  const e = primApproxErrMm(ell, null);
  assert.ok(e > 0.016 && e < 0.018, `椭圆近似误差应约 0.017，实际 ${e}`);
  // 正圆焊盘是解析形状 → 0
  assert.equal(primApproxErrMm({ kind: 'pad', shapeMm: ['ELLIPSE', 1, 1, 0] }, null), 0);
  // 圆角矩形：radius 0.5、8 段/90° → 0.5·(1−cos(π/32)) ≈ 0.0024
  const rr = primApproxErrMm({ kind: 'pad', shapeMm: ['RECT', 2, 1, 0.5] }, null);
  assert.ok(rr > 0.002 && rr < 0.003, `圆角矩形近似误差应约 0.0024，实际 ${rr}`);
});

test('pairEpsMm：两侧误差相加 + 计算噪声；未知图元返回 null', () => {
  const a = { kind: 'track', raw: { from: 'ARC' }, approxErrMm: 0.002 };
  const b = { kind: 'track', raw: { from: 'LINE' } };
  const eps = pairEpsMm(a, b, { errOf: (p) => (p.approxErrMm ?? legacyApproxErrMm(p)) });
  assert.ok(eps >= 0.002 && eps < 0.0021, `ε 应约 0.002，实际 ${eps}`);
  const unknown = pairEpsMm({ kind: 'mystery' }, b, { errOf: (p) => (p.approxErrMm ?? legacyApproxErrMm(p)) });
  assert.equal(unknown, null);
});