/**
 * `copperledger verdict` —— 判词归因 + 豁免基线 + CI 门禁。
 *
 * 用法：
 *   copperledger verdict ir.json --drc drc.json [--out verdict.json] [--fail-on real]
 *
 * 退出码：--fail-on real 时，存在真实违规返回 1，否则 0。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { classifyViolations, CLASSES, NON_GEOMETRIC } from '../verdict/classify.js';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdVerdict(argv) {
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
  const drcPath = a.drc ? String(a.drc) : 'drc.json';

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

  const t0 = Date.now();
  const report = classifyViolations(ir, drc, { tolMm: Number(a.tol ?? 0.002) });
  const ms = Date.now() - t0;

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`判词归因：${report.project}（${ms} ms）`);
    console.log(`  引擎判词 ${report.engine.violations} 条（totalCount ${report.engine.total}，状态 ${report.engine.state}）`);
    console.log('');
    for (const c of CLASSES) {
      console.log(`  ${String(c).padEnd(18)} ${report.counts[c] ?? 0}`);
    }
    for (const c of NON_GEOMETRIC) {
      console.log(`  ${String(c).padEnd(18)} ${report.counts[c] ?? 0}   （非几何类，需另行裁决）`);
    }
    console.log('');
    console.log(`  真实违规（需处理）  ${report.realCount}`);
    console.log(`  可豁免              ${report.waivableCount}`);

    const show = (cls, n = 8) => {
      const list = report.items.filter((i) => i.cls === cls).slice(0, n);
      if (!list.length) return;
      console.log(`\n${cls}:`);
      for (const i of list) {
        const ab = i.primA ? `${i.primA.kind}#${i.primA.uid}(${i.primA.net || '-'}) × ${i.primB.kind}#${i.primB.uid}(${i.primB.net || '-'})` : '—';
        console.log(`  @${i.positionMm.x},${i.positionMm.y}  ${ab}`);
        console.log(`    ${i.evidence}`);
      }
    };
    show('real-short');
    show('real-clearance');
    show('engine-noise');
    show('unexplained');
    show('same-net-contact', 4);

    if (outPath) console.log(`\n输出：${outPath}`);
  }

  if (a['fail-on'] === 'real') return report.realCount > 0 ? 1 : 0;
  return 0;
}