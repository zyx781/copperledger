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
import { CLASSES, NON_GEOMETRIC, REAL } from './categories.js';

const verdictClasses = new Set([...CLASSES, ...NON_GEOMETRIC]);

/** report 与 regress 共用。报告缺行、错列时不能把差额当作修复。 */
export function assertVerdictReport(doc, label) {
  const invalid = (reason) => {
    throw new Error(`${label} 不是 verdict 报告（${reason}），请用 copperledger verdict 重新生成。`);
  };
  if (!Array.isArray(doc?.items)) invalid('缺少 items 数组');
  const bad = doc.items.findIndex(it => !verdictClasses.has(it?.cls));
  if (bad >= 0) invalid(`items[${bad}].cls 缺失或未知`);
  if (doc.engine?.violations !== undefined && doc.engine.violations !== doc.items.length) {
    invalid('engine.violations 与 items 条数不符');
  }
  if (doc.realCount !== undefined && doc.realCount !== doc.items.filter(it => REAL.includes(it.cls)).length) {
    invalid('realCount 与真实违规条数不符');
  }
}

/** 四项都要实际读到。缺失的短路数不能参与前后比较。 */
export function assertConnReport(doc, label) {
  for (const [key,detail,legacy] of [
    ['pendingPourContacts',doc?.pourInteraction?.pendingPairs,doc?.pourInteraction?.uncertain],
    ['multiNetGraphics',doc?.multiNetGraphics,undefined],
    ['unnamedPadContacts',doc?.unnamedPadContacts,undefined],
    ['splitPads',doc?.splitPads,undefined],
    ['pendingPourStrokes',undefined,undefined],
    ['pendingPlaneLayers',undefined,undefined],
  ]) {
    const count=doc?.summary?.[key];
    const supplied=[count,legacy].filter(n=>n!==undefined);
    if (supplied.some(n=>!Number.isSafeInteger(n)||n<0) || new Set(supplied).size>1 ||
        (detail!==undefined && (!Array.isArray(detail) || detail.length!==supplied[0]))) {
      throw new Error(`${label} 的 ${key} 数量无效或与明细不符，请重新生成 conn 报告。`);
    }
  }
  for (const key of ['shorts', 'openNets', 'floating', 'components']) {
    const n = doc?.summary?.[key];
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new Error(`${label} 不是 conn 报告（summary.${key} 必须是非负整数），请用 copperledger conn 重新生成。`);
    }
  }
}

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

/** 同板不同版本也会共用 UUID，因此需要对照生成报告时的整份 IR。 */
export function irSource(ir) {
  return { fingerprint: fingerprint(ir), prims: ir.prims.length, project: ir.project };
}

/** 旧版 conn 报告没有 inputs，至少还能比对工程名和图元数。 */
export function reportSource(report) {
  return {
    fingerprint: report.inputs?.ir?.fingerprint,
    prims: report.inputs?.ir?.prims ?? report.summary?.prims,
    project: report.project,
  };
}

/** 明确冲突时停止。历史报告缺少指纹时返回提示，供终端和报告一同展示。 */
export function checkSameIr(a, b, label) {
  if (a.fingerprint && b.fingerprint) {
    if (a.fingerprint !== b.fingerprint) {
      throw new Error(`${label} 的 IR 指纹不一致，请用同一份 ir.json 重新生成这组报告。`);
    }
    return null;
  }
  if ((a.project && b.project && a.project !== b.project) ||
      (a.prims != null && b.prims != null && a.prims !== b.prims)) {
    throw new Error(`${label} 的工程名或图元数不一致，请核对报告来源。`);
  }
  return `${label} 缺少 IR 指纹，无法确认是否同一版。建议用同一份 ir.json 重新生成报告。`;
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
 * @param {any} [ir] 离线导入的板号在 docUuid，编辑器导出的在 pcb.uuid。
 * @returns {string[]}
 */
export function validateDrcInput(drc, ir) {
  const errs = [];
  if (!drc || typeof drc !== 'object' || Array.isArray(drc)) {
    return ['DRC 输入不是对象：需要 `copperledger drc` 或编辑器导出的判词报告 JSON'];
  }
  if (Object.hasOwn(drc, 'kicad_version') || Object.hasOwn(drc, 'unconnected_items')) {
    return ['这是 KiCad 报告，请用 kicad-drc 和同版 .kicad_pcb 对照。嘉立创判词命令不支持该格式。'];
  }
  if (!Array.isArray(drc.violations)) {
    return [
      '输入缺少 violations 数组：这不像是判词报告' +
      '（若是 `{}` 或空文件，说明采集没跑或路径写错了）',
    ];
  }

  // ok 表示采集成功，drcState=failed 则可能是一次完整的、确有违规的检查。
  if (drc.ok !== undefined && drc.ok !== true) errs.push('DRC 采集失败或成功标记无效，请重新采集');
  const drcId = drc.pcb?.uuid;
  const irIds = [ir?.exportMeta?.docUuid, ir?.exportMeta?.pcb?.uuid].filter(Boolean);
  if (drcId && irIds.some(id => id !== drcId)) {
    errs.push(`PCB 板号不符，IR 与 DRC 的 PCB UUID 不一致（IR ${irIds.join(' / ')}，DRC ${drcId}）。请提供同板同版的报告。`);
  }
  const n = drc.violations.length;
  if (typeof drc.totalCount === 'number' && drc.totalCount !== n) {
    errs.push(`报告被截断或自相矛盾：totalCount=${drc.totalCount}，实际 violations=${n}`);
  }
  if (typeof drc.totalCount !== 'number' && drc.totalCount !== null && drc.totalCount !== undefined) {
    errs.push(`totalCount 类型非法：${typeof drc.totalCount}`);
  }
  if (typeof drc.drcState === 'string' && INCOMPLETE_STATES.has(drc.drcState.trim().toLowerCase())) {
    errs.push(`采集未完成（drcState=${drc.drcState}）：不能把中途结果当结论`);
  }

  let badPos = 0;
  let badType = 0;
  let badLayer = 0;
  for (let i = 0; i < n; i++) {
    const v = drc.violations[i];
    if (!v || typeof v !== 'object') { errs.push(`violations[${i}] 不是对象`); break; }
    if (typeof v.errorType !== 'string' || !v.errorType.trim()) badType++;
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
 * 名称与时间只能提醒人工核对。明确冲突的 UUID 在 validateDrcInput 中拒绝。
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
    // 编辑器 checkedAt 通常是 Unix 毫秒时间戳，Date.parse 对它会返回 NaN。
    const time = value => typeof value === 'number' || /^\d{13}$/.test(value) ? Number(value) : Date.parse(value);
    const dt = Math.abs(time(drc.checkedAt) - time(ir.exportedAt));
    if (Number.isFinite(dt) && dt > 60 * 60 * 1000) {
      out.push(`DRC 采集时间与 IR 导出时间相差 ${(dt / 3600000).toFixed(1)} 小时——两者可能不是同一版`);
    }
  }
  return out;
}
