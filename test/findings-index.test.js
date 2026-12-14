/**
 * findings 索引生成的单测（F124）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseFindingsIndex, buildFindingsIndex } from '../tools/lib/findings-index.mjs';

const SAMPLE = `# 实证记录

## F1 · 第一条 · 带分隔符

**状态：已验证**

正文。

## F2 · 第二条

没有状态行。

## 普通小节

## F10 · 第十条 | 有竖线

**状态：已验证（有边界）**
`;

test('索引从 ## F… 标题与其后的状态行生成', () => {
  const rows = parseFindingsIndex(SAMPLE);
  assert.deepEqual(rows.map((r) => r.n), ['F1', 'F2', 'F10']);
  assert.equal(rows[0].status, '已验证');
  assert.equal(rows[1].status, '', '没有状态行时留空，不编');
  assert.equal(rows[2].status, '已验证（有边界）');
});

test('竖线会转义，不会把表格弄坏', () => {
  const md = buildFindingsIndex(SAMPLE);
  assert.ok(md.includes('第十条 \\| 有竖线'));
  assert.ok(md.includes('| **F2** | 第二条 | （无状态行） |'));
});

test('真实 findings.md：至少 100 条，且每条都有编号', () => {
  const text = readFileSync(join(resolve(import.meta.dirname, '..'), 'docs', 'findings.md'), 'utf8');
  const rows = parseFindingsIndex(text);
  assert.ok(rows.length >= 100, `只有 ${rows.length} 条`);
  assert.ok(rows.every((r) => /^F\d+$/.test(r.n)));
  // 状态行不许大面积缺失（缺了说明格式漂了，索引会退化成一张空状态表）
  const withStatus = rows.filter((r) => r.status).length;
  assert.ok(withStatus / rows.length >= 0.9, `只有 ${withStatus}/${rows.length} 条带状态`);
});
