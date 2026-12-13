#!/usr/bin/env node
/**
 * `tools/mechanism-census.mjs` —— 语料里"连通机制"的分布普查（P1-2b / F112）。
 *
 * 为什么要有它：`docs/coverage-12classes.md` 记着"真实板 7/12"，但那只统计**植入**过的类。
 * 有些类（端点差一步、过孔未连、覆铜孤岛）我们从来没在真实板上**主动植入**，
 * 却可能本来就出现在真实板的几何里——这需要一次普查，而不是靠印象。
 *
 * 做法：对 `datasets/engine-drc/*.ir.json`（`tools/corpus-drc.mjs` 留下的语料 IR）逐个跑
 * `buildConnectivity`，把 `openMechanisms` / `floating` / `microgaps` / `shorts` 汇总成表。
 * **只统计、不判定**：这里没有任何"通过/不通过"。
 *
 * 用法：
 *   node tools/mechanism-census.mjs            # 打表
 *   node tools/mechanism-census.mjs --md docs/mechanism-census.md
 *
 * 退出码：0 成功；2 = 没有语料 IR（"没检查"不是"通过"，与 path-tokens 同一规则）。
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildConnectivity } from '../src/verdict/connect.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const USAGE = 'node tools/mechanism-census.mjs [--md <输出.md>]';
const argv = process.argv.slice(2);
assertKnown(argv, { bool: [], value: ['--md'], script: 'tools/mechanism-census.mjs', usage: USAGE });
const mdPath = flagValue(argv, '--md', { script: 'tools/mechanism-census.mjs', usage: USAGE });

const dir = 'datasets/engine-drc';
if (!existsSync(dir)) {
  console.error(`没有 ${dir} —— 先跑 \`node tools/corpus-drc.mjs\`（没检查不是通过）`);
  process.exit(2);
}
const irs = readdirSync(dir).filter((n) => n.endsWith('.ir.json')).sort();
if (!irs.length) {
  console.error(`${dir} 里没有 *.ir.json —— 先跑 \`node tools/corpus-drc.mjs\`（没检查不是通过）`);
  process.exit(2);
}

/** @type {Map<string, number>} 机制 → 出现该机制的板数 */
const boardsWith = new Map();
/** @type {Map<string, number>} 机制 → 总条数 */
const totals = new Map();
const rows = [];
let checked = 0;
let skipped = [];

for (const f of irs) {
  const board = f.replace('.ir.json', '');
  let ir;
  try { ir = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { skipped.push(`${board}: ${e?.message ?? e}`); continue; }
  if (!(ir.prims ?? []).length) { skipped.push(`${board}: 0 图元（离线通道没读出板）`); continue; }
  let s;
  try { s = buildConnectivity(ir, { topN: 20000 }).summary; } catch (e) { skipped.push(`${board}: ${e?.message ?? e}`); continue; }
  checked++;
  const mechs = s.openMechanisms ?? {};
  for (const [k, n] of Object.entries(mechs)) {
    if (!n) continue;
    boardsWith.set(k, (boardsWith.get(k) ?? 0) + 1);
    totals.set(k, (totals.get(k) ?? 0) + n);
  }
  rows.push({
    board,
    prims: s.prims,
    components: s.components,
    shorts: s.shorts,
    openNets: s.openNets,
    floating: s.floating ?? 0,
    microgaps: s.microgaps ?? 0,
    mechs: Object.entries(mechs).filter(([, n]) => n).map(([k, n]) => `${k}×${n}`).join(' '),
  });
}

const mechList = [...totals.entries()].sort((a, b) => b[1] - a[1]);

const lines = [];
lines.push('# 语料连通机制普查（P1-2b / F112）');
lines.push('');
lines.push(`> ${checked} 块板（来自 \`${dir}\`，${
  skipped.length ? `${skipped.length} 块跳过：${skipped.slice(0, 3).join('；')}${skipped.length > 3 ? ' …' : ''}` : '无跳过'
}）。**只统计、不判定**：这张表没有"通过/不通过"。`);
lines.push('>');
lines.push('> 复核：`node tools/mechanism-census.mjs --md docs/mechanism-census.md`（需要先跑过 `tools/corpus-drc.mjs`）。');
lines.push('');
lines.push('## 1. 机制分布（真实板）');
lines.push('');
lines.push('| 机制 | 出现在几块板 | 总条数 |');
lines.push('|---|---|---|');
for (const [k, n] of mechList) lines.push(`| \`${k}\` | ${boardsWith.get(k) ?? 0} | ${n} |`);
lines.push('');
lines.push('## 2. 逐板明细');
lines.push('');
lines.push('| 板 | 图元 | 连通体 | 短路 | 未连接网络 | 浮空 | 微缝 | 机制 |');
lines.push('|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(`| ${r.board} | ${r.prims} | ${r.components} | ${r.shorts} | ${r.openNets} | ${r.floating} | ${r.microgaps} | ${r.mechs || '—'} |`);
}
const md = `${lines.join('\n')}\n`;
if (mdPath) {
  writeFileSync(mdPath, md, 'utf8');
  console.log(`写出 ${mdPath}（${checked} 块板，${mechList.length} 种机制）`);
} else {
  console.log(md);
}
