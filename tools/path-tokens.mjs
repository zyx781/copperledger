#!/usr/bin/env node
/**
 * 路径记号覆盖检查（`parsePath` 认不认得真实工程里出现的每一个记号）。
 *
 * 为什么要有这个工具：`.epru` 的路径是"数字 + 记号"混排的扁平数组，一个不认识的记号
 * 会让**后面的数字配对全部错位**，于是整条路径一个环都解析不出来——铜、禁布区、板框
 * 就这样整块消失，而输出里只有一句"未识别记号"。这条错误已经复发四次
 * （F25 空封装 / F32 空 DRC / F49 / F59 焊盘归零 / F60 圆形铜），所以把它做成一次可跑完的普查。
 *
 * 覆盖范围：`datasets/cache/*.epro2` 的**被选中的那块 PCB 文档**里，所有走 `parsePath` 的记录
 * （POLY / FILL / POURED / REGION，以及板框那条路径）。
 * 注意这是**记号覆盖**普查，不是"丢了多少铜"的账：丝印/机械层上的 POLY 也在这里被解析，
 * 它们读不通不影响铜几何，但同样说明解析器不认识那个记号。
 * KiCad `.kicad_pcb` 走的是另一套解析器（S 表达式），不在这里的范围内。
 *
 * 用法：
 *   node tools/path-tokens.mjs            # 全体普查，发现问题时退出码 1
 *   node tools/path-tokens.mjs --verbose  # 连"已识别记号"的分布一起打
 *   node tools/path-tokens.mjs --file <板文件名片段>
 *
 * 退出码：0 = 检查过的板全部读通；1 = 有未识别记号；2 = 没检查（语料缺失 / 参数写错 / `--file` 没匹配到任何板）。
 */
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePath, picks, ARC_SAGITTA_MM } from '../src/ir/epru.js';
import { readProjectFile } from '../src/ir/project.js';
import { pickBoardDoc } from '../src/ir/pcbdoc.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const MIL = 0.0254;
const POURED_UNIT = 0.254;

/** 走 parsePath 的记录类型 → 路径单位（与 src/ir/pcbdoc.js 保持一致） */
const UNITS = { POLY: MIL, FILL: MIL, REGION: MIL };

const USAGE = 'node tools/path-tokens.mjs [--verbose] [--file <板文件名片段>]';
const argv = process.argv.slice(2);
assertKnown(argv, { bool: ['--verbose'], value: ['--file'], script: 'tools/path-tokens.mjs', usage: USAGE });
const verbose = argv.includes('--verbose');
// 旧写法 `argv[argv.indexOf('--file') + 1]`：`--file` 漏值时 `indexOf` 得 −1、
// 加 1 得 0，于是把脚本名当成过滤词 —— 结果是**扫全语料并打"全部通过"**。
const only = flagValue(argv, '--file', { script: 'tools/path-tokens.mjs', usage: USAGE }) ?? null;

/**
 * 把 (记录类型, 路径) 交给 parsePath，收集它读不懂的东西。
 * @param {string} what
 * @param {any} path
 * @param {number} scale
 * @param {'never'|'endpoint'} openPaths
 */
function check(what, path, scale, openPaths = 'never') {
  const p = parsePath(path, { scale, arcSense: 1, tolMm: ARC_SAGITTA_MM, openPaths });
  return { what, unparsed: p.unparsed, rings: p.rings.length, open: p.open.length };
}

const dir = resolve('datasets/cache');
/** @type {string[]} */
let allFiles = [];
try {
  allFiles = readdirSync(dir)
    .filter((f) => f.endsWith('.epro2'))
    .sort();
} catch {
  // 语料目录不存在时旧版直接抛 ENOENT → 进程退出码 1（与"发现未识别记号"同码）。
  console.error(`语料目录不存在：${dir} —— 这是"没检查"，不是"通过"`);
  console.error('先取语料：node tools/fetch-datasets.mjs');
  process.exit(2);
}
const files = allFiles.filter((f) => !only || f.includes(only));

// `--file` 没匹配到任何板时，旧版会打"datasets/cache 里没有 .epro2 —— 先取语料"：
// 语料明明在，错的是过滤词。把"没匹配到"和"没有语料"分开说，别让读的人去下语料。
if (only && !files.length) {
  console.error(`\`--file ${only}\` 没匹配到任何板（本机 datasets/cache 里其实有 ${allFiles.length} 块）。`);
  console.error('  这是"没检查"，不是"通过"。用 `node tools/path-tokens.mjs` 跑全量，或换个片段。');
  process.exit(2);
}

/** 已识别记号的出现次数（CIRCLE 之类简写没有记号，所以另有一列形态统计） */
const seen = new Map();
/** 读不懂的记号：key = 记录类型:记号 */
const bad = new Map();
/** 逐板明细（只列有问题的） */
const rows = [];

for (const f of files) {
  const proj = readProjectFile(resolve(dir, f));
  const doc = pickBoardDoc(proj.docs);
  if (!doc) continue;
  /** @type {{what:string, unparsed:string[], rings:number, open:number}[]} */
  const results = [];

  for (const [type, scale] of Object.entries(UNITS)) {
    for (const r of picks(doc, type)) {
      if (!Array.isArray(r.body?.path)) continue;
      results.push(check(type, r.body.path, scale, type === 'POLY' && Number(r.body.layerId) === 11 ? 'endpoint' : 'never'));
    }
  }
  for (const r of picks(doc, 'POURED')) {
    for (const part of r.body?.pourFill ?? []) {
      if (Array.isArray(part?.path)) results.push(check('POURED', part.path, POURED_UNIT));
    }
  }

  // 记号分布（含已识别的），便于发现"新记号出现"
  const walk = (v) => {
    if (!Array.isArray(v)) return;
    for (const t of v) {
      if (Array.isArray(t)) { walk(t); continue; }
      if (typeof t === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,9}$/.test(t)) {
        seen.set(t, (seen.get(t) ?? 0) + 1);
      }
    }
  };
  for (const r of [...picks(doc, 'POLY'), ...picks(doc, 'FILL'), ...picks(doc, 'REGION')]) walk(r.body?.path);

  const problems = results.filter((x) => x.unparsed.length);
  for (const p of problems) {
    for (const tok of new Set(p.unparsed)) {
      const key = `${p.what}:${tok}`;
      bad.set(key, (bad.get(key) ?? 0) + 1);
    }
  }
  if (problems.length) {
    rows.push({
      file: f,
      paths: problems.length,
      dropped: problems.filter((p) => p.rings === 0 && p.open === 0).length,
      tokens: [...new Set(problems.flatMap((p) => p.unparsed))].join(','),
    });
  }
}

if (verbose) {
  console.log('记号分布（已识别 + 未识别，按出现次数）:');
  for (const [k, v] of [...seen.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(10)} ${v}`);
  console.log('');
}

if (rows.length) {
  console.log('有路径解析问题的板：');
  for (const r of rows) console.log(`  ${r.file.padEnd(34)} 路径 ${String(r.paths).padStart(4)} 条，其中 ${String(r.dropped).padStart(4)} 条一个环都没解析出来：${r.tokens}`);
  console.log('\n读不懂的记号（记录类型:记号 → 出现次数）:');
  for (const [k, v] of [...bad.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${k}  ×${v}`);
  console.log(`\n${files.length} 块板里 ${rows.length} 块有未识别记号。要么在 parsePath 里支持它，要么把"这些图元没进 IR"说清楚。`);
  process.exit(1);
}

if (!files.length) {
  // 一条假绿比一条红灯危险：没有语料时必须明说"一块板都没检查"
  console.error('没有可检查的板（datasets/cache 里没有 .epro2）——这是"没检查"，不是"通过"');
  console.error('先取语料：node tools/fetch-datasets.mjs');
  process.exit(2);
}

console.log(`${files.length} 块板：所有走 parsePath 的路径都被读通了（0 条路径含未识别记号）`);