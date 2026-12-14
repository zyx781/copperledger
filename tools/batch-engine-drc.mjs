#!/usr/bin/env node
/**
 * `tools/batch-engine-drc.mjs` —— 一次给**很多块**板跑引擎 DRC，可断点续跑（F120）。
 *
 * 为什么要有它：
 *   引擎 DRC 只能由编辑器客户端跑，而**本机客户端固定在 ONLINE 模式**（官方文档写明不能切回离线）。
 *   ONLINE 跑一块板就要往云工程里导一次（一条导入 = 8 份 PCB 文档，删不掉，F115 期间堆到 41 份）。
 *   所以要补 12 块新板的判词，正确做法是**换一台能跑离线客户端的机器**：
 *   把语料 `.epro2` + 已有的 `*.ir.json` 拷过去，跑这一条命令，把 `*.drc.json` 带回来。
 *
 *   `tools/engine-drc.mjs` 只处理**一块**板；这里只做"循环 + 幂等 + 断点 + 汇总"，
 *   单块的导入/打开/取值逻辑一条都不重写（避免两套实现各自漂移）。
 *
 * 用法：
 *   node tools/batch-engine-drc.mjs --dry-run                        # 只打计划，不碰客户端
 *   node tools/batch-engine-drc.mjs                                  # 真跑（需要客户端）
 *   node tools/batch-engine-drc.mjs --family oshwhub-user --limit 3
 *   node tools/batch-engine-drc.mjs --only oshwhub-tspi3m --only oshwhub-b2
 *   node tools/batch-engine-drc.mjs --online --project <uuid> --stage <工程根>   # 仅在本机 ONLINE 时用
 *
 * 幂等：目标 `datasets/engine-drc/<id>.drc.json` 已存在且能解析出判词总数就跳过（`--force` 重跑）。
 * 断点：每块跑完立刻往 `<out-dir>/_batch-log.jsonl` 追加一行，中途 Ctrl-C 也不会丢已完成的结果。
 *
 * 退出码：0 全部成功（或全部已存在）；2 参数/环境问题（没有客户端、找不到语料）；3 有板失败。
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertKnown, flagValue } from './lib/flags.mjs';
import { parseLcedaVersion } from '../src/eda/version.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ENGINE_DRC = join(HERE, 'engine-drc.mjs');

const USAGE = 'node tools/batch-engine-drc.mjs [--dry-run] [--force] [--family F] [--only id]... [--limit N] '
  + '[--out-dir D] [--cache D] [--manifest F] [--online --project UUID [--stage DIR]] [--timeout 毫秒] [--json]';
const SCRIPT = 'tools/batch-engine-drc.mjs';

const argv = process.argv.slice(2);
assertKnown(argv, {
  bool: ['--dry-run', '--force', '--json', '--online'],
  value: ['--family', '--only', '--limit', '--out-dir', '--cache', '--project', '--stage', '--timeout', '--manifest'],
  script: SCRIPT,
  usage: USAGE,
});

/** `--only` 可重复；其余取值开关只取最后一次 */
const only = [];
for (let i = 0; i < argv.length; i++) if (argv[i] === '--only' && argv[i + 1]) only.push(argv[i + 1]);
const flag = (name, fallback) => flagValue(argv, name, { script: SCRIPT, usage: USAGE }) ?? fallback;

const dryRun = argv.includes('--dry-run');
const force = argv.includes('--force');
const online = argv.includes('--online');
const asJson = argv.includes('--json');
const family = flag('--family', null);
const limit = Number(flag('--limit', 0)) || 0;
const outDir = resolve(flag('--out-dir', join(ROOT, 'datasets', 'engine-drc')));
const cacheDir = resolve(flag('--cache', join(ROOT, 'datasets', 'cache')));
const timeoutMs = Number(flag('--timeout', 900_000));

// ---------- 计划：从 manifest 里挑板 ----------
const manifestPath = resolve(flag('--manifest', join(ROOT, 'datasets', 'manifest.json')));
let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (e) {
  console.error(`读不到 manifest.json（${e?.message ?? e}）：${manifestPath}`);
  process.exit(2);
}

let sources = (manifest.sources ?? []).filter((s) => (s.format ?? 'kicad_pcb') === 'epro2');
if (family) sources = sources.filter((s) => s.family === family);
if (only.length) sources = sources.filter((s) => only.includes(s.id));

/** 目标文件名沿用现有约定：`<id>.drc.json` */
const targetOf = (id) => join(outDir, `${id}.drc.json`);
const irOf = (id) => join(outDir, `${id}.ir.json`);

/** 已存在且能解析出判词总数 → 视为已完成（空壳/半截文件不算，必须重跑） */
function alreadyDone(path) {
  if (!existsSync(path)) return null;
  try {
    const j = JSON.parse(readFileSync(path, 'utf8'));
    const total = j?.totalCount ?? j?.summary?.total ?? j?.drc?.totalCount ?? null;
    if (total === null) return null;
    return { total, bytes: statSync(path).size };
  } catch {
    return null;
  }
}

const plan = sources.map((s) => {
  const pkg = join(cacheDir, `${s.id}.epro2`);
  const target = targetOf(s.id);
  const done = force ? null : alreadyDone(target);
  const ir = irOf(s.id);
  return {
    id: s.id,
    family: s.family ?? '',
    pkg,
    pkgExists: existsSync(pkg),
    target,
    ir: existsSync(ir) ? ir : null,
    skip: !!done,
    doneTotal: done?.total ?? null,
  };
});

/** `--limit` 只裁"本轮要跑的那部分"：已完成的仍留在计划里用于汇总 */
{
  let budget = limit > 0 ? limit : Infinity;
  for (const p of plan) {
    if (p.skip || !p.pkgExists) continue;
    if (budget > 0) { budget--; continue; }
    p.limitSkip = true;
  }
}

const todo = plan.filter((p) => !p.skip && p.pkgExists && !p.limitSkip);
const skipped = plan.filter((p) => p.skip);
const missing = plan.filter((p) => !p.skip && !p.pkgExists);
const deferred = plan.filter((p) => p.limitSkip);

if (asJson && dryRun) {
  console.log(JSON.stringify({
    dryRun: true, outDir, cacheDir, online,
    planned: todo.map((p) => ({ id: p.id, family: p.family, target: p.target, boardOf: p.ir })),
    skipped: skipped.map((p) => ({ id: p.id, total: p.doneTotal })),
    missing: missing.map((p) => ({ id: p.id, pkg: p.pkg })),
  }, null, 2));
  process.exit(0);
}

if (dryRun) {
  console.log(`引擎 DRC 批跑计划（dry-run，不碰客户端）`);
  console.log(`  输出目录  ${outDir}`);
  console.log(`  语料目录  ${cacheDir}`);
  console.log(`  要跑 ${todo.length} 块 / 已完成跳过 ${skipped.length} 块 / 语料不在 ${missing.length} 块`
    + (deferred.length ? ` / --limit 暂不跑 ${deferred.length} 块` : ''));
  for (const p of todo) {
    console.log(`  - ${p.id.padEnd(24)} ${p.family.padEnd(14)} ${p.ir ? '按 IR 对板' : '不指定板（多板工程会挑第一块）'}`);
  }
  for (const p of skipped) console.log(`  = ${p.id.padEnd(24)} 已有 drc.json（判词 ${p.doneTotal} 条）`);
  for (const p of missing) console.log(`  ? ${p.id.padEnd(24)} 语料不在：${p.pkg}`);
  for (const p of deferred) console.log(`  … ${p.id.padEnd(24)} 按 --limit 本轮不跑`);
  if (missing.length) console.log('  （语料不在 ≠ 没有判词：先跑 node tools/fetch-datasets.mjs）');
  process.exit(0);
}

if (!todo.length) {
  console.log(`没有要跑的板（已完成 ${skipped.length} 块 / 语料不在 ${missing.length} 块）`);
  process.exit(missing.length && !skipped.length ? 2 : 0);
}

// ---------- 环境预检：没有客户端就别跑一半才失败 ----------
// 注意：`lceda-pro --version` 不是合法全局开关（实测返回 UNKNOWN_FLAG）；
// 版本在 `lceda-pro --help` 的第一行（`JLCEDA Pro 4.1.123.e61f456f`）。F123 修。
const doctor = spawnSync('lceda-pro', ['--help'], { encoding: 'utf8', shell: process.platform === 'win32' });
if (doctor.error || doctor.status !== 0) {
  console.error('本机没有嘉立创EDA 客户端（PATH 上找不到 `lceda-pro`）：');
  console.error('  这条命令要在装了客户端的机器上跑；只想看计划请加 --dry-run。');
  process.exit(2);
}
const parsed = parseLcedaVersion(doctor.stdout);
const clientVersion = parsed?.version ?? null;
if (clientVersion) console.log(`客户端：JLCEDA Pro ${clientVersion}`);
else console.log('客户端：lceda-pro 在 PATH 上（读不出版本号，继续）');
if (clientVersion && !clientVersion.startsWith('4.1.123')) {
  console.error(`注意：实测版本 ${clientVersion} 与既有判词所用的 4.1.123 不一致——判词口径可能不同，`
    + '建议先在目标机器上核对再全量跑（units --check 不检测版本漂移）。');
}
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

// ---------- 逐块跑 ----------
const logPath = join(outDir, '_batch-log.jsonl');
const results = [];
for (const p of todo) {
  const args = [ENGINE_DRC, p.pkg, '--out', p.target, '--json', '--timeout', String(timeoutMs)];
  if (p.ir) args.push('--board-of', p.ir);
  if (online) {
    args.push('--online');
    const project = flag('--project', null);
    if (project) args.push('--project', project);
    const stage = flag('--stage', null);
    if (stage) args.push('--stage', stage);
  }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ms = Date.now() - t0;
  const done = alreadyDone(p.target);
  const row = {
    id: p.id,
    at: new Date().toISOString(),
    clientVersion,
    status: r.status === 0 && done ? 'ok' : 'fail',
    ms,
    total: done?.total ?? null,
    exit: r.status,
    stderrTail: r.status === 0 ? undefined : String(r.stderr ?? '').trim().split('\n').slice(-3).join(' / '),
  };
  results.push(row);
  appendFileSync(logPath, `${JSON.stringify(row)}\n`, 'utf8');
  const mark = row.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`${mark} ${p.id.padEnd(24)} ${String(done?.total ?? '?').padStart(5)} 条判词  ${(ms / 1000).toFixed(1)} s`
    + (row.stderrTail ? `  ← ${row.stderrTail}` : ''));
}

const ok = results.filter((r) => r.status === 'ok');
const bad = results.filter((r) => r.status !== 'ok');
console.log('');
console.log(`批跑完成：成功 ${ok.length} / 失败 ${bad.length} / 跳过（已存在）${skipped.length}`
  + (missing.length ? ` / 语料不在 ${missing.length}` : ''));
console.log(`  日志 ${logPath}`);
if (bad.length) {
  console.log('  失败清单（先看 stderrTail，再单独跑那一块）：');
  for (const b of bad) console.log(`    ${b.id}  exit=${b.exit}  ${b.stderrTail ?? ''}`);
}
if (missing.length) for (const p of missing) console.log(`  语料不在：${p.id} → ${p.pkg}`);
process.exit(bad.length ? 3 : 0);
