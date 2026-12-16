/**
 * `tools/pack-offline-drc.mjs` 的单测（F123）。
 *
 * 这个工具是"任务 2"的出发动作：把还没有判词的板（.epro2 + .ir.json）打成可带走的包。
 * 测试里全部用临时目录，不碰真实语料；重点钉三件事：
 *   1) 已有 drc.json 的板不带走（除非 --force）；
 *   2) 缺包或 IR 时不打包（宁可不出半截包），退出 2 并说清是谁缺；
 *   3) 包里的 SHA256SUMS.txt 能逐条对上（26 条就是 13 块 × 2）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const ROOT = resolve(import.meta.dirname, '..');
const TOOL = join(ROOT, 'tools', 'pack-offline-drc.mjs');

const irFor = id => JSON.stringify({ prims: [], exportMeta: { docUuid: id } });
const report = (id, n) => JSON.stringify({
  pcb: { uuid: id }, ok: true, drcState: n ? 'failed' : 'passed', totalCount: n,
  violations: Array(n).fill({ errorType: 'Safe Spacing', position: { x: 0, y: 0 } }),
});

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'cl-pack-'));
  const cache = join(base, 'cache');
  const drc = join(base, 'drc');
  mkdirSync(cache, { recursive: true });
  mkdirSync(drc, { recursive: true });
  const manifest = {
    sources: [
      { id: 'board-a', family: 'oshwhub-user', format: 'epro2' },
      { id: 'board-b', family: 'oshwhub-user', format: 'epro2' },
      { id: 'board-c', family: 'kicad-demo', format: 'kicad_pcb' },
    ],
  };
  writeFileSync(join(base, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  writeFileSync(join(cache, 'board-a.epro2'), 'PKG-A', 'utf8');
  writeFileSync(join(drc, 'board-a.ir.json'), irFor('board-a'), 'utf8');
  writeFileSync(join(cache, 'board-b.epro2'), 'PKG-B', 'utf8');
  writeFileSync(join(drc, 'board-b.ir.json'), irFor('board-b'), 'utf8');
  return { base, cache, drc, out: join(base, 'bundle') };
}

const sha = (s) => createHash('sha256').update(s).digest('hex');

const run = (args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });

test('打包：只带走没有判词的板；包结构、board-list、SHA256SUMS 都对得上', () => {
  const f = fixture();
  try {
    // board-a 已有判词 → 不该进包
    writeFileSync(join(f.drc, 'board-a.drc.json'), report('board-a', 3), 'utf8');
    const p = run(['--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(p.status, 0, p.stderr + p.stdout);
    assert.ok(existsSync(join(f.out, 'board-list.json')));
    assert.ok(existsSync(join(f.out, 'README.md')));
    const list = JSON.parse(readFileSync(join(f.out, 'board-list.json'), 'utf8'));
    assert.deepEqual(list.boards.map((b) => b.id), ['board-b']);
    assert.equal(list.boards[0].epro2Sha256, sha('PKG-B'));
    assert.equal(list.boards[0].irSha256, sha(irFor('board-b')));
    assert.ok(existsSync(join(f.out, 'epro2', 'board-b.epro2')));
    assert.ok(existsSync(join(f.out, 'ir', 'board-b.ir.json')));
    assert.ok(!existsSync(join(f.out, 'epro2', 'board-a.epro2')), '有判词的板不该进包');
    const sums = readFileSync(join(f.out, 'SHA256SUMS.txt'), 'utf8').trim().split('\n');
    assert.equal(sums.length, 2, '一块板两条（epro2 + ir）');
    for (const line of sums) {
      const [h, rel] = line.split(/\s+/);
      const got = createHash('sha256').update(readFileSync(join(f.out, rel))).digest('hex');
      assert.equal(got, h, `${rel} 的 sha256 对不上`);
    }
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('缺包或缺 IR：不打包、退出 2、说清是谁缺', () => {
  const f = fixture();
  try {
    rmSync(join(f.cache, 'board-b.epro2'));
    const p = run(['--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(p.status, 2);
    assert.match(p.stderr, /board-b：语料包不在/);
    assert.ok(!existsSync(join(f.out, 'board-list.json')), '不能出半截包');

    // 把包放回去、拿掉 IR
    writeFileSync(join(f.cache, 'board-b.epro2'), 'PKG-B', 'utf8');
    rmSync(join(f.drc, 'board-b.ir.json'));
    const p2 = run(['--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(p2.status, 2);
    assert.match(p2.stderr, /board-b：IR 不在/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('dry-run 不写盘，只列清单与体积', () => {
  const f = fixture();
  try {
    const p = run(['--dry-run', '--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /打包计划（dry-run/);
    assert.match(p.stdout, /board-a/);
    assert.ok(!existsSync(f.out));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('--only 与 --force：过滤生效；force 连已有判词的也带走', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.drc, 'board-a.drc.json'), report('board-a', 3), 'utf8');
    const one = run(['--only', 'board-b', '--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(one.status, 0, one.stderr);
    const list = JSON.parse(readFileSync(join(f.out, 'board-list.json'), 'utf8'));
    assert.deepEqual(list.boards.map((b) => b.id), ['board-b']);

    const forced = run(['--force', '--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(forced.status, 0, forced.stderr);
    const list2 = JSON.parse(readFileSync(join(f.out, 'board-list.json'), 'utf8'));
    assert.deepEqual(list2.boards.map((b) => b.id).sort(), ['board-a', 'board-b']);
    // kicad_pcb 来源永远不进包
    assert.ok(!list2.boards.some((b) => b.id === 'board-c'));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('没有要打包的板时明说，不静默成功', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.drc, 'board-a.drc.json'), report('board-a', 3), 'utf8');
    writeFileSync(join(f.drc, 'board-b.drc.json'), report('board-b', 0), 'utf8');
    const p = run(['--out', f.out, '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc]);
    assert.equal(p.status, 0);
    assert.match(p.stdout, /没有要打包的板/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test('打包先跳过已验收报告再限量，损坏的报告仍需要打包', t => {
  const f = fixture();
  t.after(() => rmSync(f.base, { recursive: true, force: true }));
  writeFileSync(join(f.drc, 'board-a.drc.json'), report('board-a', 0));
  writeFileSync(join(f.drc, 'board-b.drc.json'), '{"totalCount":0}');
  const args = ['--dry-run', '--manifest', join(f.base, 'manifest.json'), '--cache', f.cache, '--drc-dir', f.drc];
  const p = run([...args, '--limit=1']);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /board-b/);
  assert.doesNotMatch(p.stdout, /board-a/);
  assert.equal(run([...args, '--only=board-x']).status, 2);
  assert.equal(run([...args, '--only']).status, 2);
  writeFileSync(join(f.drc, 'board-b.drc.json'), report('board-a', 0));
  assert.match(run([...args, '--only=board-b']).stdout, /board-b/);
});
