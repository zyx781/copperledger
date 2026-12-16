/**
 * `tools/batch-engine-drc.mjs` 的单测（F120）。
 *
 * 这个工具本身要调编辑器客户端，测试里**只跑 `--dry-run`**：把 manifest / 缓存目录 / 输出目录
 * 全指到临时目录，验证"计划怎么分堆"——已完成的跳过、语料不在的单独列、`--only` / `--limit` 生效、
 * 未知参数被拒。真跑一块板的路径由 `tools/engine-drc.mjs` 自己的实测记录负责（见 docs/evidence.md）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { saveEngineResult } from '../tools/lib/engine-results.mjs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = resolve(import.meta.dirname, '..');
const TOOL = join(ROOT, 'tools', 'batch-engine-drc.mjs');

/** 造一个迷你语料环境：3 个 epro2 来源 + 1 个 kicad 来源（kicad 不该进计划） */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'cl-batch-'));
  const cache = join(base, 'cache');
  const out = join(base, 'out');
  mkdirSync(cache, { recursive: true });
  mkdirSync(out, { recursive: true });
  const manifest = {
    sources: [
      { id: 'board-a', family: 'oshwhub-user', format: 'epro2' },
      { id: 'board-b', family: 'oshwhub-user', format: 'epro2' },
      { id: 'board-c', family: 'jlc-official', format: 'epro2' },
      { id: 'board-k', family: 'kicad-demo', format: 'kicad_pcb' },
    ],
  };
  writeFileSync(join(base, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  // a、b 的包在；c 的包不在（用来验证"语料不在 ≠ 没有判词"）
  writeFileSync(join(cache, 'board-a.epro2'), 'x', 'utf8');
  writeFileSync(join(cache, 'board-b.epro2'), 'x', 'utf8');
  // a 已经有 drc.json（含判词总数）→ 应跳过；b 的 drc.json 是半截空壳 → 必须重跑
  for (const id of ['board-a', 'board-b', 'board-c']) {
    writeFileSync(join(out, id + '.ir.json'), JSON.stringify({ exportMeta: { docUuid: id } }));
  }
  writeFileSync(join(out, 'board-a.drc.json'), JSON.stringify({
    ok: true, pcb: { uuid: 'board-a' }, drcState: 'failed', totalCount: 7,
    violations: Array(7).fill({ errorType: 'Safe Spacing', position: { x: 0, y: 0 } }),
  }));
  writeFileSync(join(out, 'board-b.drc.json'), '{ not json', 'utf8');
  return { base, cache, out };
}

function run(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
}

test('批跑计划：已完成的跳过、半截文件重跑、语料不在单独列、kicad 不进计划', () => {
  const { base, cache, out } = fixture();
  try {
    const p = run(['--dry-run', '--json', '--manifest', join(base, 'manifest.json'), '--cache', cache, '--out-dir', out]);
    assert.equal(p.status, 0, p.stderr);
    const j = JSON.parse(p.stdout);
    assert.deepEqual(j.planned.map((x) => x.id), ['board-b'], '只有 b 要跑（a 已完成、c 语料不在）');
    assert.deepEqual(j.skipped.map((x) => x.id), ['board-a']);
    assert.equal(j.skipped[0].total, 7);
    assert.deepEqual(j.missing.map((x) => x.id), ['board-c']);
    assert.ok(!JSON.stringify(j).includes('board-k'), 'kicad_pcb 不该进引擎 DRC 计划');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('批跑计划：--only 过滤；--limit 只裁本轮要跑的块', () => {
  const { base, cache, out } = fixture();
  try {
    const one = run(['--dry-run', '--json', '--only', 'board-a', '--only', 'board-b',
      '--manifest', join(base, 'manifest.json'), '--cache', cache, '--out-dir', out]);
    const j1 = JSON.parse(one.stdout);
    assert.deepEqual([...j1.planned, ...j1.skipped].map((x) => x.id).sort(), ['board-a', 'board-b']);

    // 把 a 的 drc 去掉，让 a、b 都要跑，再用 --limit 1 只跑一块
    rmSync(join(out, 'board-a.drc.json'), { force: true });
    const lim = run(['--dry-run', '--json', '--limit', '1',
      '--manifest', join(base, 'manifest.json'), '--cache', cache, '--out-dir', out]);
    const j2 = JSON.parse(lim.stdout);
    assert.equal(j2.planned.length, 1, '--limit 1 → 本轮只跑一块');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('批跑计划：没有要跑的块时退出 0，且明确说"没有要跑的"（不是静默）', () => {
  const { base, cache, out } = fixture();
  try {
    const p = run(['--dry-run', '--only', 'board-a',
      '--manifest', join(base, 'manifest.json'), '--cache', cache, '--out-dir', out]);
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /要跑 0 块/);
    assert.match(p.stdout, /已完成跳过 1 块/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('未知参数被拒，并给出提示', () => {
  const p = run(['--dry-run', '--verbos']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /未知参数 --verbos/);
});

function sandbox(t) {
  const f = fixture();
  t.after(() => rmSync(f.base, { recursive: true, force: true }));
  f.cli = (...args) => run(['--manifest', join(f.base, 'manifest.json'), '--cache', f.cache,
    '--out-dir', f.out, ...args]);
  return f;
}
const zero = { ok: true, pcb: { uuid: 'board-b' }, drcState: 'passed', totalCount: 0, violations: [] };

test('选板支持等号，拼错任意一个 ID、缺值或错误开关不能扩大执行范围', t => {
  const { cli } = sandbox(t);
  const plan = JSON.parse(cli('--dry-run', '--json', '--only=board-b').stdout);
  assert.deepEqual([plan.planned.length, plan.skipped.length, plan.missing.length], [1, 0, 0]);
  for (const bad of [['--only'], ['--only=board-a', '--only', 'typo'], ['--family=typo'],
    ['--limit=0'], ['--limit=oops'], ['--limit', '1.5'], ['--timeout=-2'], ['--dry-run=false']]) {
    assert.equal(cli('--dry-run', ...bad).status, 2, bad.join(' '));
  }
  assert.match(cli('--help').stdout, /--board-list/);
});

test('缺板号、失败、未完成、截断和只有总数的报告均不能跳过或通过验收', t => {
  const { out, cli } = sandbox(t);
  for (const invalid of [{ totalCount: 0 }, { ...zero, ok: false }, { ...zero, pcb: {} },
    { ...zero, pcb: { uuid: 'board-a' } }, { ...zero, drcState: 'running' },
    { ...zero, totalCount: 1 }, { ...zero, totalCount: null }, { ...zero, totalCount: 1, violations: [{}] }]) {
    writeFileSync(join(out, 'board-b.drc.json'), JSON.stringify(invalid));
    const plan = JSON.parse(cli('--only=board-b', '--dry-run', '--json').stdout);
    assert.equal(plan.planned.length, 1);
    assert.ok(plan.planned[0].reason);
    assert.equal(cli('--only=board-b', '--check').status, 3);
  }
});

test('验收统计含真实零条的报告，接受已完成但有违规的报告，拒绝缺失 IR', t => {
  const { out, cli } = sandbox(t);
  writeFileSync(join(out, 'board-b.drc.json'), JSON.stringify(zero));
  const res = cli('--check', '--family=oshwhub-user', '--json');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), {
    ok: true, selected: 2, complete: 2, total: 7, incomplete: [],
    largest: { id: 'board-a', count: 7, share: 1 }, identicalViolations: [],
  });
  rmSync(join(out, 'board-b.ir.json'));
  assert.equal(cli('--check', '--only=board-b').status, 2);
  const plan = JSON.parse(cli('--dry-run', '--only=board-b', '--json').stdout);
  assert.equal(plan.planned.length, 0);
  assert.match(plan.missing[0].reason, /board-b.ir.json/);
});

test('验收列出相同非空明细，保留原始总数，空报告不触发重复提醒', t => {
  const { out, cli } = sandbox(t);
  const a = join(out, 'board-a.drc.json');
  const b = join(out, 'board-b.drc.json');
  const check = () => JSON.parse(cli('--check', '--family=oshwhub-user', '--json').stdout);
  writeFileSync(b, JSON.stringify({ ...JSON.parse(readFileSync(a)), pcb: zero.pcb }));
  const report = check();
  assert.deepEqual(report.identicalViolations, [{ ids: ['board-a', 'board-b'], count: 7 }]);
  assert.equal(report.total, 14);
  assert.equal(report.largest.share, 0.5);
  writeFileSync(a, JSON.stringify({ ...zero, pcb: { uuid: 'board-a' } }));
  writeFileSync(b, JSON.stringify(zero));
  assert.deepEqual(check().identicalViolations, []);
  assert.equal(check().largest, null);
});

test('交接清单只选包内的板，工程和 IR 任一变化都会拦截', t => {
  const { base, cache, out, cli } = sandbox(t);
  const pkg = join(cache, 'board-b.epro2');
  const ir = join(out, 'board-b.ir.json');
  const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const list = join(base, 'board-list.json');
  writeFileSync(list, JSON.stringify({ boards: [{ id: 'board-b', epro2Sha256: hash(pkg), irSha256: hash(ir) }] }));
  const args = ['--board-list', list];
  const plan = JSON.parse(cli(...args, '--dry-run', '--json').stdout);
  assert.deepEqual(plan.planned.map(p => p.id), ['board-b']);
  assert.deepEqual([...plan.skipped, ...plan.missing], []);
  assert.equal(cli(...args, '--only=board-a', '--check').status, 2);
  for (const path of [pkg, ir]) {
    const original = readFileSync(path);
    writeFileSync(path, 'changed');
    const check = cli(...args, '--check');
    assert.equal(check.status, 2);
    assert.match(check.stdout, /SHA-256/);
    writeFileSync(path, original);
  }
});

test('保存前核验板号，错误结果不会覆盖已有报告', t => {
  const { out } = sandbox(t);
  const dest = join(out, 'board-b.drc.json');
  saveEngineResult(dest, zero, 'board-b');
  assert.throws(() => saveEngineResult(dest, { ...zero, pcb: { uuid: 'other' } }, 'board-b'), /UUID/);
  assert.deepEqual(JSON.parse(readFileSync(dest)), zero);
});
