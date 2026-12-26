/**
 * 全板间距扫描（G3 的执行体）。
 *
 * 为什么必须有它：DRC 报告是**旧几何的快照**。修补一个违规之后，报告里没有的
 * 新违规不会自己出现；而"只在被移动图元附近搜一搜"（局部扫描）漏掉的东西
 * 恰恰是最危险的（审查 Q1 的反例：走线整体平移，原违规消失、远处却新压上别的网络）。
 *
 * 所以：局部扫描只做候选筛选（G2），**全板扫描才是唯一终审（G3）**。
 *
 * 支持边界（必须一起看 docs/support-matrix.md）：
 *   支持   同层、异网的铜—铜净间距；接触判定
 *   不支持 跨层/孔壁/板边/丝印/阻焊规则；盲埋孔；覆铜重填
 *   未裁定 缺规则、跨阈值或覆铜填充状态未确认。原始几何判定另存 geometryState。
 *
 * 要求值从哪里来：只从 **DRC 报告**里学（同一网络对出现过的 clearance 值）。
 * 报告里没有的网络对 → `required=null` → 该对只能判接触/未裁定，绝不套默认间距。
 * 这是刻意的：套一个默认 0.102 mm 会凭空造出违规，也会凭空豁免。
 */

import { UniformGrid, suggestCellSize } from '../geom/grid.js';
import { boardPourSource, pourGeometrySource, primApproxErrMm, realizePrim, shapeDist, CONTACT_TOL } from '../verdict/shapes.js';
import { decideClearance, decisionToClass } from '../verdict/decision.js';
import { primLayers } from '../verdict/shapes.js';

/** 网络对的无序键 */
export const netPairKey = (a, b) => {
  const x = String(a ?? '');
  const y = String(b ?? '');
  return x <= y ? `${x}|${y}` : `${y}|${x}`;
};

/**
 * 从**已有判词的对象关联结果**里学"每个网络对的间距要求值"。
 *
 * 为什么从判词学而不是从规则表学：当前 IR 不带规则的网络类划分，只有一个
 * `clearance` 数字；而判定器已经为每条判词确定了对象对与网络名（classify 的
 * `primA/primB`），所以"GND × VCC_3.3V 要求 0.102 mm"这件事可以直接从证据里读出来。
 *
 * 学不到的网络对 → `required = null` → 该对只能判接触/未裁定。**绝不套默认值。**
 *
 * @param {{primA?:any, primB?:any, requiredMm?:number|null}[]} items
 * @returns {{requiredByNetPair: Map<string, number>, values: number[], learnedFrom: number}}
 */
export function rulesFromItems(items) {
  const requiredByNetPair = new Map();
  const values = [];
  let learnedFrom = 0;
  for (const it of items ?? []) {
    if (typeof it?.requiredMm !== 'number' || !it.primA || !it.primB) continue;
    learnedFrom++;
    values.push(it.requiredMm);
    const k = netPairKey(it.primA.net, it.primB.net);
    const cur = requiredByNetPair.get(k);
    // 同一网络对出现多个要求值时取**最大**（保守方向：宁可要求更严）
    requiredByNetPair.set(k, cur === undefined ? it.requiredMm : Math.max(cur, it.requiredMm));
  }
  return { requiredByNetPair, values, learnedFrom };
}

/**
 * 从 DRC 原始判词里学要求值（仅当报告自带网络名字段时可用；实测多数版本没有）。
 * 保留这个入口是为了将来引擎补上字段，不必改调用方。
 * @param {any} drc
 */
export function rulesFromDrc(drc) {
  const requiredByNetPair = new Map();
  const values = [];
  let learnedFrom = 0;
  for (const v of drc?.violations ?? []) {
    if (typeof v.clearance !== 'number') continue;
    const mm = +(v.clearance * 0.254).toFixed(6); // DRC 单位 → mm（findings F1）
    const n1 = v.obj1Net ?? v.net1 ?? null;
    const n2 = v.obj2Net ?? v.net2 ?? null;
    if (n1 === null || n2 === null) continue;
    learnedFrom++;
    values.push(mm);
    const k = netPairKey(n1, n2);
    requiredByNetPair.set(k, Math.max(requiredByNetPair.get(k) ?? 0, mm));
  }
  return { requiredByNetPair, values, learnedFrom };
}

/**
 * 网络对的要求值：报告里学到的优先；学不到就返回 null（→ unresolved）。
 *
 * `fallbackMm` 只用于**对照实验**（例如拿 KiCad 自己的 DRC 当尺子时，
 * 板子里没有网络类、只能显式给一个假设值）。产品路径不许传它——
 * 套一个默认间距会把"未裁定"变成"违规"，那是编数字。
 *
 * @param {{requiredByNetPair:Map<string,number>}} rules
 * @param {string} netA
 * @param {string} netB
 * @param {number|null} [fallbackMm]
 */
export function requiredForNetPair(rules, netA, netB, fallbackMm = null) {
  if (!netA || !netB) return null;
  const v = rules?.requiredByNetPair?.get(netPairKey(netA, netB));
  if (typeof v === 'number') return v;
  return typeof fallbackMm === 'number' ? fallbackMm : null;
}

/**
 * @typedef {Object} SweepFinding
 * @property {number} aUid
 * @property {number} bUid
 * @property {string} netA
 * @property {string} netB
 * @property {number} gapMm
 * @property {number} epsMm
 * @property {number|null} requiredMm
 * @property {'contact'|'safe'|'violation'|'unresolved'} state
 * @property {string} [geometryState] 未确认填充时，单独保留只按几何计算的结果
 * @property {string} cls   映射后的五类（unresolved → unexplained）
 * @property {string} pairKey
 */

/**
 * 全板扫描：枚举所有"共享铜层 + 异网 + 间距 ≤ maxGapMm"的图元对，逐对做三段判定。
 *
 * @param {any} ir
 * @param {{requiredByNetPair:Map<string,number>}} rules
 * @param {{maxGapMm?:number, assumedRequiredMm?:number, contactTolMm?:number, layerFilter?:number[]|null,
 *          irApproxMm?:number|null, limit?:number}} [opts]
 * @returns {{findings:SweepFinding[], counts:Record<string,number>, stats:any, rules:{executed:string[], uncovered:string[]}}}
 */
export function sweepClearance(ir, rules, opts = {}) {
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const irApprox = typeof ir.approx?.errMm === 'number' ? ir.approx.errMm : (opts.irApproxMm ?? null);
  const errOf = (prim) => primApproxErrMm(prim, irApprox);

  const pourFallback = boardPourSource(ir);
  /** @type {{uid:number, prim:any, shapes:any[], layers:number[], bbox:any, err:number|null, uncertainPour:boolean}[]} */
  const entries = [];
  const unrealized = [];
  for (const p of ir.prims ?? []) {
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) { unrealized.push({ uid: p.uid, kind: p.kind }); continue; }
    let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const s of r.shapes) {
      bb = {
        minX: Math.min(bb.minX, s.bbox.minX), minY: Math.min(bb.minY, s.bbox.minY),
        maxX: Math.max(bb.maxX, s.bbox.maxX), maxY: Math.max(bb.maxY, s.bbox.maxY),
      };
    }
    const uncertainPour = p.kind === 'pour' && pourGeometrySource(p, pourFallback) !== 'filled';
    entries.push({ uid: p.uid, prim: p, shapes: r.shapes, layers: r.layers, bbox: bb, err: errOf(p), uncertainPour });
  }

  // 未命中网络对规则时仍会采用假设间距，粗筛半径必须覆盖这两种判定值。
  const maxGap = opts.maxGapMm ?? Math.max(maxRequiredOf(rules), opts.assumedRequiredMm ?? 0) + 0.05;
  const contactTol = opts.contactTolMm ?? CONTACT_TOL;

  // 网格：把包围盒外扩 maxGap，这样能查到"间距 ≤ maxGap"但包围盒不相交的对象
  const boxes = entries.map((e) => ({
    minX: e.bbox.minX - maxGap, minY: e.bbox.minY - maxGap,
    maxX: e.bbox.maxX + maxGap, maxY: e.bbox.maxY + maxGap,
  }));
  const grid = new UniformGrid(suggestCellSize(boxes, Math.max(maxGap, 1)));
  entries.forEach((e, i) => grid.insert(i, boxes[i]));

  /** @type {SweepFinding[]} */
  const findings = [];
  let pairsChecked = 0;
  let pairsNear = 0;

  for (let i = 0; i < entries.length; i++) {
    const A = entries[i];
    if (A.err === null) continue; // 误差界未知：不参与（记进 stats.unresolvedPrims）
    for (const j of grid.query(boxes[i])) {
      if (!(j > i)) continue;
      const B = entries[j];
      if (B.err === null) continue;
      if (!A.layers.some((l) => B.layers.includes(l))) continue;
      if (!A.prim.net || !B.prim.net || A.prim.net === B.prim.net) continue; // 同网/无网不在间距规则内
      // 包围盒粗筛
      if (A.bbox.maxX + maxGap < B.bbox.minX || A.bbox.minX - maxGap > B.bbox.maxX) continue;
      if (A.bbox.maxY + maxGap < B.bbox.minY || A.bbox.minY - maxGap > B.bbox.maxY) continue;
      pairsChecked++;
      let d = Infinity;
      for (const s1 of A.shapes) {
        for (const s2 of B.shapes) {
          if (s1.bbox.maxX + maxGap < s2.bbox.minX || s1.bbox.minX - maxGap > s2.bbox.maxX) continue;
          if (s1.bbox.maxY + maxGap < s2.bbox.minY || s1.bbox.minY - maxGap > s2.bbox.maxY) continue;
          const dd = shapeDist(s1, s2);
          if (dd < d) d = dd;
          if (d <= contactTol) break;
        }
        if (d <= contactTol) break;
      }
      if (!(d <= maxGap)) continue;
      pairsNear++;
      const eps = (A.err ?? 0) + (B.err ?? 0) + 1e-9;
      const required = requiredForNetPair(rules, A.prim.net, B.prim.net, opts.assumedRequiredMm ?? null);
      const dec = decideClearance({ dHatMm: d, epsMm: eps, requiredMm: required, contactTolMm: contactTol });
      const pending = A.uncertainPour || B.uncertainPour;
      findings.push({
        aUid: A.prim.uid, bUid: B.prim.uid,
        netA: A.prim.net, netB: B.prim.net,
        gapMm: +d.toFixed(6), epsMm: eps, requiredMm: required,
        state: pending ? 'unresolved' : dec.state, cls: pending ? 'unexplained' : decisionToClass(dec),
        ...(pending ? {geometryState: dec.state, geometryReason: dec.reason} : {}),
        pairKey: `${A.prim.uid}|${B.prim.uid}`,
        reason: pending ? 'unconfirmed-pour' : dec.reason,
        unresolvedKind: pending ? 'pour-geometry' : dec.state === 'unresolved'
          ? (dec.reason === 'no-required' ? 'no-rule' : 'interval')
          : null,
      });
    }
  }

  const counts = { contact: 0, safe: 0, violation: 0, unresolved: 0 };
  for (const f of findings) counts[f.state] = (counts[f.state] ?? 0) + 1;
  const noRule = findings.filter((f) => f.unresolvedKind === 'no-rule').length;
  const interval = findings.filter((f) => f.unresolvedKind === 'interval').length;

  return {
    findings,
    counts,
    stats: {
      prims: (ir.prims ?? []).length,
      realized: entries.length,
      unrealized: unrealized.length,
      pairsChecked,
      pairsNear,
      maxGapMm: maxGap,
      unresolvedPrims: entries.filter((e) => e.err === null).length,
      noRule,
      intervalUnresolved: interval,
      pourUnresolved: findings.filter(f => f.unresolvedKind === 'pour-geometry').length,
      irApproxMm: irApprox,
    },
    rules: {
      executed: ['same-layer cross-net copper clearance', 'contact (cross-net)'],
      uncovered: ['cross-layer / hole-wall clearance', 'board-edge-to-copper', 'silkscreen / solder-mask', 'blind & buried vias'],
    },
  };
}

/** 报告里学到的最大要求值（决定搜索半径） */
function maxRequiredOf(rules) {
  let m = 0;
  for (const v of rules?.requiredByNetPair?.values() ?? []) m = Math.max(m, v);
  return m || 0.102;
}

export { primLayers };
