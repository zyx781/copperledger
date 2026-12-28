/**
 * Gerber 几何 → "IR 形状" 的适配层。
 *
 * 目的很直接：**让制造输出的铜也能走一遍连通重建**。
 * 判定层只认 IR 图元（track / via / pad / pour），所以这里把 Gerber 的
 * flash / draw / region 翻译成同样的四种图元，之后 `buildConnectivity` 原样复用——
 * 同一套连通引擎，两种输入，结论才有可比性。
 *
 * ## 近似口径（必须一起读）
 *
 * | Gerber | 翻成 | 精确度 |
 * |---|---|---|
 * | flash，圆光圈 `C,d` | pad，`ELLIPSE d×d`（即圆） | 精确 |
 * | flash，矩形光圈 `R,w×h` | pad，`RECT` | 精确 |
 * | flash，长圆光圈 `O,w×h` | pad，`OVAL`（判定层按椭圆近似） | 两端略欠 |
 * | flash，正多边形 `P,d,n` | pad，`polyAbsoluteMm`（真正的 n 边形） | 精确 |
 * | flash，KiCad 四种模板 | pad，多边形或多边形与胶囊并集 | 逐元还原 |
 * | draw，圆光圈 | track，宽 = 直径 | 精确 |
 * | draw，矩形/长圆光圈 | track，宽 = max(w,h) | **近似**，会计数上报 |
 * | region（G36/G37） | pour，多边形 | 精确（面积按 shoelace） |
 *
 * 为保持几何验证独立，翻出来的图元 `net` 一律为空。
 * 连通性只看"铜连不连"，不看它自称是什么网。这正是我们要的角度。
 */


/**
 * 正多边形顶点（外接圆直径 d、边数 n、可选旋转角 rot 度）。
 * @param {number} x
 * @param {number} y
 * @param {number} d
 * @param {number} n
 * @param {number} rotDeg
 */
import { isMacroFlash } from './macros.js';
export function regularPolygon(x, y, d, n, rotDeg = 0) {
  const sides = Math.max(3, Math.round(n));
  const r = d / 2;
  const rot = (rotDeg * Math.PI) / 180;
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + (2 * Math.PI * i) / sides;
    pts.push({ x: x + r * Math.cos(a), y: y + r * Math.sin(a) });
  }
  return pts;
}

/**
 * 把一份已解析的 Gerber 翻成 IR 图元。
 *
 * @param {ReturnType<import('./parse.js').parseGerber>} g
 * @param {number} layerId 归属的 IR 铜层号
 * @returns {{prims:any[], meta:{flashes:number, draws:number, regions:number, approxDraws:number, approxFlashes:number, skipped:number}}}
 */
export function gerberToPrims(g, layerId) {
  /** @type {any[]} */
  const prims = [];
  const meta = { flashes: 0, draws: 0, regions: 0, approxDraws: 0, approxFlashes: 0, skipped: 0 };
  if (g.unconfirmedErasures) {
    meta.skipped=g.flashes.length+g.draws.length+g.regions.length;
    return {prims,meta};
  }
  let uid = 1;

  for (const [index,f] of g.flashes.entries()) {
    const ap = g.apertures.get(f.ap);
    if (!ap || ap.shape === 'MACRO') { meta.skipped++; continue; }
    const p = ap.params ?? [];
    /** @type {any} */
    const prim = {
      uid: uid++, id: `f${f.ap}@${f.x},${f.y}`, kind: 'pad', net: '',
      layerIds: [layerId], locked: false, x: f.x, y: f.y, rotation: 0,
    };
    if (isMacroFlash(ap)) {
      const pts=ap.points.map(q=>({x:f.x+q.x,y:f.y+q.y}));
      const r=ap.radius;
      prim.raw={macro:ap.name};
      if (r===0) prim.polyAbsoluteMm=pts;
      else if (pts.length===2) prim.partsAbsMm=[{type:'capsule',a:pts[0],b:pts[1],r}];
      else {
        // 中心多边形 + 四条带圆头的边，等价于四条矩形边和四个圆角。
        prim.partsAbsMm=[{type:'poly',pts},...pts.map((a,i)=>({
          type:'capsule',a,b:pts[(i+1)%pts.length],r,
        }))];
      }
    } else if (ap.shape === 'C') {
      const d = p[0] ?? 0;
      prim.shapeMm = ['ELLIPSE', d, d, 0];
    } else if (ap.shape === 'R') {
      prim.shapeMm = ['RECT', p[0] ?? 0, p[1] ?? 0, 0];
    } else if (ap.shape === 'O') {
      prim.shapeMm = ['OVAL', p[0] ?? 0, p[1] ?? 0, 0];
      meta.approxFlashes++;
    } else if (ap.shape === 'P') {
      const d = p[0] ?? 0;
      const n = p[1] ?? 3;
      const rot = p[2] ?? 0;
      prim.polyAbsoluteMm = regularPolygon(f.x, f.y, d, n, rot);
      prim.shapeMm = ['POLYGON', d, d, 0];
    }
    prim.raw={...prim.raw,plotLayer:layerId,flashIndex:index,
      netName:f.pad?.net ?? f.netName ?? null, ...(f.component ? {plotRef:f.component} : {}),
      ...(ap.viaPad && !f.component && f.netName ? {viaNet:f.netName} : {})};
    prims.push(prim);
    meta.flashes++;
  }

  for (const [index,d] of g.draws.entries()) {
    const ap = g.apertures.get(d.ap);
    if (!ap || ap.shape === 'MACRO' || isMacroFlash(ap)) { meta.skipped++; continue; }
    const p = ap.params ?? [];
    let width;
    if (ap.shape === 'C') width = p[0] ?? 0;
    else { width = Math.max(p[0] ?? 0, p[1] ?? 0); meta.approxDraws++; }
    if (!(width > 0)) { meta.skipped++; continue; }
    prims.push({
      uid: uid++, id: `d${d.ap}`, kind: 'track', net: '',
      layerIds: [layerId], locked: false,
      width,
      ...(ap.shape==='C' && p.length===1 && (d.component || d.netName) ?
        {raw:{component:d.component,netName:d.netName,drawIndex:index}} : {}),
      points: [{ x: d.a.x, y: d.a.y }, { x: d.b.x, y: d.b.y }],
    });
    meta.draws++;
  }

  for (const [index,r] of g.regions.entries()) {
    if (!r.pts || r.pts.length < 3) { meta.skipped++; continue; }
    prims.push({
      uid: uid++, id: 'region', kind: 'pour', net: '',
      layerIds: [layerId], locked: false,
      name: '', priority: 0,
      poly: r.pts,
      ...(r.planeZone || r.holes?.length ? {holes:r.holes??[],geometrySource:'filled'} : {}),
      ...(r.component || r.netName ? {raw:{component:r.component,netName:r.netName,regionIndex:index}} : {}),
    });
    meta.regions++;
  }

  return { prims, meta };
}