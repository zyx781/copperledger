import { test } from 'node:test';
import assert from 'node:assert/strict';

import { splitRecords } from '../src/verdict/splits.js';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { buildConnectivity } from '../src/verdict/connect.js';

/**
 * 两块焊盘 + 一条只接到左边焊盘的走线 → 网被拆开。
 * `dangling` 为 true 时再加一段谁也不挨着的同网走线（焊盘仍全在一个连通体里）。
 */
function board({ dangling = false } = {}) {
  return `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fp" (layer "F.Cu") (at 0 0)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "N1")))
  (footprint "fp" (layer "F.Cu") (at 4 0)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "N1")))
  (segment (start 0.5 0) (end 1.5 0) (width 0.2) (layer "F.Cu") (net 1))
  ${dangling ? '(segment (start 6 6) (end 7 6) (width 0.2) (layer "F.Cu") (net 1))' : ''}
)`;
}

const analyze = (text) => {
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const conn = buildConnectivity(ir, { full: true, topN: 1e9 });
  return splitRecords(ir, conn);
};

test('网络拆分：焊盘被拆到两个连通体 → 进 splits（一致率口径）', () => {
  const r = analyze(board());
  assert.equal(r.splits.length, 1);
  assert.equal(r.splits[0].net, 'N1');
  assert.equal(r.splits[0].padsSplit, true);
  assert.equal(r.splits[0].padGroups, 2);
  assert.equal(r.splits[0].pads, 2);
  assert.equal(r.pourFreeNets, 1);
  // 三个连通体（两块焊盘各自成体 + 中间那段走线？不——走线接在左焊盘上）
  assert.ok(r.splits[0].primGroups >= 2);
  assert.equal(r.primsOnlySplits.length, 0);
});

test('网络拆分：焊盘都连着、只有悬空铜 → 不进 splits，单独记 primsOnlySplits', () => {
  const r = analyze(board({ dangling: true }));
  // 加了悬空走线之后，两个焊盘仍然被同一条走线分开吗？不：左边焊盘+走线 + 右边焊盘仍不连
  // → 这条网络依旧是"焊盘被拆开"，所以 splits 里还是有它
  assert.equal(r.splits.length, 1, '焊盘级拆分不因悬空铜而改变');
  assert.equal(r.splits[0].padGroups, 2);
  assert.ok(r.splits[0].primGroups >= 3, '悬空那段铜是第三个连通体');

  // 只把两块焊盘连起来、再留一段悬空铜 → 焊盘级不再拆开，只剩 primsOnlySplits
  const text = board({ dangling: true }).replace('(start 0.5 0) (end 1.5 0)', '(start 0.5 0) (end 4 0)');
  const r2 = analyze(text);
  assert.equal(r2.splits.length, 0, '焊盘都在同一个连通体里，不算一致率分歧');
  assert.equal(r2.primsOnlySplits.length, 1);
  assert.equal(r2.primsOnlySplits[0].padsSplit, false);
  assert.equal(r2.primsOnlySplits[0].net, 'N1');
});

test('网络拆分：设计者自己标的 unconnected-* 不参与（口径与一致率一致）', () => {
  const text = board().replace(/"N1"/g, '"unconnected-N1"');
  const r = analyze(text);
  assert.equal(r.splits.length, 0);
  assert.equal(r.pourFreeNets, 0);
});

test('网络拆分：覆铜依赖的网络单独计，不进一致率分母', () => {
  const zone = (filled) => `(zone (net 1) (layer "F.Cu") (polygon (pts (xy 0 0) (xy 10 0) (xy 10 10) (xy 0 10)))`
    + (filled ? ' (filled_polygon (layer "F.Cu") (pts (xy 0 0) (xy 10 0) (xy 10 10) (xy 0 10))))' : ')');
  const mk = (filled) => board().replace(
    '(segment (start 0.5 0) (end 1.5 0) (width 0.2) (layer "F.Cu") (net 1))', zone(filled));

  // 原 10 mm 填充的底边穿过两块焊盘，第二块焊盘没有顶点落在填充的角上，
  // 仍有严格边交叉（F152）。依赖覆铜且已连通，不应出现在任何拆分表中。
  const connected = analyze(mk(true));
  assert.equal(connected.pourDependentNets, 1);
  assert.equal(connected.pourFreeNets, 0);
  assert.equal(connected.splits.length, 0);
  assert.equal(connected.splitsPourDependent.length, 0);

  // 收窄至 2 mm，保留左侧接触并与中心在 x=4 的右焊盘分离，独立验证拆分。
  const r = analyze(mk(true).replaceAll('(xy 10 ', '(xy 2 '));
  assert.equal(r.splits.length, 0, '靠覆铜的网络不参与一致率');
  assert.equal(r.pourDependentNets, 1);
  assert.equal(r.pourFreeNets, 0);
  assert.equal(r.pourDependentSet.has('N1'), true);
  assert.equal(r.splitsPourDependent.length, 1, '但仍要单独报出来：它确实靠覆铜');

  // 没有填充：解析器只记"这块覆铜没填充"（zonesWithoutFill），不会造出假的覆铜图元，
  // 于是这条网仍是纯走线网络 → 两条焊盘之间的断口照旧算进一致率（F25：没读到不是没有）
  const r2 = analyze(mk(false));
  assert.equal(r2.pourDependentNets, 0);
  assert.equal(r2.splits.length, 1);
});
