import test from 'node:test';
import assert from 'node:assert/strict';

import { buildHtmlReport } from '../src/report/html.js';

const IR = {
  project: 'Sample',
  layers: [{ id: 1, name: 'Top', kind: 'copper' }],
  nets: [{ name: 'GND' }, { name: 'VCC' }],
  outline: {
    kind: 'outline',
    poly: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }],
  },
  prims: [
    { uid: 1, kind: 'track', net: 'GND', layerIds: [1], width: 0.254, points: [{ x: 1, y: 1 }, { x: 10, y: 1 }] },
    { uid: 2, kind: 'track', net: 'VCC', layerIds: [1], width: 0.254, points: [{ x: 1, y: 2 }, { x: 10, y: 2 }] },
    { uid: 3, kind: 'pour', net: 'GND', layerIds: [1], poly: [{ x: 12, y: 2 }, { x: 18, y: 2 }, { x: 18, y: 8 }, { x: 12, y: 8 }] },
  ],
};

const VERDICT = {
  realCount: 2,
  items: [
    { cls: 'real-short', errorType: 'Safe Spacing', positionMm: { x: 5, y: 1.5 }, evidence: '异网接触 -0.01mm' },
    { cls: 'real-clearance', errorType: 'Safe Spacing', positionMm: { x: 8, y: 1.5 }, evidence: '间距 0.05 < 0.102' },
    { cls: 'same-net-contact', errorType: 'Safe Spacing', positionMm: { x: 3, y: 1.5 }, evidence: '同网' },
    { cls: 'engine-noise', errorType: 'Safe Spacing', positionMm: { x: 4, y: 1.5 }, evidence: '实测已满足' },
    { cls: 'unexplained', errorType: 'Safe Spacing', positionMm: { x: 6, y: 1.5 }, evidence: '找不到图元对' },
  ],
};

const CONN = {
  summary: { components: 3, shorts: 0, openNets: 1 },
  opens: [{ net: 'VCC', parts: 2, components: [{ id: 1, size: 2, position: { x: 5, y: 2 } }] }],
};

test('报告是完整 HTML 且单文件（无外部资源）', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<svg[^>]+viewBox=/);
  assert.ok(!/src="http/.test(html), '不应引用外部脚本');
  assert.ok(!/<link[^>]+href=/.test(html), '不应引用外部样式表');
  assert.match(html, /<\/html>\s*$/);
});

test('图元都画出来了：走线、覆铜、板框、判词标记', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.equal((html.match(/<circle/g) ?? []).length, VERDICT.items.length, '每条判词一个标记');
  assert.ok((html.match(/<line/g) ?? []).length >= 2, '走线应被绘制');
  assert.ok((html.match(/<path/g) ?? []).length >= 2, '覆铜与板框应是 path');
  assert.ok((html.match(/<rect/g) ?? []).length >= 2, '未连接标记 + 背景');
});

test('统计栏数字与输入一致', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, />1<\/b> 真实短路/);
  assert.match(html, />1<\/b> 间距不足/);
  assert.match(html, />1<\/b> 同网接触（可豁免）/);
  assert.match(html, />1<\/b> 引擎噪声（可豁免）/);
  assert.match(html, />1<\/b> 未裁定/);
  assert.match(html, />1<\/b> 未连接网络/);
  // 头部另有一个真实违规合计
  assert.match(html, /真实违规 <b>2<\/b>/);
});

test('每条标记带 title，可看逐条证据', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, /<title>real-short Safe Spacing @5,1\.5/);
  assert.match(html, /异网接触 -0\.01mm/);
});

test('没有 verdict / conn 时也能出图（只画板）', () => {
  const html = buildHtmlReport(IR, null, null);
  assert.match(html, /<svg/);
  assert.equal((html.match(/<circle/g) ?? []).length, 0);
});

test('HTML 特殊字符被转义（工程名里的尖括号不会破坏结构）', () => {
  const ir2 = { ...IR, project: '<script>alert(1)</script>' };
  const html = buildHtmlReport(ir2, null, null);
  assert.ok(!html.includes('<script>alert(1)</script>'), '工程名必须被转义');
  assert.ok(html.includes('&lt;script&gt;'));
});