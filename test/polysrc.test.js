import test from 'node:test';
import assert from 'node:assert/strict';

import { parsePolySrc } from '../src/ir/polysrc.js';
import { area, polyBBox } from '../src/geom/poly.js';

test('矩形简写：高度沿 −y 延伸（板框实测形态）', () => {
  const r = parsePolySrc(['R', 0, 0, 10, 20, 0, 0]);
  assert.ok(r);
  assert.equal(r.form, 'rect');
  assert.equal(r.closed, true);
  assert.equal(r.points.length, 4);
  assert.ok(Math.abs(area(r.points) - 200) < 1e-9);
  const bb = polyBBox(r.points);
  assert.deepEqual(bb, { minX: 0, minY: -20, maxX: 10, maxY: 0 });
});

test('矩形简写：与真实板框数据一致', () => {
  // 实测板框：['R', 2295, -185, 3118.3858, 2984.2913, 0]，对应 y ∈ [-3169, -185] mil
  const r = parsePolySrc(['R', 2295, -185, 3118.3858, 2984.2913, 0], { scale: 0.0254 });
  assert.ok(r);
  const bb = polyBBox(r.points);
  assert.ok(Math.abs(bb.maxY - (-185 * 0.0254)) < 1e-6, `上边沿应约 ${-185 * 0.0254}，实际 ${bb.maxY}`);
  assert.ok(Math.abs(bb.minY - (-3169.2913 * 0.0254)) < 1e-6, `下边沿应约 ${-3169.2913 * 0.0254}，实际 ${bb.minY}`);
});

test('矩形简写：圆角用折线逼近，面积接近理论值', () => {
  const r = parsePolySrc(['R', 0, 0, 20, 20, 0, 5]);
  assert.ok(r);
  assert.ok(r.points.length > 20, '圆角应展开成多点');
  // 理论面积 = 400 - 4×(r² - πr²/4) = 400 - 21.46 = 378.54
  const a = area(r.points);
  assert.ok(a < 378.6 && a > 377.5, `圆角面积应接近 378.54，实际 ${a}`);
});

test('矩形简写：带旋转，包围盒等于旋转后的尺寸', () => {
  const r = parsePolySrc(['R', -5, -5, 10, 10, 45, 0]);
  assert.ok(r);
  const bb = polyBBox(r.points);
  const w = bb.maxX - bb.minX;
  assert.ok(Math.abs(w - 10 * Math.SQRT2) < 1e-6, `旋转 45° 后宽度应为 14.14，实际 ${w}`);
});

test('绝对点流：无命令符', () => {
  const r = parsePolySrc([0, 0, 10, 0, 10, 10, 0, 10]);
  assert.ok(r);
  assert.equal(r.form, 'points');
  assert.equal(r.points.length, 4);
  assert.ok(Math.abs(area(r.points) - 100) < 1e-9);
});

test('绝对点流：带命令符', () => {
  const r = parsePolySrc([0, 0, 'L', 10, 0, 'L', 10, 10, 'C']);
  assert.ok(r);
  assert.equal(r.form, 'stream');
  assert.equal(r.points.length, 3);
  assert.equal(r.closed, true);
});

test('缩放：mil → mm', () => {
  const r = parsePolySrc([0, 0, 100, 0, 100, 100, 0, 100], { scale: 0.0254 });
  assert.ok(r);
  const bb = polyBBox(r.points);
  assert.ok(Math.abs(bb.maxX - 2.54) < 1e-9, '100 mil 应为 2.54 mm');
});

test('无法识别时返回 null，不猜', () => {
  assert.equal(parsePolySrc(null), null);
  assert.equal(parsePolySrc([]), null);
  assert.equal(parsePolySrc(['X', 1, 2]), null);
  assert.equal(parsePolySrc([1, 2, 3]), null, '点数不足应判为不可解析');
});