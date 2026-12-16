import { pendingCount, realCount } from './categories.js';
/**
 * DRC 判词的量化画像（F58）。
 *
 * 为什么需要它：DRC 报告给出的是 N 条判词，而工程上真正要回答的是
 * **这 N 条到底长什么样**——是均匀分布在全板（系统性问题），还是集中在少数几个网络/区域
 * （局部设计问题）？间距余量是"差一点点"还是"整个走错层"？
 *
 * 所以这里不重复做几何计算：输入是 `classifyViolations()` 的完整结果——那条链已经把
 * **本地实测间距**算出来了（`measuredMm`），量化只是对这些既有事实做聚合。
 * 这一点很重要：量化**不引入新的判定**，它只是把已判定的东西排好队。
 *
 * 三个维度：
 *   1. 构成：按判词类别 / errorType / 规则 / 网络 / 层计数与占比
 *   2. 余量：实测间距 ÷ 要求值 的分档直方图（"擦边"与"差得远"是两种病）
 *   3. 空间：按网格统计集中度（找出热点区域）+ 单网络 TopN + 最危险 TopN
 *
 * 边界（必须与结论一起读）：
 *   · 只统计几何类判词；`connectivity` / `netlist-mismatch` 是非几何类，单列不参与余量
 *   · 余量比依赖 DRC 的 `requiredMm`；没有要求值（判词里没写）的不进直方图
 *   · 空间热点是**统计**，不是"这块区域有问题"的结论——元件密集区天然判词多
 */

/** 空间统计的默认网格边长（mm） */
export const DEFAULT_GRID_MM = 10;

/**
 * 余量分档。用 `实测值 ÷ 要求值`，因为不同规则的要求值差一个数量级（0.1 vs 0.5 mm），
 * 直接拿绝对值分档会把"小间距规则"全塞进第一档。
 */
export const MARGIN_BINS = [
  { id: 'contact', label: '已接触（实测 ≤ 0）', test: (r) => r <= 0 },
  { id: 'lt25', label: '<25% 要求值', test: (r) => r > 0 && r < 0.25 },
  { id: '25-50', label: '25–50%', test: (r) => r >= 0.25 && r < 0.5 },
  { id: '50-75', label: '50–75%', test: (r) => r >= 0.5 && r < 0.75 },
  { id: '75-90', label: '75–90%（临界）', test: (r) => r >= 0.75 && r < 0.9 },
  { id: '90-100', label: '90–100%（擦边）', test: (r) => r >= 0.9 && r < 1 },
  { id: 'ge100', label: '≥100%（实测已达标，需复核）', test: (r) => r >= 1 },
];

const toNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 分位数（线性插值；空数组返回 null） */
function quantile(sorted, q) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const topN = (map, n, keyName) => [...map.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, n)
  .map(([k, v]) => ({ [keyName]: k, count: v }));

/**
 * 板框面积（mm²）。IR 里没有现成字段，就按板框多边形用鞋带公式算——
 * 只用于"每 1000 mm² 多少条判词"这个密度指标，不参与任何判定。
 */
function outlineAreaMm2(ir) {
  const direct = toNum(ir?.boardAreaMm2) ?? toNum(ir?.outline?.areaMm2) ?? toNum(ir?.board?.areaMm2);
  if (direct !== null && direct > 0) return direct;
  const p = ir?.outline?.poly;
  if (!Array.isArray(p) || p.length < 3) return null;
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    if (!a || !b) return null;
    s += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(s) / 2;
  return Number.isFinite(area) && area > 0 ? +area.toFixed(2) : null;
}

/**
 * @param {any} verdict `classifyViolations()` 的返回值
 * @param {{ir?: any, gridMm?: number, topN?: number, worstN?: number}} [opts]
 */
export function quantifyDrc(verdict, opts = {}) {
  const gridMm = opts.gridMm ?? DEFAULT_GRID_MM;
  const nTop = opts.topN ?? 10;
  const nWorst = opts.worstN ?? 10;
  const items = verdict?.items ?? [];
  const ir = opts.ir ?? null;

  const nonGeometric = new Set(['connectivity', 'netlist-mismatch', 'constraint-review']);
  const geom = items.filter((it) => !nonGeometric.has(it.errorType) && !nonGeometric.has(it.cls));
  const nonGeom = items.filter((it) => nonGeometric.has(it.errorType) || nonGeometric.has(it.cls));

  // --- 1. 构成 ---
  const byErrorType = new Map();
  const byRule = new Map();
  const byClass = new Map();
  const netCount = new Map();
  const netWorst = new Map(); // net → 最小余量（mm，负数表示已接触）
  for (const it of geom) {
    const et = it.errorType ?? '(未标注)';
    byErrorType.set(et, (byErrorType.get(et) ?? 0) + 1);
    const rule = it.rule ?? '(未标注)';
    byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
    byClass.set(it.cls ?? '?', (byClass.get(it.cls ?? '?') ?? 0) + 1);
    // 判词涉及的两个网络都计数：一条判词意味着这两个网络之间有问题
    for (const side of [it.primA?.net, it.primB?.net]) {
      if (!side) continue;
      netCount.set(side, (netCount.get(side) ?? 0) + 1);
      const m = toNum(it.measuredMm);
      const r = toNum(it.requiredMm);
      const slack = m === null || r === null ? null : m - r;
      if (slack !== null) {
        const cur = netWorst.get(side);
        if (cur === undefined || slack < cur) netWorst.set(side, slack);
      }
    }
  }

  // --- 2. 余量 ---
  const ratios = [];
  const binCount = new Map(MARGIN_BINS.map((b) => [b.id, 0]));
  let noRequirement = 0;
  for (const it of geom) {
    const m = toNum(it.measuredMm);
    const r = toNum(it.requiredMm);
    if (m === null) continue;
    if (r === null || r === 0) { noRequirement++; continue; }
    const ratio = m / r;
    ratios.push(ratio);
    const bin = MARGIN_BINS.find((b) => b.test(ratio)) ?? MARGIN_BINS[MARGIN_BINS.length - 1];
    binCount.set(bin.id, (binCount.get(bin.id) ?? 0) + 1);
  }
  const sorted = ratios.slice().sort((a, b) => a - b);

  // --- 3. 空间 ---
  const cells = new Map();
  const areaMm2 = outlineAreaMm2(ir);
  for (const it of geom) {
    const pos = it.positionMm;
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
    const gx = Math.floor(pos.x / gridMm);
    const gy = Math.floor(pos.y / gridMm);
    const key = `${gx},${gy}`;
    cells.set(key, (cells.get(key) ?? 0) + 1);
  }
  const cellList = [...cells.entries()]
    .map(([k, n]) => {
      const [gx, gy] = k.split(',').map(Number);
      return { x0Mm: gx * gridMm, y0Mm: gy * gridMm, count: n };
    })
    .sort((a, b) => b.count - a.count);
  const inTop3 = cellList.slice(0, 3).reduce((a, c) => a + c.count, 0);

  // --- 最危险的那几条（余量最小；同网判词排后面——那是工艺允许的接触，不是间距风险） ---
  const worst = geom
    .filter((it) => toNum(it.measuredMm) !== null)
    .map((it) => {
      const m = toNum(it.measuredMm);
      const r = toNum(it.requiredMm);
      const netA = it.primA?.net ?? '';
      const netB = it.primB?.net ?? '';
      return {
        netA, netB,
        sameNet: !!netA && netA === netB,
        measuredMm: m, requiredMm: r,
        slackMm: m !== null && r !== null ? +(m - r).toFixed(6) : null,
        cls: it.cls, errorType: it.errorType ?? '', rule: it.rule ?? '',
        positionMm: it.positionMm ?? null,
      };
    })
    .sort((a, b) => {
      if (a.sameNet !== b.sameNet) return a.sameNet ? 1 : -1;
      const sa = a.slackMm === null ? Infinity : a.slackMm;
      const sb = b.slackMm === null ? Infinity : b.slackMm;
      return sa - sb;
    })
    .slice(0, nWorst);

  const totalGeom = geom.length;
  const pct = (n) => (totalGeom ? +(n / totalGeom).toFixed(4) : null);

  return {
    generatedAt: new Date().toISOString(),
    project: verdict?.project ?? '',
    totals: {
      all: items.length,
      geometric: totalGeom,
      nonGeometric: nonGeom.length,
      engineReported: verdict?.engine?.total ?? null,
    },
    /** 几何复核对引擎判词的态度：支持 / 否定 / 未裁定 */
    crossCheck: {
      supported: realCount(verdict?.counts),
      contradicted: (verdict?.counts?.['engine-noise'] ?? 0) + (verdict?.counts?.['same-net-contact'] ?? 0),
      unresolved: pendingCount(verdict?.counts),
      note: 'supported=本地几何确认违规；contradicted=本地几何认为没问题（引擎噪声/同网接触）；unresolved=缺少裁定依据或几何已复算但需要人工复核',
    },
    byClass: topN(byClass, 20, 'cls').map((x) => ({ ...x, share: pct(x.count) })),
    byErrorType: topN(byErrorType, nTop, 'errorType').map((x) => ({ ...x, share: pct(x.count) })),
    byRule: topN(byRule, nTop, 'rule'),
    margins: {
      basis: '实测间距 ÷ 要求值（不同规则的要求值差一个数量级，必须归一）',
      samples: ratios.length,
      noRequirement,
      min: sorted.length ? +sorted[0].toFixed(4) : null,
      p10: sorted.length ? +quantile(sorted, 0.1).toFixed(4) : null,
      median: sorted.length ? +quantile(sorted, 0.5).toFixed(4) : null,
      p90: sorted.length ? +quantile(sorted, 0.9).toFixed(4) : null,
      bins: MARGIN_BINS.map((b) => ({ id: b.id, label: b.label, count: binCount.get(b.id) ?? 0 })),
    },
    spatial: {
      gridMm,
      occupiedCells: cellList.length,
      totalCells: cellList.length,
      hotspots: cellList.slice(0, nTop),
      top3Share: totalGeom ? +(inTop3 / totalGeom).toFixed(4) : null,
      areaMm2,
      per1000Mm2: areaMm2 ? +((totalGeom / areaMm2) * 1000).toFixed(2) : null,
    },
    nets: {
      distinct: netCount.size,
      top: topN(netCount, nTop, 'net').map((x) => ({
        ...x,
        worstSlackMm: netWorst.has(x.net) ? +netWorst.get(x.net).toFixed(6) : null,
      })),
    },
    worst,
    notes: [
      '量化不引入新判定：数据全部来自 classifyViolations 的逐条结果（含本地实测间距）',
      '非几何类判词（connectivity / netlist-mismatch）单列，不参与余量与时序统计',
      '空间热点是统计，不是"这块区域有问题"——元件密集区天然判词多',
      `每 ${gridMm} mm 一格；per1000mm² 需要 IR 里有板框面积，没有则为 null`,
    ],
  };
}