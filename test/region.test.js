import { test } from 'node:test';
import assert from 'node:assert/strict';

import { circle, poly, realizePrim, region, regionContainsPoint, shapeDist } from '../src/verdict/shapes.js';
import { classifyRings } from '../src/ir/pcbdoc.js';

const rect = (x0, y0, x1, y1) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

test('环分类：一个外壳里的小环是洞，不是独立铜岛（F22）', () => {
  const shell = classifyRings([rect(-10, -10, 10, 10), rect(-2, -2, 2, 2), rect(5, 5, 7, 7)]);
  assert.equal(shell.length, 1);
  assert.equal(shell[0].holes.length, 2);
});

test('环分类：互不包含的环是多个独立铜岛', () => {
  const shell = classifyRings([rect(-10, -10, -5, -5), rect(5, 5, 10, 10)]);
  assert.equal(shell.length, 2);
  assert.equal(shell[0].holes.length, 0);
  assert.equal(shell[1].holes.length, 0);
});

test('环分类：带洞的铜岛与独立铜岛混合时，洞归属最小外壳', () => {
  const outer = rect(-10, -10, 10, 10);
  const island = rect(20, 20, 30, 30);
  const islandHole = rect(22, 22, 24, 24);
  const outerHole = rect(-2, -2, 2, 2);
  const shells = classifyRings([outer, island, islandHole, outerHole]);
  assert.equal(shells.length, 2);
  const big = shells.find((s) => s.shell === outer);
  const small = shells.find((s) => s.shell === island);
  assert.deepEqual(big.holes, [outerHole]);
  assert.deepEqual(small.holes, [islandHole]);
});

test('区域：洞里的点不是铜，外壳里的点是铜', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-2, -2, 2, 2)]);
  assert.equal(regionContainsPoint(r, { x: 8, y: 8 }), true);
  assert.equal(regionContainsPoint(r, { x: 0, y: 0 }), false, '洞里的点必须判成没有铜');
  assert.equal(regionContainsPoint(r, { x: 20, y: 0 }), false);
});

test('区域间距：焊盘落在外壳内的洞里 → 正间距 = 到洞边界的距离', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  // 圆心在洞中心，半径 1 → 到洞边界 3 − 1 = 2
  const d = shapeDist(r, circle({ x: 0, y: 0 }, 1));
  assert.ok(Math.abs(d - 2) < 1e-6, `期望 2，实际 ${d}`);
});

test('区域间距：焊盘压在铜上（不在任何洞里）→ ≤0', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const d = shapeDist(r, circle({ x: 7, y: 7 }, 1));
  assert.ok(d <= 0, `期望 ≤0，实际 ${d}`);
});

test('区域间距：完全在外壳外 → 正间距等于到外壳边界的距离', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const d = shapeDist(r, circle({ x: 15, y: 0 }, 1));
  assert.ok(Math.abs(d - 4) < 1e-6, `期望 4，实际 ${d}`);
});

test('区域间距：跨越洞边界（一半在铜一半在洞）→ ≤0，不能算成"在反焊盘里"', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const d = shapeDist(r, circle({ x: 3, y: 0 }, 1)); // 正好骑在洞边界上
  assert.ok(d <= 0, `期望 ≤0，实际 ${d}`);
});

test('回归：把洞当铜填上会得到完全相反的结论（这正是 F22 修掉的错）', () => {
  const withHole = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const wrong = poly(rect(-10, -10, 10, 10)); // 洞被填实
  const p = circle({ x: 0, y: 0 }, 1);
  assert.ok(shapeDist(withHole, p) > 0);
  assert.ok(shapeDist(wrong, p) <= 0);
});

test('实化：有洞的覆铜实化成 region，没洞的仍是单多边形', () => {
  const base = { id: 'p1', net: 'GND', layerIds: [1], locked: false };
  const a = realizePrim({ ...base, kind: 'pour', poly: rect(-10, -10, 10, 10), holes: [rect(-1, -1, 1, 1)] }, [1, 2]);
  assert.equal(a.shapes[0].type, 'region');
  const b = realizePrim({ ...base, kind: 'pour', poly: rect(-10, -10, 10, 10) }, [1, 2]);
  assert.equal(b.shapes[0].type, 'poly');
});