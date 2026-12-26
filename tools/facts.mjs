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
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLASSES, NON_GEOMETRIC } from '../src/verdict/categories.js';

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

/** 单元测试「注册数」（静态统计，跨 Node 版本稳定） */
function testFacts() {
  // 这里**不跑** node --test：一是为了让本表在 Node 20/22/24 上给出同一个结果
  // （不同版本的 reporter 文本不同），二是 CI 里本来就有一个 `node --test` 步骤
  // 负责"到底有没有通过"。本表只报"有多少个测试对象"，不冒充通过结论。
  const dir = join(ROOT, 'test');
  const files = readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
  let total = 0;
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8');
    total += (src.match(/^test\(/gm) ?? []).length;
  }
  return { files: files.length, total, ok: total > 0 };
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

/** findings.md 里的实证条目数（`## F…` 标题数） */
function findingsFacts() {
  const src = readFileSync(join(ROOT, 'docs/findings.md'), 'utf8');
  return (src.match(/^## F\d+/gm) ?? []).length;
}

/**
 * 收集全部事实。
 * @returns {Record<string, any>}
 */
export function collectFacts() {
  const p = pkg();
  const pfc = run(['bin/copperledger.js', 'reconcile', 'cases/case4-pfc/ir.json', '--gerber', 'cases/case4-pfc/gerber.zip', '--json']);
  if (pfc.status !== 0) throw new Error('PFC 制造对账失败：' + pfc.err);
  const { irPrimsChecked, samples, coverage } = JSON.parse(pfc.out).crossCheck.coverage;
  if (coverage !== 1) throw new Error('PFC 采样覆盖率已不是 100%，请复核制造对账证据');
  const fixture = JSON.parse(readFileSync(join(ROOT, 'cases/case5-mech/ir.json'), 'utf8'));
  return {
    pfc: [irPrimsChecked, samples],
    case5: [fixture.prims.length, fixture.nets.length],
    classes: [CLASSES.length, NON_GEOMETRIC.length],
    version: p.version,
    commands: commandFacts(),
    tests: testFacts(),
    selftest: selftestFacts(),
    cases: caseFacts(),
    units: unitsFacts(),
    findings: findingsFacts(),
  };
}

/**
 * 文档里**手写**的数字也要跟着事实表走（F121）。
 *
 * 为什么加这一层：2026-12-14 照 `docs/usage.md` 敲了一遍，发现手册里还写着 `6/6 个案例通过；
 * 断言 103/103`、`178 条单测`——这些数字没有任何门禁盯着，`facts.mjs` 原先只管它自己生成的
 * `docs/facts.md` 与 README 事实块。于是补成"关键位置的数字由脚本对账"：
 * 只查**定死的那几句话**（原文正则），不全文扫描——`findings.md` 里本来就满是历史数字，
 * 全文扫描必然误伤，而"只在它该出现的那一句里对账"既能抓漂移，又不会逼人删历史。
 */
const DOC_CROSSREFS = [
  {
    file: 'site/index.html',
    what: '离线案例总览断言数（运行 node bin/copperledger.js site 刷新）',
    re: /<div class="n">(\d+)\/(\d+)<\/div>\s*<div class="l">期望值断言通过<\/div>/,
    want: f => [f.cases.passed, f.cases.checks],
  },
  ...['README.md','docs/acceptance.md'].map(file => ({
    file,
    what: 'Case 5 图元及网络数',
    re: /Case 5[^|\n]+\| (\d+) 图元 \/ (\d+) 网络/,
    want: f => f.case5,
  })),
  {
    file: 'docs/acceptance.md',
    what: '几何与非几何分类数',
    re: /(\d+) 类几何判词与 (\d+) 类非几何判词/,
    want: f => f.classes,
  },
  {
    file: 'docs/usage.md',
    what: 'CI 片段里的单测条数',
    re: /node --test\s+#\s*(\d+) 条单测（(\d+) 个文件）/,
    want: (f) => [f.tests.total, f.tests.files],
  },
  {
    file: 'docs/usage.md',
    what: '第 1 节三条命令的实测输出（案例 / 断言）',
    re: /(\d+)\/(\d+) 个案例通过；断言 (\d+)\/(\d+)/,
    want: (f) => [f.cases.cases, f.cases.cases, f.cases.passed, f.cases.checks],
  },
  {
    file: 'docs/summary-2000.md',
    what: '第 4 节的测试、文件、案例、断言与命令数',
    re: /\*\*(\d+) 项测试 \/ (\d+) 个文件、(\d+) 个案例 \/ (\d+) 条断言、(\d+) 条命令/,
    want: (f) => [f.tests.total, f.tests.files, f.cases.cases, f.cases.checks, f.commands.ready],
  },
  {
    file: 'docs/summary-2000.md',
    what: '实证条目数（应与 findings.md 的 `## F…` 条数一致）',
    re: /仓库收录 \*\*(\d+) 条\*\*技术实证/,
    want: (f) => [f.findings],
  },
  {
    file: 'docs/submission.md',
    what: '第 4 栏的测试、案例、断言与命令数',
    re: /\| 四 \| 验证到什么程度 \| 测试 (\d+) \/ 案例 (\d+) \/ 断言 (\d+) \/ 命令 (\d+)/,
    want: (f) => [f.tests.total, f.cases.cases, f.cases.checks, f.commands.ready],
  },
  {
    file: 'docs/submission.md',
    what: '第 3 栏的实证条数',
    re: /F1–F(\d+) 实证清单（(\d+) 条/,
    want: (f) => [f.findings, f.findings],
  },
  ...['README.md', 'docs/usage.md', 'cases/README.md', 'docs/evidence.md', 'docs/summary-2000.md'].map(file => ({
    file,
    what: 'PFC 对账图元和采样点数',
    re: /(\d+) (?:个有网络的|个)?图元 \/ (\d+) (?:个)?采样点/,
    want: f => f.pfc,
  })),
];

/**
 * 对账：返回漂移清单（空 = 一致）。文件不在就报"读不到"，不当作通过。
 * @param {Record<string, any>} f 事实对象
 * @param {(file: string) => string|null} read 读文件（测试里可注入）
 */
export function checkDocCrossReferences(f, read) {
  const drift = [];
  for (const spec of DOC_CROSSREFS) {
    const text = read(spec.file);
    if (text === null) { drift.push(`${spec.file}：读不到（不当作通过）`); continue; }
    const m = text.match(spec.re);
    if (!m) { drift.push(`${spec.file}：找不到「${spec.what}」那一句（正则 ${spec.re}）`); continue; }
    const got = m.slice(1).map((x) => Number(x));
    const want = spec.want(f);
    if (got.length !== want.length || got.some((x, i) => x !== want[i])) {
      drift.push(`${spec.file}：${spec.what} 写的是 ${got.join(' / ')}，实测是 ${want.join(' / ')}`);
    }
  }
  return drift;
}

/** 事实表正文（不含时间戳，便于 --check 比对） */
function factsMarkdown(f) {
  const rows = [
    ['工具版本', `v${f.version}`, '`node bin/copperledger.js --version`'],
    ['命令数（已实现 / 计划中）', `${f.commands.ready} / ${f.commands.planned}`, '`node bin/copperledger.js --help`'],
    ['单元测试（注册数 / 文件数）', `${f.tests.total} / ${f.tests.files}`, '`node --test`（通过与否由 CI 该步骤保证）'],
    ['自检（通过 / 总数）', `${f.selftest.total - f.selftest.failed} / ${f.selftest.total}`, '`node bin/copperledger.js selftest`'],
    ['案例（通过 / 总数）', `${f.cases.cases} / ${f.cases.cases}`, '`node bin/copperledger.js cases`'],
    ['案例断言（通过 / 总数）', `${f.cases.passed} / ${f.cases.checks}`, '`node bin/copperledger.js cases -v`'],
    ['DRC 基准单位（推断 / 期望）', `${f.units.baseMm} / ${f.units.expectedMm} mm`, '`node bin/copperledger.js units --check`'],
    ['单位自检最大相对误差', String(f.units.maxRelError), '同上'],
    ['实证条目数（findings.md）', String(f.findings), '`grep -c "^## F" docs/findings.md`'],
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
    '- **单元测试**报的是**注册数**（静态统计 `test/*.test.js` 里的 `test(` 调用），不报"通过/失败"：',
    '  一是不同 Node 版本的 reporter 文本不同，写进表里 CI 会天天漂移；二是"到底通过没有"由 CI 的',
    '  `node --test` 步骤单独保证——一处判据只放在一处，避免两套口径互相打脸。',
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
    `- 版本 v${f.version}`,
    `- 命令 ${f.commands.ready}/${f.commands.total} 已实现`,
    `- 单元测试 **${f.tests.total}** 项（${f.tests.files} 个文件；通过与否由 CI 的 node --test 保证）`,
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
    // 手写数字的交叉引用（F121）
    const readDoc = (file) => {
      const abs = join(ROOT, file);
      return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
    };
    drift.push(...checkDocCrossReferences(facts, readDoc));
    if (drift.length) {
      console.error('事实表已漂移：');
      for (const d of drift) console.error('  - ' + d);
      console.error('跑 `node tools/facts.mjs --write` 重新生成。');
      return 1;
    }
    console.log(`事实表一致：测试 ${facts.tests.total} 项（${facts.tests.files} 个文件）、自检 ${facts.selftest.total} 项、案例断言 ${facts.cases.passed}/${facts.cases.checks}、实证 ${facts.findings} 条`);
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
    console.log(`  测试 ${facts.tests.total} 项（${facts.tests.files} 个文件）、自检 ${facts.selftest.total - facts.selftest.failed}/${facts.selftest.total}、` +
      `案例 ${facts.cases.cases} 个 / 断言 ${facts.cases.passed}/${facts.cases.checks}`);
    return facts.tests.ok && facts.selftest.ok && facts.cases.ok ? 0 : 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
