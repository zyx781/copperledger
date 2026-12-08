#!/usr/bin/env node
/**
 * 数字数：表单第 5 栏限制 2000 字，这里按"去空白字符数"复核。
 *
 * 用法：
 *   node tools/count-chars.mjs docs/summary-2000.md
 *   node tools/count-chars.mjs docs/summary-2000.md --limit 2000
 *
 * 退出码：超限返回 1（可以直接接进 CI）。
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : 2000;

if (!file) {
  console.error('用法: node tools/count-chars.mjs <markdown 文件> [--limit 2000]');
  process.exit(2);
}

const text = readFileSync(file, 'utf8');
// 标题、引用、分隔线不算正文（表单里只粘正文）
const body = text
  .split('\n')
  .filter((l) => !l.startsWith('#') && !l.startsWith('>') && !l.trim().startsWith('---'))
  .join('\n');

const cjk = (body.match(/[\u4e00-\u9fff]/g) || []).length;
const ascii = (body.match(/[A-Za-z0-9]/g) || []).length;
const punct = (body.match(/[\u3000-\u303f\uff00-\uffef，。；：、（）"'"''？！——《》「」…·%×+/-]/g) || []).length;
const total = body.replace(/\s/g, '').length;

console.log(`文件      ${file}`);
console.log(`CJK 汉字  ${cjk}`);
console.log(`ASCII     ${ascii}`);
console.log(`标点      ${punct}`);
console.log(`去空白总计 ${total} / ${limit}  ${total <= limit ? `✅ 余量 ${limit - total}` : `❌ 超 ${total - limit}`}`);

process.exit(total <= limit ? 0 : 1);