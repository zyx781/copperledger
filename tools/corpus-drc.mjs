#!/usr/bin/env node
/**
 * `tools/corpus-drc.mjs` —— 把语料里的导出包批量跑成 `ir.json` + `drc.json` 对。
 *
 * 这是 P1-1b（标注集 6 → 40）的数据来源：标注要的是"真实板的几何判词"，
 * 而几何判词必须先有引擎 DRC。链路见 F87：
 *
 *   导出包 →（离线 import）→ ir.json          选哪块板由离线通道定（默认图元最多）
 *          →（engine-drc --board-of ir）→ drc.json  引擎跑**同一块板**
 *          →（verdict）→ verdict.json         几何判词在这儿
 *
 * 产物默认写到 `datasets/engine-drc/`（已 gitignore：这些是从真实板派生的中间件，
 * 入库的只有清单与标注集）。
 *
 * 用法：
 *   node tools/corpus-drc.mjs                     # 跑 datasets/cache 下所有 .epro2
 *   node tools/corpus-drc.mjs --only oshwhub-b1,jlc-ra6e2
 *   node tools/corpus-drc.mjs --limit 5 --skip-existing
 *
 * 退出码：0 全部成功（或全部跳过）；1 有板失败（逐条写明原因）；2 参数/环境问题。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const CACHE = join(ROOT, 'datasets', 'cache');
const OUT = join(ROOT, 'datasets', 'engine-drc');

const argv = process.argv.slice(2);
const a = { _: [] };
for (let i = 0; i < argv.length; i++) {
  const t = argv[i];
  if (!t.startsWith('--')) { a._.push(t); continue; }
  const k = t.slice(2);
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('--')) a[k] = true;
  else { a[k] = next; i++; }
}

/** 跑一条子命令，返回 { code, stdout, stderr } */
function run(cmd, args, timeoutMs) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message ?? null };
}

const node = process.execPath;
const BIN = join(ROOT, 'bin', 'copperledger.js');
const ENGINE_DRC = join(ROOT, 'tools', 'engine-drc.mjs');

if (!existsSync(CACHE)) {
  console.error(`语料目录不存在：${CACHE}（先跑 node tools/fetch-datasets.mjs）`);
  process.exit(2);
}

let files = readdirSync(CACHE).filter((n) => n.toLowerCase().endsWith('.epro2')).sort();
if (a.only) {
  const want = String(a.only).split(',').map((s) => s.trim()).filter(Boolean);
  files = files.filter((n) => want.includes(n.replace(/\.epro2$/i, '')));
}
if (a.limit) files = files.slice(0, Number(a.limit));
if (!files.length) {
  console.error('没有匹配的导出包');
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });
const summaryPath = join(OUT, 'summary.json');
const summary = existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, 'utf8')) : { boards: {} };
const failures = [];

for (const name of files) {
  const id = name.replace(/\.epro2$/i, '');
  const irPath = join(OUT, `${id}.ir.json`);
  const drcPath = join(OUT, `${id}.drc.json`);
  const vPath = join(OUT, `${id}.verdict.json`);
  const skip = a['skip-existing'] !== false && existsSync(irPath) && existsSync(drcPath) && existsSync(vPath);
  if (skip) { console.log(`  skip  ${id}（已有 ir/drc/verdict）`); continue; }

  const t0 = Date.now();
  console.log(`\n=== ${id}`);
  // ① 离线 IR
  const imp = run(node, [BIN, 'import', join(CACHE, name), '--out', irPath, '--json'], 600_000);
  if (imp.code !== 0 || !existsSync(irPath)) {
    const why = (imp.stderr || imp.stdout).trim().split('\n').slice(-3).join(' ');
    console.log(`  FAIL 离线 import：${why}`);
    failures.push({ id, stage: 'import', why });
    continue;
  }
  let impJson = null;
  try { impJson = JSON.parse(imp.stdout.slice(imp.stdout.indexOf('{'), imp.stdout.lastIndexOf('}') + 1)); } catch { /* 忽略 */ }
  console.log(`  ① IR   ${impJson?.docUuid ?? '?'}  图元 ${impJson?.stats?.prims ?? '?'}`);
  // 空板（离线通道没读出图元）跑出来的 DRC 没有对象可归因，不能当标注来源
  if (!(impJson?.stats?.prims >= 10)) {
    console.log('  skip  离线 IR 图元太少（<10），这份 ir 不对应一块可判定的板');
    failures.push({ id, stage: 'import-empty', why: `prims=${impJson?.stats?.prims ?? '?'}` });
    continue;
  }

  // ② 引擎 DRC（对号）
  const drc = run(node, [ENGINE_DRC, join(CACHE, name), '--board-of', irPath, '--out', drcPath, '--json'], 1_800_000);
  if (drc.code !== 0 || !existsSync(drcPath)) {
    const why = (drc.stderr || drc.stdout).trim().split('\n').filter(Boolean).slice(-3).join(' ');
    console.log(`  FAIL 引擎 DRC：${why}`);
    failures.push({ id, stage: 'drc', why, ir: impJson?.docUuid ?? null });
    continue;
  }
  let drcJson = null;
  try { drcJson = JSON.parse(drc.stdout.slice(drc.stdout.indexOf('{'), drc.stdout.lastIndexOf('}') + 1)); } catch { /* 忽略 */ }
  console.log(`  ② DRC  状态 ${drcJson?.drcState ?? '?'}  判词 ${drcJson?.violations ?? '?'}  板 ${drcJson?.pcb?.name ?? '?'}`);

  // ③ 归因
  const v = run(node, [BIN, 'verdict', irPath, '--drc', drcPath, '--out', vPath], 600_000);
  if (v.code !== 0 || !existsSync(vPath)) {
    const why = (v.stderr || v.stdout).trim().split('\n').slice(-3).join(' ');
    console.log(`  FAIL verdict：${why}`);
    failures.push({ id, stage: 'verdict', why });
    continue;
  }
  let verdict = null;
  try { verdict = JSON.parse(readFileSync(vPath, 'utf8')); } catch { /* 忽略 */ }
  const counts = verdict?.counts ?? {};
  const geometric = ['real-short', 'real-clearance', 'board-edge', 'same-net-contact', 'engine-noise', 'unexplained']
    .reduce((n, k) => n + (counts[k] ?? 0), 0);
  console.log(`  ③ 判词 几何 ${geometric} 条  ${JSON.stringify(counts)}`);

  summary.boards[id] = {
    docUuid: impJson?.docUuid ?? null,
    prims: impJson?.stats?.prims ?? null,
    pcbName: drcJson?.pcb?.name ?? null,
    drcState: drcJson?.drcState ?? null,
    violations: drcJson?.violations ?? null,
    counts,
    geometric,
    ms: Date.now() - t0,
  };
  writeFileSync(summaryPath, JSON.stringify(summary, null, 1), 'utf8');
}

const done = Object.keys(summary.boards).length;
const geo = Object.values(summary.boards).reduce((n, b) => n + (b.geometric ?? 0), 0);
console.log(`\n汇总：${done} 块板已有 ir/drc/verdict；几何判词合计 ${geo} 条；失败 ${failures.length} 块`);
for (const f of failures) console.log(`  FAIL ${f.id}（${f.stage}）：${f.why}`);
writeFileSync(summaryPath, JSON.stringify(summary, null, 1), 'utf8');
process.exit(failures.length ? 1 : 0);