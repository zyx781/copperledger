/**
 * `copperledger repair` —— 对每条真实违规找最小可行改动，并当场验证。
 *
 * 用法：
 *   copperledger repair <ir.json> --drc drc.json [--out repair.json]
 *                       [--apply patched-ir.json] [--max-items N] [--no-conn]
 *
 * 它给出的是**可验证的建议**，不是猜测：每条修复都在虚拟几何上重跑判定，
 * 只有"判词消失 + 新增 0 + 连通不退化"三条同时成立才会输出。
 *
 * 退出码：0 = 存在可自动修复项（或没有真实违规）；2 = 输入有问题。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { validateIR } from '../ir/schema.js';
import { validateDrcInput } from '../verdict/inputs.js';
import { planRepairs, formatRepairReport } from '../verdict/repair.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const SPEC = {
  bool: ['--json', '--no-conn'],
  value: ['--ir', '--drc', '--out', '--apply', '--max-items', '--tol', '--local-radius', '--max-move'],
};
const USAGE = 'copperledger repair <ir.json> --drc drc.json [--out repair.json] [--apply patched-ir.json] ' +
  '[--max-items 20] [--no-conn] [--json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdRepair(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'repair', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
  const drcPath = a.drc ? String(a.drc) : 'drc.json';
  if (!canWriteOutputs([irPath, drcPath], a.out, a.apply)) return 2;

  let ir;
  let drc;
  try {
    ir = JSON.parse(readFileSync(resolve(irPath), 'utf8'));
  } catch (e) {
    console.error(`读不到 IR：${irPath}（${e.message}）`);
    return 2;
  }
  try {
    drc = JSON.parse(readFileSync(resolve(drcPath), 'utf8'));
  } catch (e) {
    console.error(`读不到 DRC：${drcPath}（${e.message}）。先跑 copperledger drc 生成它。`);
    return 2;
  }

  const issues = [...validateIR(ir), ...validateDrcInput(drc, ir)];
  if (issues.length) {
    console.error('输入校验失败（退出码 2：这是输入错误，不是"没有可修项"）:');
    for (const m of issues.slice(0, 20)) console.error('  ' + m);
    return 2;
  }

  const report = planRepairs(ir, drc, {
    maxItems: Number(a['max-items'] ?? 20),
    tolMm: Number(a.tol ?? 0.002),
    verifyConn: a['no-conn'] !== true,
    localRadiusMm: Number(a['local-radius'] ?? 8),
    maxTranslateMm: Number(a['max-move'] ?? 5),
  });

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    // 报告里不带整块 IR（可能几 MB）：只有 --apply 才写补丁后的 IR
    const { ir: patched, ...rest } = report;
    writeFileSync(outPath, JSON.stringify(rest, null, 1), 'utf8');
  }

  if (a.apply && report.ir) {
    const applyPath = resolve(String(a.apply));
    mkdirSync(dirname(applyPath), { recursive: true });
    writeFileSync(applyPath, JSON.stringify(report.ir, null, 1), 'utf8');
    console.log(`修补后的 IR 已写出：${applyPath}（与原始 IR 做 diff 即可看到每处改动）`);
  } else if (a.apply) {
    console.log('没有可自动修复项，未写出修补后的 IR。');
  }

  if (a.json) {
    const { ir: patched, ...rest } = report;
    console.log(JSON.stringify(rest, null, 2));
  } else {
    console.log(formatRepairReport(report));
    if (outPath) console.log(`\n输出：${outPath}`);
  }

  return 0;
}
