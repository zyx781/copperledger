/**
 * 回归对照：把两份判词报告 diff 开，回答一个问题——
 * **这次修改，修好了什么？又改坏了什么？**
 *
 * 为什么这是本项目最值钱的一层：
 *   "修好了"和"没改坏"是两件事。市面上所有工具只做前者。
 *
 * 匹配方式：判词同一性 = 规则 + 错误类型 + 坐标（四舍五入到 0.01 mm）。
 * 不依赖引擎给的对象 id —— 因为那些 id 与图元 id 属两套命名空间（findings F2），
 * 换一次 DRC 就可能变，拿它做 diff 会得到满屏假变化。
 */

/** 需要处理的真实类别 */
const REAL = new Set(['real-short', 'real-clearance']);
/** 可豁免类别 */
const WAIVABLE = new Set(['same-net-contact', 'engine-noise']);
/** 非几何类别 */
const NON_GEOMETRIC = new Set(['connectivity', 'netlist-mismatch']);
/** 未裁定类别 */
const UNRESOLVED = new Set(['unexplained']);

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * 判词同一性键。
 * @param {any} item
 */
export function keyOf(item) {
  const p = item.positionMm ?? { x: 0, y: 0 };
  return `${item.errorType ?? ''}|${item.rule ?? ''}|${r2(p.x)}|${r2(p.y)}`;
}

/**
 * @param {any[]} items
 * @returns {Map<string, any[]>}
 */
function index(items) {
  /** @type {Map<string, any[]>} */
  const m = new Map();
  for (const it of items) {
    const k = keyOf(it);
    const arr = m.get(k);
    if (arr) arr.push(it); else m.set(k, [it]);
  }
  return m;
}

/**
 * @typedef {Object} RegressOptions
 * @property {number} [matchRadiusMm] 预留：目前按精确键匹配
 * @property {boolean} [includeConnectivity] 是否把 connectivity 类也纳入 diff（默认纳入统计但不作门禁）
 */

/**
 * @param {any} before  verdict 报告（before 版本）
 * @param {any} after   verdict 报告（after 版本）
 * @param {any} [connBefore] 可选：before 的 conn 报告
 * @param {any} [connAfter]  可选：after 的 conn 报告
 * @param {RegressOptions} [opts]
 */
export function regress(before, after, connBefore, connAfter, opts = {}) {
  // 输入形状是硬要求：拿 drc.json / ir.json 进来时，"items" 不存在，
  // 旧版会安静地得出「修好 0 / 新增 0 / PASS」——一个以诚实为前提的工具
  // 绝不能在最关键的门禁上对错误输入说 PASS。所以这里直接抛。
  const needItems = (doc, label) => {
    if (!doc || !Array.isArray(doc.items)) {
      throw new Error(
        `${label} 不像 verdict 报告：缺少 items 数组。` +
        'regress 的输入必须是 `copperledger verdict` 的产出，不是 drc.json / ir.json。',
      );
    }
  };
  needItems(before, '--before');
  needItems(after, '--after');

  const bIdx = index(before.items ?? []);
  const aIdx = index(after.items ?? []);

  const onlyInBefore = [];
  const onlyInAfter = [];
  const reclassified = [];
  const same = [];

  for (const [k, bList] of bIdx) {
    const aList = aIdx.get(k);
    if (!aList) {
      for (const it of bList) onlyInBefore.push(it);
      continue;
    }
    // 同键：按顺序配对，剩余算单边
    const n = Math.min(bList.length, aList.length);
    for (let i = 0; i < n; i++) {
      const b = bList[i];
      const a = aList[i];
      if (b.cls === a.cls) same.push({ key: k, cls: a.cls, before: b, after: a });
      else reclassified.push({ key: k, from: b.cls, to: a.cls, before: b, after: a });
    }
    for (let i = n; i < bList.length; i++) onlyInBefore.push(bList[i]);
    for (let i = n; i < aList.length; i++) onlyInAfter.push(aList[i]);
  }
  for (const [k, aList] of aIdx) {
    if (bIdx.has(k)) continue;
    for (const it of aList) onlyInAfter.push(it);
  }

  const isReal = (it) => REAL.has(it.cls);

  const fixed = onlyInBefore.filter(isReal);
  const introduced = onlyInAfter.filter(isReal);

  // 可豁免项的变化：不影响门禁，但要看得到
  const waivableAdded = onlyInAfter.filter((it) => WAIVABLE.has(it.cls));
  const waivableRemoved = onlyInBefore.filter((it) => WAIVABLE.has(it.cls));

  // 重新分类：从真实变可豁免 = 说明原先判错了；从可豁免变真实 = 说明原先漏了
  const becameWaivable = reclassified.filter((x) => REAL.has(x.from) && WAIVABLE.has(x.to));
  const becameReal = reclassified.filter((x) => WAIVABLE.has(x.from) && REAL.has(x.to));

  /** @type {any} */
  const conn = null;
  const connDiff = (connBefore && connAfter)
    ? {
      shorts: { before: connBefore.summary?.shorts ?? null, after: connAfter.summary?.shorts ?? null },
      openNets: { before: connBefore.summary?.openNets ?? null, after: connAfter.summary?.openNets ?? null },
      floating: { before: connBefore.summary?.floating ?? null, after: connAfter.summary?.floating ?? null },
      components: { before: connBefore.summary?.components ?? null, after: connAfter.summary?.components ?? null },
    }
    : null;

  const countByClass = (list) => {
    const m = /** @type {Record<string, number>} */ ({});
    for (const it of list) m[it.cls] = (m[it.cls] ?? 0) + 1;
    return m;
  };

  const report = {
    generatedAt: new Date().toISOString(),
    before: {
      project: before.project ?? '',
      total: (before.items ?? []).length,
      realCount: before.realCount ?? null,
      counts: before.counts ?? {},
    },
    after: {
      project: after.project ?? '',
      total: (after.items ?? []).length,
      realCount: after.realCount ?? null,
      counts: after.counts ?? {},
    },
    diff: {
      fixed: fixed.length,
      introduced: introduced.length,
      unchanged: same.length,
      reclassified: reclassified.length,
      waivableAdded: waivableAdded.length,
      waivableRemoved: waivableRemoved.length,
      unresolved: (before.items ?? []).filter((i) => UNRESOLVED.has(i.cls)).length +
        (after.items ?? []).filter((i) => UNRESOLVED.has(i.cls)).length,
      nonGeometric: (before.items ?? []).filter((i) => NON_GEOMETRIC.has(i.cls)).length +
        (after.items ?? []).filter((i) => NON_GEOMETRIC.has(i.cls)).length,
    },
    verdict: (introduced.length === 0 && becameReal.length === 0)
      ? 'pass' // 没有新增真实违规
      : 'fail',
    details: {
      fixed: fixed.slice(0, 50),
      introduced: introduced.slice(0, 50),
      becameReal: becameReal.slice(0, 50),
      becameWaivable: becameWaivable.slice(0, 50),
      onlyInAfterByClass: countByClass(onlyInAfter),
      onlyInBeforeByClass: countByClass(onlyInBefore),
    },
    connDiff,
  };
  void conn;
  void opts;
  return report;
}