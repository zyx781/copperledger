/**
 * Gerber 几何 → 面积 / 包围盒 / 图元计数（制造输出侧）。
 *
 * 与 IR 侧的实化规则**故意分开实现**：两套独立算出来的面积互相印证才有意义，
 * 共用一份代码只会一起错。
 *
 * ⚠️ 面积是"图元面积之和"，**没有做重叠扣除**：两块铜叠在一起会被算两次。
 * 这与 IR 侧口径一致（IR 也是按图元算），所以对比仍然成立；但绝对面积不能当真实铜面积用。
 */

/**
 * 光圈在**闪一次**时的面积（mm²）。
 * @param {{shape:string, params:number[], diameter?:number, points?:{x:number,y:number}[], radius?:number}|undefined} ap
 */
export function flashArea(ap) {
  if (!ap) return { area: 0, approximated: false };
  const p = ap.params ?? [];
  switch (ap.shape) {
    case 'JLC_MACRO':
    case 'KICAD_MACRO': {
      // 圆角宏是凸轮廓沿边外扩再加整圆。长圆用往返两段的周长。
      const {points, radius} = ap;
      let perimeter=0;
      for (const [i,a] of points.entries()) {
        const b=points[(i+1)%points.length];
        perimeter+=Math.hypot(a.x-b.x,a.y-b.y);
      }
      return {area:polyArea(points)+radius*perimeter+Math.PI*radius*radius,approximated:false};
    }
    case 'C': {
      const d = p[0] ?? 0;
      return { area: Math.PI * (d / 2) ** 2, approximated: false };
    }
    case 'R': {
      const [w = 0, h = 0] = p;
      return { area: w * h, approximated: false };
    }
    case 'O': {
      const [w = 0, h = 0] = p;
      const s = Math.min(w, h);
      const l = Math.max(w, h);
      return { area: s * (l - s) + Math.PI * (s / 2) ** 2, approximated: false };
    }
    case 'P': {
      const [d = 0, n = 0] = p;
      const sides = n >= 3 ? n : 0;
      if (!sides) return { area: 0, approximated: true };
      return { area: (sides / 2) * (d / 2) ** 2 * Math.sin((2 * Math.PI) / sides), approximated: false };
    }
    default:
      return { area: 0, approximated: true };
  }
}

/**
 * 光圈沿一条线段**扫过**的面积（mm²）。
 *
 * 圆光圈：`d·L + π(d/2)²`（矩形 + 两个半圆），这是精确值。
 * 矩形/长圆光圈：用 `L·max(w,h) + w·h` 近似（真实是矩形沿线段扫出的六边形），
 * 会计入 approximated，报告里会点名。
 *
 * @param {{shape:string, params:number[]}|undefined} ap
 * @param {number} len 线段长度
 */
export function drawArea(ap, len) {
  if (!ap) return { area: 0, approximated: true };
  const p = ap.params ?? [];
  if (ap.shape === 'C') {
    const d = p[0] ?? 0;
    return { area: d * len + Math.PI * (d / 2) ** 2, approximated: false };
  }
  const [w = 0, h = 0] = p;
  return { area: len * Math.max(w, h) + w * h, approximated: true };
}

/**
 * 多边形面积（绝对值，shoelace）。
 * @param {{x:number,y:number}[]} pts
 */
export function polyArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/**
 * 汇总一份已解析的 Gerber：面积、bbox、各类计数与"近似"次数。
 * @param {ReturnType<import('./parse.js').parseGerber>} g
 */
export function summarizeGerber(g) {
  let areaFlash = 0;
  let areaDraw = 0;
  let areaRegion = 0;
  let approxFlash = 0;
  let approxDraw = 0;

  for (const f of g.flashes) {
    const r = flashArea(g.apertures.get(f.ap));
    areaFlash += r.area;
    if (r.approximated) approxFlash++;
  }
  for (const d of g.draws) {
    const len = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y);
    const r = drawArea(g.apertures.get(d.ap), len);
    areaDraw += r.area;
    if (r.approximated) approxDraw++;
  }
  let teardrops=0, areaDrop=0;
  for (const r of g.regions) {
    const a=polyArea(r.pts);
    areaRegion += a;
    for(const hole of r.holes??[])areaRegion-=polyArea(hole);
    if (r.teardrop) { teardrops++; areaDrop+=a; }
  }

  return {
    flashes: g.flashes.length,
    draws: g.draws.length,
    regions: g.regions.length,
    ...(g.stats?.textHoles?{textHoles:g.stats.textHoles,rawRegions:g.stats.regions}:{}),
    ...(g.stats?.planeZones?{planeZones:g.stats.planeZones,planeHoles:g.stats.planeHoles,rawRegions:g.stats.regions}:{}),
    areaFlashMm2: +areaFlash.toFixed(4),
    areaDrawMm2: +areaDraw.toFixed(4),
    areaRegionMm2: +areaRegion.toFixed(4),
    ...(teardrops ? {teardrops,areaTeardropMm2:+areaDrop.toFixed(4)} : {}),
    areaTotalMm2: +(areaFlash + areaDraw + areaRegion).toFixed(4),
    approximated: { flashes: approxFlash, draws: approxDraw },
    bbox: g.bbox,
    unsupported: g.unsupported,
    stats: g.stats,
  };
}