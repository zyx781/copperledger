#!/usr/bin/env node
/**
 * 记录级诊断：某个工程里，PCB 文档的**记录类型分布**（S5 用，临时工具）。
 *
 *   node tools/_probe-epro2-records.mjs <x.epro2> [docTypeFilter]
 *
 * 用途：真实用户工程出现"器件 85 个但焊盘 0 个"时，先看记录流里到底有没有焊盘类记录、
 * 它的类型名是什么。只统计、不判定。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { readProjectFile } from '../src/ir/project.js';

const file = process.argv[2];
if (!file) { console.error('用法: node tools/_probe-epro2-records.mjs <x.epro2> [FILTER]'); process.exit(2); }
const filter = process.argv[3] ?? null;
const docTypeWant = process.argv[4] ?? null;

const proj = readProjectFile(resolve(file));
console.log(`工程 ${proj.title}  文档 ${proj.docs.length}  坏行 ${proj.badLines ?? 0}`);

const docTypes = new Map();
for (const d of proj.docs) docTypes.set(d.docType ?? '(无)', (docTypes.get(d.docType ?? '(无)') ?? 0) + 1);
console.log('文档类型：' + [...docTypes.entries()].map(([k, v]) => `${k}=${v}`).join(' '));

const boards = proj.docs
  .filter((d) => (docTypeWant ? String(d.docType ?? '').toUpperCase() === docTypeWant.toUpperCase()
    : /PCB|BOARD/i.test(String(d.docType ?? ''))))
  .sort((a, b) => (b.records?.length ?? 0) - (a.records?.length ?? 0));
for (const d of boards.slice(0, 3)) {
  const recs = d.records ?? [];
  const types = new Map();
  for (const r of recs) {
    const t = r?.hdr?.type ?? r?.type ?? '(?)';
    types.set(t, (types.get(t) ?? 0) + 1);
  }
  console.log(`\n文档 ${d.uuid ?? d.id}  ${d.docType}  记录 ${recs.length}`);
  const sorted = [...types.entries()].sort((a, b) => b[1] - a[1]);
  console.log('  记录类型：' + sorted.map(([k, v]) => `${k}=${v}`).join(' '));

  if (filter) {
    const hit = recs.filter((r) => String(r?.hdr?.type ?? '').toUpperCase().includes(filter.toUpperCase()));
    console.log(`  含 "${filter}" 的记录 ${hit.length} 条，前 3 条原文：`);
    for (const r of hit.slice(0, 3)) console.log('    ' + JSON.stringify(r).slice(0, 400));
  }
}