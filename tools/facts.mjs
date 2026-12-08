#!/usr/bin/env node
/**
 * 单一事实表生成器（回应评审意见"文档互相冲突"）。
 *
 * 问题：README 说 138 项测试、evidence 说 119、acceptance 说 19；
 * 三份文档、三个数字，谁也不知道哪个是真的。手工同步必然漂移。
 *
 * 做法：所有"数得出来"的数字只在一个地方产生——这个脚本。
 *   node tools/facts.mjs --write   # 重新生成 docs/facts.md，并把数字注入 README 的事实块
 *   node tools/facts.mjs --check   # 只比对，不一致就退出 1（CI 用这个）
 *
 * 注入点：任何文件里的
 *   <!-- facts:start -->  …  <!-- facts:end -->
 * 之间的内容会被整体替换。文档其余部分照常手写。
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const START = '<!-- facts:start -->';
const END = '<!-- facts:end -->';
/** 注入点所在文件（相对仓库根）。注意：不注入 docs/summary-2000.md，
 *  那份要卡 2000 字上限，多一个块就可能超。 */
const INJECT_FILES = ['README.md'];

/** 跑一条命令并拿 stdout */
function run(args, opts = {}) {
  const p = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', ...opts });
  return { status: p.status, out: p.stdout ?? '', err: p.stderr ?? '' };
}

function pkg() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
}

/** 单元测试「通过/总数」 */
function testFacts() {
  const r = run(['--test']);
  const m = /ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)/.exec(r.out);
  const files = (r.out.match(/✔ /g) ?? []).length;
  return {
    pass: m ? Number(m[1]) : null,
    fail: m ? Number(m[2]) : null,
    ok: m ? Number(m[2]) === 0 : false,
    assertions: files,
  };
}

/** 自检通过数 */
function selftestFacts() {
  const r = run([join(ROOT, 'bin/copperledger.js'), 'selftest', '--json']);
  try {
    const j = JSON.parse(r.out);
    return { total: j.total, failed: j.failed, ok: j.failed === 0 };
  } catch {
    return { total: null, failed: null, ok: false };
  }
}

/** 案例与断言数 */
function caseFacts() {
  const r = run([join(ROOT, 'bin/copperledger.js'), 'cases', '--json']);
  try {
    const j = JSON.parse(r.out);
    let checks = 0;
    let passed = 0;
    for (const res of j.results) {
      checks += res.checks.length;
      passed += res.checks.filter((c) => c.ok).length;
    }
    return { cases: j.results.length, checks, passed, ok: j.ok === true };
  } catch {
    return { cases: null, checks: null, passed: null, ok: false };
  }
}

/** 单位基准 */
function unitsFacts() {
  const r = run([join(ROOT, 'bin/copperledger.js'), 'units', '--check', '--json']);
  try {
    const b = JSON.parse(r.out).baseCheck;
    return { baseMm: b.baseMm, expectedMm: b.expectedMm, maxRelError: b.maxRelError, ok: b.ok };
  } catch {
    return { baseMm: null, expectedMm: 0.254, maxRelError: null, ok: false };
  }
}

/** 命令表 */
function commandFacts() {
  const src = readFileSync(join(ROOT, 'src/cli/index.js'), 'utf8');
  // 只数命令表的对象字面量（`{ name: 'x', status: 'ready', … }`），
  // 别把注释里那句 status: 'ready' | 'planned' 也算进去
  const rows = [...src.matchAll(/\{\s*name:\s*'([^']+)',\s*status:\s*'([^']+)'/g)];
  const ready = rows.filter((m) => m[2] === 'ready').length;
  const planned = rows.filter((m) => m[2] === 'planned').length;
  return { ready, planned, total: rows.length };
}

/**
 * 收集全部事实。
 * @returns {Record<string, any>}
 */
export function collectFacts() {
  const p = pkg();
  return {
    version: p.version,
    node: process.version,
    commands: commandFacts(),
    tests: testFacts(),
    selftest: selftestFacts(),
    cases: caseFacts(),
    units: unitsFacts(),
  };
}

/** facts.md 正文（不含时间戳，便于 --check 比对） */
function factsMarkdown(f) {
  const rows = [
    ['工具版本', `v${f.version}`, '`node bin/copperledger.js --version`'],
    ['命令数（已实现 / 计划中）', `${f.commands.ready} / ${f.commands.planned}`, '`node bin/copperledger.js --help`'],
    ['单元测试（通过 / 失败）', `${f.tests.pass} / ${f.tests.fail}`, '`node --test`'],
    ['自检（通过 / 总数）', `${f.selftest.total - f.selftest.failed} / ${f.selftest.total}`, '`node bin/copperledger.js selftest`'],
    ['案例（通过 / 总数）', `${f.cases.cases} / ${f.cases.cases}`, '`node bin/copperledger.js cases`'],
    ['案例断言（通过 / 总数）', `${f.cases.passed} / ${f.cases.checks}`, '`node bin/copperledger.js cases -v`'],
    ['DRC 基准单位（推断 / 期望）', `${f.units.baseMm} / ${f.units.expectedMm} mm`, '`node bin/copperledger.js units --check`'],
    ['单位自检最大相对误差', String(f.units.maxRelError), '同上'],
    ['Node 版本（生成本表时）', f.node, '`node --version`'],
  ];
  const pad = (s) => String(s);
  return [
    '# 单一事实表（由 `tools/facts.mjs` 生成，请勿手改）',
    '',
    '> 评审意见里有一条很难听但很对：「README 为 138 项测试，evidence/submission 为 119，acceptance 为 19」。',
    '> 三份文档三个数字，靠手写同步必然漂移。所以本表**只由脚本生成**，其它文档不写死这些数字，',
    '> 要么引用本表，要么用 `<!-- facts:start -->` 事实块由脚本注入。',
    '',
    '| 事实 | 值 | 复核命令 |',
    '|---|---|---|',
    ...rows.map(([k, v, c]) => `| ${pad(k)} | **${v}** | ${c} |`),
    '',
    '## 重新生成 / 校验',
    '',
    '```bash',
    'node tools/facts.mjs --write   # 重新生成并注入 README 等文件的事实块',
    'node tools/facts.mjs --check   # 只比对，不一致退出 1（CI 用这个）',
    '```',
    '',
    '## 这些数字的口径',
    '',
    '- **单元测试**取 `node --test` 的 `pass`/`fail` 计数；断言数按测试文件里的 `✔` 行统计。',
    '- **案例断言**取 `cases --json` 里每条 `checks` 的条数之和；`mustNotReport` 现在是**真的去查输出**（R15），',
    '  不再是"声明即通过"。',
    '- **单位自检**只比对四组硬编码实测样本（1 oz=0.40157、1.5 oz=0.59843、1.0=0.254 mm、1.9685=0.5 mm），',
    '  它证明"换算口径没变"，**不证明当前客户端版本没变**——真正的版本漂移要靠重新采集样本，见 `docs/findings.md` F1。',
    '- 本表不含任何"历史实验"数字（例如早期自动布线版本的 290 → 35），那些样本不在仓库里，不作为可复现主张。',
    '',
  ].join('\n');
}

/** 注入事实块 */
function factBlock(f) {
  return [
    START,
    `<!-- 本块由 tools/facts.mjs 生成，请勿手改 -->`,
    `- 版本 v${f.version}（Node ${f.node}）`,
    `- 命令 ${f.commands.ready}/${f.commands.total} 已实现`,
    `- 单元测试 **${f.tests.pass}** 项通过（失败 ${f.tests.fail}）`,
    `- 自检 **${f.selftest.total - f.selftest.failed}/${f.selftest.total}** 通过`,
    `- 案例 **${f.cases.cases}** 个、断言 **${f.cases.passed}/${f.cases.checks}** 通过`,
    `- DRC 基准单位 ${f.units.baseMm} mm（残差 ${f.units.maxRelError}）`,
    END,
  ].join('\n');
}

/** 替换文件里的事实块；没有块就报告 */
function injectInto(file, block) {
  const abs = join(ROOT, file);
  if (!existsSync(abs)) return { file, changed: false, reason: '不存在' };
  const text = readFileSync(abs, 'utf8');
  const a = text.indexOf(START);
  const b = text.indexOf(END);
  if (a < 0 || b < 0 || b < a) return { file, changed: false, reason: '没有事实块' };
  const next = text.slice(0, a) + block + text.slice(b + END.length);
  const changed = next !== text;
  writeFileSync(abs, next, 'utf8');
  return { file, changed, reason: changed ? '已更新' : '无变化' };
}

function main(argv) {
  const check = argv.includes('--check');
  const write = argv.includes('--write') || !check;
  const facts = collectFacts();
  const md = factsMarkdown(facts);
  const factsPath = join(ROOT, 'docs/facts.md');

  if (check) {
    const cur = existsSync(factsPath) ? readFileSync(factsPath, 'utf8') : '';
    const same = cur.trim() === md.trim();
    const block = factBlock(facts);
    let drift = [];
    for (const f of INJECT_FILES) {
      const abs = join(ROOT, f);
      if (!existsSync(abs)) continue;
      const text = readFileSync(abs, 'utf8');
      const a = text.indexOf(START);
      const b = text.indexOf(END);
      if (a < 0 || b < 0) { drift.push(`${f}：没有事实块`); continue; }
      if (text.slice(a, b + END.length) !== block) drift.push(`${f}：事实块过期`);
    }
    if (!same) drift.unshift('docs/facts.md 与实测不一致');
    if (drift.length) {
      console.error('事实表已漂移：');
      for (const d of drift) console.error('  - ' + d);
      console.error('跑 `node tools/facts.mjs --write` 重新生成。');
      return 1;
    }
    console.log(`事实表一致：测试 ${facts.tests.pass} 项、自检 ${facts.selftest.total} 项、案例断言 ${facts.cases.passed}/${facts.cases.checks}`);
    return 0;
  }

  if (write) {
    writeFileSync(factsPath, md, 'utf8');
    const block = factBlock(facts);
    for (const f of INJECT_FILES) {
      const r = injectInto(f, block);
      console.log(`  ${f}: ${r.reason}`);
    }
    console.log(`写出 ${factsPath}`);
    console.log(`  测试 ${facts.tests.pass} 项（失败 ${facts.tests.fail}）、自检 ${facts.selftest.total - facts.selftest.failed}/${facts.selftest.total}、` +
      `案例 ${facts.cases.cases} 个 / 断言 ${facts.cases.passed}/${facts.cases.checks}`);
    return facts.tests.fail === 0 && facts.selftest.ok && facts.cases.ok ? 0 : 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}