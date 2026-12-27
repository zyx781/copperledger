import test from 'node:test';
import assert from 'node:assert/strict';

import { parsePath } from '../src/ir/epru.js';
import { editorOutline, parsePolySrc } from '../src/ir/polysrc.js';
import { area, polyBBox } from '../src/geom/poly.js';

test('编辑器 X86 板框：四个圆角的角度不进入坐标，尺寸和圆角面积符合原图', () => {
  const path = [
    6964.75, -8833.25, 'L', 120, -8833.25, 'ARC', -90, 0, -8713.25,
    'L', 0, -100, 'ARC', -90, 120, 20, 'L', 6964.75, 20,
    'ARC', -90, 7084.75, -100, 'L', 7084.75, -8713.25, 'ARC', -90, 6964.75, -8833.25,
  ];
  const {outline, warnings, unparsed} = editorOutline([
    {id:'frame', uid:1, kind:'polyline', layerIds:[11], src:path},
    {id:'legend', uid:2, kind:'polyline', layerIds:[3], src:['unknown']},
  ], 0.0254);
  assert.equal(unparsed, 0);
  assert.deepEqual(warnings, []);
  const box = polyBBox(outline.poly);
  const w = 7084.75 * 0.0254, h = 8853.25 * 0.0254, r = 120 * 0.0254;
  assert.ok(Math.abs(box.maxX - box.minX - w) < 1e-8 && Math.abs(box.maxY - box.minY - h) < 1e-8);
  assert.ok(Math.abs(area(outline.poly) - (w*h - (4-Math.PI)*r*r)) < 0.04);
  assert.ok(outline.approxErrMm > 0 && outline.approxErrMm <= 0.002);
  assert.deepEqual(outline.raw.sources, [{id:'frame',path}]);
});

test('编辑器板框：按端点缝合开口段，缺边时禁止自行闭合，未解路径给出提示', () => {
  const segments = [[0,0,10,0], [10,0,10,8], [10,8,0,8], [0,0,0,8]]
    .map((src, i) => ({uid:i+1, id:String(i), kind:'polyline', layerIds:[11], src}));
  const joined = editorOutline(segments, 1);
  assert.equal(joined.outline.raw.complete, true);
  assert.equal(area(joined.outline.poly), 80);
  const gap = editorOutline(segments.slice(0,3), 1);
  assert.equal(gap.outline, null);
  assert.match(gap.warnings[0], /没进 IR，不是没有/);
  const partial = editorOutline([...segments, {...segments[0], src:[1,2,'BAD',3,4,5,6]}], 1);
  assert.equal(partial.unparsed, 1);
  assert.equal(partial.outline.raw.complete, false);
  assert.match(partial.warnings[0], /1 条未解析/);
});

test('编辑器路径：单弧端点与缩放正确，残缺指令和不明参数不能伪装成多边形', () => {
  const arc = parsePolySrc([0,0,'ARC',90,10,10], {scale:0.1, outline:true});
  assert.equal(arc.closed, false);
  assert.deepEqual(arc.points[0], {x:0,y:0});
  assert.deepEqual(arc.points.at(-1), {x:1,y:1});
  assert.ok(arc.points.length > 3);
  for (const src of [[0,0,'ARC',90,1], [0,0,'X',1,2,3,4], [0,0,1,2,3,Infinity], ['R',0,0,12,8,'?']]) {
    assert.equal(parsePolySrc(src), null);
  }
});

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

test('F218 · 原生 GKO 的 180° 板框按起点旋转，四边坐标都吻合', () => {
  const src = ['R', 433.0708, -275.5905, 866.1417, 551.1811, 180, 0];
  const r = parsePolySrc(src, { scale: 0.0254 });
  const box = polyBBox(r.points);
  for (const [k, v] of Object.entries({ minX: -11, maxX: 11, minY: -7, maxY: 7 })) {
    assert.ok(Math.abs(box[k] - v) < 0.00001);
  }
  assert.deepEqual(parsePath([src], { scale: 0.0254 }).rings, [r.points]);
});

test('F218 · 旋转方向与相对起点，包含负角度及旋转一周以上的写法', () => {
  for (const [angle, want] of [[90, [3, 7, 8, 17]], [-90, [-2, -3, 3, 7]],
                              [270, [-2, -3, 3, 7]], [540, [-7, 7, 3, 12]]]) {
    const { minX, minY, maxX, maxY } = polyBBox(parsePolySrc(['R', 3, 7, 10, 5, angle, 0]).points);
    [minX, minY, maxX, maxY].forEach((x, i) => assert.ok(Math.abs(x - want[i]) < 1e-10));
  }
});

test('F218 · 45° 圆角的相切点也随起点旋转，弦高和面积保持', () => {
  const original = parsePath(['R', 3, 7, 10, 5, 0, 1]);
  const rotated = parsePath(['R', 3, 7, 10, 5, 45, 1]);
  for (const [dx, dy] of [[1, 0], [0, -1], [9, -5], [10, -4]]) {
    const x = 3 + (dx - dy) * Math.SQRT1_2, y = 7 + (dx + dy) * Math.SQRT1_2;
    assert.ok(rotated.rings[0].some(p => Math.hypot(p.x - x, p.y - y) < 1e-10));
  }
  assert.ok(Math.abs(area(rotated.rings[0]) - area(original.rings[0])) < 1e-10);
  assert.equal(rotated.approxErrMm, original.approxErrMm);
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
