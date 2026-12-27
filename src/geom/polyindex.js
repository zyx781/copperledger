/**
 * 大多边形（覆铜填充结果）的边索引：把"点到多边形的距离"从 O(顶点数) 降到 O(附近边数)。
 *
 * ## 为什么需要它
 *
 * KiCad 的覆铜填充结果可以是几万个顶点的多边形（`kicad-qa-issue6284` 有两块：31323 / 25678 点）。
 * 判定层要算"这条走线/这个焊盘离覆铜边界多远"，而**裸实现是逐边遍历**。实测（200 次平均）：
 *
 *   大覆铜 ↔ 焊盘（poly↔poly）：50.8 ms/次     ← 双重循环，O(|a|·|b|)
 *   大覆铜 ↔ 走线（poly↔capsule）：3.8 ms/次
 *   一块 3378 图元的板 → 连通重建 47 s + 间距扫描 28 s（比 44550 图元的 H610 还慢一半）
 *
 * ## 精确性（不是近似）
 *
 * 索引只决定"看哪些边"，**距离本身仍由 `dist.js` 的 `ptSegDist` / `segSegDist` 算**，
 * 所以结果与逐边遍历逐位一致。查询按方框 r 逐轮扩大（r 从一格起翻倍），当"已找到的最优 ≤ r"
 * 就停：方框外的点到查询方框的欧氏距离必然 > r（max(|dx|,|dy|) > r ⇒ 距离 ≥ max(|dx|,|dy|) > r）。
 *
 * 顶点数少于 `INDEX_MIN_VERTICES` 时不建索引（开销大于收益，老路径原样保留）。
 */

import { EPS, ptSegDist, segSegDist } from './dist.js';

/** 低于这个顶点数不建索引 */
export const INDEX_MIN_VERTICES = 128;

/** 每个轴的目标格数 */
const TARGET_CELLS = 64;

/** @typedef {{x:number,y:number}} Pt */

/**
 * @typedef {{
 *   poly: Pt[], cell: number, cols: number, rows: number,
 *   minX: number, minY: number, buckets: Map<number, number[]>
 * }} EdgeIndex
 */

/**
 * 建边索引：一条边与哪些格相交就放进哪些格（密集填充里每条边通常只占 1–2 格）。
 * @param {Pt[]} poly
 * @param {{cells?:number}} [opts]
 * @returns {EdgeIndex}
 */
export function buildEdgeIndex(poly, opts = {}) {
  const n = poly.length;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const w = Math.max(maxX - minX, 1e-9);
  const h = Math.max(maxY - minY, 1e-9);
  const cell = Math.max(Math.max(w, h) / (opts.cells ?? TARGET_CELLS), 1e-3);
  const cols = Math.max(1, Math.ceil(w / cell) + 1);
  const rows = Math.max(1, Math.ceil(h / cell) + 1);
  /** @type {Map<number, number[]>} */
  const buckets = new Map();
  const cxOf = (v) => Math.max(0, Math.min(cols - 1, Math.floor((v - minX) / cell)));
  const cyOf = (v) => Math.max(0, Math.min(rows - 1, Math.floor((v - minY) / cell)));
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const x0 = cxOf(Math.min(a.x, b.x));
    const x1 = cxOf(Math.max(a.x, b.x));
    const y0 = cyOf(Math.min(a.y, b.y));
    const y1 = cyOf(Math.max(a.y, b.y));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const key = y * cols + x;
        const list = buckets.get(key);
        if (list) list.push(i);
        else buckets.set(key, [i]);
      }
    }
  }
  return { poly, cell, cols, rows, minX, minY, buckets };
}

/** @type {WeakMap<Pt[], EdgeIndex|null>} */
const CACHE = new WeakMap();

/**
 * 取（并缓存）多边形的边索引。顶点太少返回 null，调用方走原来的暴力路径。
 * @param {Pt[]} poly
 * @returns {EdgeIndex|null}
 */
export function edgeIndexFor(poly) {
  if (!Array.isArray(poly) || poly.length < INDEX_MIN_VERTICES) return null;
  const hit = CACHE.get(poly);
  if (hit !== undefined) return hit;
  const idx = buildEdgeIndex(poly);
  CACHE.set(poly, idx);
  return idx;
}

/**
 * 按方框逐轮扩大地扫格，直到"已找到的最优 ≤ 半径"。
 *
 * @param {EdgeIndex} idx
 * @param {number} bx0 @param {number} by0 @param {number} bx1 @param {number} by1
 * @param {(a:Pt,b:Pt)=>number} edgeDist 边 → 查询的距离（用 dist.js 的原语算，保证逐位一致）
 * @returns {number}
 */
function searchCells(idx, bx0, by0, bx1, by1, edgeDist) {
  const { poly, cell, cols, rows, minX, minY, buckets } = idx;
  const n = poly.length;
  const cellIdx = (v, max) => Math.max(0, Math.min(max - 1, Math.floor(v)));
  const limit = Math.hypot(bx1 - bx0, by1 - by0) + Math.hypot((cols - 1) * cell, (rows - 1) * cell) + cell;
  let r = cell;
  let best = Infinity;
  for (;;) {
    const i0 = cellIdx((bx0 - r - minX) / cell, cols);
    const i1 = cellIdx((bx1 + r - minX) / cell, cols);
    const j0 = cellIdx((by0 - r - minY) / cell, rows);
    const j1 = cellIdx((by1 + r - minY) / cell, rows);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const list = buckets.get(j * cols + i);
        if (!list) continue;
        for (const e of list) {
          const d = edgeDist(poly[e], poly[(e + 1) % n]);
          if (d < best) best = d;
        }
      }
    }
    if (best <= r) return best;
    if (r >= limit) {
      // 兜底：扫到底还没收敛就把所有边查一遍（正常不会走到）
      for (let e = 0; e < n; e++) {
        const d = edgeDist(poly[e], poly[(e + 1) % n]);
        if (d < best) best = d;
      }
      return best;
    }
    r *= 2;
  }
}

/**
 * 点到多边形**边界**的距离（≥0）。索引不可用时返回 null。
 * @param {Pt[]} poly
 * @param {Pt} p
 * @returns {number|null}
 */
export function pointDistViaIndex(poly, p) {
  const idx = edgeIndexFor(poly);
  if (!idx) return null;
  return searchCells(idx, p.x, p.y, p.x, p.y, (a, b) => ptSegDist(p, a, b));
}

/**
 * 线段到多边形**边界**的距离（≥0）。索引不可用时返回 null。
 * @param {Pt[]} poly
 * @param {Pt} s0 @param {Pt} s1
 * @returns {number|null}
 */
export function segDistViaIndex(poly, s0, s1) {
  const idx = edgeIndexFor(poly);
  if (!idx) return null;
  const bx0 = Math.min(s0.x, s1.x);
  const bx1 = Math.max(s0.x, s1.x);
  const by0 = Math.min(s0.y, s1.y);
  const by1 = Math.max(s0.y, s1.y);
  return searchCells(idx, bx0, by0, bx1, by1, (a, b) => segSegDist(s0, s1, a, b));
}

/**
 * 线段到多边形边界的距离，但**不做线段相交判定**——与 `polyPolyDist` 原来的内层表达式
 * （4 次 `ptSegDist` 取最小）逐位一致。存在的唯一理由：不改变既有结论。
 * @param {Pt[]} poly
 * @param {Pt} s0 @param {Pt} s1
 * @returns {number|null}
 */
export function segDistViaIndexNoCross(poly, s0, s1) {
  const idx = edgeIndexFor(poly);
  if (!idx) return null;
  const bx0 = Math.min(s0.x, s1.x);
  const bx1 = Math.max(s0.x, s1.x);
  const by0 = Math.min(s0.y, s1.y);
  const by1 = Math.max(s0.y, s1.y);
  return searchCells(idx, bx0, by0, bx1, by1, (a, b) => Math.min(
    ptSegDist(s0, a, b),
    ptSegDist(s1, a, b),
    ptSegDist(a, s0, s1),
    ptSegDist(b, s0, s1),
  ));
}
// F208 两组大轮廓。按连续边递归平分，各节点包含起止端点和全部中间点。
// 不简化折线。末组还要覆盖从末顶点到首顶点的闭合边。
function edgeGroup(pts, lo, hi) {
  if (hi-lo<=8) {
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for (let i=lo;i<=hi;i++) {
      const p=pts[i%pts.length];
      minX=Math.min(minX,p.x); maxX=Math.max(maxX,p.x);
      minY=Math.min(minY,p.y); maxY=Math.max(maxY,p.y);
    }
    return {lo,hi,minX,minY,maxX,maxY};
  }
  const mid=Math.floor((lo+hi)/2);
  const a=edgeGroup(pts,lo,mid), b=edgeGroup(pts,mid,hi);
  return {lo,hi,a,b,minX:Math.min(a.minX,b.minX),minY:Math.min(a.minY,b.minY),
    maxX:Math.max(a.maxX,b.maxX),maxY:Math.max(a.maxY,b.maxY)};
}

function lowerBound(u,v) {
  return Math.max(u.minX-v.maxX,v.minX-u.maxX,u.minY-v.maxY,v.minY-u.maxY,0);
}

// 两坐标轴间隔的最大值是欧氏距离下界。保留 EPS 余量给共线、端点容差。
// 近的一支先查，只有不可能缩短当前最小距离的分支才会略过。
/** @param {Pt[]} x @param {Pt[]} y @returns {number} */
export function groupedBoundaryDistance(x,y) {
  let best=Infinity;
  function visit(u,v,lower) {
    if (best<=EPS || lower>best+EPS) return;
    if (!u.a && !v.a) {
      for (let i=u.lo;i<u.hi;i++) {
        for (let j=v.lo;j<v.hi;j++) {
          best=Math.min(best,segSegDist(x[i],x[(i+1)%x.length],y[j],y[(j+1)%y.length]));
          if (best<=EPS) return;
        }
      }
      return;
    }
    // 只拆一侧，两个子问题恰好覆盖全部候选边对。
    const splitU = u.a && (!v.a || u.hi-u.lo >= v.hi-v.lo);
    const u1 = splitU ? u.a : u, v1 = splitU ? v : v.a;
    const u2 = splitU ? u.b : u, v2 = splitU ? v : v.b;
    const d1 = lowerBound(u1,v1), d2 = lowerBound(u2,v2);
    if (d1<=d2) { visit(u1,v1,d1); visit(u2,v2,d2); }
    else { visit(u2,v2,d2); visit(u1,v1,d1); }
  }
  visit(edgeGroup(x,0,x.length),edgeGroup(y,0,y.length),0);
  return best<=EPS?0:best;
}
