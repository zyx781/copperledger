#!/usr/bin/env node
/**
 * 一次性诊断：找出"实化后包围盒非有限（NaN/Infinity）"的图元属于哪些板。
 *
 *   node tools/probe-nan.mjs [--family kicad-qa]
 *
 * 背景：2026-12-09 首轮 57 块板扫描在 suggestCellSize 处崩掉（读到 null 包围盒）。
 * 崩溃点已经被兜住（connect.js 记 unrealized），但"哪块板、哪类图元给出非有限坐标"
 * 必须点名，否则等于把输入缺陷悄悄吞掉。
 */

import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { readProjectFile, indexDocs } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { realizePrim } from '../src/verdict/shapes.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'node tools/probe-nan.mjs [--extended] [--family <family>]';
const args = process.argv.slice(2);
assertKnown(args, { bool: ['--extended'], value: ['--family'], script: 'tools/probe-nan.mjs', usage: USAGE });
const extended = args.includes('--extended');
// 旧写法 `args.indexOf('--family')` + 下标 +1：漏值时静默变成"不过滤"，
// `--family kicad-q` 拼错也照样打"没有发现非有限包围盒"。
const family = flagValue(args, '--family', { script: 'tools/probe-nan.mjs', usage: USAGE }) ?? null;

const manifest = JSON.parse(readFileSync(join(ROOT, extended ? 'datasets/extended.json' : 'datasets/manifest.json'), 'utf8'));
const allSources = manifest.sources;
const srcs = allSources.filter((s) => !family || (s.family ?? 'kicad-demo') === family);

if (!srcs.length) {
  console.error(`--family ${family} 没有匹配到任何来源（清单里共 ${allSources.length} 个）——这是"没检查"，不是"通过"`);
  const fams = [...new Set(allSources.map((s) => s.family ?? 'kicad-demo'))].sort();
  console.error(`  现有 family：${fams.join(' ')}`);
  process.exit(2);
}

const loadIr = (src) => {
  const file = join(ROOT, extended ? 'out/wide/cache' : 'datasets/cache', `${src.id}.${src.format ?? 'kicad_pcb'}`);
  if ((src.format ?? 'kicad_pcb') === 'kicad_pcb') {
    return kicadPcbToIr(readFileSync(file, 'utf8'), { project: src.id }).ir;
  }
  const proj = readProjectFile(file);
  const { map } = indexDocs(proj.docs);
  const doc = pickBoardDoc(proj.docs);
  if (!doc) return null;
  return docToBoard(doc, map, { project: proj.title }).board;
};

const finiteBox = (b) => b && [b.minX, b.minY, b.maxX, b.maxY].every((v) => typeof v === 'number' && Number.isFinite(v));

let badTotal = 0;
/** 真的被检查过的板数：0 就不能说"没有发现 NaN"（那是"没检查"，不是"通过"） */
let checked = 0;
const unreadable = [];
for (const src of srcs) {
  let ir;
  try { ir = loadIr(src); } catch (e) {
    unreadable.push(`${src.id}: ${String(e?.message ?? e).slice(0, 60)}`);
    continue;
  }
  if (!ir) continue;
  checked++;
  const copper = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const bad = [];
  for (const p of ir.prims) {
    const r = realizePrim(p, copper);
    if (!r.shapes.length) continue;
    if (r.shapes.some((s) => !finiteBox(s.bbox))) bad.push({ kind: p.kind, from: p.raw?.from, id: p.id, net: p.net });
  }
  if (bad.length) {
    badTotal += bad.length;
    const kinds = {};
    for (const b of bad) { const k = `${b.kind}/${b.from}`; kinds[k] = (kinds[k] ?? 0) + 1; }
    console.log(`${src.id}  ${bad.length} 个非有限包围盒  ${JSON.stringify(kinds)}`);
    for (const b of bad.slice(0, 3)) console.log(`    e.g. kind=${b.kind} from=${b.from} id=${b.id} net=${b.net}`);
  }
}

if (!checked) {
  // 一条假绿比一条红灯危险得多：没有语料时必须明说"一块板都没检查"
  console.error(`没有可检查的板（清单 ${srcs.length} 个来源，可读取 ${checked} 块）——这是"没检查"，不是"通过"`);
  console.error('先取语料：node tools/fetch-datasets.mjs');
  if (unreadable.length) {
    console.error(`读不出来的 ${unreadable.length} 个：`);
    for (const u of unreadable.slice(0, 5)) console.error(`  ${u}`);
  }
  process.exit(2);
}
if (unreadable.length) {
  console.log(`注意：${unreadable.length}/${srcs.length} 个来源读不出来（未计入），前 3 个：`);
  for (const u of unreadable.slice(0, 3)) console.log(`  ${u}`);
}
console.log(badTotal
  ? `合计 ${badTotal} 个（检查了 ${checked}/${srcs.length} 块板）`
  : `检查了 ${checked}/${srcs.length} 块板：没有发现非有限包围盒`);
