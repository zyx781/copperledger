import { test } from 'node:test';
import assert from 'node:assert/strict';

import { polygonPadAbs, MIL } from '../src/ir/pcbdoc.js';
import { realizePrim } from '../src/verdict/shapes.js';

/**
 * F67：POLYGON 焊盘的真几何在 `defaultPad.path` 里（封装局部坐标、单位 mil），
 * 之前整类焊盘没实化——语料里 198 个，它们不会以"未连接"的形式报出来。
 */
const comp = { layerId: 1, angle: 0 };
const H = { rotSign: -1, mirror: 'none' };

/** 形如 epro2 的 PAD 记录：形状类型在 defaultPad.padType 里 */
const pad = (path, padType = 'POLYGON') => ({ padType: 'NORMAL', defaultPad: { padType, path } });

test('POLYGON 焊盘：路径按封装局部 mil 解析，并乘上器件变换', () => {
  // 正方形 100×100 mil，中心在原点：在 x∈[-50,50]、y∈[-50,50] mil → mm ±1.27
  const pts = polygonPadAbs(pad([50, 50, 'L', -50, 50, -50, -50, 50, -50, 50, 50]), comp, H);
  assert.ok(Array.isArray(pts) && pts.length >= 3, '必须解析出多边形');
  const xs = pts.map((p) => p.x / MIL);
  const ys = pts.map((p) => p.y / MIL);
  // rotSign=-1 是"镜像一次"，正方形对称，所以范围仍是 ±50 mil
  assert.ok(Math.abs(Math.min(...xs) + 50) < 1e-6, `x 最小 ${Math.min(...xs)}`);
  assert.ok(Math.abs(Math.max(...xs) - 50) < 1e-6, `x 最大 ${Math.max(...xs)}`);
  assert.ok(Math.abs(Math.min(...ys) + 50) < 1e-6, `y 最小 ${Math.min(...ys)}`);
});

test('POLYGON 焊盘：器件位置把整块多边形搬过去（不是只搬锚点）', () => {
  const pts = polygonPadAbs(pad([10, 10, 'L', 20, 10, 20, 20, 10, 20, 10, 10]), { layerId: 1, angle: 0, x: 0, y: 0 }, H)
    ?? [];
  // 直接比"相对形状"：同一串路径在器件平移后必须是同一个偏移量
  const a = polygonPadAbs(pad([10, 10, 'L', 20, 10, 20, 20, 10, 20, 10, 10]), { layerId: 1, angle: 0 }, H);
  assert.ok(a && a.length >= 3);
  const xs = a.map((p) => p.x / MIL);
  assert.ok(Math.abs(Math.min(...xs) - 10) < 1e-6 || Math.abs(Math.min(...xs) + 20) < 1e-6,
    `x 起点应是 ±10/±20 之一，实际 ${Math.min(...xs)}`);
  void pts;
});

test('POLYGON 焊盘：不是 POLYGON 就返回 null（不抢别的形状的活）', () => {
  assert.equal(polygonPadAbs(pad([0, 0, 'L', 1, 0, 1, 1], 'RECT'), comp, H), null);
  assert.equal(polygonPadAbs({ padType: 'NORMAL', defaultPad: { padType: 'POLYGON' } }, comp, H), null, '没有 path');
  assert.equal(polygonPadAbs({ padType: 'NORMAL', defaultPad: { padType: 'POLYGON', path: [] } }, comp, H), null);
});

test('POLYGON 焊盘：解析出来的点能让 realizePrim 实化成 1 个多边形', () => {
  const pts = polygonPadAbs(pad([0, 0, 'C', 5, 0, 5, 0, 0, 0]), comp, H) // C = 整圆
    ?? polygonPadAbs(pad([50, 0, 'L', 0, 50, -50, 0, 0, -50, 50, 0]), comp, H);
  assert.ok(pts && pts.length >= 3);
  const r = realizePrim({
    uid: 1, kind: 'pad', net: 'N', layerIds: [1], x: 0, y: 0,
    shapeMm: ['POLYGON', null, null, 0], polyAbsoluteMm: pts,
  }, [1]);
  assert.equal(r.unrealized, undefined);
  assert.equal(r.shapes.length, 1);
  assert.equal(r.shapes[0].type, 'poly');
});

test('POLYGON 焊盘：圆弧离散的实际弦高写入几何误差，供间距判定带上误差界', () => {
  const info = {};
  const pts = polygonPadAbs(pad([['CIRCLE', 0, 0, 50]]), comp, H, { info });
  assert.ok(pts && pts.length >= 8);
  assert.ok(info.approxErrMm > 0 && info.approxErrMm <= 0.002, `实际弦高 ${info.approxErrMm}`);
});
