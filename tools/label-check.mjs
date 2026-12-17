#!/usr/bin/env node
/**
 * 标注文件校验器：`node tools/label-check.mjs bench/labels-v1.jsonl [--strict] [--json]`
 *
 * 它不产生标签，只守"这份标注集能不能拿来算准确率"：
 *   · 每条的 id 唯一、坐标是有限数值、label 在允许集合里；
 *   · `--require-labels`：不允许 label 为空（候选文件过不了这一关，这是有意的）；
 *   · `--strict`：要求 `reviewers` 至少两人且各自给了标签（双人独立标注）；
 *   · 有两人标注时，顺带报**一致性**（同/异），不一致的条目要有人裁决（`adjudicated`）。
 *
 * 退出码：0 = 通过；1 = 不合格（说明原因）；2 = 文件读不到。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LABELS = ['real-short', 'real-clearance', 'hole-spacing', 'board-edge', 'same-net-contact', 'engine-noise', 'unclear'];
const SPLITS = ['dev', 'holdout', 'unlabeled'];

/**
 * @param {string} text JSONL 文本
 * @param {{requireLabels?:boolean, strict?:boolean}} [opts]
 */
export function checkLabels(text, opts = {}) {
  const issues = [];
  const rows = [];
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) issues.push('文件是空的');

  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const at = `第 ${i + 1} 行`;
    let row;
    try { row = JSON.parse(lines[i]); } catch (e) { issues.push(`${at}：不是合法 JSON（${e.message}）`); continue; }
    if (!row || typeof row !== 'object') { issues.push(`${at}：不是对象`); continue; }
    if (typeof row.id !== 'string' || !row.id) issues.push(`${at}：缺 id`);
    else if (seen.has(row.id)) issues.push(`${at}：id 重复（${row.id}）`);
    else seen.add(row.id);

    if (typeof row.case !== 'string' || !row.case) issues.push(`${at}：缺 case`);

    // 两套格式都收：
    //   A) 期望值格式（bench/labels-*.jsonl）：expect = real | clean，position + toleranceMm
    //   B) 逐条判词格式（bench/candidates.jsonl / labels-v*.jsonl）：label = 五类之一，positionMm
    const benchFormat = typeof row.expect === 'string';
    if (benchFormat) {
      if (!['real', 'clean'].includes(row.expect)) issues.push(`${at}：expect 必须是 real 或 clean`);
      if (row.expect === 'real' && !LABELS.includes(row.cls)) issues.push(`${at}：expect=real 时 cls 必须是 ${LABELS.slice(0, -1).join(' / ')}`);
      if (!row.position || !Number.isFinite(row.position.x) || !Number.isFinite(row.position.y)) issues.push(`${at}：position 必须是有限数值 {x,y}`);
      if (typeof row.provenance !== 'string' || !row.provenance) issues.push(`${at}：缺 provenance（没有来源的标签不接受）`);
    } else {
      const p = row.positionMm;
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) issues.push(`${at}：positionMm 必须是有限数值 {x,y}`);
    }
    if (!SPLITS.includes(row.split)) issues.push(`${at}：split 必须是 ${SPLITS.join(' / ')}`);

    const label = benchFormat ? (row.expect === 'real' ? row.cls : null) : row.label;
    if (label === null || label === undefined) {
      if (opts.requireLabels && !benchFormat) issues.push(`${at}：label 为空（这是候选文件，不是标注集）`);
    } else if (!LABELS.includes(label)) {
      issues.push(`${at}：label「${label}」不在允许集合 ${LABELS.join(' / ')}`);
    }

    const reviewers = Array.isArray(row.reviewers) ? row.reviewers : [];
    for (const [k, r] of reviewers.entries()) {
      if (typeof r?.name !== 'string' || !r.name.trim()) issues.push(`${at}：reviewers[${k}] 缺 name`);
      if (!LABELS.includes(r?.label)) issues.push(`${at}：reviewers[${k}] 的 label「${r?.label}」不合法`);
    }
    if (opts.strict && !benchFormat) {
      const names = new Set(reviewers.map(r => String(r?.name ?? '').trim().toLowerCase()));
      if (!LABELS.includes(label)) issues.push(`${at}：strict 需要最终标签`);
      if (reviewers.length < 2 || names.size !== reviewers.length || names.has('') || names.has('assistant-preaudit'))
        issues.push(`${at}：strict 要求至少 2 位评审，代号须不同且不能用预标注代替`);
      const disagree = reviewers.length >= 2 && new Set(reviewers.map((r) => r?.label)).size > 1;
      if (disagree) {
        const by = row.adjudicated?.by;
        if (typeof by !== 'string' || !by.trim() || names.has(by.trim().toLowerCase()) ||
            by.trim().toLowerCase() === 'assistant-preaudit' || row.adjudicated?.label !== label)
          issues.push(`${at}：adjudicated 需要独立裁决人和与最终结论一致的标签`);
      } else if (reviewers.length && reviewers[0]?.label !== label) issues.push(`${at}：最终标签与一致意见不符`);
    }
    rows.push(row);
  }

  const labeled = rows.filter((r) => (typeof r.expect === 'string'
    ? ['real', 'clean'].includes(r.expect)
    : LABELS.includes(r.label)));
  const agreement = { pairs: 0, same: 0 };
  for (const r of rows) {
    const rv = Array.isArray(r.reviewers) ? r.reviewers : [];
    if (rv.length < 2) continue;
    agreement.pairs += 1;
    if (new Set(rv.map((x) => x?.label)).size === 1) agreement.same += 1;
  }
  return {
    ok: issues.length === 0,
    rows: rows.length,
    labeled: labeled.length,
    unlabeled: rows.length - labeled.length,
    splits: rows.reduce((m, r) => { m[r.split] = (m[r.split] ?? 0) + 1; return m; }, {}),
    agreement: agreement.pairs ? { ...agreement, rate: +(agreement.same / agreement.pairs).toFixed(3) } : null,
    issues,
  };
}

function main(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }
  const file = a._[0];
  if (!file) { console.error('用法：node tools/label-check.mjs <labels.jsonl> [--require-labels] [--strict] [--json]'); return 2; }
  let text;
  try { text = readFileSync(resolve(String(file)), 'utf8'); } catch (e) { console.error(`读不到 ${file}：${e.message}`); return 2; }

  const r = checkLabels(text, { requireLabels: !!a['require-labels'], strict: !!a.strict });
  if (a.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`${file}：${r.rows} 条（已标 ${r.labeled}，未标 ${r.unlabeled}）`);
    if (r.agreement) console.log(`双人一致性：${r.agreement.same}/${r.agreement.pairs} = ${(r.agreement.rate * 100).toFixed(1)}%`);
    if (r.ok) console.log('校验通过');
    else for (const m of r.issues.slice(0, 20)) console.log('  - ' + m);
    if (r.issues.length > 20) console.log(`  ……另有 ${r.issues.length - 20} 条`);
  }
  return r.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
