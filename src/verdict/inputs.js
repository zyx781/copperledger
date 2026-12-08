/**
 * 判定类命令的**输入契约**。
 *
 * 为什么单独一个模块：R05 的教训是"空对象也能过门禁"。
 * 一个以诚实为前提的工具，最不能容忍的就是在最关键的门禁上，
 * 把"我没读懂输入"说成"没有违规"。
 *
 * 所以判定前先过两道闸：
 *   1. IR 形状与数值有效性（见 schema.validateIR，R06）
 *   2. DRC 报告是否为一次**完成的采集**（本模块）
 *
 * 任何一道不过 → 退出码 2（输入错误），绝不输出 pass。
 */

import { createHash } from 'node:crypto';

/** 明确表示"采集没完成"的状态值（小写比较）。出现即视为未完成。 */
const INCOMPLETE_STATES = new Set([
  'running', 'checking', 'pending', 'notchecked', 'not_checked', 'unchecked',
  'dirty', 'stale', 'canceled', 'cancelled', 'aborted',
]);

/**
 * 稳定序列化：键排序、无空格。用于计算输入指纹。
 * @param {any} v
 * @returns {string}
 */
export function canonicalJson(v) {
  const walk = (x) => {
    if (x === null || typeof x !== 'object') return JSON.stringify(x ?? null);
    if (Array.isArray(x)) return `[${x.map(walk).join(',')}]`;
    const keys = Object.keys(x).filter((k) => x[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${walk(x[k])}`).join(',')}}`;
  };
  return walk(v);
}

/**
 * 输入指纹（sha256 前 16 位十六进制）。写进报告，用于证明"这份结论对应这份输入"。
 * @param {any} v
 */
export function fingerprint(v) {
  return createHash('sha256').update(canonicalJson(v)).digest('hex').slice(0, 16);
}

/**
 * 校验 DRC 采集结果。返回问题列表，空数组表示可判定。
 *
 * 检查项（都对应一次真实踩过的坑）：
 *  - 是不是对象、有没有 violations 数组（R05：`{}` 曾直接 pass）
 *  - 每条判词有没有 errorType / position（否则归因必然瞎猜）
 *  - totalCount 与 violations.length 是否自洽（截断的报告不能当作全集）
 *  - drcState 是否表示"采集未完成"（跑到一半的结果不能当结论）
 *
 * @param {any} drc
 * @returns {string[]}
 */
export function validateDrcInput(drc) {
  const errs = [];
  if (!drc || typeof drc !== 'object' || Array.isArray(drc)) {
    return ['DRC 输入不是对象：需要 `copperledger drc` 或编辑器导出的判词报告 JSON'];
  }
  if (!Array.isArray(drc.violations)) {
    return [
      '输入缺少 violations 数组：这不像是判词报告' +
      '（若是 `{}` 或空文件，说明采集没跑或路径写错了）',
    ];
  }

  const n = drc.violations.length;
  if (typeof drc.totalCount === 'number' && drc.totalCount !== n) {
    errs.push(`报告被截断或自相矛盾：totalCount=${drc.totalCount}，实际 violations=${n}`);
  }
  if (typeof drc.totalCount !== 'number' && drc.totalCount !== null && drc.totalCount !== undefined) {
    errs.push(`totalCount 类型非法：${typeof drc.totalCount}`);
  }
  if (typeof drc.drcState === 'string' && INCOMPLETE_STATES.has(drc.drcState.toLowerCase())) {
    errs.push(`采集未完成（drcState=${drc.drcState}）：不能把中途结果当结论`);
  }

  let badPos = 0;
  let badType = 0;
  let badLayer = 0;
  for (let i = 0; i < n; i++) {
    const v = drc.violations[i];
    if (!v || typeof v !== 'object') { errs.push(`violations[${i}] 不是对象`); break; }
    if (typeof v.errorType !== 'string' || !v.errorType) badType++;
    const p = v.position;
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) badPos++;
    if (v.layerIds !== undefined && v.layerIds !== null && !Array.isArray(v.layerIds)) badLayer++;
  }
  if (badType) errs.push(`${badType} 条判词缺 errorType（字符串），无法归类`);
  if (badPos) errs.push(`${badPos} 条判词缺有效 position {x,y}（数值），无法与几何对齐`);
  if (badLayer) errs.push(`${badLayer} 条判词的 layerIds 不是数组`);
  return errs;
}

/**
 * 工程身份软校验：判词报告与 IR 是否来自同一块板。
 * 不做硬拒绝（字段在两条通道上不完全对称），但必须把不一致说出来。
 *
 * @param {any} ir @param {any} drc
 * @returns {string[]} 警告（不阻止判定）
 */
export function identityWarnings(ir, drc) {
  const out = [];
  const drcPcb = drc?.pcb?.name ?? drc?.pcb ?? null;
  if (typeof drcPcb === 'string' && ir?.project && drcPcb !== ir.project) {
    out.push(`DRC 来自 PCB「${drcPcb}」，IR 的工程名是「${ir.project}」——请确认是同一块板`);
  }
  if (drc?.checkedAt && ir?.exportedAt) {
    const dt = Math.abs(Date.parse(drc.checkedAt) - Date.parse(ir.exportedAt));
    if (Number.isFinite(dt) && dt > 60 * 60 * 1000) {
      out.push(`DRC 采集时间与 IR 导出时间相差 ${(dt / 3600000).toFixed(1)} 小时——两者可能不是同一版`);
    }
  }
  return out;
}