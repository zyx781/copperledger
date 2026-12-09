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

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const famIdx = args.indexOf('--family');
const family = famIdx >= 0 ? args[famIdx + 1] : null;

const manifest = JSON.parse(readFileSync(join(ROOT, 'datasets/manifest.json'), 'utf8'));
const srcs = manifest.sources.filter((s) => !family || (s.family ?? 'kicad-demo') === family);

const loadIr = (src) => {
  const file = join(ROOT, 'datasets/cache', `${src.id}.${src.format ?? 'kicad_pcb'}`);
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
for (const src of srcs) {
  let ir;
  try { ir = loadIr(src); } catch { continue; }
  if (!ir) continue;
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
console.log(badTotal ? `合计 ${badTotal} 个` : '没有发现非有限包围盒');