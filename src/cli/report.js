/**
 * `copperledger report` —— 生成单文件 HTML 报告。
 *
 * 用法：
 *   copperledger report <ir.json> [--verdict v.json] [--conn c.json] [--out report.html]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildHtmlReport } from '../report/html.js';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdReport(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }

  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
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

  const html = buildHtmlReport(ir, verdict, conn, {
    title: a.title ? String(a.title) : undefined,
  });

  const outPath = resolve(String(a.out ?? 'report.html'));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, 'utf8');

  console.log(`报告已写出：${outPath}（${(html.length / 1024).toFixed(1)} KB，单文件、零外部依赖）`);
  if (verdict) console.log(`  判词 ${verdict.items.length} 条，真实违规 ${verdict.realCount}`);
  if (conn) console.log(`  连通体 ${conn.summary.components}，短路 ${conn.summary.shorts}，未连接网络 ${conn.summary.openNets}`);
  return 0;
}