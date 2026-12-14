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
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
  writeFileSync(join(out, 'board-a.drc.json'), JSON.stringify({ totalCount: 7 }), 'utf8');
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
