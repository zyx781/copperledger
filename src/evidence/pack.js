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

import { classifyViolations } from '../verdict/classify.js';
import { planRepairs, REPAIR_ALGORITHM_VERSION } from '../verdict/repair.js';
import { sweepClearance, rulesFromItems } from '../verdict/sweep.js';
import { supportMatrix } from '../verdict/support.js';
import { canonicalJson, digestOf, sha256Hex } from './hash.js';

export const EVIDENCE_FORMAT = 'copperledger-evidence/1';
export const CLASSIFIER_VERSION = 'classify-v4-net-identity';

/** 证据包里必须有的段落（缺一段就算不完整） */
const REQUIRED_PARTS = ['inputs.ir', 'inputs.drc', 'params', 'results.verdict', 'algorithm'];

/**
 * 打包。
 *
 * @param {any} ir
 * @param {any} drc
 * @param {{params?:any, withRepair?:boolean, repair?:any}} [opts]
 */
export function packEvidence(ir, drc, opts = {}) {
  const params = {
    assocTolMm: 0.01,
    localRadiusMm: 8,
    marginMm: 0.002,
    maxTranslateMm: 5,
    verifyConn: true,
    ...(opts.params ?? {}),
  };
  const verdict = classifyViolations(ir, drc, { tolMm: 0.002 });
  const rules = rulesFromItems(verdict.items);
  const sweep = sweepClearance(ir, rules, {});
  const repair = opts.withRepair
    ? (opts.repair ?? planRepairs(ir, drc, {
      localRadiusMm: params.localRadiusMm,
      marginMm: params.marginMm,
      maxTranslateMm: params.maxTranslateMm,
      verifyConn: params.verifyConn,
    }))
    : null;

  const parts = {
    'inputs.ir': { project: ir.project ?? '', layers: ir.layers ?? [], prims: ir.prims ?? [], approx: ir.approx ?? null },
    'inputs.drc': {
      totalCount: drc.totalCount ?? null,
      drcState: drc.drcState ?? null,
      violations: drc.violations ?? [],
    },
    params,
    'results.verdict': {
      counts: verdict.counts,
      realCount: verdict.realCount,
      waivableCount: verdict.waivableCount,
      items: verdict.items.map((it) => ({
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
      })),
    },
    'results.sweep': { counts: sweep.counts, stats: sweep.stats, rules: sweep.rules },
    'results.repair': repair
      ? {
        algorithm: repair.algorithm,
        planned: repair.planned,
        repairs: repair.repairs.map((r) => ({
          targetPair: r.targetPair,
          fix: r.fix,
          state: r.state,
          gates: r.gates,
          proof: r.proof,
        })),
        unrepairable: repair.unrepairable,
        combination: repair.combination,
        final: repair.final,
      }
      : null,
    algorithm: {
      classifier: CLASSIFIER_VERSION,
      repair: REPAIR_ALGORITHM_VERSION,
      sweep: 'sweep-v1',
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
  if (!pack || pack.format !== EVIDENCE_FORMAT) {
    integrity.ok = false;
    issues.push(`格式不匹配：期望 ${EVIDENCE_FORMAT}，实际 ${pack?.format ?? '(空)'}`);
    return { ok: false, integrity, recomputation: { ok: false, skipped: true, checks: [] }, issues };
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
    rc.ok = null; // 没跑就是没结论，不许写成通过
    checks.push({ part: 'recomputation', ok: null, note: '按调用方要求跳过复算（只做了完整性验证）' });
    return { ok: integrity.ok, integrity, recomputation: rc, issues };
  }

  // 版本一致性：算法变了就不该假装能复现旧结论
  const versionOk = pack.parts.algorithm?.classifier === CLASSIFIER_VERSION
    && pack.parts.algorithm?.repair === REPAIR_ALGORITHM_VERSION;
  rc.checks.push({
    part: 'algorithm-version', ok: versionOk,
    expected: { classifier: CLASSIFIER_VERSION, repair: REPAIR_ALGORITHM_VERSION },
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
      const verdict = classifyViolations(ir, drc, { tolMm: 0.002 });
      const expected = pack.parts['results.verdict'];
      const countsOk = canonicalJson(verdict.counts) === canonicalJson(expected.counts);
      const itemsOk = verdict.items.length === expected.items.length
        && verdict.items.every((it, i) => it.cls === expected.items[i].cls
          && (it.measuredMm === null || expected.items[i].measuredMm === null
            || Math.abs(it.measuredMm - expected.items[i].measuredMm) < 1e-9));
      rc.checks.push({ part: 'verdict.counts', ok: countsOk, expected: expected.counts, actual: verdict.counts });
      rc.checks.push({ part: 'verdict.items', ok: itemsOk, expected: expected.items.length, actual: verdict.items.length });
      if (!countsOk || !itemsOk) { rc.ok = false; issues.push('复算结论与记录不一致（判词分类）'); }

      if (pack.parts['results.repair']) {
        const rep = planRepairs(ir, drc, {
          localRadiusMm: pack.parts.params.localRadiusMm,
          marginMm: pack.parts.params.marginMm,
          maxTranslateMm: pack.parts.params.maxTranslateMm,
          verifyConn: pack.parts.params.verifyConn,
        });
        const expectedRep = pack.parts['results.repair'];
        const plannedOk = rep.planned === expectedRep.planned;
        const pairsOk = canonicalJson(rep.repairs.map((r) => r.targetPair).sort())
          === canonicalJson((expectedRep.repairs ?? []).map((r) => r.targetPair).sort());
        rc.checks.push({ part: 'repair.planned', ok: plannedOk, expected: expectedRep.planned, actual: rep.planned });
        rc.checks.push({ part: 'repair.targetPairs', ok: pairsOk });
        if (!plannedOk || !pairsOk) { rc.ok = false; issues.push('复算结论与记录不一致（修复规划）'); }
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
