/**
 * 版图铜 ←→ 制造输出的**几何覆盖**检查（R14）。
 *
 * 为什么不能只看"贴上了就算对上"：`joinNetsOntoGerber` 判的是
 * "版图的这块铜与 Gerber 的某个连通体有没有接触"。一条 10 mm 的走线，
 * Gerber 里只画了 1 mm，两者当然接触——于是 matched=1、100%、对账 pass。
 * 但厂里会做出来的铜只有那 1 mm，另外 9 mm 是断的。
 *
 * **重叠不等于完整覆盖**，所以这里单独量一件事：
 *   版图铜上有多少比例的采样点，真的落在 Gerber 的铜里。
 *
 * 覆盖率的语义（写进报告，不含糊）：
 *   - 采样：走线沿线按 ≤0.2 mm 步长取点（含两端），圆取圆心与 8 个环上点，
 *     多边形取顶点、边中点和经验证的内部点。仅描述采样点，不能推断整块铜的面积或连续性。
 *   - 判据：采样点到 Gerber 铜的净间距 ≤ 0.02 mm，容差只用于采样。
 *   - 覆铜轮廓（编辑器通道）不参与：它不是真实铜的形状，覆盖率没有意义。
 *
 * 这是一个"缺铜"（Gerber 少画）检查。反向的"多铜"由对账里的
 * "制造输出里没有多余的跨网连接"承担。
 */

import { realizePrim, shapeDist, pourGeometrySource, boardPourSource } from '../verdict/shapes.js';
import { pointInPolygon, ptPolyEdgeDist } from '../geom/poly.js';
import { UniformGrid, suggestCellSize } from '../geom/grid.js';

/** 走线采样步长（mm）。0.2 mm 与常见线宽同量级，足以发现"整段缺失"与"截断"。 */
const SAMPLE_STEP_MM = 0.2;

/**
 * "算被覆盖"的距离容差（mm）。
 *
 * 为什么需要它：导出器把焊盘/光圈尺寸舍入到 Gerber 的坐标分辨率上，
 * 实测同一块焊盘的 IR 尺寸 1.4859×1.7272 与 Gerber 光圈 1.48501×1.72799 相差 ≤0.0009 mm，
 * 焊盘角点因此"差 0.4 µm 没压上"。用 0 容差会把这种舍入当成缺铜（实测 case4 有 179 个假报警）。
 * 容差内的微小缺口可能漏检，不能据此判定连通。
 */
const COVER_TOL_MM = 0.02;

// 顶点平均值可能落在凹口或避让孔里。备选点取在水平线穿过铜的最长一段中间。
// 扫描高度避开所有顶点，重复边（如往返的接缝）按奇偶规则处理。
function insideSample(shell,holes,average,stats) {
  const inside=p=>pointInPolygon(shell,p) && ptPolyEdgeDist(shell,p)>0 &&
    !holes.some(h=>pointInPolygon(h,p));
  if (inside(average)) return average;
  const rings=[shell,...holes];
  const ys=[...new Set(rings.flatMap(r=>r.map(p=>p.y)))].sort((a,b)=>a-b);
  let width=0,y;
  for (let i=1;i<ys.length;i++) {
    const span=ys[i]-ys[i-1];
    if (span>width) { width=span; y=ys[i-1]+span/2; }
  }
  const xs=[];
  for (const ring of rings) {
    for (let i=0;i<ring.length;i++) {
      const a=ring[i], b=ring[(i+1)%ring.length];
      if ((a.y>y)!==(b.y>y)) xs.push(a.x+(b.x-a.x)*(y-a.y)/(b.y-a.y));
    }
  }
  xs.sort((a,b)=>a-b);
  let longest=0,mid;
  for (let i=1;i<xs.length;i+=2) {
    const len=xs[i]-xs[i-1];
    if (len>longest) { longest=len; mid={x:xs[i-1]+len/2,y}; }
  }
  if (mid && inside(mid)) {
    stats.relocated++;
    return mid;
  }
  // 退化轮廓仍保留边界采样，但不伪造内部命中。
  stats.missing++;
  return null;
}

/**
 * 形状 → 采样点。
 * @param {any} s
 * @returns {{x:number,y:number}[]}
 */
function sampleShape(s,stats,holes=[]) {
  if (s.type === 'capsule') {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const len = Math.hypot(dx, dy);
    const n = Math.max(2, Math.ceil(len / SAMPLE_STEP_MM) + 1);
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : i / (n - 1);
      out.push({ x: s.a.x + dx * t, y: s.a.y + dy * t });
    }
    return out;
  }
  if (s.type === 'circle') {
    const out = [s.c];
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI * 2 * i) / 8;
      out.push({ x: s.c.x + Math.cos(a) * s.r * 0.9, y: s.c.y + Math.sin(a) * s.r * 0.9 });
    }
    return out;
  }
  if (s.type === 'poly') {
    const pts = s.pts;
    const out = pts.slice();
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      cx += a.x;
      cy += a.y;
    }
    const mid=insideSample(pts,holes,{x:cx/pts.length,y:cy/pts.length},stats);
    if (mid) out.push(mid);
    return out;
  }
  if (s.type === 'region') {
    const out = [];
    for (const sh of s.shells) out.push(...sampleShape({ type: 'poly', pts: sh },stats,s.holes));
    if (s.edgeRadius) {
      // 外沿和每个孔各取四个极点，在描边内部抽查。不能只在原始中心线上取样。
      for (const [i,ring] of [...s.shells, ...s.holes].entries()) {
        if (!ring.length) continue;
        for (const axis of ['x','y']) for (const dir of [-1,1]) {
          const p = ring.reduce((a,b) => dir*(b[axis]-a[axis])>0 ? b : a);
          const toward = i >= s.shells.length ? -dir : dir;
          out.push({...p, [axis]:p[axis] + toward * s.edgeRadius * .9});
        }
      }
    }
    return out;
  }
  return [];
}

/**
 * 计算版图铜被 Gerber 铜覆盖的比例。
 *
 * @param {any} ir
 * @param {any} g  `gerberConnectivity()` 的返回值（需要 board.prims 与 meta.copperLayerIds）
 * @param {{coverageMin?:number, stepMm?:number, topN?:number}} [opts]
 */
export function irCopperCoverage(ir, g, opts = {}) {
  const coverageMin = opts.coverageMin ?? 0.98;
  const pourFallback = boardPourSource(ir);
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  // Gerber 侧形状 + 网格
  /** @type {{shapes:any[], layers:number[], bbox:any}[]} */
  const gItems = [];
  for (const p of g.board.prims) {
    const r = realizePrim(p, g.meta.copperLayerIds);
    if (!r.shapes.length) continue;
    let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const s of r.shapes) {
      bb.minX = Math.min(bb.minX, s.bbox.minX); bb.minY = Math.min(bb.minY, s.bbox.minY);
      bb.maxX = Math.max(bb.maxX, s.bbox.maxX); bb.maxY = Math.max(bb.maxY, s.bbox.maxY);
    }
    gItems.push({ shapes: r.shapes, layers: r.layers, bbox: bb });
  }
  if (!gItems.length) {
    return { gerberShapes: 0, irPrimsChecked: 0, coverage: null, skipped: ['Gerber 里没有可实化的铜'] };
  }
  const grid = new UniformGrid(suggestCellSize(gItems.map((x) => x.bbox), 2));
  gItems.forEach((it, i) => grid.insert(i, it.bbox));

  /** 点是否落在 Gerber 铜上（净间距 ≤ 容差） */
  const covered = (pt, layer) => {
    const probe = { type: 'circle', c: pt, r: 0, bbox: { minX: pt.x, minY: pt.y, maxX: pt.x, maxY: pt.y } };
    for (const gi of grid.queryExpand(probe.bbox, COVER_TOL_MM)) {
      const it = gItems[gi];
      if (!it.layers.includes(layer)) continue;
      const {minX,minY,maxX,maxY} = it.bbox;
      if (pt.x < minX-COVER_TOL_MM || pt.x > maxX+COVER_TOL_MM ||
          pt.y < minY-COVER_TOL_MM || pt.y > maxY+COVER_TOL_MM) continue;
      for (const s of it.shapes) {
        if (shapeDist(s, probe) <= COVER_TOL_MM) return true;
      }
    }
    return false;
  };

  const perLayer = new Map();
  const offenders = [];
  let checked = 0;
  let totalSamples = 0;
  let totalCovered = 0;
  let lowCoveragePrims = 0;
  const skipped = [];
  let skippedOutlines = 0;
  const interiorSamples = {relocated:0,missing:0};

  for (const p of ir.prims ?? []) {
    if (!p.net) continue;
    if (p.kind === 'pour' && pourGeometrySource(p, pourFallback) !== 'filled') { skippedOutlines++; continue; }
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) continue;
    const pts = [];
    for (const s of r.shapes) pts.push(...sampleShape(s,interiorSamples));
    if (!pts.length) continue;

    // 多层图元（插件焊盘/过孔）逐层分别统计：在层 1 上有铜不代表层 2 上也有
    let worst = 1;
    const worstLayer = [];
    for (const layerId of r.layers) {
      let hit = 0;
      for (const pt of pts) if (covered(pt, layerId)) hit++;
      const cov = hit / pts.length;
      totalSamples += pts.length;
      totalCovered += hit;
      const row = perLayer.get(layerId) ?? { prims: 0, samples: 0, covered: 0, lowCoverage: 0 };
      row.prims++;
      row.samples += pts.length;
      row.covered += hit;
      if (cov < coverageMin) { row.lowCoverage++; worstLayer.push(layerId); }
      perLayer.set(layerId, row);
      if (cov < worst) worst = cov;
    }
    checked++;
    if (worst < coverageMin) lowCoveragePrims++;
    if (worst < coverageMin && (opts.topN ?? 20) > 0) {
      const bb = r.shapes[0].bbox;
      offenders.push({
        uid: p.uid, kind: p.kind, net: p.net,
        layerIds: worstLayer.length ? worstLayer : r.layers,
        coverage: +worst.toFixed(4),
        samples: pts.length,
        position: { x: +((bb.minX + bb.maxX) / 2).toFixed(4), y: +((bb.minY + bb.maxY) / 2).toFixed(4) },
      });
      offenders.sort((a,b) => a.coverage-b.coverage);
      if (offenders.length > (opts.topN ?? 20)) offenders.pop();
    }
  }

  if (interiorSamples.missing) skipped.push(`有 ${interiorSamples.missing} 个轮廓无法确认内部采样点，只核对边界。`);
  if (skippedOutlines) skipped.push(`覆铜轮廓或未确认填充 ${skippedOutlines} 个，不参与覆盖率`);

  const coverage = totalSamples ? totalCovered / totalSamples : null;
  return {
    check: 'ir-copper-covered-by-gerber',
    coverageMin,
    sampleStepMm: SAMPLE_STEP_MM,
    gerberShapes: gItems.length,
    irPrimsChecked: checked,
    samples: totalSamples,
    interiorSamples,
    covered: totalCovered,
    coverage: coverage === null ? null : +coverage.toFixed(6),
    lowCoveragePrims,
    perLayer: Object.fromEntries([...perLayer.entries()].sort((a, b) => a[0] - b[0])
      .map(([id, row]) => [id, {
        prims: row.prims,
        samples: row.samples,
        coverage: row.samples ? +(row.covered / row.samples).toFixed(6) : null,
        lowCoverage: row.lowCoverage,
      }])),
    offenders,
    skipped,
    note: '采样点命中率采用 ' + COVER_TOL_MM + ' mm 容差吸收光圈舍入。不能推断实际覆盖面积或连续性',
  };
}