/**
 * 基础向量运算。单位一律由调用方保证一致（本仓库内部统一使用 mm 做几何计算，
 * 原始工程单位在 IR 层保留并标注）。
 * @typedef {{x: number, y: number}} Pt
 */

/** @param {number} x @param {number} y @returns {Pt} */
export const pt = (x, y) => ({ x, y });

/** @param {Pt} a @param {Pt} b @returns {Pt} */
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

/** @param {Pt} a @param {Pt} b @returns {Pt} */
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });

/** @param {Pt} a @param {number} k @returns {Pt} */
export const scale = (a, k) => ({ x: a.x * k, y: a.y * k });

/** @param {Pt} a @param {Pt} b @returns {number} */
export const dot = (a, b) => a.x * b.x + a.y * b.y;

/** 二维叉积（z 分量） @param {Pt} a @param {Pt} b @returns {number} */
export const cross = (a, b) => a.x * b.y - a.y * b.x;

/** @param {Pt} a @returns {number} */
export const len = (a) => Math.hypot(a.x, a.y);

/** @param {Pt} a @param {Pt} b @returns {number} */
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** @param {Pt} a @param {Pt} b @param {number} [eps] @returns {boolean} */
export const eq = (a, b, eps = 1e-9) => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

/** 绕原点逆时针旋转 @param {Pt} a @param {number} rad @returns {Pt} */
export const rotate = (a, rad) => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
};

/**
 * 角度归一化到 [0, 2π)
 * @param {number} rad
 * @returns {number}
 */
export const normAngle = (rad) => {
  const t = rad % (Math.PI * 2);
  return t < 0 ? t + Math.PI * 2 : t;
};