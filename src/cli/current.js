/**
 * `copperledger current` —— 载流能力（IPC-2221 温升估算）。
 *
 * 用法：
 *   copperledger current ir.json --config current.json [--out F] [--fail-on over]
 *
 * 配置：
 *   {
 *     "thicknessOz": 1,
 *     "currents": [ { "net": "+5V", "amp": 2.0, "maxRiseC": 20 },
 *                   { "net": "VM",  "amp": 3.0, "maxRiseC": 10 } ]
 *   }
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { checkCurrent } from '../verdict/current.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

/** 本命令认识的参数（`args.js` 白名单） */
const SPEC = {
  bool: ['--json'],
  value: ['--ir', '--config', '--out'],
  enum: { '--fail-on': ['over'] },
};
const USAGE = 'copperledger current <ir.json> --config <current.json> [--out F] [--fail-on over]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdCurrent(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'current', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
  if (!canWriteOutputs([irPath, a.config], a.out)) return 2;
  if (!a.config) {
    console.error('用法: copperledger current <ir.json> --config <current.json> [--out F] [--fail-on over]');
    return 2;
  }

  let ir;
  let cfg;
  try {
    ir = JSON.parse(readFileSync(resolve(irPath), 'utf8'));
    cfg = JSON.parse(readFileSync(resolve(String(a.config)), 'utf8'));
  } catch (e) {
    console.error(`读不到输入：${e.message}`);
    return 2;
  }

  const report = checkCurrent(ir, cfg);

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`载流检查（IPC-2221）：${report.project}   铜厚 ${cfg.thicknessOz ?? 1} oz`);
    console.log('');
    for (const r of report.results) {
      const tag = r.verdict === 'over' ? 'OVER' : r.verdict === 'pass' ? '  ok  ' : r.verdict === 'plane' ? 'PLANE' : ' ???? ';
      console.log(`  ${tag} ${String(r.net).padEnd(12)} ${String(r.amp).padStart(5)} A  允许 ${r.maxRiseC} ℃  温升 ${r.riseC ?? 'n/a'} ℃`);
      console.log(`         ${r.evidence}`);
      if (r.bottleneck) {
        console.log(`         瓶颈 @${r.bottleneck.position.x},${r.bottleneck.position.y}  层 ${r.bottleneck.layerId}（${r.bottleneck.kind}）宽 ${r.bottleneck.widthMil} mil`);
      }
    }
    console.log('\n假设（必须与结论一起读）:');
    for (const x of report.assumptions) console.log('  - ' + x);
    if (outPath) console.log(`\n输出：${outPath}`);
  }

  if (a['fail-on'] === 'over') return report.over > 0 ? 1 : 0;
  return 0;
}
