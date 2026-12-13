/**
 * 热焊盘辐条判据（`src/geom/thermal.js`，F113）的回归。
 *
 * 用**解析可写的几何**造环带（不用 IR、不用 EDA）：给定"哪些角度有铜"的集合，
 * 断言数出来的辐条数与覆盖角。这类判据最怕两件事，本文件专钉这两件：
 *   1. 跨 0°/360° 的一根辐条被切成两根（数组按 0 起扫就会犯）；
 *   2. 反焊盘多边形与焊盘外接圆的数值贴合产生 1–2° 的假弧（不当噪声丢掉就会多报一根）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { ringBridges, classifyThermal } from '../src/geom/thermal.js';

/** 造一个"只在给定角区间里有铜"的 isSolid（角区间用 [from, to] 闭区间，支持跨 0°） */
function solidAt(ranges) {
  const inRange = (deg) => ranges.some(([a, b]) => (a <= b ? deg >= a && deg <= b : deg >= a || deg <= b));
  return (x, y) => {
    const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    return inRange(deg);
  };
}

test('环带全是铜 → 1 段（这是"整片覆铜盖住焊盘"，不是热焊盘）', () => {
  const r = ringBridges({ cx: 0, cy: 0, radius: 1, isSolid: () => true });
  assert.equal(r.count, 1);
  assert.equal(r.coverageDeg, 360);
});

test('环带全是孔 → 0 根（`pour-antipad`：辐条一根没连上）', () => {
  const r = ringBridges({ cx: 0, cy: 0, radius: 1, isSolid: () => false });
  assert.equal(r.count, 0);
  assert.equal(r.coverageDeg, 0);
  assert.deepEqual(r.arcs, []);
});

test('四向辐条（0/90/180/270，各 20°）→ 4 根、覆盖约 80°', () => {
  const ranges = [[-10, 10], [80, 100], [170, 190], [260, 280]];
  const r = ringBridges({ cx: 0, cy: 0, radius: 1, isSolid: solidAt(ranges) });
  assert.equal(r.count, 4);
  // 覆盖角只断言量级：采样是 0.5°/点，区间端点又恰好落在采样点上，
  // atan2 的浮点误差会让端点那一个采样点落在区间外（每段各丢 1–2 个点 = 0.5–1°）。
  // 这条判据的**契约是"几根"**，覆盖角是参考值，所以这里不钉到 0.1°。
  assert.ok(r.coverageDeg > 68 && r.coverageDeg < 84, `覆盖角应在 70°±，实际 ${r.coverageDeg}`);
});

test('跨 0° 的一根辐条只能数一次（[350,10] 不能被切成两根）', () => {
  const r = ringBridges({ cx: 0, cy: 0, radius: 1, isSolid: solidAt([[350, 10]]) });
  assert.equal(r.count, 1, `被切成了 ${r.count} 根：${JSON.stringify(r.arcs)}`);
  assert.ok(Math.abs(r.coverageDeg - 20) <= 1.5, `覆盖角应为 ~20°，实际 ${r.coverageDeg}`);
});

test('1–2° 的数值贴合弧按噪声丢掉（`minArcDeg`）', () => {
  const ranges = [[80, 100], [179.2, 180.8]]; // 第二段只有 1.6°
  const r = ringBridges({ cx: 0, cy: 0, radius: 1, isSolid: solidAt(ranges), minArcDeg: 3 });
  assert.equal(r.count, 1, `窄弧应当被丢掉：${JSON.stringify(r.arcs)}`);
});

test('两根辐条 → insufficient（工艺默认要 4 根）；四根 → ok', () => {
  const two = ringBridges({ cx: 0, cy: 0, radius: 1, isSolid: solidAt([[-10, 10], [170, 190]]) });
  assert.equal(two.count, 2);
  assert.equal(classifyThermal(two), 'insufficient');
  assert.equal(classifyThermal({ count: 0 }), 'none');
  assert.equal(classifyThermal({ count: 4, coverageDeg: 80 }), 'ok');
});

test('给覆盖角设下限时，辐条数够但铜太少也算 insufficient', () => {
  assert.equal(classifyThermal({ count: 4, coverageDeg: 12 }, { minSpokes: 4, minCoverageDeg: 20 }), 'insufficient');
  assert.equal(classifyThermal({ count: 4, coverageDeg: 40 }, { minSpokes: 4, minCoverageDeg: 20 }), 'ok');
});

test('半径非法直接报错（不许静默返回 0 根）', () => {
  assert.throws(() => ringBridges({ cx: 0, cy: 0, radius: 0, isSolid: () => true }), /radius/);
});
