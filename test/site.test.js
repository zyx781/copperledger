/**
 * 站点生成器的测试：数字必须与输入一致，页面必须自包含。
 *
 * 这里不跑真实案例（那要读几 MB 的 IR，慢且和案例数据耦合），
 * 用小块合成数据把"该显示的显示、不该显示的别伪造"钉住；
 * 真实案例的端到端由 `copperledger site` 在 CI 里跑一次（见 .github/workflows/ci.yml）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildSite, buildIndex, buildCasePage, stackedBars, GEOMETRIC } from '../src/report/site.js';
import { classCounts, boardSvg } from '../src/report/html.js';

const IR = {
  project: 'Sample',
  nets: [{ name: 'GND' }, { name: 'VCC' }],
  outline: { poly: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }] },
  prims: [
    { uid: 1, kind: 'track', net: 'GND', layerIds: [1], points: [{ x: 1, y: 1 }, { x: 9, y: 1 }] },
    { uid: 2, kind: 'pad', net: 'VCC', layerIds: [1], x: 5, y: 5 },
    { uid: 3, kind: 'pour', net: 'GND', layerIds: [1], poly: [{ x: 12, y: 2 }, { x: 18, y: 2 }, { x: 18, y: 8 }, { x: 12, y: 8 }] },
  ],
};

const VERDICT = {
  realCount: 2,
  items: [
    { cls: 'real-short', errorType: 'Safe Spacing', positionMm: { x: 5, y: 1.5 }, evidence: '异网接触 -0.01mm', primA: { kind: 'track', uid: 1, net: 'GND' }, primB: { kind: 'track', uid: 9, net: 'VCC' } },
    { cls: 'real-clearance', errorType: 'Safe Spacing', positionMm: { x: 8, y: 1.5 }, evidence: '间距 0.05 < 0.102' },
    { cls: 'unexplained', errorType: 'Safe Spacing', positionMm: { x: 6, y: 1.5 }, evidence: '找不到图元对' },
    { cls: 'connectivity', errorType: 'No Connection', positionMm: { x: 1, y: 1 }, evidence: '未连接' },
    { cls: 'connectivity', errorType: 'No Connection', positionMm: { x: 2, y: 2 }, evidence: '未连接' },
  ],
};

const CONN = { summary: { components: 3, shorts: 1, openNets: 2 }, opens: [] };

function makeItems() {
  const counts = classCounts(VERDICT);
  return [{
    slug: 'case-x',
    name: 'case-x',
    title: '合成案例',
    ok: true,
    checks: [{ name: '计数 real-short', ok: true, detail: '期望 1，实际 1' }],
    ir: IR,
    verdict: VERDICT,
    conn: CONN,
    counts,
    elec: null,
    current: null,
    reconcile: null,
  }];
}

const page = () => buildIndex({ title: 'T', generatedAt: '2026-12-08 00:00:00 UTC', items: makeItems(), assertions: { passed: 1, total: 1 } });

test('分类计数把几何类与非几何类分开', () => {
  const c = classCounts(VERDICT);
  assert.equal(c['real-short'], 1);
  assert.equal(c['real-clearance'], 1);
  assert.equal(c.unexplained, 1);
  assert.equal(c.connectivity, 2, '连通性判词必须计入非几何类');
  assert.equal(GEOMETRIC.reduce((n, k) => n + c[k], 0), 3, '几何判词合计');
});

test('总览页：案例可点、数字来自数据、断言语义正确', () => {
  const html = page();
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /href="case-x\.html"/, '案例卡片必须链到详情页');
  assert.match(html, /期望值全部满足/);
  assert.match(html, />1<\/b>/, '真实违规数应出现在页面上');
  assert.match(html, /另有 2 条非几何判词/, '非几何判词要单独交代，不能混进几何堆叠条');
});

test('页面自包含：不引 CDN、不引字体、不引图表库', () => {
  const html = page();
  assert.ok(!/<link[^>]+href=/.test(html), '不应有外部样式表');
  assert.ok(!/src="http/.test(html), '不应有外部脚本');
  assert.ok(!/@import/.test(html), '不应有 CSS @import');
  // SVG 的命名空间是唯一的 http 允许项
  const httpHits = (html.match(/https?:\/\/[^"'\s>]+/g) ?? []).filter((u) => !u.startsWith('http://www.w3.org/'));
  assert.deepEqual(httpHits, [], `页面不应引用外部地址：${httpHits.join(', ')}`);
});

test('详情页：有板图、有明细表、有断言表', () => {
  const [it] = makeItems();
  const html = buildCasePage(it);
  assert.match(html, /<svg[^>]+viewBox=/);
  assert.match(html, /逐条判词明细（5 条/);
  assert.match(html, /期望值断言（1\/1）/);
  assert.match(html, /href="index\.html"/, '详情页必须有返回总览的入口');
});

test('板图上不标非几何判词（否则几百个蓝点会盖住真实违规）', () => {
  const svg = boardSvg(IR, VERDICT, CONN);
  const circles = (svg.match(/<circle/g) ?? []).length;
  assert.equal(circles, 3, '只有 3 条几何判词该出点');
  assert.equal((svg.match(/fill="#2563eb"/g) ?? []).length, 0, '连通性判词不应画成点');
});

test('缩略图只标要处理的：可豁免项不画点', () => {
  const withWaived = {
    ...VERDICT,
    items: [
      { cls: 'real-short', errorType: 'x', positionMm: { x: 1, y: 1 }, evidence: '' },
      { cls: 'same-net-contact', errorType: 'x', positionMm: { x: 2, y: 2 }, evidence: '' },
      { cls: 'engine-noise', errorType: 'x', positionMm: { x: 3, y: 3 }, evidence: '' },
      { cls: 'unexplained', errorType: 'x', positionMm: { x: 4, y: 4 }, evidence: '' },
    ],
  };
  const thumb = boardSvg(IR, withWaived, null, { width: 300, height: 200, mode: 'thumb' });
  const circled = (thumb.match(/<circle[^>]+stroke="#fff"/g) ?? []).length;
  assert.equal(circled, 2, '缩略图只保留 real-short 与 unexplained');
});

test('堆叠条：没有几何判词时给一句解释，而不是画一个空条', () => {
  const svg = stackedBars([{ label: 'case-y', counts: { ...classCounts(VERDICT), 'real-short': 0, 'real-clearance': 0, unexplained: 0 } }]);
  assert.match(svg, /没有几何判词（另有 2 条非几何）/);
});

test('buildSite 输出 1 张总览 + 每案例一页', () => {
  const files = buildSite({ title: 'T', generatedAt: 'now', items: makeItems(), assertions: { passed: 1, total: 1 } });
  assert.deepEqual(files.map((f) => f.path), ['index.html', 'case-x.html']);
  for (const f of files) assert.match(f.html, /<\/html>\s*$/);
});