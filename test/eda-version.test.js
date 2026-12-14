/**
 * `parseLcedaVersion` 的单测（F123）。
 *
 * 背景：批处理工具原先用 `lceda-pro --version` 做预检——实测那是**非法全局开关**
 * （`UNKNOWN_FLAG`），于是"有客户端的机器"也会被预检挡在门外。
 * 版本在 `lceda-pro --help` 的第一行；这里把解析规则钉死。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseLcedaVersion } from '../src/eda/version.js';

test('从 --help 第一行读出版本', () => {
  const help = '\nJLCEDA Pro 4.1.123.e61f456f\n\nUsage:\n  lceda-pro <command> [options]\n';
  assert.deepEqual(parseLcedaVersion(help), { product: 'JLCEDA Pro', version: '4.1.123.e61f456f' });
});

test('读不出就返回 null，不猜版本号', () => {
  assert.equal(parseLcedaVersion(''), null);
  assert.equal(parseLcedaVersion(null), null);
  assert.equal(parseLcedaVersion('Usage: lceda-pro <command>'), null);
  assert.equal(parseLcedaVersion('{"ok":false,"error":{"code":"UNKNOWN_FLAG"}}'), null);
});

test('版本号末尾的标点会被去掉', () => {
  assert.equal(parseLcedaVersion('JLCEDA Pro 4.1.123,').version, '4.1.123');
});
