#!/usr/bin/env node
// 表单第 5 栏。按 UTF-16 长度保留空白，兼顾 Windows 的 CRLF 换行。
import { readFileSync } from 'node:fs';
import { assertKnown, flagValue } from './lib/flags.mjs';

const usage = 'node tools/count-chars.mjs <markdown 文件> [--limit 2000] [--text]';
const args = process.argv.slice(2);
const spec = { script:'tools/count-chars.mjs', usage };
assertKnown(args, { bool:['--text'], value:['--limit'], ...spec });
const limit = Number(flagValue(args, '--limit', spec) ?? 2000);
const files = args.filter((a,i) => !a.startsWith('-') && args[i-1] !== '--limit');
if (!Number.isSafeInteger(limit) || limit < 1 || files.length !== 1 ||
    args.filter(a=>a==='--limit'||a.startsWith('--limit=')).length > 1 || args.some(a=>a.startsWith('--text='))) {
  console.error('需要一个文件和正整数限值。' + usage);
  process.exit(2);
}
let raw;
try { raw = readFileSync(files[0], 'utf8').replaceAll('\r\n','\n'); }
catch (error) { console.error(error.message); process.exit(2); }
// 提交稿只用标题、加粗和行内代码。纯文本保留标题文字与所有段落。
const body = raw.replace(/^#{1,6} /gm,'').replaceAll('**','').replaceAll('`','').trim();
if (!body) { console.error('正文为空'); process.exit(2); }
const size = raw.replaceAll('\n','\r\n').length;
const ok = size <= limit;
if (args.includes('--text')) {
  if (ok) process.stdout.write(body);
  else console.error(`原稿含空白与 CRLF 为 ${size}，超过 ${limit}，未导出`);
} else {
  console.log(`粘贴纯文本（含空白与 LF） ${body.length}`);
  console.log(`原稿（含标记、空白与 CRLF） ${size} / ${limit}，${ok ? '余量' : '超出'} ${Math.abs(limit-size)}`);
}
process.exitCode = ok ? 0 : 1;
