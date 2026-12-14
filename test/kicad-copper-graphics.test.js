/**
 * 板级"铜层图形"计数器（F122）。
 *
 * 为什么专门测它：`kicad-qa-sliver` 板上一个走线/焊盘/覆铜都没有，只有 3 个
 * `(gr_poly (fill solid) (layer "F.Cu"))`——那就是铜。旧实现不数，报告写"解析结果 0 图元"，
 * 读者会以为这块板没有铜，而真相是**我们没读**。这组用例把"什么算铜层图形、什么不算"钉死。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { kicadPcbToIr } from '../src/ir/kicadpcb.js';

const HEAD = `(kicad_pcb (version 20230410) (generator pcbnew)
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (net 0 "")
`;
const TAIL = ')\n';

const board = (body) => `${HEAD}${body}${TAIL}`;

const parse = (body) => kicadPcbToIr(board(body), { project: 'x' });

test('铜层上填充的 gr_poly 要计数，并给出"没读不等于没有"的警告', () => {
  const { ir, stats, warnings } = parse(`
  (gr_poly (pts (xy 1 1) (xy 5 1) (xy 5 5) (xy 1 5))
    (stroke (width 0) (type solid)) (fill solid) (layer "F.Cu") (tstamp a))
`);
  assert.equal(ir.prims.length, 0, '图形铜目前不进 IR');
  assert.equal(stats.copperGraphics.total, 1);
  assert.equal(stats.copperGraphics.filled, 1);
  assert.equal(stats.copperGraphics.byTag.gr_poly, 1);
  assert.equal(stats.copperGraphics.byLayer['F.Cu'], 1);
  assert.ok(warnings.some((w) => /没读不等于没有铜/.test(w)), '必须有这句话，否则就是"没读到写成没有"');
});

test('非铜层上的图形不算铜（Edge.Cuts 的矩形是板框）', () => {
  const { stats } = parse(`
  (gr_rect (start 0 0) (end 10 10) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts") (tstamp b))
`);
  assert.equal(stats.copperGraphics.total, 0);
});

test('空心的闭合图形（fill none 且线宽 0）不算铜', () => {
  const { stats } = parse(`
  (gr_poly (pts (xy 1 1) (xy 5 1) (xy 5 5)) (stroke (width 0) (type solid)) (fill none) (layer "F.Cu") (tstamp c))
`);
  assert.equal(stats.copperGraphics.total, 0);
});

test('有宽度的 gr_line 落在铜层算铜（是描边铜，不是图形）', () => {
  const { stats } = parse(`
  (gr_line (start 0 0) (end 10 0) (stroke (width 0.25) (type default)) (layer "B.Cu") (tstamp d))
`);
  assert.equal(stats.copperGraphics.total, 1);
  assert.equal(stats.copperGraphics.byTag.gr_line, 1);
  assert.equal(stats.copperGraphics.byLayer['B.Cu'], 1);
});

test('gr_bbox / gr_vector 是 KiCad 自己的 proxy，不算铜', () => {
  const { stats } = parse(`
  (gr_bbox (start 0 0) (end 1 1) (stroke (width 0.2) (type default)) (layer "F.Cu") (tstamp e))
  (gr_vector (start 0 0) (end 1 1) (stroke (width 0.2) (type default)) (layer "F.Cu") (tstamp f))
`);
  assert.equal(stats.copperGraphics.total, 0);
});

test('铜层上的位图单独计数（不是矢量铜，但也不许当成"没有"）', () => {
  const { stats, ir } = parse(`
  (image (at 1 1) (layer "F.Cu") (scale 1) (tstamp g))
`);
  assert.equal(ir.prims.length, 0);
  assert.equal(stats.copperGraphics.total, 0);
  assert.equal(stats.copperImages, 1);
});

test('真实板 kicad-qa-sliver 的三个 gr_poly 会被数出来（语料在时）', { skip: process.env.CL_NO_CORPUS === '1' }, async (t) => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const root = resolve(import.meta.dirname, '..');
  const f = join(root, 'datasets/cache/kicad-qa-sliver.kicad_pcb');
  if (!existsSync(f)) { t.skip('语料不在（datasets/cache 已 gitignore）'); return; }
  const { ir, stats } = kicadPcbToIr(readFileSync(f, 'utf8'), { project: 'sliver' });
  assert.equal(ir.prims.length, 0);
  assert.equal(stats.copperGraphics.total, 3, '这块板就是 3 个填充多边形铜');
  assert.equal(stats.copperGraphics.byLayer['F.Cu'], 3);
});
