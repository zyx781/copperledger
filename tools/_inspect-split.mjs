#!/usr/bin/env node
/**
 * 单个分歧的现场勘验：打印该网络上每一个图元的原始坐标/几何，以及组间最近距离的来源。
 *
 *   node tools/_inspect-split.mjs <boardId> <netName>
 */

import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readProjectFile, indexDocs } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { realizePrim, shapeDist, primLayers, CONTACT_TOL } from '../src/verdict/shapes.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [boardId, netName] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(join(ROOT, 'datasets/manifest.json'), 'utf8'));
const src = manifest.sources.find((s) => s.id === boardId);
if (!src) throw new Error('没有这块板：' + boardId);

const file = join(ROOT, 'datasets/cache', `${src.id}.${src.format}`);
const proj = readProjectFile(file);
const { map } = indexDocs(proj.docs);
const doc = pickBoardDoc(proj.docs);
const { board } = docToBoard(doc, map, { project: proj.title });
const copper = (board.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
const conn = buildConnectivity(board, { full: true, topN: 1e9 });
const compOf = new Map();
for (const c of conn.components ?? []) for (const u of c.uids) compOf.set(u, c.id);

const prims = board.prims.filter((p) => p.net === netName);
console.log(`板 ${boardId}  网络 ${netName}  图元 ${prims.length}  CONTACT_TOL ${CONTACT_TOL} mm`);
for (const p of prims) {
  const cid = compOf.get(p.uid);
  const sh = realizePrim(p, copper);
  const box = sh.shapes[0]?.bbox;
  console.log(
    `  组${cid} ${p.kind.padEnd(5)} id=${String(p.id).padEnd(22)} ` +
    `net=${p.net.padEnd(12)} L=[${p.layerIds}] ` +
    (p.kind === 'track'
      ? `w=${p.width.toFixed(6)} (${(p.points[0].x).toFixed(6)},${(p.points[0].y).toFixed(6)})→(${p.points[1].x.toFixed(6)},${p.points[1].y.toFixed(6)})`
      : p.kind === 'pad'
        ? `at=(${p.x.toFixed(6)},${p.y.toFixed(6)}) rot=${p.rotation} shape=${JSON.stringify(p.shape.map((v) => (typeof v === 'number' ? +v.toFixed(6) : v)))}`
        : p.kind === 'via'
          ? `at=(${p.x.toFixed(6)},${p.y.toFixed(6)}) d=${p.diameter}`
          : `poly ${p.poly?.length ?? 0} pts`),
  );
  if (box) console.log(`        bbox (${box.minX.toFixed(6)},${box.minY.toFixed(6)})→(${box.maxX.toFixed(6)},${box.maxY.toFixed(6)})`);
}

// 组间最近对
const groups = new Map();
for (const p of prims) {
  const cid = compOf.get(p.uid);
  if (!groups.has(cid)) groups.set(cid, []);
  groups.get(cid).push(p);
}
const gl = [...groups.values()];
for (let i = 0; i < gl.length; i++) {
  for (let j = i + 1; j < gl.length; j++) {
    for (const a of gl[i]) {
      const A = realizePrim(a, copper);
      for (const b of gl[j]) {
        const B = realizePrim(b, copper);
        if (!A.layers.some((l) => B.layers.includes(l))) continue;
        for (const s1 of A.shapes) {
          for (const s2 of B.shapes) {
            const d = shapeDist(s1, s2);
            if (d <= 0.05) {
              console.log(`  最近: ${a.kind}#${a.id}(${s1.type}) ↔ ${b.kind}#${b.id}(${s2.type})  d=${d.toFixed(9)} mm = ${(d / 0.0254).toFixed(6)} mil`);
            }
          }
        }
      }
    }
  }
}