/**
 * 热焊盘辐条普查内核的单测（F119）。
 *
 * 两件事必须锁住：
 *   1) case5-mech 里那把"反焊盘环 + 0 辐条 + 焊盘孤立"的夹具，普查与连通重建必须都说是孤岛——
 *      这是"两套独立几何代码互相佐证"的最小样本；
 *   2) 口径三件套不许悄悄松掉：板级大洞不算候选、洞里没焊盘不算候选、别处连着的不许报成可疑。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { censusThermal, crossCheckConnectivity, pointInPolygon, nearestBoundary } from '../src/geom/thermal-census.js';

const ROOT = resolve(import.meta.dirname, '..');
const load = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8').replace(/^\uFEFF/, ''));

/** 造一块板：一片覆铜（带一个正圆洞）+ 洞里一个同网焊盘 */
const LAYERS = [
  { id: 1, name: 'Top Layer', kind: 'copper' },
  { id: 2, name: 'Bottom Layer', kind: 'copper' },
];

/** 正 n 边形（近似圆） */
const circle = (cx, cy, r, n = 48) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2;
  return { x: +(cx + r * Math.cos(a)).toFixed(6), y: +(cy + r * Math.sin(a)).toFixed(6) };
});

/**
 * 合成板：覆铜 2..18 的方块，中心 (10,10) 挖一个半径 `holeR` 的洞，
 * 洞里一个半径 `padR` 的同网焊盘。
 */
function synthetic({ holeR = 1.3, padR = 0.5, net = 'GND', extraTrack = null, holeScale = 1 } = {}) {
  const prims = [
    {
      uid: 1, id: 'pad1', kind: 'pad', net, layerIds: [1], locked: false,
      x: 10, y: 10, rotation: 0, padNumber: '1', metallization: true,
      shape: [], shapeMm: ['OVAL', padR * 2, padR * 2, 0], polyAbsoluteMm: null, approxErrMm: 0, raw: {},
    },
    {
      uid: 2, id: 'pour2', kind: 'pour', net, layerIds: [1], locked: false, name: 'POUR2',
      priority: 0, fillMethod: 'solid', lineWidthMm: 0.2,
      poly: [
        { x: 2, y: 2 }, { x: 2 + 16 * holeScale, y: 2 },
        { x: 2 + 16 * holeScale, y: 18 }, { x: 2, y: 18 },
      ],
      holes: [circle(10, 10, holeR)],
      approxErrMm: 0, raw: {},
    },
  ];
  if (extraTrack) {
    prims.push({
      uid: 3, id: 'track3', kind: 'track', net, layerIds: [1], locked: false, width: 0.2,
      points: [{ x: 10, y: 10 }, extraTrack], approxErrMm: 0, raw: { from: 'LINE' },
    });
  }
  return { layers: LAYERS, prims };
}

test('case5-mech：反焊盘环 + 0 辐条，普查与连通重建都说孤立（两把尺子一致）', () => {
  const ir = load('cases/case5-mech/ir.json');
  const out = censusThermal(ir);
  assert.equal(out.pours > 0, true, '夹具里应该有覆铜几何');
  assert.equal(out.results.length, 1, '夹具里只有一个环状同网洞候选');
  const r = out.results[0];
  assert.equal(r.net, 'N_ANTIPAD');
  assert.equal(r.spokes, 0);
  assert.equal(r.verdict, 'none');
  assert.equal(r.elsewhere, null, '夹具里这个焊盘没有同网走线/过孔/别的覆铜可连');

  const summary = crossCheckConnectivity(ir, out);
  assert.equal(summary.checked, 1);
  assert.equal(summary.isolated, 1, '连通重建也要判它自己一个连通体');
  assert.notEqual(r.conn.compSize, null, 'uid 必须能查回连通体（id 是给人看的，uid 才是索引键）');
  assert.equal(r.conn.compSize, 1);
});

test('合成板：一个 0 辐条的环 → 候选 1 个、孤立', () => {
  const ir = synthetic({ holeR: 1.3, padR: 0.5 });
  const out = censusThermal(ir);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].spokes, 0);
  assert.equal(out.results[0].verdict, 'none');
  const summary = crossCheckConnectivity(ir, out);
  assert.equal(summary.isolated, 1);
});

test('合成板：焊盘上有同网走线 → 别处连着，不许报成可疑', () => {
  const ir = synthetic({ holeR: 1.3, padR: 0.5, extraTrack: { x: 10, y: 3 } });
  const out = censusThermal(ir);
  assert.equal(out.results.length, 1);
  assert.match(String(out.results[0].elsewhere), /同网走线/);
  const summary = crossCheckConnectivity(ir, out);
  assert.equal(summary.checked, 0, '别处连着就不该再送去连通重建');
});

test('合成板：同网过孔压在焊盘上 → 记成过孔跨层，不是"哪儿都没连"', () => {
  const ir = synthetic({ holeR: 1.3, padR: 0.6 });
  ir.prims.push({
    uid: 9, id: 'via9', kind: 'via', net: 'GND', layerIds: [1, 2], locked: false,
    x: 10.05, y: 10, diameter: 0.6, hole: 0.3, approxErrMm: 0, raw: {},
  });
  const out = censusThermal(ir);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].elsewhere, '同网过孔压在焊盘上 via9');
});

test('口径：板级大洞（>4 mm）不算热焊盘候选', () => {
  const ir = synthetic({ holeR: 3.0, padR: 0.5 });
  const out = censusThermal(ir);
  assert.equal(out.results.length, 0, '6 mm 直径的洞是板级清空区，不是抗焊环');
  assert.equal(out.skipped.bigHole, 1);
});

test('口径：洞里没焊盘（洞里只有别的东西）不算候选', () => {
  const ir = synthetic({ holeR: 1.3, padR: 0.5 });
  ir.prims[0].x = 40; // 焊盘挪走：洞里没有焊盘了
  const out = censusThermal(ir);
  assert.equal(out.results.length, 0);
  assert.equal(out.skipped.noPad, 1);
});

test('口径：异网焊盘不算候选（那是 pour-antipad，不是热焊盘）', () => {
  const ir = synthetic({ holeR: 1.3, padR: 0.5 });
  ir.prims[0].net = 'VCC';
  const out = censusThermal(ir);
  assert.equal(out.results.length, 0);
  assert.equal(out.skipped.crossNet, 1);
});

test('几何工具：点在多边形里 / 洞边界最近距离', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.equal(pointInPolygon(5, 5, sq), true);
  assert.equal(pointInPolygon(15, 5, sq), false);
  assert.equal(nearestBoundary(sq, 5, 5, 100), 5);
  assert.equal(nearestBoundary(sq, 5, 5, 2), Infinity, '超过 maxD 就返回 Infinity，不能瞎给个数');
});
