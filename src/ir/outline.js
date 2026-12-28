/**
 * 板框汇总与多段缝合。
 *
 * 真实工程里板框**不是一条折线**：本样本 8 块 PCB 中，两块各用了 15 条 `BOARD_OUTLINE`
 * 且全是开口段，另有一块根本没有板框（findings F23）。只取"第一条折线"会得到一根
 * 0.2×45.3 mm 的细条，于是整块板的焊盘都变成"在板框外"——数字看着像重大发现，其实是解析问题。
 *
 * 本模块的做法，按这个顺序：
 *
 *  1. 把所有 `BOARD_OUTLINE` 折线解析成**闭合环**和**开口段**（按首尾是否重合判别）；
 *  2. 开口段按端点聚类后接续（容差默认 0.05 mm，实测接点残差 0.01 mm 量级）：
 *     - 端点度数 > 2 → 判**歧义**，不猜，直接报出来；
 *     - 走得回起点且面积 > 1 mm² → 一个有效闭合环；
 *     - 面积近 0 的回路（例如两条几乎重合的平行线）→ 判**退化**，丢弃并报出来；
 *     - 走不回起点 → 记一条**未闭合链**，连同最大缝隙的大小与位置一起报。
 *  3. 多个闭合环 → 全部保留（板可能是多个互不相连的轮廓），板框判定按"落在任一环内"。
 *
 * 一条铁律：**能报清楚就不猜**。上一版用贪心缝合，在两段互不相连的轮廓之间拼出了一个
 * 2 个点的"闭合环"——看起来成功、实际是垃圾，比不缝合更糟。
 */

import { area, pointInPolygon, polyBBox } from '../geom/poly.js';
import { parsePath, picks } from './epru.js';

/** mil → mm */
const MIL = 0.0254;

/**
 * 端点聚类：把相距 ≤ tol 的端点并成一簇。
 * @param {{x:number,y:number}[]} points
 * @param {number} tol
 * @returns {number[]} 每个点所属簇号
 */
export function clusterEndpoints(points, tol) {
  const assign = new Array(points.length).fill(-1);
  const centers = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let hit = -1;
    for (let c = 0; c < centers.length; c++) {
      if (Math.hypot(centers[c].x - p.x, centers[c].y - p.y) <= tol) { hit = c; break; }
    }
    if (hit < 0) { centers.push({ x: p.x, y: p.y, n: 1 }); assign[i] = centers.length - 1; }
    else {
      assign[i] = hit;
      const c = centers[hit];
      c.x = (c.x * c.n + p.x) / (c.n + 1);
      c.y = (c.y * c.n + p.y) / (c.n + 1);
      c.n++;
    }
  }
  return assign;
}

/**
 * 把开口段接续成闭合环。
 *
 * @param {{x:number,y:number}[][]} segs 每条都是折线（≥2 点）
 * @param {{tolMm?:number, minAreaMm2?:number}} [opts]
 * @returns {{
 *   loops: {pts:{x:number,y:number}[], areaMm2:number, segments:number}[],
 *   openChains: {pts:{x:number,y:number}[], gapMm:number, at:{x:number,y:number}}[],
 *   degenerate: {pts:{x:number,y:number}[], areaMm2:number}[],
 *   ambiguous: {at:{x:number,y:number}, degree:number}[],
 *   tolMm:number
 * }}
 */
export function stitchLoops(segs, opts = {}) {
  const tol = opts.tolMm ?? 0.05;
  const minArea = opts.minAreaMm2 ?? 1;

  const usable = segs.filter((s) => Array.isArray(s) && s.length >= 2);
  /** @type {{x:number,y:number}[]} */
  const ends = [];
  for (const s of usable) { ends.push(s[0], s[s.length - 1]); }
  const assign = clusterEndpoints(ends, tol);

  /** @type {Map<number, {seg:number, end:0|1}[]>} */
  const adj = new Map();
  for (let i = 0; i < usable.length; i++) {
    for (const end of [0, 1]) {
      const c = assign[i * 2 + end];
      const list = adj.get(c);
      if (list) list.push({ seg: i, end });
      else adj.set(c, [{ seg: i, end }]);
    }
  }

  /** 歧义：一簇端点连了 3 条以上的段，没法唯一确定接谁 */
  const ambiguous = [];
  const centerOf = (c) => {
    // 取簇内任一端点的位置（已聚类，误差 ≤ tol）
    for (let i = 0; i < usable.length; i++) {
      if (assign[i * 2] === c) return usable[i][0];
      if (assign[i * 2 + 1] === c) return usable[i][usable[i].length - 1];
    }
    return { x: 0, y: 0 };
  };
  for (const [c, list] of adj) {
    if (list.length > 2) ambiguous.push({ at: centerOf(c), degree: list.length });
  }

  const visited = new Array(usable.length).fill(false);
  const loops = [];
  const openChains = [];
  const degenerate = [];

  const startClusterOf = (i) => assign[i * 2];
  const endClusterOf = (i) => assign[i * 2 + 1];

  // 先从自由端走。若输入从链中间开始，顺序遍历会把一条开链误拆成多条。
  const free = c => adj.get(c)?.length === 1;
  const starts = usable.map((_, i) => i);
  const outer = i => free(startClusterOf(i)) || free(endClusterOf(i));
  starts.sort((a,b) => Number(outer(b)) - Number(outer(a)));
  for (const i0 of starts) {
    if (visited[i0]) continue;
    const reverse = !free(startClusterOf(i0)) && free(endClusterOf(i0));
    const startC = reverse ? endClusterOf(i0) : startClusterOf(i0);
    /** @type {{x:number,y:number}[]} */
    let pts = usable[i0].map((p) => ({ ...p }));
    visited[i0] = true;
    if (reverse) pts.reverse();
    let curC = reverse ? startClusterOf(i0) : endClusterOf(i0);
    let used = 1;

    for (;;) {
      // 3 个点就够闭合：两条段"出去再回来"时，反向追加会共用远端端点，
      // 只剩 3 个点（这种会在下面按面积判成退化回路，而不是当成开口链）。
      if (curC === startC && pts.length >= 3) break;
      const cands = (adj.get(curC) ?? []).filter((x) => !visited[x.seg]);
      if (cands.length !== 1) break; // 断了或者有歧义，停
      const { seg, end } = cands[0];
      const s = usable[seg];
      const oriented = end === 0 ? s : s.slice().reverse();
      pts = pts.concat(oriented.slice(1).map((p) => ({ ...p })));
      visited[seg] = true;
      used++;
      curC = end === 0 ? endClusterOf(seg) : startClusterOf(seg);
    }

    const first = pts[0];
    const last = pts[pts.length - 1];
    const gap = Math.hypot(last.x - first.x, last.y - first.y);
    const closed = curC === startC && gap <= tol && pts.length >= 3;
    if (closed) {
      const a = Math.abs(area(pts));
      if (a >= minArea) loops.push({ pts, areaMm2: +a.toFixed(3), segments: used });
      else degenerate.push({ pts, areaMm2: +a.toFixed(3) });
    } else {
      openChains.push({ pts, gapMm: +gap.toFixed(4), at: { x: +last.x.toFixed(3), y: +last.y.toFixed(3) } });
    }
  }

  loops.sort((x, y) => y.areaMm2 - x.areaMm2);
  openChains.sort((x, y) => y.gapMm - x.gapMm);
  return { loops, openChains, degenerate, ambiguous, tolMm: tol };
}

/**
 * 汇总一份 PCB 文档的板框。
 *
 * @param {import('./epru.js').Doc} doc
 * @param {1|-1} arcSense
 */
export function assembleOutline(doc, arcSense = 1) {
  // 板框的两种写法都要认（2026-12-09 由嘉立创官方样本 ESP32S31 暴露）：
  //   ① `polyType: "BOARD_OUTLINE"` —— 本仓库早期只认这种（自有工程的写法）；
  //   ② 画在 layerId 11（LAYER 表里 layerType=OUTLINE / "Board Outline Layer"）上的
  //      普通 POLY，polyType 是 "NORMAL" —— 官方样本就是这么画的。
  // 只按 ① 过滤会把 ② 整块板框丢掉，结果是"没有可用的 BOARD_OUTLINE"，
  // 于是面积/尺寸/板框外统计全部失效（不是"这块板没板框"）。
  const recs = picks(doc, 'POLY').filter((r) => {
    const pt = String(r.body.polyType ?? '').toUpperCase();
    if (pt === 'BOARD_OUTLINE') return true;
    return Number(r.body.layerId) === 11;
  });
  /** @type {{x:number,y:number}[][]} */
  const rings = [];
  /** @type {{x:number,y:number}[][]} */
  const open = [];
  const unparsed = [];
  for (const r of recs) {
    const p = parsePath(r.body.path, { scale: MIL, arcSense, openPaths: 'endpoint' });
    unparsed.push(...p.unparsed);
    rings.push(...p.rings);
    open.push(...p.open);
  }
  // 制造层也会输出开口段。这里只记中心线范围，不能拿它算板面积或剔除铜。
  const traceBox = outlineBBox({polys:rings.concat(open)});
  if (open.length) {
    const st = stitchLoops(open);
    const stitched = st.loops.map((l) => l.pts);
    return {
      traceBox, open,
      polys: rings.concat(stitched),
      pieces: recs.length,
      rings: rings.length + stitched.length,
      openSegments: open.length,
      stitchedLoops: st.loops.length,
      stitchedSegments: st.loops.reduce((n, l) => n + l.segments, 0),
      openChains: st.openChains.slice(0, 3),
      degenerate: st.degenerate.length,
      ambiguous: st.ambiguous.slice(0, 3),
      tolMm: st.tolMm,
      complete: st.openChains.length === 0 && st.ambiguous.length === 0 && st.degenerate.length === 0 && unparsed.length === 0 && (rings.length + stitched.length) > 0,
      multiContour: (rings.length + stitched.length) > 1,
      unparsed,
    };
  }
  return {
    traceBox, open,
    polys: rings,
    pieces: recs.length,
    rings: rings.length,
    openSegments: open.length,
    stitchedLoops: 0,
    stitchedSegments: 0,
    openChains: [],
    degenerate: 0,
    ambiguous: [],
    tolMm: 0,
    // 多段但每段都已闭合 = 多轮廓板（拼板/多板文档），不是"不完整"
    complete: rings.length > 0 && open.length === 0 && unparsed.length === 0,
    multiContour: rings.length > 1,
    unparsed,
  };
}

/**
 * 取板框的全部轮廓（兼容只有 poly 的旧 IR）。
 * @param {any} outline
 * @returns {{x:number,y:number}[][]}
 */
export function outlinePolys(outline) {
  if (!outline) return [];
  if (Array.isArray(outline.polys) && outline.polys.length) return outline.polys;
  return Array.isArray(outline.poly) && outline.poly.length ? [outline.poly] : [];
}

/**
 * 点是否落在板框内（**任一**轮廓内即可 —— 板可能是多个互不相连的轮廓）。
 * @param {any} outline
 * @param {{x:number,y:number}} p
 */
export function pointInOutline(outline, p) {
  const polys = outlinePolys(outline);
  if (!polys.length) return null; // 没有板框 → 无法判断，不返回 false
  for (const poly of polys) if (pointInPolygon(poly, p)) return true;
  return false;
}

/** 板框整体包围盒（所有轮廓的并） */
export function outlineBBox(outline) {
  const polys = outlinePolys(outline);
  if (!polys.length) return null;
  let bb = null;
  for (const poly of polys) {
    const b = polyBBox(poly);
    bb = bb
      ? { minX: Math.min(bb.minX, b.minX), minY: Math.min(bb.minY, b.minY), maxX: Math.max(bb.maxX, b.maxX), maxY: Math.max(bb.maxY, b.maxY) }
      : { ...b };
  }
  return bb;
}

/** 板框总面积（各轮廓面积之和） */
export function outlineArea(outline) {
  return outlinePolys(outline).reduce((n, poly) => n + Math.abs(area(poly)), 0);
}