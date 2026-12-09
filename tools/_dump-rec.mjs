#!/usr/bin/env node
/**
 * dump 指定类型的记录原文（S5 用，临时工具）。
 *   node tools/_dump-rec.mjs <x.epro2> PAD_NET [n]
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readProjectFile } from '../src/ir/project.js';

const [, , file, type = 'PAD_NET', n = '3'] = process.argv;
const proj = readProjectFile(resolve(file));
const want = type.toUpperCase();
const limit = Number(n);

const docs = proj.docs
  .filter((d) => /PCB|BOARD/i.test(String(d.docType ?? '')))
  .sort((a, b) => (b.records?.length ?? 0) - (a.records?.length ?? 0));

let shown = 0;
for (const d of docs) {
  for (const r of d.records ?? []) {
    if (String(r?.hdr?.type ?? '').toUpperCase() !== want) continue;
    console.log(JSON.stringify(r.body ?? r));
    if (++shown >= limit) process.exit(0);
  }
}
console.log(`没有 ${want} 记录`);