/**
 * 回归对照：把两份判词报告 diff 开，回答一个问题——
 * **这次修改，修好了什么？又改坏了什么？**
 *
 * 为什么这是本项目最值钱的一层：
 *   "修好了"和"没改坏"是两件事。市面上所有工具只做前者。
 *
 * 匹配方式：判词同一性 = 错误类型 + 规则 + 层号 + 坐标（0.01 mm 网格）+ 图元类型对。
 * 不依赖引擎给的对象 id —— 因为那些 id 与图元 id 属两套命名空间（findings F2），
 * 换一次 DRC 就可能变，拿它做 diff 会得到满屏假变化。
 *
 * ## 门禁语义（R03 / R04 之后）
 *
 * 旧版只看"新增真实违规是否存在"，于是：
 *   - 同一条判词从 unexplained 变成 real-short → 结论仍是 PASS（R03）
 *   - 连通报告里短路 0→1 → 完全不影响结论（R04）
 * 这两条都会让 CI 在真正变坏时亮绿灯。
 *
 * 现在按**完整分类转移矩阵**判定，并把通道范围显式写进结论：
 *   fail        新增真实违规 / 任何类别 → 真实 / （严格）真实 → 非真实（当成修好但没修好）
 *               连通短路或断网数量增加
 *   incomplete  要求连通通道但没提供（`requireConn`）
 *   pass        以上都没有；同时写明"本次 PASS 覆盖了哪些通道"
 */

import { contactLabels, reviewCounts, contactWarnings } from './contactRisks.js';
import { assertConnReport, assertVerdictReport, checkSameIr, reportSource, fingerprint } from './inputs.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { REAL, WAIVABLE, NON_GEOMETRIC, PENDING } from './categories.js';

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * 判词同一性键。
 *
 * 为什么要把层号和图元类型放进键里：同一坐标上常同时存在走线-走线、
 * 焊盘-走线等多种违规。只按"类型 + 规则 + 坐标"做键，会把不同缺陷配成一对，
 * 于是差异表里出现"这条修好了、那条又坏了"的假变化。
 *
 * @param {any} item
 */
export function keyOf(item) {
  const p = item.positionMm ?? { x: 0, y: 0 };
  const layers = Array.isArray(item.layers) ? item.layers.slice().sort((a, b) => a - b).join('+') : '';
  const kinds = [item.primA?.kind ?? '', item.primB?.kind ?? ''].slice().sort().join('x');
  return `${item.errorType ?? ''}|${item.rule ?? ''}|L${layers}|${r2(p.x)}|${r2(p.y)}|${kinds}`;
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
 * 同键内部配对：先配"分类相同"的，再配剩下的。
 * 这样同一位置上的多条判词不会因为数组顺序而对错人。
 * @param {any[]} before @param {any[]} after
 */
function pairSameKey(before, after) {
  const bLeft = before.slice();
  const aLeft = after.slice();
  const same = [];
  const reclassified = [];
  for (let i = bLeft.length - 1; i >= 0; i--) {
    const b = bLeft[i];
    const j = aLeft.findIndex((a) => a.cls === b.cls);
    if (j < 0) continue;
    same.push({ before: b, after: aLeft[j] });
    bLeft.splice(i, 1);
    aLeft.splice(j, 1);
  }
  const n = Math.min(bLeft.length, aLeft.length);
  for (let i = 0; i < n; i++) reclassified.push({ before: bLeft[i], after: aLeft[i] });
  return { same, reclassified, onlyBefore: bLeft.slice(n), onlyAfter: aLeft.slice(n) };
}

/**
 * @typedef {Object} RegressOptions
 * @property {boolean} [strict]    真实 → 非真实（未裁定/可豁免）不得算"修好"（默认 true）
 * @property {boolean} [requireConn] 缺少连通报告时返回 incomplete（默认 false）
 */

/**
 * @param {any} before  verdict 报告（before 版本）
 * @param {any} after   verdict 报告（after 版本）
 * @param {any} [connBefore] 可选：before 的 conn 报告
 * @param {any} [connAfter]  可选：after 的 conn 报告
 * @param {RegressOptions} [opts]
 */
export function regress(before, after, connBefore, connAfter, opts = {}) {
  const strict = opts.strict !== false;
  const requireConn = opts.requireConn === true;

  assertVerdictReport(before, '--before');
  assertVerdictReport(after, '--after');
  const hasConn = connBefore != null || connAfter != null;
  const warnings = [];
  if (hasConn) {
    assertConnReport(connBefore, '--conn-before');
    assertConnReport(connAfter, '--conn-after');
    // 比较的是每一版内部的判词与连通来源。两版之间本来就允许不同。
    for (const [version, v, c] of [['before', before, connBefore], ['after', after, connAfter]]) {
      const warning = checkSameIr(reportSource(v), reportSource(c), `--${version} 与 --conn-${version}`);
      if (warning) warnings.push(warning);
    }
  }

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
    const p = pairSameKey(bList, aList);
    for (const s of p.same) same.push({ key: k, cls: s.after.cls, before: s.before, after: s.after });
    for (const s of p.reclassified) reclassified.push({ key: k, from: s.before.cls, to: s.after.cls, before: s.before, after: s.after });
    onlyInBefore.push(...p.onlyBefore);
    onlyInAfter.push(...p.onlyAfter);
  }
  for (const [k, aList] of aIdx) {
    if (bIdx.has(k)) continue;
    for (const it of aList) onlyInAfter.push(it);
  }

  const isReal = (it) => REAL.includes(it.cls);

  const fixed = onlyInBefore.filter(isReal);
  const introduced = onlyInAfter.filter(isReal);

  // 可豁免项的变化：不影响门禁，但要看得到
  const waivableAdded = onlyInAfter.filter((it) => WAIVABLE.includes(it.cls));
  const waivableRemoved = onlyInBefore.filter((it) => WAIVABLE.includes(it.cls));

  // 重新分类的两个方向
  const becameWaivable = reclassified.filter((x) => REAL.includes(x.from) && WAIVABLE.includes(x.to));
  // R03：只要"任何非真实类别 → 真实"，都算漏判被揭开
  const becameReal = reclassified.filter((x) => !REAL.includes(x.from) && REAL.includes(x.to));
  // 严格模式：真实 → 非真实（未裁定/可豁免）是"看起来好了"，不能算修好
  const becameUnresolved = reclassified.filter((x) => REAL.includes(x.from) && !REAL.includes(x.to));

  // 分类转移矩阵（from → to → 条数），随报告输出，便于一眼看完所有转移
  /** @type {Record<string, Record<string, number>>} */
  const transitions = {};
  for (const x of reclassified) {
    const row = transitions[x.from] ?? (transitions[x.from] = {});
    row[x.to] = (row[x.to] ?? 0) + 1;
  }

  const connDiff = hasConn
    ? {
      shorts: { before: connBefore.summary.shorts, after: connAfter.summary.shorts },
      openNets: { before: connBefore.summary.openNets, after: connAfter.summary.openNets },
      floating: { before: connBefore.summary.floating, after: connAfter.summary.floating },
      components: { before: connBefore.summary.components, after: connAfter.summary.components },
    }
    : null;

  /** 连通通道的退化（R04）：短路、断网和独立的铜层待核项分别比较 */
  const connRegressions = [];
  const missingChannels = [];
  if (connDiff) {
    const grew = (v) => typeof v.before === 'number' && typeof v.after === 'number' && v.after > v.before;
    const beforeCounts=reviewCounts(connBefore),afterCounts=reviewCounts(connAfter);
    for (const [key,label] of Object.entries(contactLabels)) {
      const a=beforeCounts[key], b=afterCounts[key];
      if (a===undefined && b===undefined) continue;
      connDiff[key]={before:a??null,after:b??null};
      if (a===undefined || b===undefined) {
        missingChannels.push(key);
        warnings.push(`${a===undefined?'修前':'修后'}缺少${label}数量，请以同一版本重建两份连通报告。`);
      } else if (b>a) connRegressions.push(`${label} ${a} → ${b}`);
    }
    for (const note of contactWarnings(connAfter)) warnings.push('修后'+note);
    if (grew(connDiff.shorts)) connRegressions.push(`短路 ${connDiff.shorts.before} → ${connDiff.shorts.after}`);
    if (grew(connDiff.openNets)) connRegressions.push(`断网 ${connDiff.openNets.before} → ${connDiff.openNets.after}`);
  }

  const countByClass = (list) => {
    const m = /** @type {Record<string, number>} */ ({});
    for (const it of list) m[it.cls] = (m[it.cls] ?? 0) + 1;
    return m;
  };

  /** 结论：先收集所有失败理由，再决定 */
  const failures = [];
  if (introduced.length) failures.push(`新增真实违规 ${introduced.length} 条`);
  if (becameReal.length) failures.push(`${becameReal.length} 条判词由非真实转为真实（原先漏判）`);
  if (strict && becameUnresolved.length) failures.push(`${becameUnresolved.length} 条真实违规转为未裁定/可豁免（不算修好）`);
  for (const c of connRegressions) failures.push(`连通退化：${c}`);

  if (!hasConn) missingChannels.push('connectivity');

  let verdict;
  if (failures.length) verdict = 'fail';
  else if (requireConn && missingChannels.length) verdict = 'incomplete';
  else verdict = 'pass';

  const report = {
    generatedAt: new Date().toISOString(),
    tool: { name: 'copperledger', version: reportVersion() },
    inputs: {
      before: { project: before.project ?? '', fingerprint: fingerprint(before), items: (before.items ?? []).length },
      after: { project: after.project ?? '', fingerprint: fingerprint(after), items: (after.items ?? []).length },
      connBefore: connBefore ? fingerprint(connBefore) : null,
      connAfter: connAfter ? fingerprint(connAfter) : null,
    },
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
      unresolved: (before.items ?? []).filter((i) => PENDING.includes(i.cls)).length +
        (after.items ?? []).filter((i) => PENDING.includes(i.cls)).length,
      nonGeometric: (before.items ?? []).filter((i) => NON_GEOMETRIC.includes(i.cls)).length +
        (after.items ?? []).filter((i) => NON_GEOMETRIC.includes(i.cls)).length,
      becameReal: becameReal.length,
      becameUnresolved: becameUnresolved.length,
      connRegressions: connRegressions.length,
    },
    transitions,
    scope: {
      judgement: true,
      connectivity: hasConn,
      missing: missingChannels,
      strict,
      note: hasConn
        ? '判词通道 + 连通通道：新增真实违规、漏判被揭开、未裁定冒充修好、短路、断网或待核铜接触增加，任一出现即 fail'
        : '仅判词通道：结论不覆盖连通性；要覆盖请同时提供 --conn-before / --conn-after',
    },
    verdict,
    failures,
    warnings,
    details: {
      fixed: fixed.slice(0, 50),
      introduced: introduced.slice(0, 50),
      becameReal: becameReal.slice(0, 50),
      becameWaivable: becameWaivable.slice(0, 50),
      becameUnresolved: becameUnresolved.slice(0, 50),
      onlyInAfterByClass: countByClass(onlyInAfter),
      onlyInBeforeByClass: countByClass(onlyInBefore),
    },
    connDiff,
  };
  report.stableDigest = stableDigest(report);
  return report;
}

/** 去掉时间戳后的稳定摘要：同样的输入必须给出同一个 digest（可写进 CI 基线） */
export function stableDigest(report) {
  const { generatedAt, inputs, ...rest } = /** @type {any} */ (report);
  void generatedAt;
  void inputs;
  return fingerprint(rest);
}

function reportVersion() {
  try {
    const p = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
    return JSON.parse(readFileSync(p, 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}
