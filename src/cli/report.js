/**
 * `copperledger report` —— 生成单文件 HTML 报告。
 *
 * 用法：
 *   copperledger report <ir.json> [--verdict v.json] [--conn c.json] [--out report.html]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { contactWarnings } from '../verdict/contactRisks.js';
import { buildHtmlReport } from '../report/html.js';
import { validateIR } from '../ir/schema.js';
import { assertConnReport, assertVerdictReport, checkSameIr, irSource, reportSource } from '../verdict/inputs.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const SPEC = {
  bool: ['--json'],
  value: ['--ir', '--verdict', '--conn', '--title', '--out'],
};
const USAGE = 'copperledger report <ir.json> [--verdict v.json] [--conn c.json] [--title T] [--out report.html]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdReport(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'report', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
  const outPath = resolve(String(a.out ?? 'report.html'));
  if (!canWriteOutputs([irPath, a.verdict, a.conn], outPath)) return 2;
  let ir;
  let verdict = null;
  let conn = null;
  try {
    ir = JSON.parse(readFileSync(resolve(irPath), 'utf8'));
    if (a.verdict) verdict = JSON.parse(readFileSync(resolve(String(a.verdict)), 'utf8'));
    if (a.conn) conn = JSON.parse(readFileSync(resolve(String(a.conn)), 'utf8'));
  } catch (e) {
    console.error(`读不到输入：${e.message}`);
    return 2;
  }

  // 形状闸门：`--verdict` 传了 drc.json / `--conn` 传了别的报告时，旧版会一路跑到
  // `verdict.items.length` 抛 TypeError，进程退出码 **1** —— 与"结论不通过"完全同码，
  // 读日志的人分不清"报告说出了坏消息"和"工具自己崩了"。这里按输入错误处理（退出码 2）。
  // IR 同样要过闸：`{"prims":"nope"}` 这种"合法 JSON、不是板子"的输入，旧版会**写出一份
  // 5 KB 的报告并退出 0** —— 那是最坏的一种：文件存在、看着像结论、里面什么都没有。
  const irIssues = validateIR(ir);
  if (irIssues.length) {
    console.error('IR 校验失败（退出码 2：这不是"没有违规"，是输入不是一份板子）:');
    for (const m of irIssues.slice(0, 20)) console.error(`  ${m}`);
    return 2;
  }
  const warnings = [];
  try {
    if (a.verdict) assertVerdictReport(verdict, `--verdict ${a.verdict}`);
    if (a.conn) assertConnReport(conn, `--conn ${a.conn}`);
    const source = verdict || conn ? irSource(ir) : null;
    for (const [flag, data] of [['--verdict', verdict], ['--conn', conn]]) {
      if (!data) continue;
      const warning = checkSameIr(source, reportSource(data), flag);
      if (warning) warnings.push(warning);
    }
  } catch (e) {
    console.error(e.message);
    return 2;
  }

  for (const warning of warnings) console.error(warning);
  const html = buildHtmlReport(ir, verdict, conn, {
    warnings,
    title: a.title ? String(a.title) : undefined,
  });

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, 'utf8');

  console.log(`报告已写出：${outPath}（${(html.length / 1024).toFixed(1)} KB，单文件、零外部依赖）`);
  if (verdict) console.log(`  判词 ${verdict.items.length} 条，真实违规 ${verdict.realCount}`);
  for (const note of contactWarnings(conn)) console.log('  需复核    '+note);
  if (conn) console.log(`  连通体 ${conn.summary.components}，短路 ${conn.summary.shorts}，未连接网络 ${conn.summary.openNets}`);
  return 0;
}
