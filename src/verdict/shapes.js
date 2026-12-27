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

import { EPS, ptSegDist, segSegDist } from '../geom/dist.js';
import { polyBBox, pointInPolygon, ptPolyEdgeDist, ptPolySignedDist, polygonBoundaryDistance, polygonClearance } from '../geom/poly.js';
import { segDistViaIndex } from '../geom/polyindex.js';

/** 接触判定的数值容差（mm）。小于它即视为已接触。 */
export const CONTACT_TOL = 1e-6;

/**
 * 同网铜之间"只差一点没连上"的量级阈值（mm）。
 *
 * 为什么不是 0：实测两块官方板存在 0.000853 mm 与 0.005613 mm 的同网缝隙（F52），
 * 图元都是精确几何（RECT / capsule），所以那不是近似误差，而是**版图上真的差几微米**。
 * 任何制造工艺都做不出 1µm 的分辨率，DRC 也不查同网间距，于是这类缝隙全程绿灯走到打样。
 *
 * 它只用于**同网**的近接触报告（microgaps），绝不用于异网短路判定——
 * 异网仍按 CONTACT_TOL 严格判接触，否则会造出一批假短路。
 */
export const MICROGAP_MM = 0.01;

/**
 * 断口"可疑带"上界（mm）：同网两块铜相距 ≤0.2 mm 时，既可能是我们算错，
 * 也可能是设计者故意留的空隙——所以单列一档给人工看，不并入"未布线"。
 *
 * 0.2 mm 来自语料实测：两族 407 个分歧里落在这一带的正好 2 个（0.150 / 0.170 mm），
 * 且都是"孤立焊盘 + 走线没走到"（F54）。它也是常见 8 mil 级走线间距的量级。
 */
export const NEAR_MISS_MM = 0.2;

/**
 * "两条走线端点重合、却分属不同层"的判定容差（mm）。
 *
 * 这是 `missing-via`（缺过孔）的判据：端点坐标一模一样（1 µm 内）、一层在 L1 一层在 L2、
 * 中间没有任何过孔。实测 `kicad-qa-issue16182` 的三个网络都是这个形态，
 * 其中两条端点坐标完全相同（(182.750, 106.500)）——只在二维上量间隙会被记成
 * "另一对同层图元差 1.8 mm"，把真正的原因遮住（F55）。
 *
 * 1 µm 比任何布线栅格都小两个数量级，只有"真的重合"才会命中。
 */
export const MISSING_VIA_TOL_MM = 0.001;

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
 * 带洞的区域：一块铜皮（外壳）挖掉若干洞。
 *
 * 为什么需要它：嘉立创 EDA 的**覆铜结果**（POURED）把反焊盘、孤岛挖空都用
 * "外壳环 + 内环"表达（实测：多环覆铜里小环全部落在大环内部，见 findings F22）。
 * 如果把每个环都当成独立的实心多边形，等于把反焊盘重新填成铜——
 * 一个 200V 焊盘会"陷进" PGND 覆铜 8 mm，这在真板上是不可能的数字。
 *
 * edgeRadius 是边界描边半径。外壳向外扩张，内孔向孔心收缩。
 *
 * @typedef {{type:'region', shells:{x:number,y:number}[][], holes:{x:number,y:number}[][], edgeRadius?:number, bbox:BBox}} Region
 */

/**
 * @param {{x:number,y:number}[][]} shells
 * @param {{x:number,y:number}[][]} [holes]
 * @param {number} [edgeRadius] 轮廓上的圆形光圈半径（mm）
 * @returns {Region}
 */
export function region(shells, holes = [], edgeRadius = 0) {
  let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const sh of shells) {
    const b = polyBBox(sh);
    bb = {
      minX: Math.min(bb.minX, b.minX), minY: Math.min(bb.minY, b.minY),
      maxX: Math.max(bb.maxX, b.maxX), maxY: Math.max(bb.maxY, b.maxY),
    };
  }
  if (edgeRadius > 0) {
    bb.minX -= edgeRadius; bb.minY -= edgeRadius;
    bb.maxX += edgeRadius; bb.maxY += edgeRadius;
    return { type: 'region', shells, holes, edgeRadius, bbox: bb };
  }
  return { type: 'region', shells, holes, bbox: bb };
}


// F208 仅在本次实化的区域上索引孔。按纵向区间分桶，原顺序不变，
// 边界两侧保留容差。候选仍逐一用完整轮廓判定，不能用包围盒代替避空。
const holeRows=new WeakMap();
function candidateHoles(r,p) {
  const holes=r.holes;
  if (holes.length<16 || !Number.isFinite(p.y)) return holes;
  let rows=holeRows.get(r);
  if (!rows || rows.holes!==holes || rows.size!==holes.length) {
    const boxes=holes.map(polyBBox);
    let min=Infinity, max=-Infinity;
    for (const box of boxes) {
      min=Math.min(min,box.minY); max=Math.max(max,box.maxY);
    }
    if (!(max>min) || !Number.isFinite(max-min)) return holes;
    const count=Math.min(128,Math.ceil(Math.sqrt(holes.length)*2));
    const step=(max-min)/count;
    const buckets=Array.from({length:count},()=>[]);
    const index=y=>Math.max(0,Math.min(count-1,Math.floor((y-min)/step)));
    for (let i=0;i<boxes.length;i++) {
      const box=boxes[i], lo=index(box.minY-2*EPS), hi=index(box.maxY+2*EPS);
      for (let j=lo;j<=hi;j++) buckets[j].push(holes[i]);
    }
    rows={holes,size:holes.length,index,buckets};
    holeRows.set(r,rows);
  }
  return rows.buckets[rows.index(p.y)];
}


/**
 * 点是否落在铜上（在外壳内、且不在任何洞里）。
 * @param {Region} r
 * @param {{x:number,y:number}} p
 */
export function regionContainsPoint(r, p) {
  if (r.edgeRadius) return regionDist(r, circle(p, 0)) <= r.edgeRadius;
  if (!r.shells.some((s) => pointInPolygon(s, p))) return false;
  for (const h of candidateHoles(r,p)) if (pointInPolygon(h, p)) return false;
  return true;
}

function capsuleEdgeGap(pts,o) {
  // 大多边形（覆铜填充）走边索引：等价于"逐边 segSegDist / ptSegDist 取最小"，
  // 但不再 O(顶点数)——实测 31323 顶点的覆铜上，这一步从 3.8 ms 降到微秒级。
  const fast = segDistViaIndex(pts, o.a, o.b);
  if (fast !== null) return fast - o.r;
  let best = Infinity;
  for (let i = 0, n = pts.length; i < n; i++) {
    const e0 = pts[i];
    const e1 = pts[(i + 1) % n];
    const d = segSegDist(o.a, o.b, e0, e1);
    if (d < best) best = d;
    if (best <= 0) return -o.r;
    const dv = ptSegDist(e0, o.a, o.b);
    if (dv < best) best = dv;
  }
  return best - o.r;
}

// F206 洞内净距必须量到完整的边。对连通图形，一个锚点在洞内且边界间正间距
// 才能判定整体避空。端点都在同一凹洞内的走线依然可能穿过中间的铜。
function holeGap(r,s) {
  const start=s.type==='circle'?s.c:s.type==='poly'?s.pts[0]:s.a;
  if (!start) return null;
  for (const h of candidateHoles(r,start)) {
    if (h.length<3 || !pointInPolygon(h,start)) continue;
    const gap=s.type==='circle'?ptPolyEdgeDist(h,s.c)-s.r:
      s.type==='poly'?polygonBoundaryDistance(h,s.pts):capsuleEdgeGap(h,s);
    if (gap>=0) return gap;
  }
  return null;
}

/**
 * 区域 ←→ 其它形状的净间距。≤0 表示接触（真正落在铜上或跨越铜边界）。
 * @param {Region} r
 * @param {Shape} other
 */
function regionDist(r, other) {
  // 1) 先按"外壳是实心的"算：>0 说明根本不挨着
  let solid = Infinity;
  for (const sh of r.shells) {
    // 单外壳已经有精确包围盒，避免每次测距重扫全部顶点。
    const shell = r.shells.length===1 ? { type:'poly', pts:sh, bbox:r.bbox } : poly(sh);
    const d = shapeDist(shell, other);
    if (d < solid) solid = d;
    if (solid <= CONTACT_TOL) break;
  }
  if (solid > CONTACT_TOL) return solid;

  // 2) 壳内仍需检查完整边界是否落入同一个洞。
  const gap=holeGap(r,other);
  if (gap!==null) return gap;
  // 3) 否则就是真的压在铜上 / 跨越了洞边界
  return -1e-3;
}

/**
 * 两个形状的净间距。≤0 表示接触或重叠。
 * @param {Shape|Region} s1
 * @param {Shape|Region} s2
 * @returns {number}
 */
export function shapeDist(s1, s2) {
  if (s1.type === 'region' && s2.type === 'region') {
    // 壳相交或内含时，再核对一方是否完全落入另一方的避空区。
    let best = Infinity;
    for (const a of s1.shells) for (const b of s2.shells) {
      let d = polygonClearance(a, b);
      if (d<=CONTACT_TOL) {
        const gapA=holeGap(s1,{type:'poly',pts:b});
        const gapB=holeGap(s2,{type:'poly',pts:a});
        d=Math.max(d,gapA??d,gapB??d);
      }
      if (d < best) best = d;
    }
    // 间隙先量到两条原始边（含孔边），再扣两边圆光圈半径。无需展开数十万条小线段。
    return best - (s1.edgeRadius ?? 0) - (s2.edgeRadius ?? 0);
  }
  if (s1.type === 'region') return regionDist(s1, s2) - (s1.edgeRadius ?? 0);
  if (s2.type === 'region') return regionDist(s2, s1) - (s2.edgeRadius ?? 0);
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
    return polygonClearance(s1.pts, s2.pts);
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
  return capsuleEdgeGap(p.pts,o);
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
 *  - 过孔 → 导入器给出的有效铜层，可能为部分层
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
 * 覆铜图元的几何来源：`filled` = 实际填充结果（POURED/FILL），`outline` = 只是轮廓。
 *
 * 这个字段决定"覆铜能不能当铜参与连通"（findings F15 / R07）：
 *   - 轮廓：引擎实际填铜时会为异网留反焊盘，轮廓里出现异网铜是正常的，
 *     拿轮廓当铜会把整块板算成短路；只能保守地不做结论。
 *   - 填充：这就是**厂里会做出来的铜**。它与异网铜接触就是真短路，必须合并。
 *
 * 上游（ir/pcbdoc、eda/exporter）应在图元上直接写 `geometrySource`；
 * 没写时按 `raw.from` 兜底推断，仍判断不了的记为 `unknown`。
 *
 * @param {any} prim
 * @param {'filled'|'outline'|'unknown'} [boardFallback]
 *        板级兜底：离线通道（`.epro2`）的覆铜只可能来自 POURED/FILL 填充结果，
 *        而仓库里早期的 IR 为了体积把 `raw` 字段裁掉了，只能靠这条兜底。
 * @returns {'filled'|'outline'|'unknown'}
 */
export function pourGeometrySource(prim, boardFallback = 'unknown') {
  if (prim?.kind !== 'pour') return 'unknown';
  if (prim.geometrySource === 'filled' || prim.geometrySource === 'outline' || prim.geometrySource === 'unknown') {
    return prim.geometrySource;
  }
  const from = String(prim.raw?.from ?? '').toUpperCase();
  if (from === 'POURED' || from === 'FILL' || from === 'FILLED') return 'filled';
  if (from === 'POUR' || from === 'REGION' || from === 'OUTLINE') return 'outline';
  // 带洞或带反焊盘环的覆铜只可能来自填充结果
  if (Array.isArray(prim.holes) && prim.holes.length) return 'filled';
  return boardFallback;
}

/**
 * 板级覆铜几何来源兜底。
 * @param {any} ir
 * @returns {'filled'|'outline'|'unknown'}
 */
export function boardPourSource(ir) {
  const ch = ir?.exportMeta?.channel;
  if (ch === 'epro2-offline') return 'filled';
  if (ch === 'editor') return 'outline';
  return 'unknown';
}

/**
 * 图元的**几何近似误差上界**（mm）—— 圆弧/椭圆折线化带来的确定性偏差。
 *
 * 为什么必须单独算：判定器拿到的是折线，折线是内接多边形，只可能把铜算"瘦"，
 * 于是间距被系统性高估。若不把这份高估作为误差界传下去，圆弧处的"间距够"结论
 * 是不成立的（审查 Q2）。这里的每一项都由图元参数解析算出，没有经验系数：
 *
 *   · track / pour：导入时按弦高容差离散，实际弦高记在 `approxErrMm`（F41）
 *   · pad ELLIPSE/OVAL 按 24 边形近似 → 偏差 ≤ ρmax·(1 − cos(π/24))，
 *     ρmax 取椭圆最大曲率半径 max(rx,ry)²/min(rx,ry)（保守）
 *   · pad RECT 圆角按 8 段/90° 近似 → 偏差 ≤ r·(1 − cos(π/32))
 *   · 其余（矩形、圆形焊盘、过孔、直线走线）为解析形状 → 0
 *
 * @param {any} prim
 * @param {number|null} [irFallbackMm] IR 级兜底（旧 IR 没有逐图元字段时用）；null 表示不猜
 * @returns {number|null} null = 无法界定
 */
export function primApproxErrMm(prim, irFallbackMm = null) {
  if (!prim || typeof prim !== 'object') return irFallbackMm;
  const own = typeof prim.approxErrMm === 'number' && Number.isFinite(prim.approxErrMm) ? prim.approxErrMm : null;
  const base = own ?? (typeof irFallbackMm === 'number' ? irFallbackMm : 0);
  let extra = 0;
  if (prim.kind === 'pad') {
    const s = Array.isArray(prim.shapeMm) ? prim.shapeMm : [];
    const type = String(s[0] ?? '').toUpperCase();
    const w = typeof s[1] === 'number' ? s[1] : 0;
    const h = typeof s[2] === 'number' ? s[2] : 0;
    if (type === 'OVAL' && prim.partsAbsMm?.length === 1 && prim.partsAbsMm[0]?.type === 'capsule') {
      return base; // KiCad 的直边与半圆端部已按精确胶囊实化
    }
    if ((type === 'ELLIPSE' || type === 'OVAL') && w > 0 && h > 0 && Math.abs(w - h) > 1e-9) {
      const rx = w / 2;
      const ry = h / 2;
      const rhoMax = (Math.max(rx, ry) ** 2) / Math.min(rx, ry);
      extra = rhoMax * (1 - Math.cos(Math.PI / 24));
    } else if (prim.padType==='np_thru_hole' && prim.raw?.npthRadiusMm>0 && type==='ELLIPSE' && w===h) {
      extra=w/2*(RING_FACTOR-1);
    } else if (type === 'RECT') {
      const radius = typeof s[3] === 'number' ? Math.min(s[3], w / 2, h / 2) : 0;
      if (radius > 0) extra = radius * (1 - Math.cos(Math.PI / 32));
    }
  }
  // 多边形覆盖自带的折线误差（例如异形焊盘点流本身就是数据，不加罚）
  return base + extra;
}

// F204 同心非金属化孔。外圆取外切正多边形、内孔取内接，避免离散后漏掉切线处的铜。
const RING_EDGES=256;
const RING_FACTOR=1/Math.cos(Math.PI/RING_EDGES);
function npthRing(outer,r) {
  const rim=(radius,phase)=>Array.from({length:RING_EDGES},(_,i)=>{
    const a=(2*i+phase)*Math.PI/RING_EDGES;
    return {x:outer.c.x+radius*Math.cos(a),y:outer.c.y+radius*Math.sin(a)};
  });
  return region([rim(outer.r*RING_FACTOR,1)],[rim(r,0)]);
}

/** 闭合铜图形的填充并上各条居中描边，描边端点为圆。 */
export function closedGraphicShapes({points,width,filled}) {
  const parts=filled ? [poly(points)] : [];
  if (width>0) {
    for (let i=0; i<points.length; i++) parts.push(capsule(points[i],points[(i+1)%points.length],width/2));
  }
  return parts;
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

  if (prim.kind==='copperRect') {
    if (prim.points?.length!==4 || typeof prim.filled!=='boolean' || !Number.isFinite(prim.width) ||
        prim.width<0 || (!prim.filled && !prim.width)) return {shapes:[],layers,unrealized:'铜矩形缺少几何或线宽'};
    return {shapes:closedGraphicShapes(prim),layers};
  }
  if (prim.kind === 'track' || (prim.kind === 'pour' && prim.stroke === true)) {
    if (!Array.isArray(prim.points) || prim.points.length < 2 || !Number.isFinite(prim.width) || !(prim.width > 0))
      return { shapes: [], layers, unrealized: prim.kind === 'pour' ? '覆铜描边缺几何' : 'track 缺几何' };
    // R08：多点走线必须**每对相邻点**都实化，不能只取首尾弦线。
    // 首尾弦线会把 L 形走线的拐点抹掉：拐点处接的焊盘判成不连通（假断路），
    // 而弦线两侧凭空多出来的铜又可能造成假短路。
    const r = prim.width / 2;
    const shapes = [];
    for (let i = 0; i < prim.points.length - 1; i++) {
      shapes.push(capsule(prim.points[i], prim.points[i + 1], r));
    }
    return { shapes, layers };
  }
  if (prim.kind === 'via') {
    if (!(prim.diameter > 0)) return { shapes: [], layers, unrealized: 'via 缺直径' };
    return { shapes: [circle({ x: prim.x, y: prim.y }, prim.diameter / 2)], layers };
  }
  if (prim.kind === 'pad') {
    // 并集焊盘（F64）：一个焊盘的铜可能是多个部件拼起来的（锚点 + 图元 + 线宽描边）。
    // 部件并集的净间距 == 各部件净间距的**最小值**，所以直接实化成多个形状即可，
    // 调用方本来就是"形状对取最小"的口径（connect/sweep/classify/repair 都是这么写的）。
    if (Array.isArray(prim.partsAbsMm) && prim.partsAbsMm.length) {
      const out = [];
      for (const q of prim.partsAbsMm) {
        const t = String(q?.type ?? '');
        if (t === 'circle' && q.r > 0) out.push(circle(q.c, q.r));
        else if (t === 'capsule' && q.r > 0) out.push(capsule(q.a, q.b, q.r));
        else if (t === 'poly' && Array.isArray(q.pts) && q.pts.length >= 3) out.push(poly(q.pts));
        // 部件坏了就整块焊盘报"未实化"：少一个部件的铜是**不可见**的错误方向，宁可报出来
        else return { shapes: [], layers, unrealized: `pad 部件未实化: ${t || '?'}` };
      }
      if (!out.length) return { shapes: [], layers, unrealized: 'pad 部件为空' };
      return { shapes: out, layers };
    }
    const s = padToShape(prim);
    if (s?.type==='circle' && prim.padType==='np_thru_hole' && prim.raw?.npthRadiusMm>0 && prim.raw.npthRadiusMm<s.r) {
      return {shapes:[npthRing(s,prim.raw.npthRadiusMm)],layers};
    }
    if (!s) return { shapes: [], layers, unrealized: `pad 形状未实化: ${prim.shape?.[0] ?? '?'}` };
    return { shapes: [s], layers };
  }
  if (prim.kind === 'teardrop') {
    return prim.poly?.length >= 3 ? {shapes:[poly(prim.poly)],layers} :
      {shapes:[],layers,unrealized:'泪滴多边形未解析'};
  }
  if (prim.kind === 'pour') {
    if (!prim.poly || prim.poly.length < 3) return { shapes: [], layers, unrealized: 'pour 多边形未解析' };
    const w = prim.edgeWidth === undefined ? 0 : prim.edgeWidth;
    if (!Number.isFinite(w) || w < 0) return { shapes: [], layers, unrealized: '覆铜边界线宽无效' };
    if (w || prim.holes?.length) return { shapes: [region([prim.poly], prim.holes ?? [], w / 2)], layers };
    return { shapes: [poly(prim.poly)], layers };
  }
  return { shapes: [], layers, unrealized: `未知图元类型 ${prim.kind}` };
}
