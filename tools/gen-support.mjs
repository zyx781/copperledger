#!/usr/bin/env node
/**
 * 由 `src/verdict/support.js` 生成 `docs/support-matrix.md`（单一来源）。
 *
 *   node tools/gen-support.mjs --write   # 重新生成
 *   node tools/gen-support.mjs --check   # 只比对，不一致退出 1（CI 用）
 *
 * 为什么生成而不是手写：支撑矩阵是**结论的边界声明**，手写必然与实际代码漂移，
 * 而"文档说 supported、代码其实没做"正是审查意见里点名的那种问题。
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supportMatrix, SUPPORT_STATUS } from '../src/verdict/support.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'docs/support-matrix.md');

function render() {
  const m = supportMatrix();
  const stat = (s) => m.rules.filter((r) => r.status === s).length;
  const lines = [
    '# 支撑矩阵（由 `tools/gen-support.mjs` 从 `src/verdict/support.js` 生成，请勿手改）',
    '',
    '> 这份表跟着每一次结论一起输出（`verdict --json` 的 `support` 字段、证据包里的 `support` 段）。',
    '> 目的只有一个：**"全板复检"不等于"所有规则都查过了"**。结论只在下面写明的范围内成立。',
    '',
    '## 统计',
    '',
    `| 状态 | 条数 | 含义 |`,
    '|---|---|---|',
    `| supported | ${stat('supported')} | 已实现，且有测试/案例证明 |`,
    `| partial | ${stat('partial')} | 实现了但有限制（限制见下表 limits 列） |`,
    `| unsupported | ${stat('unsupported')} | 明确没做 |`,
    `| unresolved | ${stat('unresolved')} | 当前输入/证据不足，无法可靠裁定 |`,
    '',
    '## 明细',
    '',
    '| id | 领域 | 状态 | 说明 | 限制 / 边界 | 证据 |',
    '|---|---|---|---|---|---|',
  ];
  for (const r of m.rules) {
    const limits = (r.limits ?? []).join('；') || '—';
    const ev = (r.evidence ?? []).map((e) => `\`${e}\``).join(' ') || '—';
    lines.push(`| \`${r.id}\` | ${r.area} | **${r.status}** | ${r.note} | ${limits} | ${ev} |`);
    void SUPPORT_STATUS;
  }
  lines.push('');
  lines.push('## 使用纪律');
  lines.push('');
  lines.push('- 任何对外文字只能引用 `supported` / `partial` 的范围，`unsupported` 与 `unresolved` 一律不许当"通过"。');
  lines.push('- 新增规则时先改 `src/verdict/support.js`，再跑本脚本；`--check` 已进 CI。');
  lines.push('- `partial` 的限制必须写全（例如"覆铜只有轮廓时不参与连通合并"），不许省略成一句话糊过去。');
  lines.push('');
  return lines.join('\n');
}

const md = render();
if (process.argv.includes('--check')) {
  const cur = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (cur.trim() !== md.trim()) {
    console.error('docs/support-matrix.md 与 src/verdict/support.js 不一致，跑 `node tools/gen-support.mjs --write`');
    process.exitCode = 1;
  } else {
    console.log('支撑矩阵一致');
  }
} else {
  writeFileSync(OUT, md, 'utf8');
  console.log(`写出 ${OUT}`);
}