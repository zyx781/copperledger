#!/usr/bin/env node
/**
 * 一次性工具：从 KiCad 仓库 tree 里挑出要补进语料的板子，产出待合并的 manifest 条目。
 *
 *   node tools/pick-corpus.mjs <tree.json> --out entries.json
 *
 * 挑选规则（写死在代码里，避免"挑好看的板子"这种作弊）：
 *   · demos 目录：全部 .kicad_pcb，但单文件 > 10 MB 的排除（下载与解析成本，逐个注明原因）
 *   · qa/data/pcbnew：按文件大小分层抽样，覆盖小/中/大，总数补到目标
 *   · 已经在本仓库 manifest 里的不重复加
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { assertKnown, flagValue } from './lib/flags.mjs';

const USAGE = 'node tools/pick-corpus.mjs <tree.json> --out entries.json';
const args = process.argv.slice(2);
assertKnown(args, { bool: [], value: ['--out'], script: 'tools/pick-corpus.mjs', usage: USAGE });
const treePath = args.find((a) => !a.startsWith('-'));
// 旧写法同样在"漏值"时静默写默认文件名，与显式给了 `--out` 无法区分。
const outPath = flagValue(args, '--out', { script: 'tools/pick-corpus.mjs', usage: USAGE }) ?? 'entries.json';
const TARGET_QA = Number(process.env.QA_COUNT ?? 30);
const MAX_BYTES = 10 * 1024 * 1024;
/** 小于这个字节数的是占位文件（KiCad QA 里确实有 29 字节的 fakeboard），不是板子 */
const MIN_BYTES = 2048;

if (!treePath) {
  console.error(`用法: ${USAGE}`);
  process.exit(2);
}
const tree = JSON.parse(readFileSync(treePath, 'utf8'));
if (tree.truncated) throw new Error('tree 被截断，结果不完整，拒绝继续');

const RAW = 'https://raw.githubusercontent.com/KiCad/kicad-source-mirror/master/';
const urlOf = (p) => RAW + p.split('/').map(encodeURIComponent).join('/');

const manifest = JSON.parse(readFileSync(new URL('../datasets/manifest.json', import.meta.url), 'utf8'));
const have = new Set(manifest.sources.map((s) => s.url));

const slug = (p) =>
  p
    .replace(/\.kicad_pcb$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const boards = tree.tree.filter((t) => t.type === 'blob' && /\.kicad_pcb$/i.test(t.path) && t.size >= MIN_BYTES);

// ---- demos ----
const demoSkipped = [];
const demoPick = [];
for (const b of boards.filter((t) => t.path.startsWith('demos/'))) {
  if (b.size > MAX_BYTES) { demoSkipped.push({ path: b.path, bytes: b.size }); continue; }
  if (have.has(urlOf(b.path))) continue;
  demoPick.push(b);
}

// ---- qa/data/pcbnew：按大小分层抽样 ----
const qaAll = boards
  .filter((t) => t.path.startsWith('qa/data/pcbnew/'))
  .sort((a, b) => a.size - b.size);
const layers = [
  ['tiny', (s) => s < 20_000],
  ['small', (s) => s >= 20_000 && s < 60_000],
  ['mid', (s) => s >= 60_000 && s < 200_000],
  ['big', (s) => s >= 200_000],
];
const perLayer = Math.ceil(TARGET_QA / layers.length);
const qaPick = [];
for (const [, test] of layers) {
  const pool = qaAll.filter((b) => test(b.size));
  // 等距抽样：不做"挑好看的"，按索引均匀取
  const n = Math.min(perLayer, pool.length);
  for (let i = 0; i < n; i++) {
    const idx = Math.floor((i * pool.length) / n);
    qaPick.push(pool[idx]);
  }
}

const entries = [];
for (const b of demoPick) {
  entries.push({
    id: 'kicad-demo-' + slug(b.path.replace(/^demos\//, '')),
    family: 'kicad-demo',
    format: 'kicad_pcb',
    file: b.path.split('/').pop(),
    url: urlOf(b.path),
    sha256: null,
    bytes: b.size,
    license: 'GPL-3.0-or-later (KiCad 官方 demo)',
    note: 'KiCad 官方 demo：' + b.path.replace(/^demos\//, ''),
  });
}
for (const b of qaPick) {
  entries.push({
    id: 'kicad-qa-' + slug(b.path.replace(/^qa\/data\/pcbnew\//, '')),
    family: 'kicad-qa',
    format: 'kicad_pcb',
    file: b.path.split('/').pop(),
    url: urlOf(b.path),
    sha256: null,
    bytes: b.size,
    license: 'GPL-3.0-or-later (KiCad 官方 QA 数据)',
    note: 'KiCad 官方 QA 板：' + b.path.replace(/^qa\/data\/pcbnew\//, ''),
  });
}

// id 去重（同名不同目录）
const seen = new Map();
for (const e of entries) {
  const n = seen.get(e.id) ?? 0;
  seen.set(e.id, n + 1);
  if (n) e.id = `${e.id}-${n + 1}`;
}

writeFileSync(outPath, JSON.stringify({ demoSkipped, entries }, null, 1), 'utf8');
console.log(`demos 新选 ${demoPick.length} 块（跳过 >10MB 的 ${demoSkipped.length} 块）`);
for (const s of demoSkipped) console.log(`  skip ${(s.bytes / 1048576).toFixed(1)} MB  ${s.path}`);
console.log(`qa 抽样 ${qaPick.length} 块（池 ${qaAll.length} 块）`);
for (const e of entries) console.log(`  ${String(e.bytes).padStart(8)}  ${e.id}`);
console.log(`写出 ${outPath}`);