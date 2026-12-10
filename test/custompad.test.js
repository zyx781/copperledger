import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customPadParts, kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { realizePrim } from '../src/verdict/shapes.js';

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

const padOf = (ir) => ir.prims.find((p) => p.kind === 'pad');
const circles = (parts) => parts.filter((q) => q.type === 'circle');
const polys = (parts) => parts.filter((q) => q.type === 'poly');
/** 按顶点数挑多边形：用来把锚点矩形（4 点）和图元多边形分开 */
const polysN = (parts, n) => polys(parts).filter((q) => q.pts.length === n);
const bboxOf = (pts) => {
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  return { x0, x1, y0, y1 };
};

test('custom 焊盘：锚点是铜，不是被图元取代（F64 —— KiCad pad.cpp 先种锚点再合并图元）', () => {
  const text = boardWithPad('custom (at 0 0) (size 1 0.5) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  assert.equal(stats.pads, 1);
  assert.equal(stats.padsModeled, 1);
  assert.equal(stats.padCoverage, 1);
  assert.equal(stats.customModeled, 1);
  assert.equal(pad.partsAbsMm.length, 2, '锚点矩形 + 图元多边形');
  // 锚点矩形：1×0.5，以锚点为中心
  const anchor = bboxOf(polysN(pad.partsAbsMm, 4).flatMap((q) => q.pts));
  assert.deepEqual([anchor.x0, anchor.x1, anchor.y0, anchor.y1].map((v) => +v.toFixed(9)), [-0.5, 0.5, -0.25, 0.25]);
  // 图元三角形：x∈[0,1]
  const tri = bboxOf(polysN(pad.partsAbsMm, 3).flatMap((q) => q.pts));
  assert.deepEqual([tri.x0, tri.x1, tri.y0, tri.y1], [0, 1, 0, 1]);
  assert.equal(pad.polyAbsoluteMm, null, '两个部件时不能只写多边形');
});

test('custom 焊盘：相对锚点的部件位置要平移正确（锚点 (5,-3)）', () => {
  const text = boardWithPad('custom (at 5 -3) (size 0.01 0.01) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0) (fill yes)))');
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  const xs = polysN(pad.partsAbsMm, 3).flatMap((q) => q.pts).map((p) => p.x).sort((a, b) => a - b);
  assert.deepEqual(xs, [5, 6, 6], '(0,0)(1,0)(1,1) 平移到锚点后 x 应为 5,6,6');
});

test('custom 焊盘：单个 gr_circle 与锚点圆同时进 IR，圆心带偏移', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.4 0.4) (layers "F.Cu") (options (anchor circle)) (primitives (gr_circle (center 1 0) (end 1.5 0) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  const cs = circles(pad.partsAbsMm);
  assert.equal(cs.length, 2, '锚点圆(size/2=0.2) + 图元圆(r=0.5)');
  assert.ok(Math.abs(cs[0].c.x - 0) < 1e-9 && Math.abs(cs[0].r - 0.2) < 1e-9, '锚点圆在原点、半径 size/2');
  assert.ok(Math.abs(cs[1].c.x - 1) < 1e-9 && Math.abs(cs[1].r - 0.5) < 1e-9, '图元圆心平移到 x=1、半径 0.5');
  assert.deepEqual(pad.shapeMm.slice(0, 3), ['CUSTOM', 1.7, 1], 'shapeMm 取并集外接尺寸：x −0.2..1.5、y −0.5..0.5');
  assert.equal(stats.padsModeled, 1);
});

test('custom 焊盘：圆跨出多边形 → 并集建模（旧版直接拒绝），且伸出部分真的在铜里', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1) (xy 0 1)) (width 0) (fill yes)) (gr_circle (center 0 0.5) (end 0.6 0.5) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  assert.equal(stats.padsUnsupported, 0, '不再拒绝');
  assert.equal(stats.customPartial, 0, '所有部件都精确建模');
  assert.equal(stats.customPads, 1);
  assert.equal(stats.customModeled, 1);
  assert.equal(stats.customRejected['circle-crosses-poly-edge'], undefined);
  const cs = circles(pad.partsAbsMm);
  assert.equal(cs.length, 1);
  assert.ok(Math.abs(cs[0].c.x - 0) < 1e-9, '圆心 x=0');
  const left = cs[0].c.x - cs[0].r;
  assert.ok(left < 0, `圆的左缘应伸到多边形外（x=${left}），这正是旧版丢掉的那块铜`);
});

test('custom 焊盘：gr_poly 的 (width w) 是描边，必须建出来（F64 —— 语料最大 0.25318 mm）', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0.2) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  const caps = pad.partsAbsMm.filter((q) => q.type === 'capsule');
  assert.equal(caps.length, 3, '三角形 3 条边各一个半径 w/2 的描边胶囊');
  assert.ok(caps.every((q) => Math.abs(q.r - 0.1) < 1e-12), '半径 = width/2');
  // 描边让铜变大：顶点 (0,0) 处铜伸到 -0.1
  const any = caps.some((q) => Math.abs(Math.min(q.a.x, q.b.x) - 0) < 1e-12 && Math.abs(q.r - 0.1) < 1e-12);
  assert.ok(any);
  assert.equal(stats.customParts, 1 + 1 + 3);
});

test('custom 焊盘：多个 gr_poly → 并集，不猜也不拒绝', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0) (fill yes)) (gr_poly (pts (xy 2 0) (xy 3 0) (xy 3 1)) (width 0) (fill yes)) (gr_poly (pts (xy 4 0) (xy 5 0) (xy 5 1)) (width 0) (fill yes)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  assert.equal(stats.padsUnsupported, 0);
  assert.equal(pad.partsAbsMm.length, 4, '锚点矩形 + 3 个多边形');
  assert.equal(polysN(pad.partsAbsMm, 3).length, 3);
  assert.deepEqual(Object.keys(stats.customRejected), []);
});

test('custom 焊盘：gr_bbox 是 proxy，不出铜（KiCad SetIsProxyItem），但计数', () => {
  const text = boardWithPad('custom (at 0 0) (size 4.8 4.8) (layers "F.Cu") (options (anchor rect)) (primitives (gr_bbox (start 0 0) (end 1 1) (fill no)))');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  assert.equal(stats.customProxies, 1);
  assert.equal(pad.partsAbsMm.length, 1, '只剩锚点矩形');
  const bb = bboxOf(polys(pad.partsAbsMm).flatMap((q) => q.pts));
  assert.ok(Math.abs(bb.x1 - 2.4) < 1e-9 && Math.abs(bb.y0 - -2.4) < 1e-9, '锚点 4.8×4.8 必须以锚点为中心');
});

test('custom 焊盘：读不懂的部件 → 焊盘仍进 IR，但必须记成"部分建模"并出 warning（少一块铜不是没有）', () => {
  const text = boardWithPad('custom (at 0 0) (size 0.01 0.01) (layers "F.Cu") (options (anchor rect)) (primitives (gr_curve (pts (xy 0 0) (xy 1 0) (xy 1 1))) (gr_poly (pts (xy 2 0) (xy 3 0) (xy 3 1)) (width 0) (fill yes)))');
  const { ir, stats, warnings } = kicadPcbToIr(text, { project: 't' });
  assert.equal(stats.padsModeled, 1, '能建的部件要建，不许整块丢掉');
  assert.equal(stats.customPartial, 1);
  assert.equal(stats.customPartRejected.gr_curve, 1);
  assert.equal(stats.padCoverage, 1, '覆盖率口径按"焊盘有没有进 IR"，所以这里仍是 1');
  const w = warnings.find((x) => x.includes('只建了**一部分**几何'));
  assert.ok(w, '必须出 warning');
  assert.ok(w.includes('覆盖率 100% 不等于几何完整'), `要点明覆盖率的局限：${w}`);
  assert.equal(padOf(ir).partsAbsMm.length, 2);
});

test('custom 焊盘：一个部件都建不出来时才丢焊盘，并说清不是"没有焊盘"', () => {
  const text = boardWithPad('custom (at 0 0) (size 0 0) (layers "F.Cu") (options (anchor rect)) (primitives (gr_curve (pts (xy 0 0) (xy 1 0) (xy 1 1))))');
  const { ir, stats, warnings } = kicadPcbToIr(text, { project: 't' });
  assert.equal(ir.prims.filter((p) => p.kind === 'pad').length, 0);
  assert.equal(stats.padsUnsupported, 1);
  assert.equal(stats.padCoverage, 0);
  const w = warnings.find((x) => x.includes('焊盘没有进 IR'));
  assert.ok(w);
  assert.ok(w.includes('gr_curve'), `要说清原因：${w}`);
  assert.ok(w.includes('不是"这些焊盘不存在"'), '必须点明"没读到"≠"没有"');
});

test('customPadParts 是纯函数：同一节点多次调用结果一致；不填不描边的图元不出铜', () => {
  const node = ['pad', '"1"', 'smd', 'custom', ['size', '0.4', '0.4'], ['options', ['anchor', 'circle']],
    ['primitives',
      ['gr_poly', ['pts', ['xy', '0', '0'], ['xy', '1', '0'], ['xy', '1', '1']], ['width', '0'], ['fill', 'yes']],
      ['gr_poly', ['pts', ['xy', '5', '0'], ['xy', '6', '0'], ['xy', '6', '1']]]]];
  const g1 = customPadParts(node);
  const g2 = customPadParts(node);
  assert.deepEqual(g1, g2);
  assert.equal(g1.parts.length, 2, '锚点圆 + 填充的多边形；第二个多边形 fill 缺省=no、width=0 → 没有铜');
  assert.equal(g1.rejected.length, 0);
});

test('非 custom 焊盘尺寸为 0 时仍算未支持（尺寸门槛只对 custom 放开）', () => {
  const text = boardWithPad('rect (at 0 0) (size 0 0) (layers "F.Cu")');
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  assert.equal(stats.pads, 1);
  assert.equal(stats.padsModeled, 0);
  assert.equal(ir.prims.filter((p) => p.kind === 'pad').length, 0);
  assert.equal(stats.padCoverage, 0);
});

test('焊盘旋转：焊盘角 90° 时所有部件（含锚点）一起转，且按 KiCad 约定转（F65）', () => {
  // 焊盘 (at 0 0 90)。KiCad 约定 R(x,y) = (x·cos+y·sin, −x·sin+y·cos)，90° 即 (x,y)→(y,−x)：
  //   多边形 (0,0)(2,0)(2,1)(0,1) → x∈[0,1]、y∈[−2,0]
  //   锚点 1×0.5 的四个角 → x∈[−0.25,0.25]、y∈[−0.5,0.5]
  const text = boardWithPad('custom (at 0 0 90) (size 1 0.5) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 2 0) (xy 2 1) (xy 0 1)) (width 0) (fill yes)))');
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  const all = polys(pad.partsAbsMm).flatMap((q) => q.pts);
  const bb = bboxOf(all);
  assert.ok(Math.abs(bb.x0 - -0.25) < 1e-9, `x 最小应为 −0.25（锚点角），实际 ${bb.x0}`);
  assert.ok(Math.abs(bb.x1 - 1) < 1e-9, `x 最大应为 1，实际 ${bb.x1}`);
  assert.ok(Math.abs(bb.y0 - -2) < 1e-9, `y 最小应为 −2，实际 ${bb.y0}`);
  assert.ok(Math.abs(bb.y1 - 0.5) < 1e-9, `y 最大应为 0.5（锚点角），实际 ${bb.y1}`);
});

test('判定层接口：partsAbsMm 与 realizePrim 的形状一一对应（并集的距离语义靠这个）', () => {
  const text = boardWithPad('custom (at 0 0) (size 1 1) (layers "F.Cu") (options (anchor rect)) (primitives (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (width 0.2) (fill yes)) (gr_circle (center 2 2) (end 2.3 2) (width 0) (fill yes)) (gr_line (start 3 0) (end 4 0) (width 0.3)))');
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const pad = padOf(ir);
  const r = realizePrim(pad, [1, 2]);
  assert.equal(r.unrealized, undefined);
  assert.equal(r.shapes.length, pad.partsAbsMm.length);
  const types = r.shapes.map((s) => s.type).sort();
  // 锚点矩形 poly + 三角形 poly + 三角形 3 条描边胶囊 + 圆 + 直线胶囊
  assert.deepEqual(types, ['capsule', 'capsule', 'capsule', 'capsule', 'circle', 'poly', 'poly'].sort());
});

test('部件坏了 → 整块焊盘报"未实化"，不许悄悄少铜', () => {
  const pad = {
    uid: 1, kind: 'pad', net: 'N', layerIds: [1], x: 0, y: 0, shapeMm: ['CUSTOM', 1, 1, 0],
    partsAbsMm: [{ type: 'poly', pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }, { type: 'circle', c: { x: 0, y: 0 }, r: 0 }],
  };
  const r = realizePrim(pad, [1]);
  assert.equal(r.shapes.length, 0);
  assert.ok(String(r.unrealized).includes('部件未实化'));
});