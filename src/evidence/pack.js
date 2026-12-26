/**
 * 证据包（W4）：把一次判定/修复的**输入、参数、算法版本、结论、逐条证据**打进一个文件，
 * 让第三方不靠相信作者，只靠这个文件就能复算，并发现任何篡改。
 *
 * 这里刻意把两种能力分开，不许混着宣传（审查 §4 的要求）：
 *
 *   ① integrity verification（完整性验证）
 *      文件里每一段的 SHA-256 都算过、清单自身的摘要也对得上。
 *      它能回答："这份证据有没有被改过？"——**不能**回答"结论对不对"。
 *
 *   ② independent recomputation（独立复算）
 *      证据包内嵌了规范化几何与判词，verify 会在本地把判定（可选连修复规划）
 *      重跑一遍，与包里记录的结论逐条比对。
 *      它能回答："换一台机器、换一个人，能不能算出同样的结论？"
 *
 * 因此 `verify()` 的返回结构里这两块永远分开出现，任何一块没跑都必须写成
 * `skipped` 而不是"通过"。
 *
 * 已知边界（写进文档，不藏着）：
 *   · 复算用的是包内嵌的 IR/DRC 副本；如果原始输入本身就错了，复算只会复现同一个错误。
 *     这正是"输入指纹"存在的原因：指纹对不上就说明比较的不是同一份输入。
 *   · 修复规划是确定性的贪心搜索，参数字段（步长上限、邻域半径）必须一起入包，
 *     否则同输入不同参数会得出不同结论。
 */

import { classifyViolations, DEFAULT_ASSOC_TOL_MM } from '../verdict/classify.js';
import { planRepairs, REPAIR_ALGORITHM_VERSION } from '../verdict/repair.js';
import { sweepClearance, rulesFromItems } from '../verdict/sweep.js';
import { supportMatrix } from '../verdict/support.js';
import { canonicalJson, digestOf, sha256Hex } from './hash.js';

export const EVIDENCE_FORMAT = 'copperledger-evidence/1';
export const CLASSIFIER_VERSION = 'classify-v4-net-identity';
const SWEEP_VERSION = 'sweep-v1';

/** 证据包里必须有的段落（缺一段就算不完整） */
const REQUIRED_PARTS = ['inputs.ir', 'inputs.drc', 'params', 'results.verdict', 'results.sweep', 'algorithm'];

function verdictItem(it) {
  return {
    cls: it.cls,
    errorType: it.errorType,
    rule: it.rule,
    positionMm: it.positionMm,
    requiredMm: it.requiredMm,
    measuredMm: it.measuredMm,
    epsMm: it.epsMm ?? null,
    decision: it.decision ?? null,
    unresolvedReason: it.unresolvedReason ?? null,
    primA: it.primA,
    primB: it.primB,
    evidence: it.evidence,
  };
}

// 打包和复算都只向算法传入证据包明确支持的参数。
function classify(ir, drc, params) {
  if (!Number.isFinite(params.assocTolMm) || params.assocTolMm < 0) {
    throw new Error('assocTolMm 必须是非负有限数值');
  }
  return classifyViolations(ir, drc, { tolMm: 0.002, assocTolMm: params.assocTolMm });
}

function repairPlan(ir, drc, params) {
  const { assocTolMm, localRadiusMm, marginMm, maxTranslateMm, verifyConn } = params;
  return planRepairs(ir, drc, { assocTolMm, localRadiusMm, marginMm, maxTranslateMm, verifyConn });
}

function repairRecord(plan) {
  const { algorithm, planned, repairs, unrepairable, combination, final } = plan;
  return {
    algorithm, planned,
    repairs: repairs.map(({ targetPair, fix, state, gates, proof }) => ({ targetPair, fix, state, gates, proof })),
    unrepairable, combination, final,
  };
}

/**
 * 打包。
 *
 * @param {any} ir
 * @param {any} drc
 * @param {{params?:any, withRepair?:boolean, repair?:any}} [opts]
 */
export function packEvidence(ir, drc, opts = {}) {
  const params = {
    assocTolMm: DEFAULT_ASSOC_TOL_MM,
    localRadiusMm: 8,
    marginMm: 0.002,
    maxTranslateMm: 5,
    verifyConn: true,
    ...(opts.params ?? {}),
  };
  const verdict = classify(ir, drc, params);
  const rules = rulesFromItems(verdict.items);
  const sweep = sweepClearance(ir, rules, {});
  const repair = opts.withRepair ? (opts.repair ?? repairPlan(ir, drc, params)) : null;

  // 同板对象核验依赖两侧板号，板边与槽区判词还依赖原始轮廓和变换。
  // 只收录复算需要的导出信息，避免打包本地路径、日志或编辑器会话。
  const { channel, docUuid, copperLayers, arcSense, transform, pcbOnlyComponents, componentFootprints } = ir.exportMeta ?? {};
  const parts = {
    'inputs.ir': {
      project: ir.project ?? '', layers: ir.layers ?? [], prims: ir.prims ?? [], approx: ir.approx ?? null,
      ...(ir.outline && { outline: { poly: ir.outline.poly, polys: ir.outline.polys } }),
      ...(ir.copperLayers && { copperLayers: ir.copperLayers }),
      ...(ir.reviewGeometry && { reviewGeometry: ir.reviewGeometry }),
      ...(ir.exportMeta && { exportMeta: {
        channel, docUuid, copperLayers, arcSense, transform, pcbOnlyComponents, componentFootprints,
        ...(ir.exportMeta.pcb?.uuid && { pcb: { uuid: ir.exportMeta.pcb.uuid } }),
      } }),
    },
    'inputs.drc': {
      ...(drc.pcb?.uuid && { pcb: { uuid: drc.pcb.uuid } }),
      totalCount: drc.totalCount ?? null,
      drcState: drc.drcState ?? null,
      violations: drc.violations ?? [],
    },
    params,
    'results.verdict': {
      counts: verdict.counts,
      realCount: verdict.realCount,
      waivableCount: verdict.waivableCount,
      items: verdict.items.map(verdictItem),
    },
    'results.sweep': { counts: sweep.counts, stats: sweep.stats, rules: sweep.rules },
    'results.repair': repair ? repairRecord(repair) : null,
    algorithm: {
      classifier: CLASSIFIER_VERSION,
      repair: REPAIR_ALGORITHM_VERSION,
      sweep: SWEEP_VERSION,
      node: process.version,
    },
    support: supportMatrix(),
  };

  /** @type {{name:string, digest:string, bytes:number}[]} */
  const manifestParts = [];
  for (const [name, value] of Object.entries(parts)) {
    const d = digestOf(value);
    manifestParts.push({ name, digest: d.digest, bytes: d.bytes });
  }
  const manifest = {
    parts: manifestParts,
    digest: sha256Hex(manifestParts.map((p) => `${p.name}:${p.digest}`).join('\n')),
  };

  const pack = {
    format: EVIDENCE_FORMAT,
    createdAt: new Date().toISOString(),
    // 输入指纹：对**规范化后的**原始输入取摘要，用来确认"比较的是同一份输入"
    inputDigest: digestOf({ ir: parts['inputs.ir'], drc: parts['inputs.drc'] }).digest,
    parts,
    manifest,
  };
  pack.selfDigest = sha256Hex(canonicalJson({ ...pack, createdAt: null }));
  return pack;
}

/** 只记录首个差异，避免大板复算报告再复制全量判词。 */
function checkItems(expected, items) {
  const lengths = { part: 'verdict.items', expected: expected?.length, actual: items.length };
  if (!Array.isArray(expected) || expected.length !== items.length) return { ...lengths, ok: false };
  for (const [index, item] of items.entries()) {
    const record = expected[index];
    for (const [field, actual] of Object.entries(verdictItem(item))) {
      const value = record?.[field];
      // 未测量只能与未测量相符。仅有限数值之间允许原有的浮点误差。
      const match = field === 'measuredMm'
        ? (actual === null && value === null) ||
          (Number.isFinite(actual) && Number.isFinite(value) && Math.abs(actual - value) < 1e-9)
        : canonicalJson(actual) === canonicalJson(value);
      if (!match) return { part: 'verdict.items', ok: false, index, field, expected: value, actual };
    }
  }
  return { ...lengths, ok: true };
}

/**
 * 校验证据包。
 *
 * @param {any} pack
 * @param {{recompute?:boolean, allowVersionMismatch?:boolean}} [opts]
 * @returns {{ok:boolean, integrity:any, recomputation:any, issues:string[]}}
 */
export function verifyEvidence(pack, opts = {}) {
  const recompute = opts.recompute !== false;
  const issues = [];
  const checks = [];

  // ── ① 完整性 ──
  const integrity = { ok: true, checks, missingParts: [], tampered: [] };
  if (!pack || pack.format !== EVIDENCE_FORMAT || !pack.parts || !Array.isArray(pack.manifest?.parts)) {
    integrity.ok = false;
    issues.push(pack?.format !== EVIDENCE_FORMAT
      ? `格式不匹配：期望 ${EVIDENCE_FORMAT}，实际 ${pack?.format ?? '(空)'}`
      : '证据包缺少 parts 或 manifest.parts 清单');
    return { ok: false, integrity, recomputation: { ok: false, executed: false, skipped: false, checks: [] }, issues };
  }
  for (const name of REQUIRED_PARTS) {
    const seg = getSeg(pack.parts ?? {}, name);
    if (seg === undefined || seg === null) {
      integrity.missingParts.push(name);
      integrity.ok = false;
      issues.push(`缺少必需段落：${name}`);
    }
  }
  for (const p of pack.manifest?.parts ?? []) {
    const actual = digestOf(getSeg(pack.parts, p.name));
    const match = actual.digest === p.digest;
    checks.push({ part: p.name, ok: match, expected: p.digest, actual: actual.digest });
    if (!match) {
      integrity.ok = false;
      integrity.tampered.push(p.name);
      issues.push(`段落被篡改或损坏：${p.name}`);
    }
  }
  const manifestDigest = sha256Hex((pack.manifest?.parts ?? []).map((p) => `${p.name}:${p.digest}`).join('\n'));
  const manifestOk = manifestDigest === pack.manifest?.digest;
  checks.push({ part: 'manifest', ok: manifestOk, expected: pack.manifest?.digest, actual: manifestDigest });
  if (!manifestOk) {
    integrity.ok = false;
    integrity.tampered.push('manifest');
    issues.push('清单自身摘要不符（清单被改过）');
  }
  // 输入指纹：内嵌输入必须与记录的指纹一致（防止"换了输入但沿用旧结论"）
  const inputDigest = digestOf({ ir: pack.parts['inputs.ir'], drc: pack.parts['inputs.drc'] }).digest;
  const inputOk = inputDigest === pack.inputDigest;
  checks.push({ part: 'inputDigest', ok: inputOk, expected: pack.inputDigest, actual: inputDigest });
  if (!inputOk) {
    integrity.ok = false;
    issues.push('输入指纹不符：内嵌输入与记录不一致');
  }

  // ── ② 独立复算 ──
  const rc = { skipped: false, executed: true, ok: true, checks: [], algorithm: pack.parts.algorithm };
  if (!recompute) {
    rc.skipped = true;
    rc.executed = false;
    rc.ok = null; // 没跑就是没结论，不许写成通过
    checks.push({ part: 'recomputation', ok: null, note: '按调用方要求跳过复算（只做了完整性验证）' });
    return { ok: integrity.ok, integrity, recomputation: rc, issues };
  }

  // 版本一致性：算法变了就不该假装能复现旧结论
  const versionOk = pack.parts.algorithm?.classifier === CLASSIFIER_VERSION
    && pack.parts.algorithm?.repair === REPAIR_ALGORITHM_VERSION
    && pack.parts.algorithm?.sweep === SWEEP_VERSION;
  rc.checks.push({
    part: 'algorithm-version', ok: versionOk,
    expected: { classifier: CLASSIFIER_VERSION, repair: REPAIR_ALGORITHM_VERSION, sweep: SWEEP_VERSION },
    actual: pack.parts.algorithm,
  });
  if (!versionOk && !opts.allowVersionMismatch) {
    rc.ok = false;
    issues.push('算法版本不一致：证据包由旧版本生成，不能声称可复算当前结论');
  }

  if (integrity.ok && (versionOk || opts.allowVersionMismatch)) {
    // 用**内嵌**的输入重新算一遍（不读原始工程文件）
    const ir = pack.parts['inputs.ir'];
    const drc = pack.parts['inputs.drc'];
    try {
      const verdict = classify(ir, drc, pack.parts.params);
      const expected = pack.parts['results.verdict'];
      const compare = (part, recorded, actual) => {
        const ok = canonicalJson(recorded) === canonicalJson(actual);
        rc.checks.push({ part, ok, expected: recorded, actual });
        if (!ok) { rc.ok = false; issues.push(`复算结论与记录不一致（${part}）`); }
      };
      for (const field of ['counts', 'realCount', 'waivableCount']) {
        compare('verdict.' + field, expected[field], verdict[field]);
      }
      const itemCheck = checkItems(expected.items, verdict.items);
      rc.checks.push(itemCheck);
      if (!itemCheck.ok) {
        rc.ok = false;
        const location = itemCheck.field ? `第 ${itemCheck.index + 1} 条的 ${itemCheck.field}` : '条数';
        issues.push(`复算结论与记录不一致（判词${location}）`);
      }

      // 从本次复算的判词重建规则，不使用包内记录的扫描结果作为输入。
      const sweep = sweepClearance(ir, rulesFromItems(verdict.items), {});
      for (const field of ['counts', 'stats', 'rules']) {
        compare('sweep.' + field, pack.parts['results.sweep'][field], sweep[field]);
      }

      if (pack.parts['results.repair']) {
        const rep = repairRecord(repairPlan(ir, drc, pack.parts.params));
        const expectedRep = pack.parts['results.repair'];
        const plannedOk = rep.planned === expectedRep.planned;
        const pairsOk = canonicalJson(rep.repairs.map((r) => r.targetPair).sort())
          === canonicalJson((expectedRep.repairs ?? []).map((r) => r.targetPair).sort());
        rc.checks.push({ part: 'repair.planned', ok: plannedOk, expected: expectedRep.planned, actual: rep.planned });
        rc.checks.push({ part: 'repair.targetPairs', ok: pairsOk });
        // 相同的目标与条数也可对应不同的移动方案。核对改法、各步证据和组合结论。
        const changed = Object.keys(rep).filter(k => canonicalJson(rep[k]) !== canonicalJson(expectedRep[k]));
        rc.checks.push({ part: 'repair.details', ok: !changed.length, changed });
        if (!plannedOk || !pairsOk || changed.length) {
          rc.ok = false;
          issues.push(`复算结论与记录不一致（修复规划 ${changed.join('、')}）`);
        }
      }
    } catch (e) {
      rc.ok = false;
      issues.push(`复算过程出错：${e?.message ?? e}`);
    }
  } else {
    rc.ok = false;
    rc.executed = false;
    if (!integrity.ok) issues.push('完整性未通过，未进行复算');
  }

  return { ok: integrity.ok && rc.ok === true, integrity, recomputation: rc, issues };
}

function getSeg(obj, path) {
  // 段落名本身带点（'inputs.ir'、'results.verdict'），所以先用整名直取，
  // 取不到才按层级路径下钻。写成纯下钻会把所有带点的段落全判成"缺失"。
  if (obj != null && Object.prototype.hasOwnProperty.call(obj, path)) return obj[path];
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
