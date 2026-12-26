/**
 * `tools/facts.mjs` 的"手写数字交叉引用"单测（F121）。
 *
 * 背景：`docs/usage.md` 曾在 `facts --check` 全绿的情况下，写着 `6/6 个案例通过；断言 103/103`
 * 和 `178 条单测`——因为门禁只管脚本自己生成的两处，手写的那几句没人对账。
 * 这里用**注入的 reader** 造出"过期文档"，验证对账确实会红，且能说清是哪一句、写的是多少、实测是多少。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { checkDocCrossReferences } from '../tools/facts.mjs';

const FACTS = {
  pfc: [2393, 54083],
  case5: [29,15],
  classes: [8,3],
  commands: { ready: 24 },
  tests: { total: 524, files: 54 },
  cases: { cases: 10, checks: 175, passed: 175 },
  findings: 120,
};

const pfc = '2393 个图元 / 54083 个采样点';
const GOOD = {
  'site/index.html': '<div class="n">175/175</div>\n<div class="l">期望值断言通过</div>',
  'cases/README.md': pfc,
  'docs/evidence.md': '2393 个有网络的图元 / 54083 个采样点',
  'README.md': '**Case 5** 机制夹具 | 29 图元 / 15 网络\n2393 图元 / 54083 采样点',
  'docs/acceptance.md': '8 类几何判词与 3 类非几何判词\nCase 5 · 机制夹具 | 29 图元 / 15 网络',
  'docs/usage.md': [
    pfc,
    '- run: node --test                                                   # 524 条单测（54 个文件）',
    '10/10 个案例通过；断言 175/175',
  ].join('\n'),
  'docs/summary-2000.md': [
    pfc,
    '**524 项测试 / 54 个文件、10 个案例 / 175 条断言、24 条命令**',
    '仓库收录 **120 条**技术实证',
  ].join('\n'),
  'docs/submission.md': [
    '| 四 | 验证到什么程度 | 测试 524 / 案例 10 / 断言 175 / 命令 24 |',
    '| 三 | 怎么接进 EDA | 两条入口；F1–F120 实证清单（120 条，带复现方法） |',
  ].join('\n'),
};

const readerOf = (docs) => (file) => (file in docs ? docs[file] : null);

test('外部板扫描：README 逐组计数、分母与总数来自当前扫描报告', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const { corpus, results } = JSON.parse(read('datasets/scan-report.json'));
  const usable = results.filter(row => !row.error && !row.notApplicable);
  assert.equal(corpus.scanned, usable.length);
  assert.equal(corpus.boards, results.length);
  assert.equal(corpus.failed, 0);
  const readme = read('README.md');
  const sum = (rows, key) => rows.reduce((n,r) => n + r.designIntent[key], 0);
  for (const family of [...new Set(usable.map(r => r.family)), null]) {
    const rows = family ? usable.filter(r => r.family === family) : usable;
    const values = [family ? '`' + family + '`' : '合计', rows.length,
      rows.reduce((n,r) => n + r.prims, 0), sum(rows,'pourFreeNets'), sum(rows,'netsSplit'),
      sum(rows,'routedPourFreeNets'), sum(rows,'splitsInRouted')];
    const expected = '| ' + values.join(' | ') + ' |';
    assert.ok(readme.includes(expected), '请核对 README 外部语料表 ' + expected);
  }
});

test('一致时返回空清单', () => {
  assert.deepEqual(checkDocCrossReferences(FACTS, readerOf(GOOD)), []);
});

test('已提交的离线总览也必须与 cases 的断言总数和通过数一致', () => {
  const bad = { ...GOOD, 'site/index.html': GOOD['site/index.html'].replace('175/175', '173/174') };
  const drift = checkDocCrossReferences(FACTS, readerOf(bad));
  assert.equal(drift.length, 1);
  assert.match(drift[0], /site\/index.html.*173 \/ 174.*175 \/ 175/);
});

test('过期的测试数会被点名，且说清"写的是多少、实测是多少"', () => {
  const bad = { ...GOOD, 'docs/usage.md': GOOD['docs/usage.md'].replace('524 条单测（54 个文件）', '178 条单测（39 个文件）') };
  const drift = checkDocCrossReferences(FACTS, readerOf(bad));
  assert.equal(drift.length, 1);
  assert.match(drift[0], /docs\/usage\.md/);
  assert.match(drift[0], /178 \/ 39，实测是 524 \/ 54/);
});

test('案例/断言那一句过期也会红（这是当初真实发生过的那一条）', () => {
  const bad = { ...GOOD, 'docs/usage.md': GOOD['docs/usage.md'].replace('10/10 个案例通过；断言 175/175', '6/6 个案例通过；断言 103/103') };
  const drift = checkDocCrossReferences(FACTS, readerOf(bad));
  assert.equal(drift.length, 1);
  assert.match(drift[0], /6 \/ 6 \/ 103 \/ 103，实测是 10 \/ 10 \/ 175 \/ 175/);
});

test('那一句被删掉也算漂移（不许用"删掉就对"绕过）', () => {
  const bad = { ...GOOD, 'docs/summary-2000.md': GOOD['docs/summary-2000.md'].replace(/^\*\*524 .+$/m, '') };
  const drift = checkDocCrossReferences(FACTS, readerOf(bad));
  assert.equal(drift.length, 1);
  assert.match(drift[0], /找不到「第 4 节的测试、文件、案例、断言与命令数」/);
});

test('项目简述与参赛表的命令数均要跟随实际注册表', () => {
  const drift = checkDocCrossReferences({ ...FACTS, commands: { ready: 23 } }, readerOf(GOOD));
  assert.equal(drift.length, 2);
  assert.ok(drift.every(line => line.includes('命令数')));
});

test('文件读不到时明确报"读不到"，不当作通过', () => {
  const drift = checkDocCrossReferences(FACTS, readerOf({}));
  assert.equal(drift.length, 15, '包括离线总览在内的十五条交叉引用逐条报缺');
  assert.ok(drift.every((d) => /读不到（不当作通过）/.test(d)));
});

test('F156：Case 5 数量与分类数分别从图元和判词定义核对', () => {
  const bad = { ...GOOD, 'README.md': GOOD['README.md'].replace('29 图元 / 15 网络', '27 图元 / 14 网络'),
    'docs/acceptance.md': GOOD['docs/acceptance.md'].replace('8 类','6 类') };
  const drift = checkDocCrossReferences(FACTS, readerOf(bad));
  assert.equal(drift.length, 2);
  assert.match(drift[0], /27 \/ 14，实测是 29 \/ 15/);
  assert.match(drift[1], /6 \/ 3，实测是 8 \/ 3/);
});

test('F159：PFC 图元和采样点以同一次对账为准，五处材料逐一核验', () => {
  for (const file of ['README.md', 'docs/usage.md', 'cases/README.md', 'docs/evidence.md', 'docs/summary-2000.md']) {
    const bad = { ...GOOD, [file]: GOOD[file].replace('54083', '53946') };
    const drift = checkDocCrossReferences(FACTS, readerOf(bad));
    assert.equal(drift.length, 1);
    assert.ok(drift[0].startsWith(file));
    assert.match(drift[0], /2393 \/ 53946，实测是 2393 \/ 54083/);
  }
});
