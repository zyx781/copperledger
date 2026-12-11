/**
 * `tools/ui-probe.mjs` 的可测部分：浏览器探测。
 *
 * 真正的 20 项断言需要浏览器，不在 `node --test` 里跑（见 docs/evidence.md 9c）；
 * 这里只守住一条规则：**指定了不存在的浏览器时必须报错，不许静默换一个**。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { findBrowser } from '../tools/ui-probe.mjs';

test('findBrowser：CL_CHROME 指向不存在的文件时明确报错，不静默回落', () => {
  const r = findBrowser({ CL_CHROME: 'D:\\definitely\\not\\here\\chrome.exe' });
  assert.equal(r.path, undefined);
  assert.match(r.error, /CL_CHROME/);
});

test('findBrowser：CL_CHROME 指向存在的文件时直接采用', () => {
  const r = findBrowser({ CL_CHROME: process.execPath });
  assert.equal(r.path, process.execPath);
});