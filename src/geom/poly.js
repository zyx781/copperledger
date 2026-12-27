/**
 * 多边形原语。多边形以 [{x,y}, ...] 表示，闭合性由调用方保证（首尾不重复）。
 * 覆铜、板框、异形焊盘都走这套。
 */

import { EPS, ptSegDist, segSegDist } from './dist.js';
import { containsViaGroups, pointDistViaIndex, segDistViaIndex, segDistViaIndexNoCross, INDEX_MIN_VERTICES, groupedBoundaryDistance } from './polyindex.js';

/**
 * 有向面积。逆时针为正。
 * @param {{x:number,y:number}[]} poly
 * @returns {number}
 */
export function signedArea(poly) {
  let s = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** @param {{x:number,y:number}[]} poly @returns {number} */
export const area = (poly) => Math.abs(signedArea(poly));

/**
 * 确保逆时针（不修改入参）。
 * @param {{x:number,y:number}[]} poly
 * @returns {{x:number,y:number}[]}
 */
export function ensureCCW(poly) {
  return signedArea(poly) < 0 ? poly.slice().reverse() : poly.slice();
}

/**
 * 轴对齐包围盒。
 * @param {{x:number,y:number}[]} poly
 * @returns {{minX:number,minY:number,maxX:number,maxY:number}}
 */
export function polyBBox(poly) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * 射线法判断点是否在多边形内部（含边界）。
 * @param {{x:number,y:number}[]} poly
 * @param {{x:number,y:number}} p
 * @returns {boolean}
 */
export function pointInPolygon(poly, p) {
  const n = poly.length;
  if (n < 3) return false;
  if(n>=INDEX_MIN_VERTICES){
    const hit=containsViaGroups(poly,p);
    if(hit!==null)return hit;
  }
  // F208 水平射线只经过纵向覆盖 p 的边。向外多留一倍 EPS，
  // 仅跳过确定不可能命中边界的线段，最终判定仍用原方向的 ptSegDist。
  const lo=p.y-2*EPS, hi=p.y+2*EPS;
  let inside=false;
  for (let i=0,j=n-1; i<n; j=i++) {
    const a=poly[i], b=poly[j];
    if ((a.y<lo && b.y<lo) || (a.y>hi && b.y>hi)) continue;
    if (ptSegDist(p,b,a)<=EPS) return true;
    if ((a.y>p.y)!==(b.y>p.y) &&
        p.x<((b.x-a.x)*(p.y-a.y))/(b.y-a.y)+a.x) inside=!inside;
  }
  return inside;
}

/**
 * 点到多边形边界的最短距离（点在内部时也返回到边的距离）。
 *
 * 顶点数 ≥128 时走边索引（结果与逐边遍历完全相同，见 `polyindex.js` 的精确性说明）：
 * 覆铜填充结果可能有几万个顶点，逐边遍历会让"一条走线 × 一块大覆铜"变成 3.8 ms，
 * 单块板因此多花 40 s。
 *
 * @param {{x:number,y:number}[]} poly
 * @param {{x:number,y:number}} p
 * @returns {number}
 */
export function ptPolyEdgeDist(poly, p) {
  const fast = pointDistViaIndex(poly, p);
  if (fast !== null) return fast;
  let best = Infinity;
  for (let i = 0, n = poly.length; i < n; i++) {
    const d = ptSegDist(p, poly[i], poly[(i + 1) % n]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * 点到多边形的净距离：内部为负（-到边界距离），外部为正。
 * 用于统一「包含 = 重叠」的判定语义。
 * @param {{x:number,y:number}[]} poly
 * @param {{x:number,y:number}} p
 * @returns {number}
 */
export function ptPolySignedDist(poly, p) {
  const d = ptPolyEdgeDist(poly, p);
  return pointInPolygon(poly, p) ? -d : d;
}

/**
 * 多边形是否完全包含一个圆。用于「过孔反焊盘 / 焊盘是否被覆铜吞掉」的判定。
 * @param {{x:number,y:number}[]} poly
 * @param {{x:number,y:number}} c
 * @param {number} r
 * @returns {boolean}
 */
export function polyContainsCircle(poly, c, r) {
  if (!pointInPolygon(poly, c)) return false;
  return ptPolyEdgeDist(poly, c) >= r - EPS;
}

/**
 * 多边形是否与轴对齐矩形相交（含包含关系）。
 * @param {{x:number,y:number}[]} poly
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} r
 * @returns {boolean}
 */
export function polyIntersectsRect(poly, r) {
  const bb = polyBBox(poly);
  if (bb.maxX < r.minX || bb.minX > r.maxX || bb.maxY < r.minY || bb.minY > r.maxY) return false;
  // 任一顶点在矩形内 → 相交
  for (const p of poly) {
    if (p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY) return true;
  }
  // 任一矩形角点在多边形内 → 相交
  const corners = [
    { x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY },
  ];
  for (const c of corners) if (pointInPolygon(poly, c)) return true;
  // 边相交
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (rectSegIntersects(r, a, b)) return true;
  }
  return false;
}

/**
 * 轴对齐矩形与线段是否相交（Liang–Barsky 裁剪）。
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} r
 */
export function rectSegIntersects(r, a, b) {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p, q) => {
    if (Math.abs(p) <= EPS) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a.x - r.minX) && clip(dx, r.maxX - a.x) &&
         clip(-dy, a.y - r.minY) && clip(dy, r.maxY - a.y);
}

/**
 * 多边形的边列表（含闭合边）。
 * @param {{x:number,y:number}[]} poly
 * @returns {[{x:number,y:number},{x:number,y:number}][]}
 */
export function polyEdges(poly) {
  const out = [];
  for (let i = 0, n = poly.length; i < n; i++) out.push([poly[i], poly[(i + 1) % n]]);
  return out;
}

/**
 * 旧版快速估计，保留包围盒分离时返回轴向间距的行为，供历史对照。
 * 需要量距的调用方用 polygonClearance。
 * @returns {number}
 */
export function polyPolyDist(a, b) {
  // 快速排除
  const ba = polyBBox(a);
  const bb = polyBBox(b);
  const gap = Math.max(
    ba.minX - bb.maxX, bb.minX - ba.maxX, ba.minY - bb.maxY, bb.minY - ba.maxY,
  );
  if (gap > 0) return gap;
  return measurePolygons(a, b, false);
}

/** 实际边界净距。包围盒只能给下界，分离时也要精算；边相交记 0。 */
export function polygonClearance(a, b) {
  return measurePolygons(a, b, true);
}

/** 只量两条闭合边界。内含且不相交时返回真实间隙，供反焊盘与区域挖孔使用。 */
export function polygonBoundaryDistance(a,b) {
  return measurePolygons(a,b,true,true);
}

function measurePolygons(a, b, checkCrossings, boundaryOnly=false) {
  if (!boundaryOnly && (pointInPolygon(a, b[0]) || pointInPolygon(b, a[0]))) return -1e-3;

  // 一边是大多边形（覆铜填充）时，用它的边索引 + 另一边的每条边去查：
  // min over b 的边 of segToPolyIndexed(a, 边) 就是全体边对的最小值，与下面的双重循环等价，
  // 但不再做 O(|a|·|b|) 次线段距离（KiCad 填充可以到 3 万点，那会变成 50 ms 一次）。
  const fast = polyPolyDistIndexed(a, b, checkCrossings);
  if (fast !== null) return fast;

  let best = Infinity;
  const ea = polyEdges(a);
  const eb = polyEdges(b);
  for (const [a0, a1] of ea) {
    for (const [b0, b1] of eb) {
      const d = checkCrossings ? segSegDist(a0, a1, b0, b1) : Math.min(
        ptSegDist(a0, b0, b1), ptSegDist(a1, b0, b1),
        ptSegDist(b0, a0, a1), ptSegDist(b1, a0, a1),
      );
      if (d < best) best = d;
      if (best <= EPS) return 0;
    }
  }
  return best;
}

/**
 * 索引加速版：把"小多边形"的每条边拿去查"大多边形"的边索引，取最小值。
 * 两边都大时，精算走双边分组以避免重复扫描远处的边。
 *
 * 精算使用带相交判定的索引查询，历史对照保留四次点到线段距离。
 *
 * @param {{x:number,y:number}[]} a
 * @param {{x:number,y:number}[]} b
 * @returns {number|null} null = 不适用，调用方走原路径
 */
function polyPolyDistIndexed(a, b, checkCrossings) {
  const [big, small] = a.length >= b.length ? [a, b] : [b, a];
  if (checkCrossings && small.length > INDEX_MIN_VERTICES) return groupedBoundaryDistance(a,b);
  if (big.length < INDEX_MIN_VERTICES) return null;
  if (small.length > INDEX_MIN_VERTICES) return null;
  let best = Infinity;
  const query = checkCrossings ? segDistViaIndex : segDistViaIndexNoCross;
  for (let i = 0; i < small.length; i++) {
    const d = query(big, small[i], small[(i + 1) % small.length]);
    if (d === null) return null;
    if (d < best) best = d;
    if (best <= EPS) return 0;
  }
  return best;
}
