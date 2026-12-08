/**
 * F40 的守护测试：`--open` 之后必须先等工程树就绪，再枚举 PCB。
 *
 * 为什么用"读源码断言"而不是跑测试：
 * 这三个入口脚本是在 EDA 编辑器命令空间里执行的（`lceda-pro invoke --code-file`），
 * 单测没有编辑器可跑。但这条缺陷的本质是**语句顺序**——`getAllPcbsInfo()` 之前
 * 有没有等树——顺序是静态可查的，所以这里查顺序。
 *
 * 改回旧写法（删掉等待调用、或把它挪到枚举之后）这些断言就红。
 * 注意：本文件刻意不用 `for` 循环生成用例——`tools/facts.mjs` 用静态方式数用例声明
 * （每出现一处声明算一项）来核对文档里的"测试 N 项"，循环生成的用例会让
 * 静态数与实际数对不上，那条纪律就失效了。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** 去掉注释再比对顺序：注释里提过 getAllPcbsInfo 不该算"枚举" */
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n');

/**
 * 顺序断言：等待是否**被调用**、且在辅助函数之外那次枚举之前。
 * 只留函数定义、不调用，等于没修——所以找的是调用点。
 */
function guardBeforeEnumeration(rel) {
  const src = stripComments(read(rel));
  const guard = Math.max(src.indexOf('await waitProjectTree('), src.indexOf('await waitTree('));
  // 用最后一处枚举：等待函数自己内部也会枚举（那就是它等的方式），
  // 真正要看的是"辅助函数之外那次枚举"在不在等待之后。
  const enumAt = src.lastIndexOf('getAllPcbsInfo');
  assert.ok(guard >= 0, `${rel}：找不到等待工程树的调用`);
  assert.ok(enumAt >= 0, `${rel}：找不到 getAllPcbsInfo`);
  assert.ok(guard < enumAt, `${rel}：等待工程树必须发生在枚举 PCB 之前（现在在之后）`);
}

test('F40 exporter.entry：枚举 PCB 之前先等工程树', () => {
  guardBeforeEnumeration('src/eda/exporter.entry.js');
});

test('F40 drc.entry：枚举 PCB 之前先等工程树', () => {
  guardBeforeEnumeration('src/eda/drc.entry.js');
});

test('F40 gerber.entry：枚举 PCB 之前先等工程树', () => {
  guardBeforeEnumeration('src/eda/gerber.entry.js');
});

test('F40 exporter.entry：保留 waitForReady 与轮询兜底', () => {
  const src = read('src/eda/exporter.entry.js');
  assert.match(src, /dmt_Project\.waitForReady/, '丢了 waitForReady');
  assert.match(src, /setTimeout/, '丢了轮询兜底（老版本没有 waitForReady 时靠它）');
});

test('F40 drc.entry：保留 waitForReady 与轮询兜底', () => {
  const src = read('src/eda/drc.entry.js');
  assert.match(src, /dmt_Project\.waitForReady/, '丢了 waitForReady');
  assert.match(src, /setTimeout/, '丢了轮询兜底');
});

test('F40 gerber.entry：保留 waitForReady 与轮询兜底', () => {
  const src = read('src/eda/gerber.entry.js');
  assert.match(src, /dmt_Project\.waitForReady/, '丢了 waitForReady');
  assert.match(src, /setTimeout/, '丢了轮询兜底');
});

test('F40 导出器区分"没读到"与"真的没有 PCB"', () => {
  const src = read('src/eda/exporter.entry.js');
  assert.match(src, /工程树已就绪，但一块板都没有/, '缺少"真的没有"的表达');
  assert.match(src, /没就绪，读不到 PCB/, '缺少"没读到"的表达');
  assert.match(src, /--project-wait/, '缺少给用户的处置建议');
});

test('F40 CLI 把 --project-wait 透传给入口脚本', () => {
  for (const rel of ['src/cli/ir.js', 'src/cli/drc.js']) {
    const src = read(rel);
    assert.match(src, /projectWaitMs/, `${rel} 没有把 projectWaitMs 传进 invoke 参数`);
    assert.match(src, /\['project-wait'\]/, `${rel} 没有解析 --project-wait`);
  }
});

test('F40 --open 之后会提示怎么关闭会话（别堆窗口）', () => {
  for (const rel of ['src/cli/ir.js', 'src/cli/drc.js']) {
    const src = read(rel);
    assert.match(src, /session close --session/, `${rel} 没有打印关闭会话的命令`);
  }
});