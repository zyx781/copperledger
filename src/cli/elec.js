/**
 * `copperledger elec` —— 电气判词（电源域隔离）。
 *
 * 用法：
 *   copperledger elec ir.json --config elec.json [--out elec.json] [--fail-on breach]
 *
 * 配置（explicit，工具不猜）：
 *   {
 *     "domains":   { "PRIMARY": ["L", "N", "VM", "HV*"], "SECONDARY": ["+5V", "GND*"] },
 *     "isolation": [ { "between": ["PRIMARY","SECONDARY"], "requiredMm": 4.0, "note": "400V 母线" } ]
 *   }
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { checkIsolation } from '../verdict/elec.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

/** 本命令认识的参数（`args.js` 白名单） */
const SPEC = {
  bool: ['--json'],
  value: ['--ir', '--config', '--domain-a', '--domain-b', '--out'],
  enum: { '--fail-on': ['breach'] },
};
const USAGE = 'copperledger elec <ir.json> --config <elec.json> [--domain-a A --domain-b B] [--out F] [--fail-on breach]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdElec(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'elec', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
  if (!canWriteOutputs([irPath, a.config], a.out)) return 2;
  if (!a.config) {
    console.error('用法: copperledger elec <ir.json> --config <elec.json> [--out F] [--fail-on breach]');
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

  const report = checkIsolation(ir, cfg, {
    domainA: a['domain-a'] ? String(a['domain-a']) : undefined,
    domainB: a['domain-b'] ? String(a['domain-b']) : undefined,
  });

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`电源域隔离检查：${report.project}`);
    console.log('  域内可用铜: ' + Object.entries(report.domains).map(([d, n]) => `${d}=${n}`).join('  '));
    if (report.multiDomainNets.length) {
      console.log('  归属多个域的网络（请检查配置）:');
      for (const m of report.multiDomainNets.slice(0, 8)) console.log(`    ${m.net} → ${m.domains.join('/')}`);
    }
    console.log('');
    for (const r of report.isolation) {
      const tag = r.verdict === 'shorted' ? 'SHORT' : r.verdict === 'breach' ? 'BREACH' : r.verdict === 'pass' ? '  ok  ' : ' ???? ';
      console.log(`  ${tag} ${r.domains[0]} ↔ ${r.domains[1]}   最近 ${r.minDistanceMm ?? 'n/a'} mm / 要求 ${r.requiredMm ?? 'n/a'} mm`);
      if (r.evidence) console.log(`         ${r.evidence}`);
      if (r.where) console.log(`         @${r.where.x},${r.where.y}  层 ${r.layers.join(',')}`);
      if (r.error) console.log(`         ${r.error}`);
    }
    console.log('\n假设:');
    for (const x of report.assumptions) console.log('  - ' + x);
    if (outPath) console.log(`\n输出：${outPath}`);
  }

  if (a['fail-on'] === 'breach') return report.breaches > 0 ? 1 : 0;
  return 0;
}
