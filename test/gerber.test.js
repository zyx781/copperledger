import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseGerber } from '../src/gerber/parse.js';
import { drawArea, flashArea, polyArea, summarizeGerber } from '../src/gerber/measure.js';
import { layerOfFile, reconcile, summarizeIr } from '../src/gerber/reconcile.js';

/**
 * 一份手写的最小 Gerber（4:5、mm）：
 *  - 3 次 flash（2×圆 D10、1×矩形 D11）
 *  - 1 条 5mm 的走线（圆光圈 D10）
 *  - 1 个 1×1mm 的 G36 区域
 */
function tinyGerber({ dropAFash = false } = {}) {
  return [
    '%FSLAX45Y45*%',
    '%MOMM*%',
    '%ADD10C,0.50000*%',
    '%ADD11R,1.00000X2.00000*%',
    'G01*',
    '%LPD*%',
    'D10*',
    'X0Y0D03*',
    'X100000Y0D03*',
    ...(dropAFash ? [] : ['X200000Y0D03*']),
    'D11*',
    'X0Y200000D03*',
    'D10*',
    'X0Y0D02*',
    'X500000Y0D01*',
    'G36*',
    'X0Y0D02*',
    'X100000Y0D01*',
    'X100000Y100000D01*',
    'X0Y100000D01*',
    'X0Y0D01*',
    'G37*',
    'M02*',
  ].join('\n');
}

test('Gerber：格式、单位与坐标换算', () => {
  const g = parseGerber(tinyGerber());
  assert.deepEqual(g.format, { intDigits: 4, decDigits: 5, absolute: true });
  assert.equal(g.unit, 'mm');
  // 100000 / 10^5 = 1 mm
  assert.equal(g.flashes[1].x, 1);
  assert.equal(g.flashes[2].x, 2);
  assert.deepEqual(g.unsupported, []);
});

test('Gerber：flash / draw / region 分别记账', () => {
  const g = parseGerber(tinyGerber());
  assert.equal(g.stats.flashes, 4);
  assert.equal(g.stats.draws, 1);
  assert.equal(g.stats.regions, 1);
  // 区域轮廓末尾的重复起点会被去掉，所以是 4 个点
  assert.equal(g.regions[0].pts.length, 4);
  assert.equal(Math.abs(polyArea(g.regions[0].pts) - 1) < 1e-9, true);
});

test('Gerber：光圈面积（圆 / 矩形 / 长圆 / 正多边形）', () => {
  const c = flashArea({ shape: 'C', params: [0.5] });
  assert.ok(Math.abs(c.area - Math.PI * 0.25 ** 2) < 1e-12);
  assert.equal(c.approximated, false);

  const r = flashArea({ shape: 'R', params: [1, 2] });
  assert.equal(r.area, 2);

  const o = flashArea({ shape: 'O', params: [1, 2] }); // 长圆：1 宽 × 2 长
  assert.ok(Math.abs(o.area - (1 * 1 + Math.PI * 0.25)) < 1e-12);

  const p = flashArea({ shape: 'P', params: [2, 4] }); // 正四边形 = 正方形，对角线 2
  assert.ok(Math.abs(p.area - 2) < 1e-12);
});

test('Gerber：圆光圈沿线段扫过的面积是精确值（矩形 + 两个半圆）', () => {
  const d = drawArea({ shape: 'C', params: [0.5] }, 5);
  assert.ok(Math.abs(d.area - (0.5 * 5 + Math.PI * 0.25 ** 2)) < 1e-12);
  assert.equal(d.approximated, false);
});

test('Gerber：矩形光圈扫面积是近似，会被标记出来', () => {
  const d = drawArea({ shape: 'R', params: [0.5, 1] }, 5);
  assert.equal(d.approximated, true);
});

test('Gerber：不支持的构造被点名，而不是静默忽略', () => {
  const text = [
    '%FSLAX45Y45*%',
    '%MOMM*%',
    '%AMTHERMAL*1,1,$1,0,0*%',
    '%ADD10THERMAL*%',
    '%ADD11C,0.5*%',
    '%LPC*%',
    'D11*',
    'X0Y0D03*',
    'M02*',
  ].join('\n');
  const g = parseGerber(text);
  assert.ok(g.unsupported.some((u) => u.includes('光圈宏')));
  assert.ok(g.stats.lpcPolarityBlocks >= 1);
});

test('文件扩展名 → 层号（内层按编辑器约定 14+k，R10）', () => {
  assert.equal(layerOfFile('x.GTL'), 1);
  assert.equal(layerOfFile('x.GBL'), 2);
  assert.equal(layerOfFile('x.GKO'), 'outline');
  // 编辑器第 1 个内层 = 15（技能文档 INNER_1=15），所以 .G1 → 15，.G2 → 16。
  // 旧版用 13+k，会把内层对到错的层上，而且因为两层都有图元，对账还会显示 pass。
  assert.equal(layerOfFile('x.G1'), 15);
  assert.equal(layerOfFile('x.G2'), 16);
  assert.equal(layerOfFile('x.txt'), null);
  // 显式映射优先（其他导出器可用）
  assert.equal(layerOfFile('x.G1', { 'X.G1': 17 }), 17);
});

/** 两块焊盘 + 一个过孔的最小 IR（层 1 应有 3 个 flash，层 2 应有 1 个） */
function tinyIr() {
  const squareAt = (cx, cy, s = 0.1) => [
    { x: cx - s / 2, y: cy - s / 2 }, { x: cx + s / 2, y: cy - s / 2 },
    { x: cx + s / 2, y: cy + s / 2 }, { x: cx - s / 2, y: cy + s / 2 },
  ];
  return {
    irVersion: 1,
    project: 'tiny',
    units: 'mm',
    layers: [
      { id: 1, name: 'Top', kind: 'copper' },
      { id: 2, name: 'Bottom', kind: 'copper' },
    ],
    nets: [{ name: 'A' }, { name: 'B' }],
    outline: { kind: 'outline', poly: [{ x: -1, y: -1 }, { x: 10, y: -1 }, { x: 10, y: 10 }, { x: -1, y: 10 }] },
    prims: [
      { uid: 1, id: 'p1', kind: 'pad', net: 'A', layerIds: [1], locked: false, x: 0, y: 0, rotation: 0, shapeMm: ['RECT', 0.1, 0.1, 0], polyAbsoluteMm: squareAt(0, 0) },
      { uid: 2, id: 'p2', kind: 'pad', net: 'B', layerIds: [1], locked: false, x: 1, y: 0, rotation: 0, shapeMm: ['RECT', 0.1, 0.1, 0], polyAbsoluteMm: squareAt(1, 0) },
      { uid: 3, id: 'v1', kind: 'via', net: 'A', layerIds: [1, 2], locked: false, x: 0, y: 2, diameter: 0.5, hole: 0.2 },
    ],
    rules: [],
  };
}

/** 与 tinyIr 完全对应的 Gerber：层 1 三个 flash，层 2 一个 flash */
function irMatchedGerber() {
  const head = ['%FSLAX45Y45*%', '%MOMM*%', '%ADD10C,0.14142*%', 'G01*', '%LPD*%', 'D10*'];
  const tail = ['M02*'];
  return {
    top: [...head, 'X0Y0D03*', 'X100000Y0D03*', 'X0Y200000D03*', ...tail].join('\n'),
    bottom: [...head, 'X0Y200000D03*', ...tail].join('\n'),
    // 板框必须与 tinyIr 的 outline **双向**一致（-1,-1 → 10,10）；R11 之前只判单向包含，
// 一块大板框里套一个小板框也能过。
    outline: ['%FSLAX45Y45*%', '%MOMM*%', '%ADD10C,0.1*%', 'D10*',
      'X-100000Y-100000D02*', 'X1000000Y-100000D01*', 'X1000000Y1000000D01*',
      'X-100000Y1000000D01*', 'X-100000Y-100000D01*', 'M02*'].join('\n'),
  };
}

function summarize(name, text) {
  return { name, summary: summarizeGerber(parseGerber(text)) };
}

test('对账：焊盘+过孔数与 Gerber flash 数逐层相等 → 通过', () => {
  const ir = tinyIr();
  const g = irMatchedGerber();
  const rep = reconcile(ir, [
    summarize('a.GTL', g.top),
    summarize('a.GBL', g.bottom),
    summarize('a.GKO', g.outline),
  ]);
  const flashChecks = rep.checks.filter((c) => c.name.includes('flash'));
  assert.equal(flashChecks.length, 2);
  for (const c of flashChecks) assert.equal(c.ok, true, c.detail);
  assert.equal(rep.verdict, 'pass', JSON.stringify(rep.checks.filter((c) => c.ok === false)));
});

test('对账：少一个 flash 就判 mismatch，并指出差多少', () => {
  const ir = tinyIr();
  const g = irMatchedGerber();
  const top = g.top.split('\n').filter((l) => l !== 'X0Y200000D03*').join('\n');
  const rep = reconcile(ir, [summarize('a.GTL', top), summarize('a.GBL', g.bottom), summarize('a.GKO', g.outline)]);
  const c = rep.checks.find((x) => x.name.includes('层 1') && x.name.includes('flash'));
  assert.equal(c.ok, false);
  assert.match(c.detail, /差 -1/);
  assert.equal(rep.verdict, 'mismatch');
});

test('对账：IR 侧按层统计与 Gerber 口径一致（多层图元每层各算一次）', () => {
  const s = summarizeIr(tinyIr());
  assert.equal(s.get(1).pads, 2);
  assert.equal(s.get(1).vias, 1);
  assert.equal(s.get(2).pads, 0);
  assert.equal(s.get(2).vias, 1);
});