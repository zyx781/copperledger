/**
 * `copperledger rules` —— 规则自洽检查（F3 / acceptance F11）。
 *
 * 用法：
 *   copperledger rules <drc.json> [--json] [--fail-on unsafe|any]
 *
 * 退出码：0 = 自洽（或没要求门禁）；1 = 门禁命中；2 = 输入问题 / 读不出规则。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractRuleSnapshot, checkRuleConsistency } from '../verdict/rules.js';
import { readArgs } from './args.js';

const VERDICT_TEXT = {
  pass: '自洽：要求值与铺铜回退量一致',
  unsafe: '不安全：存在"假豁免窗口"（要求 < 回退，规则永远不会触发）',
  'false-positive': '会误报：要求 > 回退，覆铜边界必然报违规',
  unknown: '未裁定：规则快照缺东西，不做断言',
};

/** 本命令认识的参数（`args.js` 白名单） */
const SPEC = {
  bool: ['--json'],
  value: ['--drc', '--tol'],
  enum: { '--fail-on': ['unsafe', 'any'] },
};
const USAGE = 'copperledger rules <drc.json> [--json] [--fail-on unsafe|any]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdRules(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'rules', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const drcPath = String(a._[0] ?? a.drc ?? 'drc.json');
  let drc;
  try {
    drc = JSON.parse(readFileSync(resolve(drcPath), 'utf8'));
  } catch (e) {
    console.error(`读不到 DRC：${drcPath}（${e.message}）`);
    return 2;
  }

  const snapshot = extractRuleSnapshot(drc);
  const result = checkRuleConsistency(snapshot, { tolMm: Number(a.tol ?? 0.001) });

  if (a.json) {
    console.log(JSON.stringify({ drc: drcPath, ...result, retreats: snapshot.retreats }, null, 2));
  } else {
    console.log(`规则自洽检查：${drcPath}`);
    console.log(`  铺铜回退量  ${result.retreatMm === null ? '未读到' : `${result.retreatMm} mm`}`);
    console.log(`  自洽区间    ${result.safeRangeMm ? `[${result.safeRangeMm.min}, ${result.safeRangeMm.max}] mm（建议 ${result.suggestedMm}）` : '—'}`);
    console.log(`  检查格数    ${result.stats.cellsChecked}（涉及 Copper/Plane Zone 的要求值：${result.stats.distinctRequiredMm.join(' / ') || '—'}）`);
    console.log(`  结论        ${VERDICT_TEXT[result.verdict]}`);
    for (const f of result.findings) {
      if (f.kind === 'consistent') continue;
      const tag = f.kind === 'fake-exempt' ? '假豁免' : '会误报';
      console.log(`    ${tag}  ${f.row} × ${f.col}：要求 ${f.requiredMm} mm，回退 ${f.retreatMm} mm（差 ${f.deltaMm}）`);
      console.log(`      ${f.note}`);
    }
    for (const m of result.issues) console.log(`  warn: ${m}`);
  }

  if (a['fail-on'] === 'any') return result.verdict === 'pass' ? 0 : 1;
  if (a['fail-on'] === 'unsafe') return result.verdict === 'unsafe' || result.verdict === 'false-positive' ? 1 : 0;
  return 0;
}