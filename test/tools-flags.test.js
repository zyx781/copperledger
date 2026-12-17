/**
 * `tools/*.mjs` 的参数反向门禁（F107）。
 *
 * 背景：`src/cli` 的参数层统一之后，同一类缺陷在**自检工具**里还留了 4 处，而且更隐蔽——
 * 这些工具正是 AGENTS.md 里"每轮必跑"的守门人，它们的假绿等于守门人自己睡着了：
 *
 *   node tools/path-tokens.mjs --file     # 漏值 → 静默扫全语料，打"全部通过"
 *   node tools/probe-nan.mjs --family     # 漏值 → 等于不过滤，打"没有发现非有限包围盒"
 *   node tools/count-chars.mjs x.md --limit  # 漏值 → NaN → 任何字数都"超限"
 *   node tools/pick-corpus.mjs tree.json --out  # 漏值 → 静默写默认文件名
 *
 * 现在统一走 `tools/lib/flags.mjs`：给了名字没给值 → 退出 2；未知参数 → 退出 2 + 最近邻建议；
 * `--file` / `--family` 过滤不到任何东西 → 退出 2 并说明"是过滤词不对，不是语料不在"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

/** @param {string} tool @param {string[]} args */
const runTool = (tool, args) =>
  spawnSync(process.execPath, [join(ROOT, 'tools', tool), ...args], { encoding: 'utf8', cwd: ROOT });

const HAS_CORPUS = existsSync(join(ROOT, 'datasets', 'cache'));

test('F156：空格、标题和换行均计入限额，超限时不输出可粘贴内容', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-summary-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const path = join(dir,'input.md');
  for (const newline of ['\n','\r\n']) {
    writeFileSync(path,'# A'+newline+'**B C**');
    const ok = runTool('count-chars.mjs',['--limit','12',path,'--text']);
    assert.equal(ok.status,0,ok.stderr);
    assert.equal(ok.stdout,'A\nB C');
    const over = runTool('count-chars.mjs',[path,'--limit=11','--text']);
    assert.equal(over.status,1);
    assert.equal(over.stdout,'');
  }
});

test('path-tokens：`--file` 漏值退出 2（旧行为：静默扫全语料并打"全部通过"）', () => {
  const p = runTool('path-tokens.mjs', ['--file']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /--file 需要一个值/);
  assert.doesNotMatch(p.stdout, /都被读通了/);
});

test('path-tokens：`--verbos`（拼错）退出 2 并建议 --verbose', () => {
  const p = runTool('path-tokens.mjs', ['--verbos']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /未知参数 --verbos（是不是想写 --verbose？）/);
});

test('path-tokens：`--file` 过滤不到任何板时，说清"是过滤词不对"，而不是"语料不在"', { skip: !HAS_CORPUS && '本机没有语料（CI 常态）' }, () => {
  const p = runTool('path-tokens.mjs', ['--file', '__no_such_board__']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /没匹配到任何板/);
  assert.match(p.stderr, /没检查/);
  assert.doesNotMatch(p.stderr, /先取语料/, '语料明明在，不许让人去下语料');
});

test('probe-nan：`--family` 漏值退出 2（旧行为：等于不过滤，打"没有发现非有限包围盒"）', () => {
  const p = runTool('probe-nan.mjs', ['--family']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /--family 需要一个值/);
  assert.doesNotMatch(p.stdout, /没有发现非有限包围盒/);
});

test('probe-nan：`--family nope` 退出 2 并列出存在的 family（不许报"0 个"）', () => {
  const p = runTool('probe-nan.mjs', ['--family', 'nope']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /没有匹配到任何来源/);
  assert.match(p.stderr, /现有 family/);
});

test('count-chars：`--limit` 漏值退出 2（旧行为：NaN，任何字数都判"超限"）', () => {
  const p = runTool('count-chars.mjs', ['docs/summary-2000.md', '--limit']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /--limit 需要一个值/);
});

test('count-chars：`--limt`（拼错）退出 2 并建议 --limit', () => {
  const p = runTool('count-chars.mjs', ['docs/summary-2000.md', '--limt', '2000']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /未知参数 --limt（是不是想写 --limit？）/);
});

test('pick-corpus：`--out` 漏值退出 2（不许静默退回默认文件名）', () => {
  const p = runTool('pick-corpus.mjs', ['whatever.json', '--out']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /--out 需要一个值/);
});
