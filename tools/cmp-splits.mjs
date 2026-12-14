#!/usr/bin/env node
/**
 * 口径守门人：dataset-scan 的"分歧网络"与 attribute-splits 的"焊盘级分歧"必须是同一批网络。
 * 两边一旦漂移，文档里的"分歧数"和"一致率"就不再指向同一件事（F54 就是这么发生的：216 vs 218）。
 *
 *   node tools/_cmp-splits.mjs <board-id>        # 逐网对照，打印只在一侧出现的网络
 *   node tools/_cmp-splits.mjs --all             # 遍历 manifest 全部板，只报不一致的板
 *
 * 这里刻意把两套判据各抄一遍（而不是 import），因为它的用途就是**独立复算**：
 * 如果两边都改成调用同一个函数，这个对照就退化成"自己和自己比"。
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { readProjectFile, indexDocs } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { buildConnectivity } from '../src/verdict/connect.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CACHE = join(ROOT, 'datasets/cache');
const manifest = JSON.parse(readFileSync(join(ROOT, 'datasets/manifest.json'), 'utf8'));

function loadIr(src) {
  const fmt = src.format ?? 'kicad_pcb';
  const file = join(CACHE, `${src.id}.${fmt}`);
  if (fmt === 'kicad_pcb') return kicadPcbToIr(readFileSync(file, 'utf8'), { project: src.id }).ir;
  const proj = readProjectFile(file);
  const { map } = indexDocs(proj.docs);
  const doc = pickBoardDoc(proj.docs);
  return doc ? docToBoard(doc, map, { project: proj.title }).board : null;
}

/** 返回 { scanFree, attrReason } —— attrReason 记录"本工具为什么没算这个网" */
function compare(ir) {
  const conn = buildConnectivity(ir, { full: true, topN: 1e9 });
  const compOf = new Map();
  for (const c of conn.components ?? []) for (const u of c.uids) compOf.set(u, c.id);
  const primByUid = new Map(ir.prims.map((p) => [p.uid, p]));
  const compHasPour = new Set(
    (conn.components ?? []).filter((c) => c.uids.some((u) => primByUid.get(u)?.kind === 'pour')).map((c) => c.id),
  );

  const netPrims = new Map();
  const netPads = new Map();
  for (const p of ir.prims) {
    if (!p.net) continue;
    if (!netPrims.has(p.net)) netPrims.set(p.net, []);
    netPrims.get(p.net).push(p);
    if (p.kind !== 'pad') continue;
    if (/^unconnected-/.test(p.net)) continue;
    if (!netPads.has(p.net)) netPads.set(p.net, []);
    netPads.get(p.net).push(p);
  }

  // --- dataset-scan 口径（tools/dataset-scan.mjs 的 designIntent）---
  const scanFree = new Set();
  for (const [net, pads] of netPads) {
    const dependsOnPour = (netPrims.get(net) ?? []).some((p) => p.kind === 'pour')
      || pads.some((p) => compHasPour.has(compOf.get(p.uid)));
    const groups = new Set();
    for (const p of pads) {
      const cid = compOf.get(p.uid);
      if (cid !== undefined) groups.add(cid);
    }
    if (groups.size <= 1 || dependsOnPour) continue;
    scanFree.add(net);
  }

  // --- attribute-splits 口径（tools/attribute-splits.mjs）---
  const attrFree = new Set();
  const attrReason = new Map();
  const pourNets = new Set(ir.prims.filter((p) => p.kind === 'pour' && p.net).map((p) => p.net));
  for (const [net, prims] of netPrims) {
    if (pourNets.has(net)) { attrReason.set(net, 'pourNets'); continue; }
    const pads = prims.filter((p) => p.kind === 'pad');
    if (pads.length < 2) { attrReason.set(net, 'pads<2'); continue; }
    if (pads.some((p) => compHasPour.has(compOf.get(p.uid)))) { attrReason.set(net, 'padCompHasPour'); continue; }
    const padComps = new Set(pads.map((p) => compOf.get(p.uid)).filter((c) => c !== undefined));
    if (padComps.size <= 1) { attrReason.set(net, 'padGroups<=1'); continue; }
    attrFree.add(net);
  }
  return { scanFree, attrFree, attrReason, netPads, netPrims, compOf, compHasPour };
}

function reportOne(src) {
  let ir;
  try { ir = loadIr(src); } catch (e) { return { id: src.id, error: String(e?.message ?? e) }; }
  if (!ir || !ir.prims.length) return { id: src.id, notApplicable: true };
  const r = compare(ir);
  const onlyScan = [...r.scanFree].filter((n) => !r.attrFree.has(n));
  const onlyAttr = [...r.attrFree].filter((n) => !r.scanFree.has(n));
  return { id: src.id, scan: r.scanFree.size, attr: r.attrFree.size, onlyScan, onlyAttr, ctx: r };
}

const arg = process.argv[2] ?? 'kicad-demo-openair-max-one-air-max';
const targets = arg === '--all' ? manifest.sources : manifest.sources.filter((s) => s.id === arg);
if (!targets.length) throw new Error('没有这块板：' + arg);

let bad = 0;
for (const src of targets) {
  const out = reportOne(src);
  if (out.error) { console.log(`${out.id}: 解析失败 ${out.error}`); bad++; continue; }
  if (out.notApplicable) continue;
  const drift = out.onlyScan.length || out.onlyAttr.length;
  if (!drift && arg === '--all') { continue; }
  console.log(`${out.id}  scan=${out.scan} attr=${out.attr}${drift ? '  ← 不一致' : '  一致'}`);
  if (!drift) continue;
  bad++;
  for (const n of out.onlyScan) {
    console.log(`  onlyScan  ${n} → attr 理由=${out.ctx.attrReason.get(n) ?? '(未记录)'}`);
    const pads = out.ctx.netPads.get(n) ?? [];
    const prims = out.ctx.netPrims.get(n) ?? [];
    console.log(`     pads=${pads.length} kinds=${JSON.stringify([...new Set(prims.map((p) => p.kind))])} ` +
      `padCompsHasPour=${JSON.stringify(pads.map((p) => out.ctx.compHasPour.has(out.ctx.compOf.get(p.uid))))}`);
  }
  for (const n of out.onlyAttr) console.log(`  onlyAttr  ${n}`);
}
console.log(arg === '--all'
  ? `\n全部 ${targets.length} 块：不一致 ${bad} 块`
  : '');