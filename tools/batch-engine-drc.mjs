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
 * 幂等：仅跳过与 IR 同板且明细完整的引擎报告（`--force` 重跑）。
 * 断点：每块跑完立刻往 `<out-dir>/_batch-log.jsonl` 追加一行，中途 Ctrl-C 也不会丢已完成的结果。
 *
 * 退出码：0 全部成功（或全部已存在）；2 参数/环境问题（没有客户端、找不到语料）；3 有板失败。
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHash } from 'node:crypto';
import { engineOptions, inputError, selectedBoards } from './lib/engine-options.mjs';
import { boardUuid, inspectResult, summarizeReports } from './lib/engine-results.mjs';
import { parseLcedaVersion } from '../src/eda/version.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ENGINE_DRC = join(HERE, 'engine-drc.mjs');

const USAGE = 'node tools/batch-engine-drc.mjs [--dry-run | --check] [--board-list F] [--force] [--family F] [--only id]... [--limit N] '
  + '[--out-dir D] [--cache D] [--manifest F] [--online --project UUID [--stage DIR]] [--timeout 毫秒] [--project-wait 毫秒] [--json]';
const SCRIPT = 'tools/batch-engine-drc.mjs';

const opts = engineOptions(process.argv.slice(2), {
  bool: ['--dry-run', '--check', '--force', '--json', '--online'],
  value: ['--family', '--only', '--limit', '--out-dir', '--cache', '--project', '--stage', '--timeout', '--project-wait', '--manifest', '--board-list'],
  script: SCRIPT, usage: USAGE,
});
const { force, online = false, json: asJson, limit, check } = opts;
const dryRun = opts['dry-run'];
if (check && (dryRun || force || limit || online)) inputError('--check 只读验收，不能搭配 --dry-run、--force、--limit 或 --online');
const outDir = resolve(opts['out-dir'] ?? join(ROOT, 'datasets', 'engine-drc'));
const cacheDir = resolve(opts.cache ?? join(ROOT, 'datasets', 'cache'));
const timeoutMs = opts.timeout ?? 900_000;

// 指定交接清单时只处理清单内的板，文件名由 manifest 的 ID 推导。
const manifestPath = resolve(opts.manifest ?? join(ROOT, 'datasets', 'manifest.json'));
let sources = selectedBoards(manifestPath, opts);
const bundle = new Map();
if (opts['board-list']) {
  try {
    const { boards } = JSON.parse(readFileSync(opts['board-list'], 'utf8'));
    if (!Array.isArray(boards) || !boards.length) inputError('board-list 缺少板');
    const ids = new Set(selectedBoards(manifestPath, {}).map(s => s.id));
    for (const b of boards) {
      if (!ids.has(b.id) || bundle.has(b.id)) inputError('board-list 含未知或重复板 ' + b.id);
      bundle.set(b.id, b);
    }
    for (const id of opts.only ?? []) {
      if (!bundle.has(id)) inputError('--only 指定的板不在 board-list 中：' + id);
    }
    sources = sources.filter(s => bundle.has(s.id));
    if (!sources.length) inputError('board-list 没有匹配的板');
  } catch (e) {
    inputError('无法读取 board-list，' + e.message);
  }
}

const plan = sources.map(({ id, family = '' }) => {
  const pkg = join(cacheDir, id + '.epro2');
  const ir = join(outDir, id + '.ir.json');
  const target = join(outDir, id + '.drc.json');
  const p = { id, family, pkg, ir, target };
  try {
    if (bundle.has(id)) {
      for (const [key, path] of [['epro2', pkg], ['ir', ir]]) {
        const sha = createHash('sha256').update(readFileSync(path)).digest('hex');
        if (sha !== bundle.get(id)[key + 'Sha256']) throw new Error(key + ' 的 SHA-256 与清单不符');
      }
    }
    p.uuid = boardUuid(ir);
    const done = force ? { total: null, reason: '--force' } : inspectResult(target, p.uuid, { fingerprint: check });
    p.digest = done.digest;
    p.skip = done.total !== null;
    p.doneTotal = done.total;
    p.reason = done.reason;
    if (!p.skip && !check && !existsSync(pkg)) throw new Error('语料包不在 ' + pkg);
  } catch (e) {
    p.blocked = e.message;
  }
  return p;
});

const skipped = plan.filter(p => p.skip);
const missing = plan.filter(p => p.blocked);
if (check) {
  const incomplete = plan.filter(p => !p.skip).map(p => ({ id: p.id, reason: p.blocked ?? p.reason }));
  const stats = summarizeReports(skipped);
  const summary = { ok: !incomplete.length, selected: plan.length, complete: skipped.length, ...stats, incomplete };
  if (asJson) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`DRC 文件验收：完整 ${skipped.length}/${plan.length} 份，共 ${stats.total} 条判词`);
    const top = stats.largest;
    if (top) console.log(`  最大来源 ${top.id}，${top.count} 条，占 ${(top.share * 100).toFixed(1)}%`);
    for (const group of stats.identicalViolations) {
      console.log(`  请复核 ${group.ids.join(' / ')} 的 ${group.count} 条明细完全相同，统计保留各来源`);
    }
    for (const row of incomplete) console.log('  ? ' + row.id + '  ' + row.reason);
  }
  process.exit(missing.length ? 2 : incomplete.length ? 3 : 0);
}

/** `--limit` 只裁"本轮要跑的那部分"：已完成的仍留在计划里用于汇总 */
{
  let budget = limit > 0 ? limit : Infinity;
  for (const p of plan) {
    if (p.skip || p.blocked) continue;
    if (budget > 0) { budget--; continue; }
    p.limitSkip = true;
  }
}

const todo = plan.filter(p => !p.skip && !p.blocked && !p.limitSkip);
const deferred = plan.filter(p => p.limitSkip);

if (asJson && dryRun) {
  console.log(JSON.stringify({
    dryRun: true, outDir, cacheDir, online,
    planned: todo.map((p) => ({ id: p.id, family: p.family, target: p.target, boardOf: p.ir, reason: p.reason })),
    skipped: skipped.map((p) => ({ id: p.id, total: p.doneTotal })),
    missing: missing.map((p) => ({ id: p.id, pkg: p.pkg, reason: p.blocked })),
    deferred: deferred.map(p => p.id),
  }, null, 2));
  process.exit(0);
}

if (dryRun) {
  console.log(`引擎 DRC 批跑计划（dry-run，不碰客户端）`);
  console.log(`  输出目录  ${outDir}`);
  console.log(`  语料目录  ${cacheDir}`);
  console.log(`  要跑 ${todo.length} 块 / 已完成跳过 ${skipped.length} 块 / 输入异常 ${missing.length} 块 / 本轮暂缓 ${deferred.length} 块`);
  for (const p of todo) console.log(`  - ${p.id.padEnd(24)} 按 IR 对板，${p.reason}`);
  for (const p of skipped) console.log(`  = ${p.id.padEnd(24)} 已核对 ${p.doneTotal} 条判词`);
  for (const p of missing) console.log(`  ? ${p.id}  ${p.blocked}`);
  for (const p of deferred) console.log(`  … ${p.id.padEnd(24)} 按 --limit 本轮不跑`);
  process.exit(0);
}

if (missing.length) {
  for (const p of missing) console.error(p.id + '：' + p.blocked);
  inputError('输入不完整，未启动客户端。仅运行交接包时请指定 --board-list。');
}
if (!todo.length) {
  console.log(`没有要跑的板（已完成 ${skipped.length} 块）`);
  process.exit(0);
}
if (online && !opts.project) inputError('--online 需要指定 --project');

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
if (clientVersion && !/^4\.1\.123(?:\.|$)/.test(clientVersion)) {
  console.error(`注意：实测版本 ${clientVersion} 与既有判词所用的 4.1.123 不一致——判词口径可能不同，`
    + '建议先在目标机器上核对再全量跑（units --check 不检测版本漂移）。');
}
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

// ---------- 逐块跑 ----------
const logPath = join(outDir, '_batch-log.jsonl');
const results = [];
for (const p of todo) {
  const args = [ENGINE_DRC, p.pkg, '--out', p.target, '--json', '--timeout', String(timeoutMs)];
  args.push('--board-of', p.ir);
  if (opts['project-wait']) args.push('--project-wait', String(opts['project-wait']));
  if (online) {
    args.push('--online');
    const project = opts.project;
    if (project) args.push('--project', project);
    const stage = opts.stage;
    if (stage) args.push('--stage', stage);
  }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ms = Date.now() - t0;
  const done = r.status === 0 ? inspectResult(p.target, p.uuid) : null;
  const row = {
    id: p.id,
    at: new Date().toISOString(),
    clientVersion,
    status: done && done.total !== null ? 'ok' : 'fail',
    ms,
    total: done?.total ?? null,
    exit: r.status,
    stderrTail: r.status === 0 ? done.reason : String(r.error?.message ?? r.stderr ?? '').trim().split('\n').slice(-3).join(' / '),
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
console.log(`批跑完成：成功 ${ok.length} / 失败 ${bad.length} / 已核对跳过 ${skipped.length}`);
console.log(`  日志 ${logPath}`);
if (bad.length) {
  console.log('  失败清单（先看 stderrTail，再单独跑那一块）：');
  for (const b of bad) console.log(`    ${b.id}  exit=${b.exit}  ${b.stderrTail ?? ''}`);
}

process.exit(bad.length ? 3 : 0);
