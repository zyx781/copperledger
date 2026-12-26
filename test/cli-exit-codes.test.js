/**
 * 输入闸门与**退出码语义**：0 / 1 / 2 三个码不能互相冒充。
 *
 * 这个文件来自一次实测：`copperledger report ir.json --verdict drc.json`
 * （把 DRC 报告当 verdict 报告传）会让 `verdict.items.length` 抛 TypeError，
 * 进程按 Node 默认记成退出码 **1**——和"门禁命中、结论不通过"完全同码。
 * 于是日志里"报告说不通过"与"工具崩了"无法区分，这正是本项目一直禁的那类
 * "把没做到写成做到"（F25/F32/F49/F59/F60/F104/F105），只是这次是反方向：
 * **把没跑起来写成了不通过。**
 *
 * 修法两条：
 *   1. 每条吃下游报告的命令自己做**形状闸门**（缺 `items` / 缺 `summary` → 退出 2 并说明该跑哪条命令）；
 *   2. `bin/copperledger.js` 兜住任何未捕获异常 → 退出 2，并打印"这不是不通过"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BIN = resolve(ROOT, 'bin', 'copperledger.js');
const IR = join(ROOT, 'cases', 'case3-seeded', 'ir.json');
const DRC = join(ROOT, 'cases', 'case3-seeded', 'drc.json');

/** @param {string[]} args */
const run = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: ROOT });

test('pack --json 输出可读的文件回执，verify 对缺少段落的输入给出结构化结果', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, '现场 复算.json');
  const p = run(['pack', IR, '--drc', DRC, '--out', out, '--json']);
  assert.equal(p.status, 0, p.stderr);
  const receipt = JSON.parse(p.stdout);
  assert.equal(receipt.out, out);
  assert.equal(receipt.bytes, statSync(out).size);
  const result = run(['verify', out, '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).recomputation.checks.length, 8);
  const missing = join(dir, 'missing.json');
  writeFileSync(missing, JSON.stringify({ format: receipt.format }));
  const bad = run(['verify', missing, '--json']);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).recomputation.executed, false);
});

test('归因、量化、修复、打包都拒绝另一块板的 DRC 以及失败的采集', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-identity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const failed = join(dir, 'failed.json');
  writeFileSync(failed, JSON.stringify({ ok: false, totalCount: 0, violations: [] }));
  const wrong = join(ROOT, 'cases', 'case4-pfc', 'drc.json');
  for (const cmd of ['verdict', 'drcstats', 'repair', 'pack']) {
    const out = join(dir, cmd + '.json');
    for (const [input, reason] of [[failed, /采集失败/], [wrong, /板号不符/]]) {
      const p = run([cmd, IR, '--drc', input, '--out', out, '--json']);
      assert.equal(p.status, 2, cmd + p.stderr);
      assert.match(p.stderr, reason);
      assert.equal(p.stdout, '');
      assert.equal(existsSync(out), false);
    }
  }
});

test('conn：误传 DRC 退出 2，不得输出全零连通报告', () => {
  const p = run(['conn', DRC, '--json']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /IR 校验失败/);
  assert.equal(p.stdout, '');
});

test('regress：单边、错传和空连通报告都退出 2，双通道有效才输出报告', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-regress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [v, c, empty, out] = ['v', 'c', 'null', 'out'].map(name => join(dir, name + '.json'));
  writeFileSync(empty, 'null');
  assert.equal(run(['verdict', IR, '--drc', DRC, '--out', v]).status, 0);
  assert.equal(run(['conn', IR, '--out', c]).status, 1);
  const args = ['regress', '--before', v, '--after', v, '--fail-on', 'introduced', '--json', '--out', out];
  const pair = (b, a) => ['--require-conn', '--conn-before', b, '--conn-after', a];
  for (const flags of [['--conn-after', c], ['--conn-before', c], pair(v, v), pair(c, v), pair(empty, empty)]) {
    const p = run([...args, ...flags]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /--conn-(before|after)/);
    assert.equal(p.stdout, '');
    assert.equal(existsSync(out), false);
  }
  const p = run([...args, ...pair(c, c)]);
  assert.equal(p.status, 0, p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.scope.connectivity, true);
  assert.deepEqual(result.connDiff.shorts, { before: 2, after: 2 });
  assert.ok(existsSync(out));
});

test('同板不同版本的判词和连通报告不能混用，分别核对回归两侧', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-revision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [v, c, wrong, out] = ['v', 'c', 'wrong', 'out'].map(n => join(dir, n + '.json'));
  const other = join(ROOT, 'cases', 'case1-driver', 'ir.json');
  assert.equal(run(['verdict', IR, '--drc', DRC, '--out', v]).status, 0);
  assert.equal(run(['conn', IR, '--out', c]).status, 1);
  assert.equal(run(['conn', other, '--out', wrong]).status, 1);
  const pair = (before, after) => ['regress', '--before', v, '--after', v,
    '--conn-before', before, '--conn-after', after, '--require-conn', '--fail-on', 'introduced'];
  for (const args of [['report', other, '--verdict', v], ['report', IR, '--conn', wrong],
    pair(wrong, c), pair(c, wrong)]) {
    const p = run([...args, '--out', out]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /IR 指纹不一致/);
    assert.equal(existsSync(out), false);
  }
});

test('旧连通报告缺指纹时标注核验范围，图元数冲突仍拒绝', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-legacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'c.json');
  const out = join(dir, 'page.html');
  const conn = JSON.parse(run(['conn', IR, '--json']).stdout);
  delete conn.inputs;
  writeFileSync(input, JSON.stringify(conn));
  const p = run(['report', IR, '--conn', input, '--out', out]);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stderr, /缺少 IR 指纹/);
  assert.match(readFileSync(out, 'utf8'), /缺少 IR 指纹/);
  conn.summary.prims++;
  writeFileSync(input, JSON.stringify(conn));
  assert.equal(run(['report', IR, '--conn', input, '--out', join(dir, 'other.html')]).status, 2);
});

test('report：显式传入 null 或缺计数的连通报告不能静默出图', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-missing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'input.json');
  const out = join(dir, 'report.html');
  for (const [flag, doc] of [['--verdict', null], ['--conn', null], ['--conn', { summary: {} }]]) {
    writeFileSync(input, JSON.stringify(doc));
    const p = run(['report', IR, flag, input, '--out', out]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.equal(existsSync(out), false);
  }
});

test('report：把 drc.json 当 --verdict 传 → 退出 2（旧行为：TypeError、退出 1，与"不通过"同码）', () => {
  const p = run(['report', IR, '--verdict', DRC, '--out', join(tmpdir(), 'cl-never.html')]);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /不是 verdict 报告/);
  assert.match(p.stderr, /copperledger verdict/);
});

test('report：把 drc.json 当 --conn 传 → 退出 2，并指明该跑哪条命令', () => {
  const p = run(['report', IR, '--conn', DRC, '--out', join(tmpdir(), 'cl-never2.html')]);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /不是 conn 报告/);
  assert.match(p.stderr, /copperledger conn/);
});

test('report：正常输入仍然退出 0 并写出文件（闸门没把正常路径挡掉）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-report-'));
  try {
    const out = join(dir, 'r.html');
    const p = run(['report', IR, '--out', out]);
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /报告已写出/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report：`{"prims":"nope"}` 这种"合法 JSON 但不是板子"的输入退出 2（旧行为：写出一份 5 KB 空报告并退出 0）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-crash-'));
  try {
    const bad = join(dir, 'bad-ir.json');
    writeFileSync(bad, JSON.stringify({ project: 'x', prims: 'nope' }), 'utf8');
    const p = run(['report', bad, '--out', join(dir, 'r.html')]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /IR 校验失败/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bin：内部异常记退出码 2（不是 1），且明说"这不是检查不通过"', () => {
  const p = spawnSync(process.execPath, [BIN, 'selftest'], {
    encoding: 'utf8',
    cwd: ROOT,
    env: { ...process.env, CL_FAULT_INJECT: '1' },
  });
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /内部错误/);
  assert.match(p.stderr, /不是[\s\S]{0,8}检查不通过/);
});

test('退出码三分：通过 0 / 门禁命中 1 / 没跑起来 2，同一条命令上都能见到', () => {
  const ok = run(['selftest']);
  assert.equal(ok.status, 0, ok.stderr);

  const gate = run(['verdict', IR, '--drc', DRC, '--fail-on', 'real']);
  assert.equal(gate.status, 1, gate.stderr);

  const broken = run(['verdict', join(ROOT, 'test', 'fixtures', '__nope__.json'), '--drc', DRC]);
  assert.equal(broken.status, 2, broken.stderr);
});
