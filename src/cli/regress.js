/**
 * `copperledger regress` —— 两版工程的判词对照。
 *
 * 用法：
 *   copperledger regress --before v-before.json --after v-after.json \
 *                        [--conn-before c1.json] [--conn-after c2.json] \
 *                        [--require-conn] [--loose] [--out regress.json] [--fail-on introduced]
 *
 * 输入是 `verdict` 产出的报告（以及可选的 `conn` 报告）。
 *
 * 退出码：--fail-on introduced 时
 *   0 = pass（或 incomplete 但未要求连通通道）
 *   1 = fail（新增真实违规 / 漏判被揭开 / 未裁定冒充修好 / 连通退化）
 *   2 = 输入有问题，或要求连通通道却没给（incomplete）
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { contactLabels } from '../verdict/contactRisks.js';
import { regress } from '../verdict/regress.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

/** 本命令认识的参数（`args.js` 白名单） */
const SPEC = {
  bool: ['--json', '--require-conn', '--loose'],
  value: ['--before', '--after', '--conn-before', '--conn-after', '--out'],
  enum: { '--fail-on': ['introduced'] },
};
const USAGE = 'copperledger regress --before A.json --after B.json [--conn-before F --conn-after F] ' +
  '[--require-conn] [--loose] [--out regress.json] [--fail-on introduced]';

/** @param {string} p */
function readJson(p) {
  return JSON.parse(readFileSync(resolve(p), 'utf8'));
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdRegress(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'regress', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  if (!canWriteOutputs([a.before, a.after, a['conn-before'], a['conn-after']], a.out)) return 2;

  if (!a.before || !a.after) {
    console.error('用法: copperledger regress --before <verdict.json> --after <verdict.json> ' +
      '[--conn-before F] [--conn-after F] [--require-conn] [--loose] [--fail-on introduced]');
    return 2;
  }

  if (!!a['conn-before'] !== !!a['conn-after']) {
    console.error('请成对提供 --conn-before 和 --conn-after，连通对照不完整。');
    return 2;
  }

  let before;
  let after;
  try {
    before = readJson(String(a.before));
    after = readJson(String(a.after));
  } catch (e) {
    console.error(`读不到输入：${e.message}`);
    return 2;
  }

  let connBefore = null;
  let connAfter = null;
  if (a['conn-before'] && a['conn-after']) {
    try {
      connBefore = readJson(String(a['conn-before']));
      connAfter = readJson(String(a['conn-after']));
      // API 用 null 表示未指定通道，但显式传入内容为 null 的文件属于输入错误。
      if (connBefore === null || connAfter === null) {
        throw new Error(`${connBefore === null ? '--conn-before' : '--conn-after'} 内容为 null，请用 copperledger conn 重新生成。`);
      }
    } catch (e) {
      console.error(`读不到连通报告：${e.message}`);
      return 2;
    }
  }

  const report = (() => {
    try {
      return regress(before, after, connBefore, connAfter, {
        strict: a.loose !== true,
        requireConn: a['require-conn'] === true,
      });
    } catch (e) {
      console.error(`无法对账：${e?.message ?? e}`);
      return null;
    }
  })();
  if (!report) return 2;

  for (const warning of report.warnings) console.error(warning);
  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const d = report.diff;
    console.log('回归对照');
    console.log(`  before  ${report.before.project}  判词 ${report.before.total}  真实 ${report.before.realCount}`);
    console.log(`  after   ${report.after.project}  判词 ${report.after.total}  真实 ${report.after.realCount}`);
    console.log('');
    console.log(`  修好（真实违规消失）   ${d.fixed}`);
    console.log(`  新增真实违规           ${d.introduced}   ← 门禁看这一项`);
    console.log(`  判词未变               ${d.unchanged}`);
    console.log(`  分类改变               ${d.reclassified}`);
    console.log(`  可豁免项增减           +${d.waivableAdded} / -${d.waivableRemoved}`);
    if (d.unresolved) console.log(`  未裁定（unexplained）  ${d.unresolved}`);
    if (d.nonGeometric) console.log(`  非几何类               ${d.nonGeometric}`);

    if (report.connDiff) {
      const c = report.connDiff;
      console.log('\n连通性变化:');
      for (const [key,label] of Object.entries(contactLabels)) {
        if (c[key]) console.log(`  ${label} ${c[key].before??'未检查'} → ${c[key].after??'未检查'}`);
      }
      console.log(`  短路      ${c.shorts.before} → ${c.shorts.after}`);
      console.log(`  未连接网络 ${c.openNets.before} → ${c.openNets.after}`);
      console.log(`  悬空图元   ${c.floating.before} → ${c.floating.after}`);
    } else {
      console.log('\n连通性：未提供（本次结论不覆盖连通通道；加 --conn-before/--conn-after 或 --require-conn）');
    }

    if (Object.keys(report.transitions ?? {}).length) {
      console.log('\n分类转移矩阵（from → to）：');
      for (const [from, row] of Object.entries(report.transitions)) {
        console.log(`  ${from.padEnd(18)} → ${Object.entries(row).map(([k, n]) => `${k}×${n}`).join('  ')}`);
      }
    }

    const show = (title, list) => {
      if (!list.length) return;
      console.log(`\n${title}:`);
      for (const it of list.slice(0, 10)) {
        const p = it.positionMm ?? { x: 0, y: 0 };
        const ab = it.primA ? `${it.primA.kind}#${it.primA.uid}(${it.primA.net || '-'}) × ${it.primB.kind}#${it.primB.uid}(${it.primB.net || '-'})` : '—';
        console.log(`  [${it.cls}] @${p.x},${p.y}  ${ab}`);
        if (it.evidence) console.log(`    ${it.evidence}`);
      }
    };
    show('修好的真实违规', report.details.fixed);
    show('新增真实违规', report.details.introduced);
    show('由非真实变为真实（原先漏判）', report.details.becameReal);
    show('由真实变为未裁定/可豁免（不算修好）', report.details.becameUnresolved);

    console.log(`\n通道范围：${report.scope.connectivity ? '判词 + 连通' : '仅判词'}（${report.scope.note}）`);
    if (report.failures.length) {
      console.log('\n失败理由:');
      for (const f of report.failures) console.log('  - ' + f);
    }
    const verdictText = report.verdict === 'pass'
      ? `PASS —— 没有新增真实违规${report.scope.connectivity ? (report.scope.missing.length?'，部分连通指标未对照':'，可比的连通指标没有退化') : '（仅判词范围）'}`
      : report.verdict === 'incomplete'
        ? 'INCOMPLETE —— 缺少必需通道，不能当作通过'
        : 'FAIL —— 见上面的失败理由';
    console.log(`\n结论：${verdictText}`);
    console.log(`稳定摘要（去掉时间戳，可写进 CI 基线）：${report.stableDigest}`);
    if (outPath) console.log(`输出：${outPath}`);
  }

  if (a['fail-on'] === 'introduced') {
    if (report.verdict === 'pass') return 0;
    return report.verdict === 'incomplete' ? 2 : 1;
  }
  return 0;
}
