/**
 * 判词归因：把引擎给的每一条违规，翻译成"几何上到底发生了什么"。
 *
 * 输入：IR（几何真相）+ DRC 原始判词。输出：每条判词一个分类 + 可核验的证据。
 *
 * 四分类（不允许"其他"）：
 *   real-short        异网图元几何接触（净间距 ≤ 0）
 *   real-clearance    异网净间距 > 0 但小于要求值
 *   same-net-contact  同网接触或包含（工艺允许，可豁免）
 *   engine-noise      几何上找不到能解释该判词的关系，或实测间距已满足要求
 *
 * 单位：引擎报告的 clearance / minDistance 以 0.254 mm 为单位（findings F1）。
 * 这里统一换算成 mm 再比较，且**用独立几何测量复核**，不复用引擎的数字下结论。
 */

import { drcUnitsToMm } from '../ir/units.js';
import { realizePrim, shapeDist, CONTACT_TOL } from './shapes.js';

/** DRC 图元类型 → IR kind */
const TYPE_TO_KIND = {
  Track: 'track',
  Via: 'via',
  'SMD Pad': 'pad',
  'TH Pad': 'pad',
  Pad: 'pad',
  Region: 'pour',
  Pour: 'pour',
  Fill: 'pour',
};

export const CLASSES = ['real-short', 'real-clearance', 'same-net-contact', 'engine-noise', 'unexplained'];
export const NON_GEOMETRIC = ['connectivity', 'netlist-mismatch'];

/**
 * @typedef {Object} VerdictItem
 * @property {string} cls
 * @property {string} errorType
 * @property {string} rule
 * @property {{x:number,y:number}} positionMm
 * @property {number|null} requiredMm
 * @property {number|null} engineActualMm
 * @property {number|null} measuredMm
 * @property {string} evidence
 * @property {{uid:number,kind:string,net:string}|null} primA
 * @property {{uid:number,kind:string,net:string}|null} primB
 */

/**
 * @param {any} ir
 * @param {any} drc
 * @param {{tolMm?:number, searchRadiusMm?:number}} [opts]
 */
export function classifyViolations(ir, drc, opts = {}) {
  const tol = opts.tolMm ?? 0.002;
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  // 预实化所有图元（一次）
  const realized = [];
  for (const p of ir.prims ?? []) {
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) continue;
    let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const s of r.shapes) {
      bb.minX = Math.min(bb.minX, s.bbox.minX); bb.minY = Math.min(bb.minY, s.bbox.minY);
      bb.maxX = Math.max(bb.maxX, s.bbox.maxX); bb.maxY = Math.max(bb.maxY, s.bbox.maxY);
    }
    realized.push({ prim: p, shapes: r.shapes, layers: r.layers, bbox: bb });
  }

  /** 取位置附近、层匹配、类型匹配的候选 */
  const candidates = (pos, layers, kindHint, radius) => {
    const out = [];
    for (const e of realized) {
      if (kindHint && e.prim.kind !== kindHint) continue;
      if (layers.length && !e.layers.some((l) => layers.includes(l))) continue;
      const b = e.bbox;
      if (pos.x < b.minX - radius || pos.x > b.maxX + radius) continue;
      if (pos.y < b.minY - radius || pos.y > b.maxY + radius) continue;
      out.push(e);
    }
    return out;
  };

  const dist = (a, b) => {
    let d = Infinity;
    for (const s1 of a.shapes) for (const s2 of b.shapes) {
      const dd = shapeDist(s1, s2);
      if (dd < d) d = dd;
    }
    return d;
  };

  const items = [];
  for (const v of drc.violations ?? []) {
    const posRaw = v.position ?? { x: 0, y: 0 };
    // position 与图元同单位（mil → mm）。用原始坐标即可与 IR 对齐。
    const pos = { x: posRaw.x * 0.0254, y: posRaw.y * 0.0254 };
    const requiredMm = typeof v.clearance === 'number' ? +drcUnitsToMm(v.clearance).toFixed(6) : null;
    const engineActualMm = typeof v.minDistance === 'number' ? +drcUnitsToMm(v.minDistance).toFixed(6) : null;
    const layers = v.layerIds ?? [];
    const kindA = TYPE_TO_KIND[v.obj1Type ?? ''] ?? null;
    const kindB = TYPE_TO_KIND[v.obj2Type ?? ''] ?? null;

    if (v.errorType === 'No Connection') {
      items.push({
        cls: 'connectivity', errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        requiredMm: null, engineActualMm: null, measuredMm: null,
        primA: null, primB: null,
        evidence: `未连接类判词（${v.obj1Type ?? '?'}），需由连通重建裁决`,
      });
      continue;
    }

    // 非几何类判词（原理图网表与 PCB 网表不一致等）：没有几何可核验
    if (/netlist/i.test(String(v.errorType ?? '')) || String(v.obj1Type ?? '').includes('Netlist')) {
      items.push({
        cls: 'netlist-mismatch', errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        requiredMm: null, engineActualMm: null, measuredMm: null,
        primA: null, primB: null,
        evidence: '原理图网表与 PCB 网表不一致，属非几何类判词，需人工比对',
      });
      continue;
    }

    // 间距类：在位置上找一对图元
    const radius = Math.max((requiredMm ?? 0.1) * 3, 0.5);
    const cands = candidates(pos, layers, null, radius);
    const poolA = kindA ? cands.filter((c) => c.prim.kind === kindA) : cands;
    const poolB = kindB ? cands.filter((c) => c.prim.kind === kindB) : cands;

    /** @type {VerdictItem} */
    const item = {
      cls: 'unexplained', errorType: v.errorType, rule: v.ruleName ?? '',
      positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
      requiredMm, engineActualMm, measuredMm: null,
      primA: null, primB: null,
      evidence: '',
    };

    // 找出净间距最小的一对（必须两个不同图元）
    let best = null;
    for (const a of poolA) {
      for (const b of poolB.length ? poolB : cands) {
        if (a.prim.uid === b.prim.uid) continue;
        const d = dist(a, b);
        if (!best || d < best.d) best = { a, b, d };
      }
    }

    if (!best) {
      item.cls = 'unexplained';
      item.evidence = '判词坐标邻域内找不到可解释的图元对（可能是 IR 与判词不同版本、图元未实化，或位置语义不同）——不做任何断言';
      items.push(item);
      continue;
    }

    item.measuredMm = +best.d.toFixed(6);
    item.primA = { uid: best.a.prim.uid, kind: best.a.prim.kind, net: best.a.prim.net ?? '' };
    item.primB = { uid: best.b.prim.uid, kind: best.b.prim.kind, net: best.b.prim.net ?? '' };

    const sameNet = item.primA.net && item.primA.net === item.primB.net;
    const d = best.d;

    if (sameNet) {
      item.cls = 'same-net-contact';
      item.evidence = `同属网络 ${item.primA.net}，实测净间距 ${d.toFixed(4)} mm（同网接触属工艺允许）`;
    } else if (d <= CONTACT_TOL) {
      item.cls = 'real-short';
      item.evidence = `异网接触：${item.primA.net || '(无网)'} × ${item.primB.net || '(无网)'}，实测净间距 ${d.toFixed(4)} mm`;
    } else if (requiredMm !== null && d < requiredMm - tol) {
      item.cls = 'real-clearance';
      item.evidence = `异网间距不足：实测 ${d.toFixed(4)} mm < 要求 ${requiredMm.toFixed(4)} mm（${item.primA.net || '?'} × ${item.primB.net || '?'}）`;
    } else if (requiredMm !== null && d >= requiredMm - tol) {
      // 正向证据：几何实测已满足要求值
      item.cls = 'engine-noise';
      item.evidence = `实测净间距 ${d.toFixed(4)} mm ≥ 要求 ${requiredMm.toFixed(4)} mm，判词与几何不符`;
    } else {
      // 没有要求值可比，就不能断言是噪声
      item.cls = 'unexplained';
      item.evidence = `实测净间距 ${d.toFixed(4)} mm，但该判词未给出要求值，无法裁定`;
    }
    items.push(item);
  }

  const counts = {};
  for (const c of [...CLASSES, ...NON_GEOMETRIC]) counts[c] = 0;
  for (const it of items) counts[it.cls] = (counts[it.cls] ?? 0) + 1;

  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    engine: { total: drc.totalCount ?? null, violations: (drc.violations ?? []).length, state: drc.drcState ?? null },
    units: { drcBaseMm: 0.254, note: 'clearance / minDistance 均以 0.254mm 为单位，已换算为 mm' },
    counts,
    realCount: (counts['real-short'] ?? 0) + (counts['real-clearance'] ?? 0),
    waivableCount: (counts['same-net-contact'] ?? 0) + (counts['engine-noise'] ?? 0),
    items,
  };
}