/**
 * 对象级连通签名（G4）的测试。
 *
 * 这一组要证明的是一件很具体的事：**计数相同 ≠ 连接关系相同**。
 * 审查 Q1 的反例（走线整体平移、原违规消失、一端脱焊盘、而"未连接网络数"没变）
 * 必须在测试里被抓住。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { connectionSignature, diffSignature } from '../src/verdict/connsig.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];

let uid = 0;
const pad = (net, x, y, w = 0.8, h = 0.8) => ({
  uid: ++uid, id: 'p' + uid, kind: 'pad', net, layerIds: [1], locked: false,
  x, y, rotation: 0, padNumber: '', shape: ['RECT', w, h, 0], shapeMm: ['RECT', w, h, 0],
  polyAbsoluteMm: null,
});
const track = (net, x0, y0, x1, y1, w = 0.2) => ({
  uid: ++uid, id: 't' + uid, kind: 'track', net, layerIds: [1], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});
const irOf = (prims) => ({ project: 'connsig', layers: LAYERS, nets: [], prims, rules: [] });
const movePrim = (ir, targetUid, dx, dy) => ({
  ...ir,
  prims: ir.prims.map((p) => (p.uid === targetUid
    ? { ...p, points: p.points.map((q) => ({ x: q.x + dx, y: q.y + dy })) }
    : p)),
});

test('连接没变 → unchanged', () => {
  const p1 = pad('N', 0, 0);
  const p2 = pad('N', 2, 0);
  const t = track('N', 0, 0, 2, 0);
  const ir = irOf([p1, p2, t]);
  const d = diffSignature(connectionSignature(ir), connectionSignature(ir));
  assert.equal(d.unchanged, true);
  assert.equal(d.lostConnections.length, 0);
  assert.equal(d.crossNetMerges.length, 0);
});

test('走线整体平移导致焊盘脱离 → 必须报出新断连（审查 Q1 的反例）', () => {
  const p1 = pad('N', 0, 0);
  const p2 = pad('N', 2, 0);
  const t = track('N', 0, 0, 2, 0);
  const before = connectionSignature(irOf([p1, p2, t]));
  const after = connectionSignature(movePrim(irOf([p1, p2, t]), t.uid, 0, 3));
  const d = diffSignature(before, after);
  assert.equal(d.unchanged, false);
  assert.ok(d.lostConnections.length >= 1, '两个端子被拆开，必须报 lost connection');
  const hit = d.lostConnections.find((x) => x.net === 'N');
  assert.ok(hit, '断连必须落在 N 网上');
  assert.deepEqual(hit.terminals.slice().sort(), [String(p1.uid), String(p2.uid)].sort());
});

test('连通体个数完全不变，但断开的对象换了 → 仍然必须报出来', () => {
  // 修复前：N 网 = {P1,P2 相连} + {P3 孤立} → 2 个连通体
  const p1 = pad('N', 0, 0);
  const p2 = pad('N', 2, 0);
  const p3 = pad('N', 5, 0);
  const t = track('N', 0, 0, 2, 0);
  const beforeIr = irOf([p1, p2, p3, t]);
  // 修复后：把走线挪到 P2–P3 之间 → 仍然 2 个连通体（P1 孤立 + {P2,P3} 相连）
  const afterIr = movePrim(beforeIr, t.uid, 2.5, 0);
  const sb = connectionSignature(beforeIr);
  const sa = connectionSignature(afterIr);
  assert.equal(sb.openNets, sa.openNets, '前提：连通体计数必须完全相同，否则这个测试就没意义');
  assert.equal(sb.components, sa.components, '前提：分量总数也必须相同');
  const d = diffSignature(sb, sa);
  assert.equal(d.unchanged, false, '计数相同但连接关系变了，必须能识别');
  const lost = d.lostConnections.find((x) => x.terminals.includes(String(p1.uid)) && x.terminals.includes(String(p2.uid)));
  assert.ok(lost, 'P1–P2 这条原本存在的连接被切断，必须报出来');
});

test('走线压到异网焊盘 → 报跨网合并（新短路）', () => {
  const gnd = pad('GND', 0, 0);
  const vcc = pad('VCC', 2, 0);
  const t = track('GND', 0, 0, 1, 0);
  const before = connectionSignature(irOf([gnd, vcc, t]));
  const after = connectionSignature(movePrim(irOf([gnd, vcc, t]), t.uid, 0.5, 0));
  // 让走线真正压到 VCC 焊盘上
  const after2 = connectionSignature(movePrim(irOf([gnd, vcc, t]), t.uid, 1.0, 0));
  const d = diffSignature(before, after2);
  assert.ok(d.crossNetMerges.length >= 1, 'GND 与 VCC 落到同一连通体必须报出来');
  assert.ok(d.crossNetMerges[0].nets.includes('GND'));
  assert.ok(d.crossNetMerges[0].nets.includes('VCC'));
  void after;
});

test('签名只统计端子（pad / via），走线与覆铜不作为端点', () => {
  const p1 = pad('N', 0, 0);
  const t1 = track('N', 0, 0, 3, 0);
  const t2 = track('N', 3, 0, 6, 0);
  const sig = connectionSignature(irOf([p1, t1, t2]));
  assert.deepEqual(sig.netIds.get('N'), [String(p1.uid)]);
  assert.equal(sig.terminals, 1);
});