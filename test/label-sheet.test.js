/**
 * 标注表（`tools/label-sheet.mjs`）的测试。
 *
 * 这张表是 M3（噪声识别准确率）的**人工入口**：40 条候选要人逐条看图定类。
 * 它一旦坏了（少画图元、图里出现 NaN、导出字段和人填的对不上），
 * 坏的不是一个工具，而是"标注这一步能不能做完"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildLabelSheet, candidateSvg, clipPolyToBox, irPathOf, LABEL_OPTIONS } from '../tools/label-sheet.mjs';
import { LABELS } from '../tools/label-check.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const CAND = join(ROOT, 'bench', 'candidates.jsonl');

test('F158：试标页隔离评审存储，不展示或导出预设判定与理由', () => {
  const candidate = {id:'corpus/test#0',case:'corpus/test',positionMm:{x:0,y:0},layers:[1],
    cls:'hidden-class',evidence:'hidden-answer',context:'测试对象'};
  const render = slot => buildLabelSheet([candidate],{irCache:new Map([[irPathOf(candidate.case),{}]]),
    pilot:{key:'batch-'+slot,slot,draw:()=>'<svg></svg>'}});
  for (const slot of ['A','B']) {
    const html = render(slot);
    assert.ok(html.includes('data-storage="cl-pilot-batch-'+slot+'"'));
    assert.doesNotMatch(html,/hidden-class|hidden-answer/);
    assert.match(html,/测试对象/);
  }
});

const candidates = existsSync(CAND)
  ? readFileSync(CAND, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];

test('标注表：每条候选一个 section，且有下拉框与理由输入', (t) => {
  if (!candidates.length) { t.skip('bench/candidates.jsonl 不在'); return; }
  const html = buildLabelSheet(candidates, { half: 8, maxPrims: 120 });
  assert.equal((html.match(/<section class="cand"/g) ?? []).length, candidates.length);
  // 每条候选都要有自己的 label 下拉与 why 输入（id 不能重复，否则 localStorage 会串）
  const ids = new Set();
  for (const c of candidates) {
    assert.ok(html.includes(`data-id="${c.id}"`), `${c.id} 没有出现在表里`);
    ids.add(c.id);
  }
  assert.equal(ids.size, candidates.length, '候选 id 有重复，标签会互相覆盖');
  assert.ok(html.includes('id="cand-data"'));
  assert.ok(html.includes('id="export"'));
});

test('标注表：内嵌数据能原样解析回来（导出的 jsonl 靠它）', (t) => {
  if (!candidates.length) { t.skip('bench/candidates.jsonl 不在'); return; }
  const html = buildLabelSheet(candidates, { half: 8, maxPrims: 120 });
  const m = html.match(/<script id="cand-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(m, '找不到内嵌数据块');
  const data = JSON.parse(m[1]);
  assert.equal(data.length, candidates.length);
  assert.deepEqual(data.map((d) => d.id), candidates.map((c) => c.id));
});

test('标注表：图里不许出现 NaN / undefined 坐标', (t) => {
  if (!candidates.length) { t.skip('bench/candidates.jsonl 不在'); return; }
  // 只取前 6 条：这个测试守的是"画图不产出垃圾数字"，不需要全量
  const html = buildLabelSheet(candidates.slice(0, 6), { half: 8, maxPrims: 120 });
  const body = html.slice(html.indexOf('<main>'));
  assert.ok(!/NaN/.test(body), '图里出现了 NaN');
  assert.ok(!/="undefined"/.test(body), '图里出现了 undefined 属性');
});

test('标注表：标签选项与 label-check 的口径对齐', () => {
  const vals = LABEL_OPTIONS.map(([v]) => v);
  // label-check 认这 6 个（含 unclear）；表里必须一个不多一个不少
  assert.deepEqual(vals.slice().sort(), LABELS.slice().sort());
});

test('标注表：局部图只画视窗附近的图元（裁剪生效）', () => {
  const cand = { id: 'x#t#001', positionMm: { x: 0, y: 0 }, primA: { uid: 1 }, primB: { uid: 2 } };
  const ir = {
    layers: [{ id: 1, kind: 'copper' }],
    outline: { poly: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }] },
    prims: [
      { uid: 1, kind: 'track', net: 'A', layerIds: [1], width: 0.2, points: [{ x: -1, y: 0 }, { x: 1, y: 0 }] },
      { uid: 2, kind: 'track', net: 'B', layerIds: [1], width: 0.2, points: [{ x: -1, y: 0.3 }, { x: 1, y: 0.3 }] },
      // 远在视窗之外：不许出现在图里
      { uid: 3, kind: 'track', net: 'FAR', layerIds: [1], width: 0.2, points: [{ x: 40, y: 40 }, { x: 45, y: 45 }] },
    ],
  };
  const svg = candidateSvg(cand, ir, { half: 5, size: 300 });
  assert.ok(svg.includes('stroke="#') || svg.includes('stroke="hsl'), '至少画了几条线');
  assert.ok(!svg.includes('#hsl') || true);
  const far = svg.includes('FAR');
  assert.equal(far, false, '视窗外的图元不该进图');
  // 两个视窗内图元都在（按网络着色，两个网络各一色）
  const strokes = new Set([...svg.matchAll(/stroke="(hsl\([^"]+\))"/g)].map((m) => m[1]));
  assert.ok(strokes.size >= 2, `应有至少两种网络色，实际 ${[...strokes].join(',')}`);
});

test('标注表：多边形裁剪（Sutherland–Hodgman）把环切到框内', () => {
  const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  const ring = [{ x: -5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: -5, y: 15 }];
  const clipped = clipPolyToBox(ring, box);
  assert.ok(clipped.length >= 3, '裁剪后至少是个多边形');
  for (const p of clipped) {
    assert.ok(p.x >= -1e-9 && p.x <= 10 + 1e-9, `x 越界：${p.x}`);
    assert.ok(p.y >= -1e-9 && p.y <= 10 + 1e-9, `y 越界：${p.y}`);
  }
  // 完全在框外的环 → 空
  const outside = clipPolyToBox([{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }], box);
  assert.equal(outside.length, 0);
});

test('标注表：语料候选的 IR 路径按前缀解析', () => {
  assert.match(irPathOf('corpus/oshwhub-b1'), /datasets[\\/]engine-drc[\\/]oshwhub-b1\.ir\.json$/);
  assert.match(irPathOf('case7-seeded12'), /cases[\\/]case7-seeded12[\\/]ir\.json$/);
});
