import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customPadGeometry, kicadPcbToIr } from '../src/ir/kicadpcb.js';

/** 造一个只含一个器件/一个焊盘的最小 kicad_pcb 文本 */
function boardWithPad(padText, fpAt = '(at 0 0)') {
  return `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fp" (layer "F.Cu") ${fpAt}
    (pad "1" smd ${padText} (net 1 "N1"))
  )
)`;
}

test('custom 焊盘：单个 gr_poly → 多边形（精确），覆盖率 100%', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1) (xy 0 1)) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = ir.prims.find((p) => p.kind === 'pad');
  assert.ok(pad, '焊盘必须进 IR');
  assert.equal(stats.pads, 1);
  assert.equal(stats.padsModeled, 1);
  assert.equal(stats.padCoverage, 1);
  assert.equal(pad.polyAbsoluteMm.length, 4);
  const xs = pad.polyAbsoluteMm.map((p) => p.x).sort((a, b) => a - b);
  assert.deepEqual(xs, [0, 0, 1, 1]);
});

test('custom 焊盘：相对锚点的多边形位置要平移正确（锚点 (5,-3)）', () => {
  const text = boardWithPad('custom (at 5 -3) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0) (fill yes)))');
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const pad = ir.prims.find((p) => p.kind === 'pad');
  const xs = pad.polyAbsoluteMm.map((p) => p.x).sort((a, b) => a - b);
  assert.deepEqual(xs, [5, 6, 6], '(0,0)(1,0)(1,1) 平移到锚点后 x 应为 5,6,6');
});

test('custom 焊盘：单个 gr_circle → 圆，半径取 |end − center|，锚点带偏移', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_circle (center 1 0) (end 1.5 0) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = ir.prims.find((p) => p.kind === 'pad');
  assert.deepEqual(pad.shapeMm.slice(0, 3), ['ELLIPSE', 1, 1]);
  assert.equal(pad.polyAbsoluteMm, null);
  assert.ok(Math.abs(pad.x - 1) < 1e-9, `圆心应平移到 x=1，实际 ${pad.x}`);
  assert.equal(stats.padsModeled, 1);
});

test('custom 焊盘：gr_circle 完全落在 gr_poly 内 → 多边形（圆的贡献是空的）', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 4 0) (xy 4 4) (xy 0 4)) (width 0) (fill yes)) (gr_circle (center 2 2) (end 2.2 2) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = ir.prims.find((p) => p.kind === 'pad');
  assert.equal(pad.polyAbsoluteMm.length, 4);
  assert.equal(stats.customRejected['circle-crosses-poly-edge'], undefined);
  assert.equal(stats.padsModeled, 1);
});

test('custom 焊盘：圆跨出多边形 → 拒绝并给出原因，覆盖率下降且有 warning（F63）', () => {
  const text = boardWithPad('custom (at 0 0) (size 1 1) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1) (xy 0 1)) (width 0) (fill yes)) (gr_circle (center 0 0.5) (end 0.6 0.5) (width 0) (fill yes)))');
  const { ir, stats, warnings } = kicadPcbToIr(text, { project: 't' });
  assert.equal(ir.prims.filter((p) => p.kind === 'pad').length, 0, '拒绝的焊盘不许进 IR');
  assert.equal(stats.padsUnsupported, 1);
  assert.equal(stats.padCoverage, 0);
  const w = warnings.find((x) => x.includes('焊盘没有进 IR'));
  assert.ok(w, '必须有 warning');
  assert.ok(w.includes('circle-crosses-poly-edge'), `要说出原因：${w}`);
  assert.ok(w.includes('不是"这些焊盘不存在"'), '必须点明"没读到"≠"没有"');
});

test('custom 焊盘：多图元拼合（3 个 gr_poly）→ 拒绝，不猜并集', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0) (fill yes)) (gr_poly (pts (xy 2 0) (xy 3 0) (xy 3 1)) (width 0) (fill yes)) (gr_poly (pts (xy 4 0) (xy 5 0) (xy 5 1)) (width 0) (fill yes)))');
  const { stats } = kicadPcbToIr(text, { project: 't' });
  assert.equal(stats.padsUnsupported, 1);
  assert.deepEqual(Object.keys(stats.customRejected), ['multi:3poly+0circle']);
});

test('customPadGeometry 是纯函数：同一节点多次调用结果一致', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0) (fill yes)))');
  const { ir } = kicadPcbToIr(text, { project: 't' });
  void ir;
  // 直接从文本里拿出 pad 节点再调一次
  const g1 = customPadGeometry(['pad', '"1"', 'smd', 'custom', ['primitives', ['gr_poly', ['pts', ['xy', '0', '0'], ['xy', '1', '0'], ['xy', '1', '1']]]]]);
  const g2 = customPadGeometry(['pad', '"1"', 'smd', 'custom', ['primitives', ['gr_poly', ['pts', ['xy', '0', '0'], ['xy', '1', '0'], ['xy', '1', '1']]]]]);
  assert.deepEqual(g1, g2);
  assert.equal(g1.kind, 'poly');
});

test('非 custom 焊盘尺寸为 0 时仍算未支持（尺寸门槛只对 custom 放开）', () => {
  const text = boardWithPad('rect (at 0 0) (size 0 0) (layers "F.Cu")');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  assert.equal(stats.pads, 1);
  assert.equal(stats.padsModeled, 0);
  assert.equal(ir.prims.filter((p) => p.kind === 'pad').length, 0);
  assert.equal(stats.padCoverage, 0);
});

test('焊盘旋转：焊盘角 90° 时多边形跟着转（画布朝向上不许漏乘）', () => {
  // 焊盘 (at 0 0 90)，多边形是 (0,0)-(2,0)-(2,1)：转 90° 后 x 范围应变成 -1..0、y 范围 0..2
  const text = boardWithPad('custom (at 0 0 90) (size 0.01 0.01) (layers "F.Cu") (primitives (gr_poly (pts (xy 0 0) (xy 2 0) (xy 2 1) (xy 0 1)) (width 0) (fill yes)))');
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const pad = ir.prims.find((p) => p.kind === 'pad');
  const xs = pad.polyAbsoluteMm.map((p) => p.x);
  const ys = pad.polyAbsoluteMm.map((p) => p.y);
  assert.ok(Math.abs(Math.min(...xs) - -1) < 1e-9, `x 最小应为 -1，实际 ${Math.min(...xs)}`);
  assert.ok(Math.abs(Math.max(...xs) - 0) < 1e-9, `x 最大应为 0，实际 ${Math.max(...xs)}`);
  assert.ok(Math.abs(Math.max(...ys) - 2) < 1e-9, `y 最大应为 2，实际 ${Math.max(...ys)}`);
});