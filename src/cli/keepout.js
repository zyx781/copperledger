/**
 * `copperledger keepout` —— 禁布区检查（铜落在"禁止铺铜"区域里）。
 *
 * 与 `conn` / `elec` / `current` 一样吃 IR：编辑器通道（`ir`）与离线通道（`import`）都行，
 * 因为禁布区已经从工程里解析进 IR 的 `keepouts`（F48/F53）。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { checkKeepouts } from '../verdict/keepout.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const SPEC = {
  bool: ['--json'],
  value: ['--step', '--out'],
  enum: { '--scope': ['pour', 'all'] },
};
const USAGE = 'copperledger keepout <ir.json> [--scope pour|all] [--step 0.05] [--out F] [--json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdKeepout(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'keepout', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const file = a._[0];
  if (!canWriteOutputs([file], a.json ? null : a.out)) return 2;
  if (!file) {
    console.error('用法: copperledger keepout <ir.json> [--scope pour|all] [--step 0.05] [--out F] [--json]');
    return 2;
  }

  let ir;
  try {
    ir = JSON.parse(readFileSync(resolve(String(file)), 'utf8'));
  } catch (e) {
    console.error(`读取失败: ${e?.message ?? e}`);
    return 2;
  }

  const t0 = Date.now();
  const report = checkKeepouts(ir, {
    stepMm: a.step ? Number(a.step) : undefined,
    scope: a.scope === 'all' ? 'all' : 'pour',
  });
  const ms = Date.now() - t0;

  if (a.out && !a.json) {
    const outPath = resolve(String(a.out));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ ...report, ms }, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify({ ...report, ms }, null, 2));
    return report.summary.violations > 0 ? 1 : 0;
  }

  const s = report.summary;
  console.log(`禁布区检查：${report.project}（${ms} ms）`);
  console.log(`  区域      ${s.keepouts}（声明 ${s.keepoutsDeclared} 个，含多边形可判 ${s.keepouts}）`);
  console.log(`  受检图元  ${s.checkedPrims}（无几何 ${s.skippedNoShape}）`);
  console.log(`  违规      ${s.violations}${s.violations ? `  按类型 ${JSON.stringify(s.byKind)}` : ''}`);
  if (report.topNets.length) {
    console.log('  涉及网络  ' + report.topNets.map((x) => `${x.net}×${x.count}`).join('  '));
  }
  if (report.violations.length) {
    console.log('\n违规明细（铜落在禁布区内）:');
    for (const v of report.violations.slice(0, 12)) {
      console.log(
        `  ${String(v.kind).padEnd(5)} ${String(v.net || '(无网)').padEnd(16)} ` +
        `区域 ${String(v.keepoutName || v.keepoutId).padEnd(12)} 层 [${v.layerIds}]  ` +
        `${v.pointsInside}/${v.pointsTested} 点在内  @ ${v.at.x},${v.at.y}`,
      );
    }
    if (report.violations.length > 12) console.log(`  … 其余 ${report.violations.length - 12} 条见 --out / --json`);
  }
  console.log('\n假设（必须与结论一起读）:');
  for (const x of report.assumptions) console.log('  - ' + x);
  if (a.out && !a.json) console.log(`\n输出：${resolve(String(a.out))}`);
  return s.violations > 0 ? 1 : 0;
}
