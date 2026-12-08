/**
 * 距离原语。所有函数返回「净间距」语义：
 * 返回负数表示两个对象实际重叠，绝对值即重叠深度（用于判定短路与间距不足同一套算法）。
 *
 * 术语：
 *  - 线段（segment）：走线中心线，无宽度
 *  - 胶囊（capsule）：线段 + 半径 = 有宽度的走线
 *  - 圆（circle）：焊盘/过孔的简化
 */

import { cross, dot, sub, len } from './vec.js';

/** 数值容差（mm）。小于该值的距离视为接触。 */
export const EPS = 1e-7;

/**
 * 点到线段的最短距离。
 * @param {{x:number,y:number}} p
 * @param {{x:number,y:number}} a
 * @param {{x:number,y:number}} b
 * @returns {number}
 */
export function ptSegDist(p, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  if (l2 <= EPS * EPS) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = a.x + t * abx;
  const cy = a.y + t * aby;
  return Math.hypot(p.x - cx, p.y - cy);
}

/**
 * 线段是否相交（含端点接触）。
 * @param {{x:number,y:number}} a
 * @param {{x:number,y:number}} b
 * @param {{x:number,y:number}} c
 * @param {{x:number,y:number}} d
 * @returns {boolean}
 */
export function segIntersects(a, b, c, d) {
  const d1 = cross(sub(b, a), sub(c, a));
  const d2 = cross(sub(b, a), sub(d, a));
  const d3 = cross(sub(d, c), sub(a, c));
  const d4 = cross(sub(d, c), sub(b, c));
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
      ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) {
    return true;
  }
  // 退化情形：共线且投影区间重叠
  const onSeg = (p, q, r) =>
    Math.abs(cross(sub(q, p), sub(r, p))) <= EPS &&
    Math.min(p.x, q.x) - EPS <= r.x && r.x <= Math.max(p.x, q.x) + EPS &&
    Math.min(p.y, q.y) - EPS <= r.y && r.y <= Math.max(p.y, q.y) + EPS;
  return onSeg(a, b, c) || onSeg(a, b, d) || onSeg(c, d, a) || onSeg(c, d, b);
}

/**
 * 两条线段之间的最短距离（相交返回 0）。
 * @returns {number}
 */
export function segSegDist(a, b, c, d) {
  if (segIntersects(a, b, c, d)) return 0;
  return Math.min(
    ptSegDist(a, c, d),
    ptSegDist(b, c, d),
    ptSegDist(c, a, b),
    ptSegDist(d, a, b),
  );
}

/**
 * 两段有宽度的走线（胶囊）的净间距。负数表示重叠。
 * @param {{x:number,y:number}} a0
 * @param {{x:number,y:number}} a1
 * @param {number} ra
 * @param {{x:number,y:number}} b0
 * @param {{x:number,y:number}} b1
 * @param {number} rb
 * @returns {number}
 */
export function capsuleDist(a0, a1, ra, b0, b1, rb) {
  return segSegDist(a0, a1, b0, b1) - ra - rb;
}

/**
 * 点到胶囊的净间距。
 * @returns {number}
 */
export function ptCapsuleDist(p, a0, a1, r) {
  return ptSegDist(p, a0, a1) - r;
}

/**
 * 点是否在圆内（含边界）。
 * @returns {boolean}
 */
export function ptInCircle(p, c, r) {
  return Math.hypot(p.x - c.x, p.y - c.y) <= r + EPS;
}

/**
 * 圆与胶囊的净间距。负数为重叠。
 * @returns {number}
 */
export function circleCapsuleDist(c, r, a0, a1, r2) {
  return ptSegDist(c, a0, a1) - r - r2;
}

/**
 * 两条线段是否平行（±eps 内）。
 * @returns {boolean}
 */
export function isParallel(a, b, c, d) {
  return Math.abs(cross(sub(b, a), sub(d, c))) <= EPS * Math.max(1, len(sub(b, a)) * len(sub(d, c)));
}

/**
 * 线段长度。
 * @returns {number}
 */
export function segLen(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * 线段方向向量（单位化）；零长线段返回 {x:1,y:0}。
 * @returns {{x:number,y:number}}
 */
export function segDir(a, b) {
  const d = sub(b, a);
  const l = len(d);
  if (l <= EPS) return { x: 1, y: 0 };
  return { x: d.x / l, y: d.y / l };
}

/** 该点是否与线段端点重合（容差内）。 */
export function touchesEndpoint(p, a, b, eps = EPS) {
  return Math.hypot(p.x - a.x, p.y - a.y) <= eps || Math.hypot(p.x - b.x, p.y - b.y) <= eps;
}

/** 供调试使用：投影参数 t。 */
export function projT(p, a, b) {
  const d = sub(b, a);
  const l2 = dot(d, d);
  if (l2 <= EPS * EPS) return 0;
  return dot(sub(p, a), d) / l2;
}