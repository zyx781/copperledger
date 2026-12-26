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
import { classifyViolations } from '../verdict/classify.js';
import { CLASSES, NON_GEOMETRIC, pendingCount } from '../verdict/categories.js';
import { validateIR } from '../ir/schema.js';
import { validateDrcInput, identityWarnings, fingerprint, irSource } from '../verdict/inputs.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

/** 本命令认识的参数（`args.js` 的白名单，未知参数与非法枚举值都是退出码 2） */
const SPEC = {
  bool: ['--json'],
  value: ['--ir', '--drc', '--tol', '--out'],
  enum: { '--fail-on': ['real', 'any'] },
};
const USAGE = 'copperledger verdict <ir.json> --drc drc.json [--out verdict.json] [--fail-on real|any]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdVerdict(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'verdict', usage: USAGE });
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

  // ---- 输入闸门（R05 / R06）----
  //
  // 旧版对 `{}` 这种空 DRC 也会得出「真实违规 0 条」并退出 0。
  // 在门禁上，把"我没读懂输入"说成"没有违规"是最坏的一种失败：
  // 它让错误的输入拿到绿灯，而且报告里看不出来（engine.state / total 全是 null）。
  const irIssues = validateIR(ir);
  const drcIssues = validateDrcInput(drc, ir);
  if (irIssues.length || drcIssues.length) {
    console.error('输入校验失败（退出码 2：这是输入错误，不是"没有违规"）:');
    for (const m of irIssues.slice(0, 20)) console.error(`  IR  ${m}`);
    if (irIssues.length > 20) console.error(`  IR  ……另有 ${irIssues.length - 20} 条`);
    for (const m of drcIssues.slice(0, 20)) console.error(`  DRC ${m}`);
    return 2;
  }

  const warnings = identityWarnings(ir, drc);
  const t0 = Date.now();
  const report = classifyViolations(ir, drc, { tolMm: Number(a.tol ?? 0.002) });
  const ms = Date.now() - t0;
  report.inputs = {
    ir: { path: irPath, ...irSource(ir) },
    drc: { path: drcPath, fingerprint: fingerprint(drc), violations: (drc.violations ?? []).length },
  };
  report.warnings = warnings;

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
    console.log(`  输入指纹 IR ${report.inputs.ir.fingerprint} / DRC ${report.inputs.drc.fingerprint}`);
    for (const w of warnings) console.log(`  warn: ${w}`);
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
        const ab = [i.primA, i.primB].filter(Boolean).map(p => `${p.kind}#${p.uid??p.id}(${p.net || '-'})`).join(' × ') || '—';
        console.log(`  @${i.positionMm.x},${i.positionMm.y}  ${ab}`);
        console.log(`    ${i.evidence}`);
      }
    };
    show('real-short');
    show('real-clearance');
    show('hole-spacing');
    show('board-edge');
    show('engine-noise');
    show('spacing-review');
    show('unexplained');
    show('constraint-review');
    if(report.bridges.length)console.log('  优先检查 '+report.bridges.length+' 个同时接触多个已命名网络的空网名焊盘，详见 bridges。');
 for(const g of report.unboundGroups)console.log('  '+(g.ref||g.id)+' 的 '+g.pins.length+' 个空网名焊盘涉及 '+g.count+' 条判词（分类见 counts；PCB 独有封装归 orphan-footprint 根因，F141）。');
    show('same-net-contact', 4);

    // 有未裁定判词时必须显式说出来：它不是"通过"，也不是"豁免"
    const un = report.counts.unexplained ?? 0;
    if (un) {
      console.log(`\n注意：${un} 条判词未裁定（unexplained）。` +
        '它们既不算真实违规、也不算可豁免；门禁结论不覆盖它们，需要人工或更多几何证据。');
    }

    if (outPath) console.log(`\n输出：${outPath}`);
  }

  // 门禁语义：--fail-on real 只看真实违规；--fail-on any 连未裁定一起拦
  if (a['fail-on'] === 'any') return (report.realCount > 0 || pendingCount(report.counts) > 0 || report.counts['constraint-review']>0) ? 1 : 0;
  if (a['fail-on'] === 'real') return report.realCount > 0 ? 1 : 0;
  return 0;
}
