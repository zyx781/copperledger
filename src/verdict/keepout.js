/**
 * 禁布区（keepout）检查：铜有没有落在"禁止铺铜"区域里。
 *
 * 为什么单列一个模块：DRC 不一定会报（有的禁布区只在编辑器里约束布线行为，不产生判词），
 * 而它对"能不能打样"是硬约束。语言上它就是一句话：**这块铜不该在这里**。
 *
 * 判定方式（关键是"在哪一边采样"）：**在禁布区内部打网格，问每个点是不是落在铜上**。
 * 反过来（在铜上打点问是否在区域内）会漏掉"整块覆铜被区域整个包住"的情形——
 * 覆铜的顶点全在区域外、内部却被压住，第一版就是这么漏掉的。
 *
 * 口径与边界（写进 assumptions，也写进支撑矩阵的 limits）：
 *   - 只认 `regionType = PROHIBIT` 且 `prohibitType` 含 `COPPER`；
 *   - 实测该语义是"禁止**铺铜**"：官方 RA6E2 上按"全铜"判会得到 181 条违规，
 *     其中 31 条是整颗焊盘都在区域内（1370/1370 采样点在内）——那块板显然不是 31 颗焊盘全违规。
 *     所以默认 `scope='pour'`，要判走线/过孔/焊盘必须显式 `scope:'all'`，并在结论里写明语义未确认；
 *   - 采样判定不是精确多边形求交：小于步长的擦边可能漏判 → 结论只能用于"发现违规"，
 *     不能反证"没有违规"；
 *   - 区域 layerId=12（MULTI）对所有铜层生效；过孔按贯通柱处理（任一层命中即算）。
 */

import { polyBBox, pointInPolygon } from '../geom/poly.js';
import { realizePrim, primLayers, circle, shapeDist } from './shapes.js';

export const KEEPOUT_SAMPLE_MM = 0.05;
/** 单个区域最多采样点数（防止一个超大禁布区把整轮扫描拖死） */
const MAX_POINTS_PER_RING = 20000;

const bboxOverlap = (a, b) => !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);

/**
 * 在区域内部打网格点（只保留落在多边形内的点）。
 * 采样步长按面积自适应：区域太大就放大步长，保证点数不超过上限。
 */
function sampleInsideRing(ring, stepMm) {
  const box = polyBBox(ring);
  let step = stepMm;
  const area = (box.maxX - box.minX) * (box.maxY - box.minY);
  if (area / (step * step) > MAX_POINTS_PER_RING) {
    step = Math.sqrt(area / MAX_POINTS_PER_RING);
  }
  const nx = Math.max(1, Math.ceil((box.maxX - box.minX) / step));
  const ny = Math.max(1, Math.ceil((box.maxY - box.minY) / step));
  const pts = [];
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      const p = { x: box.minX + ((box.maxX - box.minX) * i) / nx, y: box.minY + ((box.maxY - box.minY) * j) / ny };
      if (pointInPolygon(ring, p)) pts.push(p);
    }
  }
  return { pts, step, box };
}

/** 点是否落在某个实化形状上（含边界）：用 0 半径圆与形状求距离 */
function pointOnShape(shape, p) {
  return shapeDist(circle(p, 0), shape) <= 0;
}

/**
 * @param {any} ir
 * @param {{stepMm?:number, topN?:number, scope?:'pour'|'all'}} [opts]
 */
export function checkKeepouts(ir, opts = {}) {
  const stepMm = opts.stepMm ?? KEEPOUT_SAMPLE_MM;
  const topN = opts.topN ?? 40;
  const scope = opts.scope ?? 'pour';
  const kinds = scope === 'all' ? ['track', 'via', 'pad', 'pour'] : ['pour'];

  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const keepouts = (ir.keepouts ?? []).filter((k) => k.polys?.length);

  // 每个区域先把"内部采样点"算好（一次，供所有图元复用）
  const prepared = keepouts.map((k) => ({
    ...k,
    rings: k.polys.map((ring) => sampleInsideRing(ring, stepMm)),
  }));

  const violations = [];
  let checkedPrims = 0;
  let skippedNoShape = 0;

  for (const prim of ir.prims ?? []) {
    if (!kinds.includes(prim.kind)) continue;
    checkedPrims++;
    const r = realizePrim(prim, copperLayers);
    const layers = primLayers(prim, copperLayers);
    if (!r.shapes.length) { skippedNoShape++; continue; }
    const primBox = r.shapes.reduce((acc, s) => ({
      minX: Math.min(acc.minX, s.bbox.minX), minY: Math.min(acc.minY, s.bbox.minY),
      maxX: Math.max(acc.maxX, s.bbox.maxX), maxY: Math.max(acc.maxY, s.bbox.maxY),
    }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

    for (const k of prepared) {
      if (!k.layerIds.some((l) => layers.includes(l))) continue;
      for (const ring of k.rings) {
        if (!bboxOverlap(primBox, ring.box)) continue;
        let inside = 0;
        let firstAt = null;
        for (const p of ring.pts) {
          if (p.x < primBox.minX || p.x > primBox.maxX || p.y < primBox.minY || p.y > primBox.maxY) continue;
          if (r.shapes.some((s) => pointOnShape(s, p))) {
            inside++;
            if (!firstAt) firstAt = { x: +p.x.toFixed(3), y: +p.y.toFixed(3) };
          }
        }
        if (!inside) continue;
        violations.push({
          kind: prim.kind,
          id: prim.id,
          net: prim.net ?? '',
          keepoutId: k.id,
          keepoutName: k.name,
          regionType: k.regionType,
          layerIds: k.layerIds.filter((l) => layers.includes(l)),
          pointsInside: inside,
          pointsTested: ring.pts.length,
          sampleStepMm: +ring.step.toFixed(4),
          at: firstAt,
        });
        break; // 同一区域命中一次即可
      }
    }
  }

  violations.sort((a, b) => b.pointsInside - a.pointsInside);
  const byKind = {};
  for (const v of violations) byKind[v.kind] = (byKind[v.kind] ?? 0) + 1;
  const byNet = {};
  for (const v of violations) if (v.net) byNet[v.net] = (byNet[v.net] ?? 0) + 1;

  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    summary: {
      keepouts: keepouts.length,
      keepoutsDeclared: (ir.keepouts ?? []).length,
      scope,
      checkedPrims,
      skippedNoShape,
      violations: violations.length,
      byKind,
      nets: Object.keys(byNet).length,
    },
    assumptions: [
      `判定范围 scope=${scope}：默认只判覆铜（prohibitType=COPPER 实测语义是"禁止铺铜"）`,
      `判定方式：在禁布区内部打网格（步长 ${stepMm}mm，超大区域自动放大以保证点数上限），问每个点是否落在铜上`,
      '这是采样判定，不是精确多边形求交：小于步长的擦边可能漏判 → 结论只能用于"发现违规"，不能反证"没有违规"',
      '只认 regionType=PROHIBIT 且 prohibitType 含 COPPER；约束区（CONSTRAINT）、禁过孔/禁器件语义未判',
      '区域 layerId=12（MULTI）对所有铜层生效；过孔按贯通柱处理（任一层命中即算）',
    ],
    violations: violations.slice(0, topN),
    topNets: Object.entries(byNet).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([net, count]) => ({ net, count })),
  };
}