import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ptSegDist, segSegDist, capsuleDist, ptCapsuleDist,
  pointInPolygon, polyContainsCircle, polyIntersectsRect, polyPolyDist,
  area, signedArea, polyBBox, ptPolySignedDist,
} from '../src/geom/index.js';
import { UniformGrid, suggestCellSize } from '../src/geom/index.js';

const SQ = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

test('点到线段的最短距离', () => {
  assert.equal(ptSegDist({ x: 0, y: 1 }, { x: -1, y: 0 }, { x: 1, y: 0 }), 1);
  assert.ok(Math.abs(ptSegDist({ x: 2, y: 1 }, { x: -1, y: 0 }, { x: 1, y: 0 }) - Math.SQRT2) < 1e-12);
  assert.equal(ptSegDist({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5);
});

test('线段间距离', () => {
  assert.equal(segSegDist({ x: 0, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 2, y: 0 }), 0);
  assert.equal(segSegDist({ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 3 }, { x: 4, y: 3 }), 3);
  // 共线且不重叠
  assert.equal(segSegDist({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }), 2);
});

test('胶囊（有宽度走线）净间距为负表示重叠', () => {
  // 两条 10 mil 线，中心距 4 mil → 重叠 16 mil = 0.4064 mm... 按半宽 5mil 计算：
  // 中心距 4 mil，半宽和 = 10 mil，净间距 = 4 - 10 = -6 mil = -0.1524 mm
  const d = capsuleDist({ x: 0, y: 0 }, { x: 10, y: 0 }, 0.127, { x: 0, y: 0.1016 }, { x: 10, y: 0.1016 }, 0.127);
  assert.ok(Math.abs(d - (-0.1524)) < 1e-9, `got ${d}`);
});

test('点到胶囊净间距', () => {
  assert.equal(ptCapsuleDist({ x: 0, y: 2 }, { x: -5, y: 0 }, { x: 5, y: 0 }, 0.5), 1.5);
});

test('多边形面积与方向', () => {
  assert.equal(area(SQ), 100);
  assert.ok(signedArea(SQ) > 0, 'SQ 为逆时针');
  assert.ok(signedArea([...SQ].reverse()) < 0);
  const bb = polyBBox(SQ);
  assert.deepEqual(bb, { minX: 0, minY: 0, maxX: 10, maxY: 10 });
});

test('点在多边形内外与边界', () => {
  assert.equal(pointInPolygon(SQ, { x: 5, y: 5 }), true);
  assert.equal(pointInPolygon(SQ, { x: 15, y: 5 }), false);
  assert.equal(pointInPolygon(SQ, { x: -1, y: 5 }), false);
  assert.equal(pointInPolygon(SQ, { x: 0, y: 5 }), true, '边界算内');
  assert.equal(pointInPolygon(SQ, { x: 10, y: 10 }), true, '顶点算内');
});

test('点到多边形的有符号距离', () => {
  assert.ok(Math.abs(ptPolySignedDist(SQ, { x: 5, y: 5 }) + 5) < 1e-12, '内部为负');
  assert.ok(Math.abs(ptPolySignedDist(SQ, { x: 13, y: 5 }) - 3) < 1e-12, '外部为正');
});

test('多边形包含圆', () => {
  assert.equal(polyContainsCircle(SQ, { x: 5, y: 5 }, 4), true);
  assert.equal(polyContainsCircle(SQ, { x: 5, y: 5 }, 6), false);
  assert.equal(polyContainsCircle(SQ, { x: 9, y: 5 }, 2), false, '圆超出边界');
  assert.equal(polyContainsCircle(SQ, { x: 20, y: 5 }, 1), false, '圆心在外部');
});

test('多边形与矩形相交', () => {
  assert.equal(polyIntersectsRect(SQ, { minX: 9, minY: 9, maxX: 20, maxY: 20 }), true);
  assert.equal(polyIntersectsRect(SQ, { minX: 11, minY: 11, maxX: 20, maxY: 20 }), false);
  // 矩形完全包住多边形
  assert.equal(polyIntersectsRect(SQ, { minX: -1, minY: -1, maxX: 11, maxY: 11 }), true);
  // 边交叉但无顶点在内
  assert.equal(polyIntersectsRect(SQ, { minX: -5, minY: 4, maxX: 15, maxY: 6 }), true);
});

test('两多边形间距', () => {
  const other = [{ x: 13, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 13, y: 10 }];
  assert.ok(Math.abs(polyPolyDist(SQ, other) - 3) < 1e-12);
  // 包围盒重叠但图形不交
  const lshape = [
    { x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 6 }, { x: 6, y: 6 }, { x: 6, y: 15 }, { x: 5, y: 15 },
  ];
  const far = [{ x: 11, y: 8 }, { x: 12, y: 8 }, { x: 12, y: 9 }, { x: 11, y: 9 }];
  assert.ok(polyPolyDist(lshape, far) > 0, 'L 形缺口内的小块不应被判为接触');
});

test('均匀网格：插入、查询、去重', () => {
  const boxes = [];
  for (let i = 0; i < 50; i++) boxes.push({ minX: i, minY: 0, maxX: i + 0.5, maxY: 0.5 });
  const g = new UniformGrid(suggestCellSize(boxes));
  boxes.forEach((b, i) => g.insert(i, b));

  const hit = g.query({ minX: 10, minY: 0, maxX: 12, maxY: 0.5 });
  assert.ok(hit.length >= 3);
  assert.equal(new Set(hit).size, hit.length, '结果无重复');
  assert.deepEqual(g.query({ minX: 200, minY: 200, maxX: 201, maxY: 201 }), []);
  assert.equal(g.stats().items, 50);
});

test('均匀网格：外扩查询', () => {
  const g = new UniformGrid(1);
  g.insert('a', { minX: 0, minY: 0, maxX: 0.2, maxY: 0.2 });
  assert.deepEqual(g.queryExpand({ minX: 5, minY: 5, maxX: 5.1, maxY: 5.1 }, 10), ['a']);
  assert.deepEqual(g.queryExpand({ minX: 5, minY: 5, maxX: 5.1, maxY: 5.1 }, 1), []);
});

test('cellSize 必须为正', () => {
  assert.throws(() => new UniformGrid(0));
  assert.throws(() => new UniformGrid(-1));
});