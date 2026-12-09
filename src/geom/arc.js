/**
 * 圆弧几何：解析距离 + **可证明的折线化误差上界**。
 *
 * 为什么需要这个模块（审查意见 Q2 的直接落地）：
 *
 *   1. 判定器拿到的是**折线化之后的图元**。折线是圆弧的内接多边形，因此折线永远
 *      比真弧"瘦"——用折线量出来的净间距只会**偏大**，于是圆弧处的间距违规会被
 *      悄悄判成满足。要保守，必须知道"折线与真弧最多差多少"，并把它当误差界用。
 *
 *   2. 弦高（sagitta）是可以解析算出来的，不是拍出来的：
 *        R 半径、单段弦对应圆心角 Δ  →  sag = R·(1 − cos(Δ/2))
 *      折线到真弧的 Hausdorff 距离恰好等于 sag，所以 sag 就是**这一段的误差上界**，
 *      整个图元的界取所有段的最大值。
 *
 *   3. 三段判定的用法（见 src/verdict/decision.js）：
 *        d̂ − ε ≥ C  → safe         （真实距离下界都达标）
 *        d̂ + ε <  C  → violation     （真实距离上界都不达标）
 *        其余        → unresolved    （区间跨阈，证据不足）
 *      注意方向：**不是**"要求值减 ε 就算安全"，那是反的。
 *
 *   4. 本模块同时提供**解析弧距**（点/线段/圆/弧 对 弧）。它和折线化路径是两条独立
 *      实现，用来互相校验：测试里用"解析值 ≤ 折线实测 ≤ 解析值 + 弦高"做双向夹逼，
 *      这条夹逼是量纲正确的，不依赖采样密度（采样只用来找反例，不用来当证明）。
 *
 * 角度约定：一律弧度，x 轴正向为 0，逆时针为正；`a0` 是起点角，`ccw` 决定方向。
 */

/** 双精度浮点在距离计算上的噪声上界（mm）。给 1e-9 已经比任何工艺量级小 7 个数量级。 */
export const CALC_EPS_MM = 1e-9;

/** 判断"角度是否落在弧的角区间内"时用的最小反正切退化阈值 */
const ANG_TOL = 1e-12;

import { ptSegDist } from './dist.js';

/**
 * @typedef {{c:{x:number,y:number}, r:number, a0:number, ccw:boolean, sweep:number}} Arc
 *   c：圆心；r：半径（mm）；a0：起点角（rad）；ccw：true = 逆时针；sweep：张角（rad，> 0）
 */

/** 把角度归一到 [0, 2π) */
export function normAngle(a) {
  const T = Math.PI * 2;
  let x = a % T;
  if (x < 0) x += T;
  return x;
}

/**
 * @param {{c:{x:number,y:number}, r:number, a0:number, sweep:number, ccw?:boolean}} spec
 * @returns {Arc}
 */
export function arc(spec) {
  return { c: spec.c, r: spec.r, a0: spec.a0, ccw: spec.ccw !== false, sweep: spec.sweep };
}

/**
 * 弦高：半径 R 的圆弧、单段弦对应圆心角 dTheta 时，弧与弦的最大偏离。
 * 这就是这一段折线近似的误差上界（对整段弧的 Hausdorff 距离）。
 * @param {number} R
 * @param {number} dTheta
 */
export function sagittaFor(R, dTheta) {
  return Math.abs(R) * (1 - Math.cos(Math.abs(dTheta) / 2));
}

/**
 * 给定允许弦高，算出每段圆心角与**实际**弦高。
 * 实际弦高可能小于允许值（段数取整），报告里必须用实际值——用允许值会虚报误差。
 * @param {number} R
 * @param {number} maxSag
 * @returns {{stepAngle:number, sagitta:number}}
 */
export function stepForSagitta(R, maxSag) {
  const r = Math.abs(R);
  if (!(r > 0) || !(maxSag > 0)) return { stepAngle: Math.PI, sagitta: r };
  // cos(Δ/2) = 1 − sag/R，注意 sag ≥ 2R 时整圆一段就够（弦高上限 = R，实际不会更差）
  const ratio = 1 - Math.min(maxSag, r) / r;
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, ratio)));
  return { stepAngle: step, sagitta: sagittaFor(r, step) };
}

/**
 * 把弧离散成折线（内接多边形），返回折线与**实际最大弦高**。
 * 折线点数 = 段数 + 1，首尾点精确落在弧端点上（否则端点误差会另算一项）。
 * @param {Arc} a
 * @param {number} maxSag
 * @returns {{pts:{x:number,y:number}[], sagitta:number, steps:number}}
 */
export function arcToPolyline(a, maxSag) {
  const { stepAngle, sagitta } = stepForSagitta(a.r, maxSag);
  const steps = Math.max(1, Math.ceil(a.sweep / stepAngle - 1e-12));
  const dir = a.ccw ? 1 : -1;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = a.a0 + dir * a.sweep * (i / steps);
    pts.push({ x: a.c.x + a.r * Math.cos(t), y: a.c.y + a.r * Math.sin(t) });
  }
  // 段数取整后每段张角变小，实际弦高按实际张角重算（这是可以写进证据的那个数）
  return { pts, sagitta: sagittaFor(a.r, a.sweep / steps), steps };
}

/**
 * 角度 theta 是否在弧的角区间内。
 * @param {Arc} a
 * @param {number} theta
 */
export function angleInArc(a, theta) {
  if (a.sweep >= Math.PI * 2 - ANG_TOL) return true;
  const dir = a.ccw ? 1 : -1;
  const d = normAngle(dir * (theta - a.a0));
  return d <= a.sweep + ANG_TOL;
}

/** 弧的两个端点 */
export function arcEndpoints(a) {
  const dir = a.ccw ? 1 : -1;
  return [
    { x: a.c.x + a.r * Math.cos(a.a0), y: a.c.y + a.r * Math.sin(a.a0) },
    { x: a.c.x + a.r * Math.cos(a.a0 + dir * a.sweep), y: a.c.y + a.r * Math.sin(a.a0 + dir * a.sweep) },
  ];
}

/**
 * 点 → 弧 的距离（解析）。
 * 候选只有两类：径向投影（当投影角落在弧内）与两个端点。
 * @param {{x:number,y:number}} p
 * @param {Arc} a
 */
export function pointArcDist(p, a) {
  const vx = p.x - a.c.x;
  const vy = p.y - a.c.y;
  const d = Math.hypot(vx, vy);
  const [e0, e1] = arcEndpoints(a);
  const dEnd = Math.min(Math.hypot(p.x - e0.x, p.y - e0.y), Math.hypot(p.x - e1.x, p.y - e1.y));
  if (d <= 1e-15) return Math.min(a.r, dEnd); // 圆心：到弧上任意点都是 R
  const theta = Math.atan2(vy, vx);
  if (angleInArc(a, theta)) return Math.min(Math.abs(d - a.r), dEnd);
  return dEnd;
}

/**
 * 线段 → 弧 的距离（解析）。
 *
 * 最小值只可能出现在三处（这是完备的，不是近似）：
 *   ① 线段端点对弧（径向投影或弧端点）；
 *   ② 线段与圆相交（距离 0）；
 *   ③ 圆心到线段所在直线的垂足：垂足在段内、且垂径方向落在弧内 → ||foot−c| − R|。
 *   ④ 弧端点对线段（容易被漏掉的一项：最近点落在弧端点上、而线段一侧是内部点）。
 * @param {{x:number,y:number}} p0
 * @param {{x:number,y:number}} p1
 * @param {Arc} a
 */
export function segArcDist(p0, p1, a) {
  let best = Math.min(pointArcDist(p0, a), pointArcDist(p1, a));
  // ④ 弧端点到线段
  for (const e of arcEndpoints(a)) best = Math.min(best, ptSegDist(e, p0, p1));

  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const L2 = dx * dx + dy * dy;
  if (L2 <= 1e-30) return best; // 退化成一个点

  // ② 与圆的交点：|p0 + t·d − c| = R
  const fx = p0.x - a.c.x;
  const fy = p0.y - a.c.y;
  const b = 2 * (fx * dx + fy * dy);
  const cq = fx * fx + fy * fy - a.r * a.r;
  const disc = b * b - 4 * L2 * cq;
  if (disc >= 0) {
    const sq = Math.sqrt(disc);
    for (const t of [(-b - sq) / (2 * L2), (-b + sq) / (2 * L2)]) {
      if (t < -1e-12 || t > 1 + 1e-12) continue;
      const hx = p0.x + dx * t;
      const hy = p0.y + dy * t;
      if (angleInArc(a, Math.atan2(hy - a.c.y, hx - a.c.x))) return 0;
    }
  }

  // ③ 圆心到直线的垂足
  const t = ((a.c.x - p0.x) * dx + (a.c.y - p0.y) * dy) / L2;
  if (t >= 0 && t <= 1) {
    const fx2 = p0.x + dx * t - a.c.x;
    const fy2 = p0.y + dy * t - a.c.y;
    const fd = Math.hypot(fx2, fy2);
    if (fd > 1e-15 && angleInArc(a, Math.atan2(fy2, fx2))) {
      best = Math.min(best, Math.abs(fd - a.r));
    }
  }
  return best;
}

/**
 * 圆（整圆）→ 弧 的距离（解析）。
 *
 * 候选：① 两圆的交点（在弧内即为 0）；② 弧端点到圆；③ 连心线方向的两组候选点。
 * ③ 覆盖相切/嵌套的最近点：两圆最近点一定在连心线上。
 * @param {{x:number,y:number}} center
 * @param {number} r
 * @param {Arc} a
 */
export function circleArcDist(center, r, a) {
  const [e0, e1] = arcEndpoints(a);
  const dEnd0 = Math.abs(Math.hypot(e0.x - center.x, e0.y - center.y) - r);
  const dEnd1 = Math.abs(Math.hypot(e1.x - center.x, e1.y - center.y) - r);
  let best = Math.min(dEnd0, dEnd1);

  const vx = a.c.x - center.x;
  const vy = a.c.y - center.y;
  const D = Math.hypot(vx, vy);
  if (D <= 1e-15) {
    // 同心：距离就是半径差的绝对值（整圈都在，取任意方向）
    return Math.min(best, Math.abs(r - a.r));
  }
  const ux = vx / D;
  const uy = vy / D;
  // 连心线上四个候选点：弧上的 c ± R·u，圆上的 center ± r·u
  for (const s1 of [1, -1]) {
    const px = a.c.x + s1 * a.r * ux;
    const py = a.c.y + s1 * a.r * uy;
    const theta = Math.atan2(py - a.c.y, px - a.c.x);
    if (!angleInArc(a, theta)) continue;
    for (const s2 of [1, -1]) {
      const qx = center.x + s2 * r * ux;
      const qy = center.y + s2 * r * uy;
      best = Math.min(best, Math.hypot(px - qx, py - qy));
    }
  }

  // ① 交点：|R − r| ≤ D ≤ R + r
  if (D >= Math.abs(a.r - r) - 1e-15 && D <= a.r + r + 1e-15) {
    const along = (D * D + a.r * a.r - r * r) / (2 * D);
    const h2 = a.r * a.r - along * along;
    if (h2 >= -1e-12) {
      const h = Math.sqrt(Math.max(0, h2));
      // u 由圆心 center 指向弧心 c，所以从 center 沿 u 走 (D − along) 才是弦的中点
      const baseX = center.x + (D - along) * ux;
      const baseY = center.y + (D - along) * uy;
      for (const s of [1, -1]) {
        const ix = baseX + s * h * -uy;
        const iy = baseY + s * h * ux;
        if (angleInArc(a, Math.atan2(iy - a.c.y, ix - a.c.x))) return 0;
      }
    }
  }
  return best;
}

/**
 * 弧 → 弧 的距离（解析）。
 * 候选：双方端点到对方、连心线候选、两圆交点落在双弧内。
 * @param {Arc} a1
 * @param {Arc} a2
 */
export function arcArcDist(a1, a2) {
  let best = Infinity;
  for (const e of arcEndpoints(a1)) best = Math.min(best, pointArcDist(e, a2));
  for (const e of arcEndpoints(a2)) best = Math.min(best, pointArcDist(e, a1));

  const vx = a2.c.x - a1.c.x;
  const vy = a2.c.y - a1.c.y;
  const D = Math.hypot(vx, vy);
  if (D > 1e-15) {
    const ux = vx / D;
    const uy = vy / D;
    for (const s1 of [1, -1]) {
      const px = a1.c.x + s1 * a1.r * ux;
      const py = a1.c.y + s1 * a1.r * uy;
      if (!angleInArc(a1, Math.atan2(py - a1.c.y, px - a1.c.x))) continue;
      for (const s2 of [1, -1]) {
        const qx = a2.c.x + s2 * a2.r * ux;
        const qy = a2.c.y + s2 * a2.r * uy;
        if (!angleInArc(a2, Math.atan2(qy - a2.c.y, qx - a2.c.x))) continue;
        best = Math.min(best, Math.hypot(px - qx, py - qy));
      }
    }
  }
  if (D > 1e-15 && D >= Math.abs(a1.r - a2.r) - 1e-15 && D <= a1.r + a2.r + 1e-15) {
    const along = (D * D + a1.r * a1.r - a2.r * a2.r) / (2 * D);
    const h2 = a1.r * a1.r - along * along;
    if (h2 >= -1e-12) {
      const h = Math.sqrt(Math.max(0, h2));
      const baseX = a1.c.x + along * (vx / D);
      const baseY = a1.c.y + along * (vy / D);
      for (const s of [1, -1]) {
        const ix = baseX + s * h * (-(vy / D));
        const iy = baseY + s * h * (vx / D);
        if (angleInArc(a1, Math.atan2(iy - a1.c.y, ix - a1.c.x)) &&
            angleInArc(a2, Math.atan2(iy - a2.c.y, ix - a2.c.x))) return 0;
      }
    }
  }
  return best;
}

/**
 * 按弧对象的形状类型分派：'point' | 'seg' | 'circle' | 'arc'。
 * 供判定器与测试共用，避免各处自己写 if-else 分派错。
 * @param {Arc} a
 * @param {{type:string, p?:any, p0?:any, p1?:any, c?:any, r?:number}} other
 */
export function arcDistTo(a, other) {
  if (other.type === 'point') return pointArcDist(other.p, a);
  if (other.type === 'seg') return segArcDist(other.p0, other.p1, a);
  if (other.type === 'circle') return circleArcDist(other.c, other.r, a);
  if (other.type === 'arc') return arcArcDist(a, other.a);
  throw new Error(`未知形状类型：${other.type}`);
}