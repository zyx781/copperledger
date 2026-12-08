/**
 * 图元 → 几何形状的实化。
 *
 * 判定"是否接触"只需要一个数值：两个形状的净间距 ≤ 0。
 * 所以这里把所有图元都归一到三种形状，并在 shapes 导出统一的 distance 函数。
 *
 * 形状：
 *   capsule —— 线段 + 半径（走线）
 *   circle  —— 圆心 + 半径（过孔、圆焊盘）
 *   poly    —— 点集（矩形焊盘、椭圆近似、异形焊盘、覆铜）
 */

import { ptSegDist, segSegDist } from '../geom/dist.js';
import { polyBBox, pointInPolygon, ptPolySignedDist, polyPolyDist } from '../geom/poly.js';

/** 接触判定的数值容差（mm）。小于它即视为已接触。 */
export const CONTACT_TOL = 1e-6;

/**
 * @typedef {{minX:number,minY:number,maxX:number,maxY:number}} BBox
 * @typedef {{type:'capsule', a:{x:number,y:number}, b:{x:number,y:number}, r:number, bbox:BBox}} Capsule
 * @typedef {{type:'circle', c:{x:number,y:number}, r:number, bbox:BBox}} Circle
 * @typedef {{type:'poly', pts:{x:number,y:number}[], bbox:BBox}} Poly
 * @typedef {Capsule|Circle|Poly} Shape
 */

/**
 * @param {{x:number,y:number}} a
 * @param {{x:number,y:number}} b
 * @param {number} r
 * @returns {Capsule}
 */
export function capsule(a, b, r) {
  return {
    type: 'capsule', a, b, r,
    bbox: {
      minX: Math.min(a.x, b.x) - r, minY: Math.min(a.y, b.y) - r,
      maxX: Math.max(a.x, b.x) + r, maxY: Math.max(a.y, b.y) + r,
    },
  };
}

/**
 * @param {{x:number,y:number}} c
 * @param {number} r
 * @returns {Circle}
 */
export function circle(c, r) {
  return {
    type: 'circle', c, r,
    bbox: { minX: c.x - r, minY: c.y - r, maxX: c.x + r, maxY: c.y + r },
  };
}

/**
 * @param {{x:number,y:number}[]} pts
 * @returns {Poly}
 */
export function poly(pts) {
  return { type: 'poly', pts, bbox: polyBBox(pts) };
}

/**
 * 两个形状的净间距。≤0 表示接触或重叠。
 * @param {Shape} s1
 * @param {Shape} s2
 * @returns {number}
 */
export function shapeDist(s1, s2) {
  if (s1.type === 'capsule' && s2.type === 'capsule') {
    return segSegDist(s1.a, s1.b, s2.a, s2.b) - s1.r - s2.r;
  }
  if (s1.type === 'capsule' && s2.type === 'circle') {
    return ptSegDist(s2.c, s1.a, s1.b) - s1.r - s2.r;
  }
  if (s1.type === 'circle' && s2.type === 'capsule') {
    return ptSegDist(s1.c, s2.a, s2.b) - s1.r - s2.r;
  }
  if (s1.type === 'circle' && s2.type === 'circle') {
    return Math.hypot(s1.c.x - s2.c.x, s1.c.y - s2.c.y) - s1.r - s2.r;
  }
  if (s1.type === 'poly' && s2.type === 'poly') {
    return polyPolyDist(s1.pts, s2.pts);
  }
  // poly ↔ capsule / circle
  const p = s1.type === 'poly' ? s1 : s2;
  const o = s1.type === 'poly' ? s2 : s1;

  if (o.type === 'circle') {
    // 内部为负，外部为正；再减去圆的半径
    return ptPolySignedDist(p.pts, o.c) - o.r;
  }

  // capsule：先看线段是否穿过多边形（含端点在内），否则取边/顶点到线段的最小距离再减半径
  if (pointInPolygon(p.pts, o.a) || pointInPolygon(p.pts, o.b)) return -1e-3;
  let best = Infinity;
  for (let i = 0, n = p.pts.length; i < n; i++) {
    const e0 = p.pts[i];
    const e1 = p.pts[(i + 1) % n];
    const d = segSegDist(o.a, o.b, e0, e1);
    if (d < best) best = d;
    if (best <= 0) return -o.r;
    const dv = ptSegDist(e0, o.a, o.b);
    if (dv < best) best = dv;
  }
  return best - o.r;
}

/**
 * 把焊盘实化成形状。
 *
 * 假设（写在这里，也写进报告）：
 *  - RECT   ：[w, h, radius] → 圆角矩形（radius=0 时为直角）
 *  - ELLIPSE / OVAL ：[w, h] → 椭圆按 24 边形近似
 *  - POLYGON：绝对点流（导出时已换算成 mm），直接用
 *  - 其它未知类型 → 返回 null，由上层计入"未实化"并如实报告，不猜
 *
 * @param {any} pad
 * @returns {Shape|null}
 */
export function padToShape(pad) {
  if (Array.isArray(pad.polyAbsoluteMm) && pad.polyAbsoluteMm.length >= 3) {
    return poly(pad.polyAbsoluteMm);
  }
  const s = Array.isArray(pad.shapeMm) ? pad.shapeMm : [];
  const type = String(s[0] ?? '').toUpperCase();
  const w = typeof s[1] === 'number' ? s[1] : null;
  const h = typeof s[2] === 'number' ? s[2] : null;
  if (w === null || h === null || w <= 0 || h <= 0) return null;

  if (type === 'RECT') {
    const radius = typeof s[3] === 'number' ? s[3] : 0;
    return poly(rotatedRect(pad.x, pad.y, w, h, pad.rotation ?? 0, radius));
  }
  if (type === 'ELLIPSE' || type === 'OVAL') {
    if (Math.abs(w - h) < 1e-9) return circle({ x: pad.x, y: pad.y }, w / 2);
    return poly(rotatedEllipse(pad.x, pad.y, w / 2, h / 2, pad.rotation ?? 0));
  }
  return null;
}

/**
 * 以 (cx,cy) 为中心、旋转 rotationDeg 的圆角矩形点集。
 * @returns {{x:number,y:number}[]}
 */
export function rotatedRect(cx, cy, w, h, rotationDeg, radius = 0) {
  const hw = w / 2;
  const hh = h / 2;
  const rr = Math.min(radius, hw, hh);
  /** @type {{x:number,y:number}[]} */
  const local = [];
  if (rr <= 0) {
    local.push({ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh });
  } else {
    const arc = 8;
    const corners = [
      { cx: hw - rr, cy: -hh + rr, a0: -Math.PI / 2 },
      { cx: hw - rr, cy: hh - rr, a0: 0 },
      { cx: -hw + rr, cy: hh - rr, a0: Math.PI / 2 },
      { cx: -hw + rr, cy: -hh + rr, a0: Math.PI },
    ];
    for (const c of corners) {
      for (let i = 0; i <= arc; i++) {
        const a = c.a0 + (Math.PI / 2) * (i / arc);
        local.push({ x: c.cx + rr * Math.cos(a), y: c.cy + rr * Math.sin(a) });
      }
    }
  }
  const rad = (rotationDeg * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  return local.map((p) => ({ x: cx + p.x * cs - p.y * sn, y: cy + p.x * sn + p.y * cs }));
}

/**
 * 椭圆按 24 边形近似。
 * @returns {{x:number,y:number}[]}
 */
export function rotatedEllipse(cx, cy, rx, ry, rotationDeg) {
  const n = 24;
  const rad = (rotationDeg * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n;
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    pts.push({ x: cx + x * cs - y * sn, y: cy + x * sn + y * cs });
  }
  return pts;
}

/**
 * 图元所在的有效铜层集合。
 *
 * 语义：
 *  - 焊盘 layer=12（MULTI）→ 全部铜层（插件焊盘）
 *  - 过孔 → 全部铜层（当前不区分盲埋孔，写在假设里）
 *  - 走线/覆铜 → 自身层
 *  - 非铜层（丝印/阻焊等）→ 空集，不参与连通
 *
 * @param {any} prim
 * @param {number[]} copperLayers
 * @returns {number[]}
 */
export function primLayers(prim, copperLayers) {
  const ls = prim.layerIds ?? [];
  if (ls.includes(12)) return copperLayers.slice();
  return ls.filter((l) => copperLayers.includes(l));
}

/**
 * 把 IR 图元实化成 { shapes, layers }。
 * @param {any} prim
 * @param {number[]} copperLayers
 * @returns {{shapes: Shape[], layers: number[], unrealized?: string}}
 */
export function realizePrim(prim, copperLayers) {
  const layers = primLayers(prim, copperLayers);
  if (!layers.length) return { shapes: [], layers: [] };

  if (prim.kind === 'track') {
    if (!prim.points || prim.points.length < 2 || !(prim.width > 0)) return { shapes: [], layers, unrealized: 'track 缺几何' };
    return { shapes: [capsule(prim.points[0], prim.points[prim.points.length - 1], prim.width / 2)], layers };
  }
  if (prim.kind === 'via') {
    if (!(prim.diameter > 0)) return { shapes: [], layers, unrealized: 'via 缺直径' };
    return { shapes: [circle({ x: prim.x, y: prim.y }, prim.diameter / 2)], layers };
  }
  if (prim.kind === 'pad') {
    const s = padToShape(prim);
    if (!s) return { shapes: [], layers, unrealized: `pad 形状未实化: ${prim.shape?.[0] ?? '?'}` };
    return { shapes: [s], layers };
  }
  if (prim.kind === 'pour') {
    if (!prim.poly || prim.poly.length < 3) return { shapes: [], layers, unrealized: 'pour 多边形未解析' };
    return { shapes: [poly(prim.poly)], layers };
  }
  return { shapes: [], layers, unrealized: `未知图元类型 ${prim.kind}` };
}