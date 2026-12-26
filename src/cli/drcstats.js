/**
 * `copperledger drcstats` —— DRC 判词的量化画像（F58）。
 *
 * 用法：
 *   copperledger drcstats ir.json --drc drc.json [--grid 10] [--top 10] [--out stats.json] [--json]
 *
 * 它不重新判任何东西：先跑 `classifyViolations`（与 `verdict` 同一条链，逐条给出本地实测间距），
 * 再把结果做成分布——构成 / 余量 / 空间三个维度。
 *
 * 退出码：0 = 统计完成（**统计没有"通过/不通过"**）；2 = 输入有问题。
 * 想让门禁失败请用 `verdict --fail-on real`。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { classifyViolations } from '../verdict/classify.js';
import { quantifyDrc, DEFAULT_GRID_MM } from '../verdict/drcstats.js';
import { validateIR } from '../ir/schema.js';
import { validateDrcInput } from '../verdict/inputs.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const SPEC = {
  bool: ['--json'],
  value: ['--ir', '--drc', '--tol', '--assoc-tol', '--grid', '--top', '--worst', '--out'],
};
const USAGE = 'copperledger drcstats ir.json --drc drc.json [--grid 10] [--top 10] [--worst 10] ' +
  '[--tol 0.002] [--assoc-tol 0.5] [--out stats.json] [--json]';

const bar = (n, max, width = 24) => {
  if (!max) return '';
  const w = Math.max(n > 0 ? 1 : 0, Math.round((n / max) * width));
  return '█'.repeat(w);
};

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdDrcStats(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'drcstats', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
  const drcPath = a.drc ? String(a.drc) : 'drc.json';
  if (!canWriteOutputs([irPath, drcPath], a.out)) return 2;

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

  const irIssues = validateIR(ir);
  const drcIssues = validateDrcInput(drc, ir);
  if (irIssues.length || drcIssues.length) {
    console.error('输入校验失败（退出码 2：这是输入错误，不是"没有违规"）：');
    for (const m of irIssues.slice(0, 20)) console.error(`  IR  ${m}`);
    for (const m of drcIssues.slice(0, 20)) console.error(`  DRC ${m}`);
    return 2;
  }

  const t0 = Date.now();
  const verdict = classifyViolations(ir, drc, {
    tolMm: a.tol === undefined ? undefined : Number(a.tol),
    assocTolMm: a['assoc-tol'] === undefined ? undefined : Number(a['assoc-tol']),
  });
  const stats = quantifyDrc(verdict, {
    ir,
    gridMm: a.grid === undefined ? DEFAULT_GRID_MM : Number(a.grid),
    topN: a.top === undefined ? 10 : Number(a.top),
    worstN: a.worst === undefined ? 10 : Number(a.worst),
  });
  const ms = Date.now() - t0;

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ verdict, stats }, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify(stats, null, 2));
    return 0;
  }

  const t = stats.totals;
  console.log(`DRC 量化画像：${stats.project}（${ms} ms）`);
  console.log(`  引擎判词    ${t.engineReported ?? '—'}`);
  console.log(`  取得判词    ${t.all}（几何类 ${t.geometric} / 非几何类 ${t.nonGeometric}）`);
  const c = stats.crossCheck;
  console.log(`  几何复核    支持 ${c.supported} / 否定 ${c.contradicted} / 未裁定 ${c.unresolved}`);

  if (!t.geometric) {
    console.log('\n没有几何类判词——这张 DRC 报告里只有非几何结论，量化无从下手。');
    for (const x of stats.notes) console.log('  - ' + x);
    return 0;
  }

  console.log('\n按类别:');
  for (const x of stats.byClass) {
    console.log(`  ${String(x.cls).padEnd(18)} ${String(x.count).padStart(5)}  ${x.share === null ? '' : (x.share * 100).toFixed(1) + '%'}`);
  }
  console.log('\n按 errorType:');
  for (const x of stats.byErrorType) {
    console.log(`  ${String(x.errorType).padEnd(22)} ${String(x.count).padStart(5)}  ${x.share === null ? '' : (x.share * 100).toFixed(1) + '%'}`);
  }
  if (stats.byRule.length) {
    console.log('\n按规则:');
    for (const x of stats.byRule) console.log(`  ${String(x.rule).padEnd(26)} ${String(x.count).padStart(5)}`);
  }

  const m = stats.margins;
  console.log(`\n余量（实测 ÷ 要求值；样本 ${m.samples}${m.noRequirement ? `，另 ${m.noRequirement} 条没有要求值` : ''}）:`);
  const mMax = Math.max(...m.bins.map((b) => b.count), 1);
  for (const b of m.bins) {
    console.log(`  ${b.label.padEnd(24)} ${String(b.count).padStart(5)}  ${bar(b.count, mMax)}`);
  }
  if (m.samples) console.log(`  最小 ${m.min} / p10 ${m.p10} / 中位 ${m.median} / p90 ${m.p90}`);

  const s = stats.spatial;
  console.log(`\n空间（${s.gridMm} mm 网格）：占用 ${s.occupiedCells} 格，前 3 格占 ${s.top3Share === null ? '—' : (s.top3Share * 100).toFixed(1) + '%'}`
    + `${s.per1000Mm2 === null ? '' : `，密度 ${s.per1000Mm2} 条/1000 mm²`}:`);
  for (const h of s.hotspots.slice(0, 6)) {
    console.log(`  ${String(h.count).padStart(5)} 条 @ (${h.x0Mm}, ${h.y0Mm})`);
  }

  console.log('\n单网络 Top（一条判词记到它涉及的两个网络上）:');
  for (const n of stats.nets.top) {
    console.log(`  ${String(n.net).padEnd(20)} ${String(n.count).padStart(5)} 条`
      + `${n.worstSlackMm === null ? '' : `   最差余量 ${n.worstSlackMm} mm`}`);
  }

  console.log('\n最危险（按 实测 − 要求 升序，负数=已经不够）:');
  for (const w of stats.worst) {
    const g = w.slackMm === null ? '要求值缺失' : `余量 ${w.slackMm} mm`;
    console.log(`  ${String(w.netA || '-').padEnd(14)} × ${String(w.netB || '-').padEnd(14)} `
      + `实测 ${String(w.measuredMm).padStart(8)} / 要求 ${String(w.requiredMm).padStart(6)}   ${g.padEnd(18)} `
      + `@ ${w.positionMm?.x ?? '?'},${w.positionMm?.y ?? '?'}  [${w.cls}]`);
  }

  if (outPath) console.log(`\n输出：${outPath}`);
  console.log('\n口径（必须与结论一起读）:');
  for (const x of stats.notes) console.log('  - ' + x);
  console.log('  - 这个命令**不做门禁**：统计没有通过/不通过，失败判定请用 verdict --fail-on real');
  return 0;
}
