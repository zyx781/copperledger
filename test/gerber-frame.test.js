/**
 * Gerber ↔ IR 的**坐标系与板外铜**口径（F108）。
 *
 * 这一组测试来自一次真实导出（编辑器 → `Gerber_InnerLayer1.G1` / `Gerber_InnerLayer2.G2`，
 * 板子 X86-PC，4 层）。三件事被钉住：
 *
 *   1. 内层命名确实是 `.G<k>`，`.G1 → 15`、`.G2 → 16`（14 + k），**用真实文件名断言**；
 *   2. 编辑器的 Gerber 按导出原点落坐标，IR 用板内坐标：两者常常差一个常数平移，
 *      旧版把这种"同尺寸、平移 N mm"判成 FAIL，等于把"原点不同"说成"缺铜"；
 *   3. IR 里可能含**板外**铜（X86-PC 的 PCIEX1_1 有 38 个焊盘在板框外，F89），
 *      Gerber 不画它们；拿含板外铜的包围盒去比，宽度会多 55 mm。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { bboxCompare, summarizeIr, layerOfFile, reconcile } from '../src/gerber/reconcile.js';

const layers = [{ id: 1, name: 'Top', kind: 'copper' }];
const outline = { kind: 'outline', poly: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] };

/** 最小 IR：板框 0..10，一条对角走线（板内），一个矩形焊盘在板外 40 mm 处 */
function irWithOffBoardPad() {
  return {
    project: 'frame-fixture',
    layers,
    nets: [{ name: 'N' }],
    outline,
    prims: [
      {
        uid: 1, id: 't1', kind: 'track', net: 'N', layerIds: [1], width: 0.2,
        points: [{ x: 1, y: 1 }, { x: 9, y: 9 }],
      },
      {
        uid: 2, id: 'p1', kind: 'pad', net: 'N', layerIds: [1], x: 40, y: 5, rotation: 0,
        shape: ['RECT', 1, 1, 0], shapeMm: ['RECT', 1, 1, 0],
      },
    ],
  };
}

const box = (minX, minY, maxX, maxY) => ({ minX, minY, maxX, maxY });

test('bboxCompare：完全包含 → contained', () => {
  const c = bboxCompare(box(1, 1, 9, 9), box(0, 0, 10, 10), 0.5);
  assert.equal(c.contained, true);
  assert.equal(c.sameExtent, false);
});

test('bboxCompare：同尺寸但整体平移 → contained=false 且 sameExtent=true（原点不同，不是缺铜）', () => {
  const c = bboxCompare(box(5, 5, 15, 15), box(0, 0, 10, 10), 0.5);
  assert.equal(c.contained, false);
  assert.equal(c.sameExtent, true);
  assert.equal(c.dx, 5);
  assert.equal(c.dy, 5);
  assert.equal(c.dw, 0);
});

test('bboxCompare：尺寸不同、位置也不同 → 两个标记都为 false（这才是真差异）', () => {
  const c = bboxCompare(box(5, 5, 30, 15), box(0, 0, 10, 10), 0.5);
  assert.equal(c.contained, false);
  assert.equal(c.sameExtent, false);
});

test('layerOfFile：真实导出文件名（编辑器实测）→ 内层按 14 + k', () => {
  // 这三行是 X86-PC 工程真实导出 zip 里的文件名，不是编的
  assert.equal(layerOfFile('Gerber_TopLayer.GTL'), 1);
  assert.equal(layerOfFile('Gerber_BottomLayer.GBL'), 2);
  assert.equal(layerOfFile('Gerber_InnerLayer1.G1'), 15);
  assert.equal(layerOfFile('Gerber_InnerLayer2.G2'), 16);
  assert.equal(layerOfFile('Gerber_BoardOutlineLayer.GKO'), 'outline');
  assert.equal(layerOfFile('Drill_PTH_Through.DRL'), null);
});

test('summarizeIr：bboxInBoard 只算板内铜，bbox 仍报全部（含板外焊盘）', () => {
  const per = summarizeIr(irWithOffBoardPad(), { outlineBox: box(0, 0, 10, 10) });
  const l1 = per.get(1);
  assert.ok(l1.bboxInBoard, '应当有板内包围盒');
  assert.ok(l1.bboxInBoard.maxX <= 10 + 1e-9, `板内包围盒不该包含板外焊盘：${JSON.stringify(l1.bboxInBoard)}`);
  assert.ok(l1.bbox.maxX > 39, `全部包围盒必须仍包含板外焊盘：${JSON.stringify(l1.bbox)}`);
  assert.equal(l1.pads, 1);
});

test('reconcile：Gerber 与 IR 板内铜同尺寸、只平移 → 「落在范围内」判通过并说明平移量', () => {
  const ir = irWithOffBoardPad();
  // IR 板内铜实测 0.9..9.1（对角走线 8.2 × 8.2，含线宽一半）；Gerber 整体 +5 mm
  const gerber = [{
    name: 'x.GTL',
    summary: {
      bbox: box(5.9, 5.9, 14.1, 14.1),
      flashes: 1,
      areaFlashMm2: 0,
      areaDrawMm2: 0,
      areaRegionMm2: 0,
      regions: 0,
      unsupported: [],
    },
  }];
  const rep = reconcile(ir, gerber, { tolMm: 0.5 });
  const check = rep.checks.find((c) => c.name.includes('Gerber 铜落在 IR 铜范围内'));
  assert.ok(check, '缺这条检查');
  assert.equal(check.ok, true, check.detail);
  assert.match(check.detail, /同尺寸但原点不同|平移/);
  // 报出来的 IR 包围盒必须是"板内"口径（不该被板外焊盘撑到 40 mm）
  assert.doesNotMatch(check.detail, /IR 40\./);
});
