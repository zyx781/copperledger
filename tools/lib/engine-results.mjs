import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { validateDrcInput } from '../../src/verdict/inputs.js';
import { sha256Hex } from '../../src/evidence/hash.js';

/** 批处理必须明确指定 PCB。没有身份的 IR 不能用于续跑或对板。 */
export function boardUuid(irPath) {
  const uuid = JSON.parse(readFileSync(irPath, 'utf8'))?.exportMeta?.docUuid;
  if (typeof uuid !== 'string' || !uuid.trim()) throw new Error('IR 缺少 exportMeta.docUuid');
  return uuid;
}

/** 采集成功与设计通过 DRC 是两个判断。failed 也可以是完整报告。 */
export function checkEngineResult(report, expectedUuid) {
  const errors = validateDrcInput(report);
  if (errors.length) throw new Error(errors.join(' / '));
  if (report.ok !== true) throw new Error('引擎未确认采集成功');
  if (!Number.isSafeInteger(report.totalCount) || report.totalCount < 0) {
    throw new Error('totalCount 必须是非负整数');
  }
  if (!['passed', 'failed'].includes(report.drcState)) {
    throw new Error('未确认 DRC 已完成，状态为 ' + String(report.drcState));
  }
  const uuid = report.pcb?.uuid;
  if (typeof uuid !== 'string' || !uuid.trim()) throw new Error('DRC 缺少 pcb.uuid');
  if (expectedUuid && uuid !== expectedUuid) {
    throw new Error('板 UUID 不一致，IR 为 ' + expectedUuid + '，DRC 为 ' + uuid);
  }
  return report.totalCount;
}

export function inspectResult(path, expectedUuid, { fingerprint = false } = {}) {
  try {
    const report = JSON.parse(readFileSync(path, 'utf8'));
    const total = checkEngineResult(report, expectedUuid);
    return { total, digest: fingerprint && total > 0 ? sha256Hex(report.violations) : null };
  } catch (e) {
    return { total: null, reason: e.code === 'ENOENT' ? '尚无 DRC 文件' : e.message };
  }
}

/** 空数组没有区分度。相同非空明细仅提示复核，保留全部来源与原始条数。 */
export function summarizeReports(reports) {
  const byDigest = new Map();
  let total = 0;
  let largest = null;
  for (const { id, doneTotal: count, digest } of reports) {
    total += count;
    if (count && (!largest || count > largest.count)) largest = { id, count };
    if (!digest) continue;
    if (!byDigest.has(digest)) byDigest.set(digest, { ids: [], count });
    byDigest.get(digest).ids.push(id);
  }
  if (largest) largest.share = largest.count / total;
  return { total, largest, identicalViolations: [...byDigest.values()].filter(g => g.ids.length > 1) };
}

/** 全部检查通过才替换旧报告。写入中断时旧版仍可读。 */
export function saveEngineResult(path, report, expectedUuid) {
  checkEngineResult(report, expectedUuid);
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(report, null, 1), { flag: 'wx' });
    renameSync(tmp, path);
  } catch (e) {
    if (e.code !== 'EEXIST') {
      try { unlinkSync(tmp); } catch { /* 保留原始错误 */ }
    }
    throw e;
  }
}
