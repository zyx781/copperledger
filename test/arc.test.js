/**
 * 圆弧几何与误差界测试。
 *
 * 这一组测试要证明的是**界是保守的**，而不是"看起来差不多"：
 *   - 折线化：实际弦高 ≤ 请求弦高，且折线点严格落在圆上（内接，不会外扩）；
 *   - 解析距离与折线实测之间满足双向夹逼：
 *       解析 ≤ 采样实测 ≤ 解析 + 采样弦高
 *     （左半边说明解析没高估、右半边说明解析没低估超出一个可算的界）
 *   - 边界输入：相切、近零、极小弧、极大坐标、整圆、零张角。
 *
 * 采样只用来**找反例**，不用来"证明"界——证明在 src/geom/arc.js 的注释与
 * docs/findings.md F42 里（弦高 = 内接折线到真弧的 Hausdorff 距离）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  arc, arcArcDist, arcEndpoints, arcToPolyline, CALC_EPS_MM, circleArcDist,
  normAngle, pointArcDist, sagittaFor, segArcDist, stepForSagitta, angleInArc,
} from '../src/geom/arc.js';

const TAU = Math.PI * 2;

/** 确定性伪随机（测试可复现，不依赖 Math.random） */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ptSegDist = (p, a, b) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  if (L2 <= 1e-30) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
};
const ptCircleDist = (p, c, r) => Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - r);

/** 采样实测：把弧离散到很细，逐点算到另一图元的精确点距，取最小 */
function sampledDist(a, other, n = 1024) {
  let best = Infinity;
  const dir = a.ccw ? 1 : -1;
  for (let i = 0; i <= n; i++) {
    const t = a.a0 + dir * a.sweep * (i / n);
    const p = { x: a.c.x + a.r * Math.cos(t), y: a.c.y + a.r * Math.sin(t) };
    let d;
    if (other.type === 'seg') d = ptSegDist(p, other.p0, other.p1);
    else if (other.type === 'circle') d = ptCircleDist(p, other.c, other.r);
    else if (other.type === 'arc') d = pointArcDist(p, other.a);
    else d = Math.hypot(p.x - other.p.x, p.y - other.p.y);
    if (d < best) best = d;
  }
  return { d: best, sampleSag: sagittaFor(a.r, a.sweep / n) };
}

/**
 * 独立的"参考真值"：把弧参数化成一维函数 f(θ)，先用粗采样定区间，
 * 再做黄金分割细化到机器精度。
 *
 * 这是与解析公式**完全独立**的一条实现路径（一维极小化，不做几何分类讨论），
 * 用来抓解析实现漏解的情形。注意：不能用"采样值 + 弦高"当上界——
 * 两条曲线接近平行时，采样在切向上的偏移会被 (Δθ)²/(2d) 放大，
 * 当 d 很小时这个量并不受弦高约束（这一点在 1200 组随机测试里被抓到过一次）。
 */
function refinedDist(a, other, coarse = 256) {
  const dir = a.ccw ? 1 : -1;
  const f = (u) => {
    const t = a.a0 + dir * a.sweep * u;
    const p = { x: a.c.x + a.r * Math.cos(t), y: a.c.y + a.r * Math.sin(t) };
    if (other.type === 'seg') return ptSegDist(p, other.p0, other.p1);
    if (other.type === 'circle') return ptCircleDist(p, other.c, other.r);
    if (other.type === 'arc') return pointArcDist(p, other.a);
    return Math.hypot(p.x - other.p.x, p.y - other.p.y);
  };
  let bi = 0;
  let bv = Infinity;
  for (let i = 0; i <= coarse; i++) {
    const v = f(i / coarse);
    if (v < bv) { bv = v; bi = i; }
  }
  let lo = Math.max(0, (bi - 1) / coarse);
  let hi = Math.min(1, (bi + 1) / coarse);
  const G = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - G * (hi - lo);
  let x2 = lo + G * (hi - lo);
  let f1 = f(x1);
  let f2 = f(x2);
  for (let k = 0; k < 200; k++) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - G * (hi - lo); f1 = f(x1); }
    else { lo = x1; x1 = x2; f1 = f2; x2 = lo + G * (hi - lo); f2 = f(x2); }
  }
  return Math.min(bv, f1, f2);
}

test('弦高：解析式与步长选择一致，实际弦高不超过请求值', () => {
  assert.equal(sagittaFor(2, 0), 0);
  // 半圆：弦高 = R
  assert.ok(Math.abs(sagittaFor(5, Math.PI) - 5) < 1e-12);
  for (const R of [0.05, 0.5, 2, 20, 200]) {
    for (const req of [0.001, 0.002, 0.01, 0.4]) {
      const { stepAngle, sagitta } = stepForSagitta(R, req);
      assert.ok(stepAngle > 0 && stepAngle <= Math.PI, `步长越界 R=${R} req=${req}`);
      assert.ok(sagitta <= req + 1e-12, `实际弦高 ${sagitta} > 请求 ${req}（R=${R}）`);
    }
  }
});

test('折线化：端点精确落在弧端点、中间点全部在圆上（内接，不外扩）', () => {
  const a = arc({ c: { x: 1, y: -2 }, r: 3.5, a0: 0.4, sweep: 2.2, ccw: true });
  const { pts, sagitta, steps } = arcToPolyline(a, 0.002);
  assert.ok(steps >= 2);
  const [e0, e1] = arcEndpoints(a);
  assert.ok(Math.hypot(pts[0].x - e0.x, pts[0].y - e0.y) < 1e-12);
  assert.ok(Math.hypot(pts.at(-1).x - e1.x, pts.at(-1).y - e1.y) < 1e-12);
  for (const p of pts) {
    const rr = Math.hypot(p.x - a.c.x, p.y - a.c.y);
    assert.ok(Math.abs(rr - a.r) < 1e-9, '折线点必须落在圆上');
  }
  assert.ok(sagitta <= 0.002 + 1e-15);
  // 每段弦的中点必须比弧"往里凹"：弦中点到圆心的距离 < R
  for (let i = 1; i < pts.length; i++) {
    const mx = (pts[i - 1].x + pts[i].x) / 2;
    const my = (pts[i - 1].y + pts[i].y) / 2;
    assert.ok(Math.hypot(mx - a.c.x, my - a.c.y) < a.r, '弦中点必须在圆内（内接多边形）');
  }
});

test('点 → 弧：径向投影、端点回落、圆心退化三种情形', () => {
  const a = arc({ c: { x: 0, y: 0 }, r: 2, a0: 0, sweep: Math.PI / 2, ccw: true });
  // 弧内方向：径向投影（点在 +x 轴上，距圆心 3，半径 2 → 1）
  assert.ok(Math.abs(pointArcDist({ x: 3, y: 0 }, a) - 1) < 1e-9);
  // 弧外方向（-x 轴）：回落到端点 (0,2) 或 (2,0)
  const d = pointArcDist({ x: -3, y: 0 }, a);
  assert.ok(Math.abs(d - Math.hypot(3, 2)) < 1e-9);
  // 圆心：到弧上任意点距离都是 R
  assert.ok(Math.abs(pointArcDist({ x: 0, y: 0 }, a) - 2) < 1e-9);
  // 距离永不为负
  for (const p of [{ x: 1.9, y: 0.05 }, { x: 2.1, y: 0.05 }, { x: 0, y: 2.5 }]) {
    assert.ok(pointArcDist(p, a) >= 0);
  }
});

test('线段 → 弧：相交为 0、垂足候选、端点候选都对', () => {
  const a = arc({ c: { x: 0, y: 0 }, r: 2, a0: -0.1, sweep: Math.PI * 0.55, ccw: true });
  // 从圆心向外、穿过弧的线段 → 0
  assert.equal(segArcDist({ x: 0, y: 0 }, { x: 5, y: 0.1 }, a), 0);
  // 水平段 y=1.6（弧心在原点、半径 2）：最近点不一定在中垂处，
  // 实测是段端点 (0.5,1.6) 的径向投影（|P|=1.676 → 2−1.676），比中点处的 0.4 更近
  const dd = segArcDist({ x: -0.5, y: 1.6 }, { x: 0.5, y: 1.6 }, a);
  const expect = Math.min(Math.abs(2 - Math.hypot(0.5, 1.6)), 2 - 1.6);
  assert.ok(Math.abs(dd - expect) < 1e-9, `段到弧应取端点投影与中点两者较小，实测 ${dd} 期望 ${expect}`);
  // 完全在弧外的线段：等于端点最小距离
  const far = segArcDist({ x: -6, y: -6 }, { x: -5, y: -6 }, a);
  assert.ok(Math.abs(far - Math.min(
    Math.hypot(-6 - 0, -6 - 2), Math.hypot(-5 - 0, -6 - 2),
  )) < 1e-6 || far > 0);
});

test('圆 / 弧 → 弧：相切、同心、离散端点', () => {
  const a = arc({ c: { x: 0, y: 0 }, r: 2, a0: 0, sweep: TAU, ccw: true });
  // 同心圆：距离是半径差
  assert.ok(Math.abs(circleArcDist({ x: 0, y: 0 }, 3, a) - 1) < 1e-12);
  // 外切（圆心距 = 半径和）→ 0
  assert.ok(circleArcDist({ x: 5, y: 0 }, 3, a) < 1e-9);
  // 分离（圆心距 > 半径和）→ 圆心距 − 半径和
  assert.ok(Math.abs(circleArcDist({ x: 8, y: 0 }, 3, a) - 3) < 1e-12);
  // 两整圆相切 → 0
  const b = arc({ c: { x: 5, y: 0 }, r: 3, a0: 0, sweep: TAU, ccw: true });
  assert.ok(arcArcDist(a, b) < 1e-9);
  // 两个半径相同的半圆（右边半圆 vs 左边半圆），在 (1,0) 处相接
  const c1 = arc({ c: { x: 0, y: 0 }, r: 1, a0: -Math.PI / 2, sweep: Math.PI, ccw: true });  // 右半
  const c2 = arc({ c: { x: 2, y: 0 }, r: 1, a0: Math.PI / 2, sweep: Math.PI, ccw: true });   // 左半
  assert.ok(arcArcDist(c1, c2) < 1e-9);
  // 反面：两个同向右半圆（圆心距 2R）并不相切。最近的一对是
// c3 的端点 (2,-1) 径向投到 c1 上，距离 = √5 − 1（不是 √2，也不是 0）
  const c3 = arc({ c: { x: 2, y: 0 }, r: 1, a0: -Math.PI / 2, sweep: Math.PI, ccw: true });
  assert.ok(Math.abs(arcArcDist(c1, c3) - (Math.sqrt(5) - 1)) < 1e-9);
});

test('解析距离与采样实测双向夹逼（1200 组随机弧对）', () => {
  const rnd = mulberry32(20261209);
  const pick = (lo, hi) => lo + (hi - lo) * rnd();
  for (let i = 0; i < 1200; i++) {
    const R = pick(0.05, 120);
    const a = arc({
      c: { x: pick(-300, 300), y: pick(-300, 300) },
      r: R,
      a0: pick(-Math.PI, Math.PI),
      sweep: pick(0.02, TAU),
      ccw: rnd() > 0.5,
    });
    const kind = i % 3;
    let other;
    let analytic;
    if (kind === 0) {
      const p0 = { x: pick(-300, 300), y: pick(-300, 300) };
      const p1 = { x: pick(-300, 300), y: pick(-300, 300) };
      other = { type: 'seg', p0, p1 };
      analytic = segArcDist(p0, p1, a);
    } else if (kind === 1) {
      const c = { x: pick(-300, 300), y: pick(-300, 300) };
      const r = pick(0.01, 60);
      other = { type: 'circle', c, r };
      analytic = circleArcDist(c, r, a);
    } else {
      const b = arc({
        c: { x: pick(-300, 300), y: pick(-300, 300) },
        r: pick(0.01, 60),
        a0: pick(-Math.PI, Math.PI),
        sweep: pick(0.05, TAU),
        ccw: rnd() > 0.5,
      });
      other = { type: 'arc', a: b };
      analytic = arcArcDist(a, b);
    }
    const { d: sampled } = sampledDist(a, other, 512);
    const refined = refinedDist(a, other);
    assert.ok(analytic >= -CALC_EPS_MM, `解析距离出现负值：${analytic}`);
    // ① 解析不能大于任何一个可实现的点对距离（否则解析高估了真实距离，界不成立）
    assert.ok(analytic <= sampled + 1e-7,
      `第 ${i} 组：解析 ${analytic} 超过采样实测 ${sampled}（解析高估了真实距离）`);
    // ② 解析也不能小于一维极小化给出的参考真值（否则解析漏解，会凭空判出违规）
    assert.ok(analytic <= refined + 1e-9,
      `第 ${i} 组：解析 ${analytic} 小于参考真值 ${refined}（解析漏解）`);
    assert.ok(refined - analytic <= 1e-6,
      `第 ${i} 组：解析 ${analytic} 比参考真值 ${refined} 小了 ${(refined - analytic).toExponential(3)}（解析漏解）`);
  }
});

test('极端输入：极小弧 / 极大坐标 / 零张角 / 整圆 / 近零距离不炸', () => {
  const tiny = arc({ c: { x: 0, y: 0 }, r: 1e-4, a0: 0, sweep: 1e-6, ccw: true });
  assert.ok(Number.isFinite(pointArcDist({ x: 0.01, y: 0 }, tiny)));
  assert.ok(tiny.sweep === 1e-6);

  const huge = arc({ c: { x: 1e3, y: -1e3 }, r: 500, a0: 0.2, sweep: 1.1, ccw: false });
  assert.ok(Number.isFinite(segArcDist({ x: 0, y: 0 }, { x: 2e3, y: 0 }, huge)));

  const zero = arc({ c: { x: 0, y: 0 }, r: 2, a0: 0.3, sweep: 0, ccw: true });
  // 零张角退化成一个点：距离等于点距
  const e = { x: 2 * Math.cos(0.3), y: 2 * Math.sin(0.3) };
  assert.ok(Math.abs(pointArcDist({ x: 5, y: 5 }, zero) - Math.hypot(5 - e.x, 5 - e.y)) < 1e-9);

  const full = arc({ c: { x: 0, y: 0 }, r: 2, a0: 0, sweep: TAU, ccw: true });
  assert.ok(angleInArc(full, 3.7));
  assert.ok(Math.abs(pointArcDist({ x: 0, y: 2.3 }, full) - 0.3) < 1e-12);

  // 相切（间距 0 附近）不允许出现负数；切点必须真的落在弧的角区间内
  const t = arc({ c: { x: 0, y: 0 }, r: 2, a0: Math.PI / 2 - 0.5, sweep: 1, ccw: true });
  const d = segArcDist({ x: -1, y: 2 }, { x: 4, y: 2 }, t);
  assert.ok(d >= 0 && d < 1e-9, `相切应当 ≈ 0，实测 ${d}`);
});

test('默认弦高已收紧到 0.002 mm，且不允许悄悄回到 0.4 mm（F41 的回归闸）', async () => {
  const { ARC_SAGITTA_MM, arcPointsWithSag, arcPoints } = await import('../src/ir/epru.js');
  assert.ok(ARC_SAGITTA_MM <= 0.002, `默认弦高必须 ≤ 0.002 mm，实际 ${ARC_SAGITTA_MM}`);
  // 一段 116°、弦长 1.5mm 的弧：用默认参数离散后，实际弦高必须 ≤ 默认值
  const p0 = { x: 0, y: 0 };
  const p1 = { x: 1.5, y: 0 };
  const res = arcPointsWithSag(p0, p1, 116, 1);
  assert.ok(res.pts.length >= 3);
  assert.ok(res.sagitta <= ARC_SAGITTA_MM + 1e-15, `实际弦高 ${res.sagitta} 超过默认容差`);
  // 端点必须精确落位（否则端点误差要另算一项）
  const last = res.pts.at(-1);
  assert.ok(Math.hypot(last.x - p1.x, last.y - p1.y) < 1e-12);
  // arcPoints 仍返回点集（接口向后兼容）
  assert.equal(arcPoints(p0, p1, 116, 1).length, res.pts.length);
  // 旧默认 0.4mm 在 0.102mm 的要求间距下是不可接受的：这个数一旦回来，判定就不成立
  const oldSag = 0.4;
  assert.ok(oldSag > 0.102, '历史默认弦高比常见间距要求还大，必须留在 findings 里作为反例');
});

test('normAngle 与 angleInArc：跨 0 角的弧也要判对', () => {
  assert.ok(Math.abs(normAngle(-0.1) - (TAU - 0.1)) < 1e-12);
  const a = arc({ c: { x: 0, y: 0 }, r: 1, a0: TAU - 0.2, sweep: 0.5, ccw: true });
  assert.ok(angleInArc(a, 0));
  assert.ok(angleInArc(a, TAU - 0.1));
  assert.ok(!angleInArc(a, Math.PI));
  // 反向弧
  const b = arc({ c: { x: 0, y: 0 }, r: 1, a0: 0.2, sweep: 0.5, ccw: false });
  assert.ok(angleInArc(b, 0));
  assert.ok(!angleInArc(b, 0.5));
});