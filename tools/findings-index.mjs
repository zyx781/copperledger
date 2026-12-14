#!/usr/bin/env node
/**
 * `tools/findings-index.mjs` —— 生成 docs/findings-index.md（F124）。
 *
 *   node tools/findings-index.mjs           # 写 docs/findings-index.md
 *   node tools/findings-index.mjs --check   # 只比对，过期退出 1（CI 可跑）
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertKnown } from './lib/flags.mjs';
import { buildFindingsIndex, parseFindingsIndex } from './lib/findings-index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SRC = join(ROOT, 'docs', 'findings.md');
const OUT = join(ROOT, 'docs', 'findings-index.md');
const USAGE = 'node tools/findings-index.mjs [--check]';

const argv = process.argv.slice(2);
assertKnown(argv, { bool: ['--check'], value: [], script: 'tools/findings-index.mjs', usage: USAGE });

const text = readFileSync(SRC, 'utf8');
const md = buildFindingsIndex(text);

if (argv.includes('--check')) {
  const cur = readFileSync(OUT, 'utf8');
  if (cur !== md) {
    console.error('docs/findings-index.md 已过期：跑 `node tools/findings-index.mjs` 重新生成。');
    process.exit(1);
  }
  console.log(`findings 索引一致：${parseFindingsIndex(text).length} 条`);
  process.exit(0);
}

writeFileSync(OUT, md, 'utf8');
console.log(`写出 ${OUT}（${parseFindingsIndex(text).length} 条）`);
