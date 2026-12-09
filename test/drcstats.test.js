import test from 'node:test';
import assert from 'node:assert/strict';

import { quantifyDrc, MARGIN_BINS, DEFAULT_GRID_MM } from '../src/verdict/drcstats.js';

/**
 * 量化只做聚合：输入是 classifyViolations 的结果（items 已经算好本地实测间距），
 * 所以这里全部用构造的 items 测，不需要几何。
 */

const item = (o = {}) => ({
  cls: 'real-clearance',
  errorType: 'Safe Spacing',
  rule: 'copperThickness1oz',
  positionMm: { x: 0, y: 0 },
  requiredMm: 0.2,
  engineActualMm: null,
  measuredMm: 0.1,
  evidence: '',
  primA: { uid: 1, kind: 'track', net: 'A' },
  primB: { uid: 2, kind: 'track', net: 'B' },
  ...o,
});

const verdictOf = (items, counts = {}) => ({
  project: 'T',
  engine: { total: items.length, violations: items.length, state: 'ok' },
  counts: {
    'real-short': 0, 'real-clearance': 0, 'same-net-contact': 0, 'engine-noise': 0, unexplained: 0,
    connectivity: 0, 'netlist-mismatch': 0,
    ...counts,
  },
  items,
});

const binOf = (stats, id) => stats.margins.bins.find((b) => b.id === id).count;

test('空输入不炸：全 0、余量样本 0、没有热点', () => {
  const s = quantifyDrc(verdictOf([]));
  assert.equal(s.totals.all, 0);
  assert.equal(s.totals.geometric, 0);
  assert.equal(s.margins.samples, 0);
  assert.equal(s.margins.median, null);
  assert.deepEqual(s.spatial.hotspots, []);
  assert.equal(s.spatial.per1000Mm2, null);
});

test('非几何类判词单列，不进余量、不进空间、不进网络统计', () => {
  const s = quantifyDrc(verdictOf([
    item({ cls: 'connectivity', errorType: 'No Connection', measuredMm: null, requiredMm: null }),
    item({ cls: 'netlist-mismatch', errorType: 'Netlist Error', measuredMm: null, requiredMm: null }),
    item({ measuredMm: 0.1 }),
  ]));
  assert.equal(s.totals.all, 3);
  assert.equal(s.totals.geometric, 1);
  assert.equal(s.totals.nonGeometric, 2);
  assert.equal(s.margins.samples, 1);
  assert.equal(s.nets.distinct, 2); // 只有最后一条贡献了 A / B
});

test('余量按 实测÷要求值 分档（不同规则的要求值差一个数量级，必须归一）', () => {
  const s = quantifyDrc(verdictOf([
    item({ measuredMm: -0.01, requiredMm: 0.2 }),  // ≤0 → 已接触
    item({ measuredMm: 0.02, requiredMm: 0.2 }),  // 0.10 → <25%
    item({ measuredMm: 0.07, requiredMm: 0.2 }),  // 0.35 → 25–50%
    item({ measuredMm: 0.13, requiredMm: 0.2 }),  // 0.65 → 50–75%
    item({ measuredMm: 0.17, requiredMm: 0.2 }),  // 0.85 → 75–90%
    item({ measuredMm: 0.19, requiredMm: 0.2 }),  // 0.95 → 90–100%
    item({ measuredMm: 0.25, requiredMm: 0.2 }),  // 1.25 → ≥100%（需复核）
  ]));
  assert.equal(s.margins.samples, 7);
  for (const id of ['contact', 'lt25', '25-50', '50-75', '75-90', '90-100', 'ge100']) {
    assert.equal(binOf(s, id), 1, `分档 ${id} 应恰好 1 条`);
  }
  assert.equal(s.margins.min, -0.05);
  assert.equal(s.margins.median, 0.65);
});

test('没有要求值的判词：计数单列，不塞进直方图（不许当 0）', () => {
  const s = quantifyDrc(verdictOf([
    item({ measuredMm: 0.1, requiredMm: null }),
    item({ measuredMm: 0.1, requiredMm: 0 }),
  ]));
  assert.equal(s.margins.samples, 0);
  assert.equal(s.margins.noRequirement, 2);
});

test('空间：同格聚堆 → 热点排第一，top3Share 按几何类总数算', () => {
  const s = quantifyDrc(verdictOf([
    item({ positionMm: { x: 5, y: 5 } }),
    item({ positionMm: { x: 6, y: 6 } }),
    item({ positionMm: { x: 7, y: 7 } }),
    item({ positionMm: { x: 105, y: 5 } }),
  ]), { gridMm: 10 });
  assert.equal(s.spatial.hotspots[0].count, 3);
  assert.deepEqual({ x: s.spatial.hotspots[0].x0Mm, y: s.spatial.hotspots[0].y0Mm }, { x: 0, y: 0 });
  assert.equal(s.spatial.occupiedCells, 2);
  assert.equal(s.spatial.top3Share, 1); // 3/4 占两格，前 3 格 = 全部 4 条
  assert.equal(s.spatial.gridMm, DEFAULT_GRID_MM);
});

test('单网络 Top：一条判词记到它涉及的两个网络；最差余量取 min', () => {
  const s = quantifyDrc(verdictOf([
    item({ primA: { uid: 1, kind: 'track', net: 'GND' }, primB: { uid: 2, kind: 'track', net: 'VCC' }, measuredMm: 0.15, requiredMm: 0.2 }),
    item({ primA: { uid: 3, kind: 'track', net: 'GND' }, primB: { uid: 4, kind: 'track', net: 'SIG' }, measuredMm: 0.05, requiredMm: 0.2 }),
  ]));
  assert.equal(s.nets.distinct, 3);
  const gnd = s.nets.top.find((x) => x.net === 'GND');
  assert.equal(gnd.count, 2);
  assert.equal(gnd.worstSlackMm, -0.15); // 0.05 − 0.2
});

test('最危险：按 实测−要求 升序；同网判词排到后面（同网接触是工艺允许，不是间距风险）', () => {
  const s = quantifyDrc(verdictOf([
    item({ primA: { uid: 1, kind: 'track', net: 'S' }, primB: { uid: 2, kind: 'track', net: 'S' }, measuredMm: -0.5, requiredMm: 0.2 }),
    item({ primA: { uid: 3, kind: 'track', net: 'A' }, primB: { uid: 4, kind: 'track', net: 'B' }, measuredMm: 0.1, requiredMm: 0.2 }),
  ]));
  assert.equal(s.worst[0].netA, 'A');
  assert.equal(s.worst[0].slackMm, -0.1);
  assert.equal(s.worst[1].sameNet, true);
});

test('密度：IR 给了板框就按鞋带公式算面积；没有就 null（不许拿 0 当"没面积"）', () => {
  const square = { outline: { poly: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] } };
  const s1 = quantifyDrc(verdictOf([item(), item()]), { ir: square });
  assert.equal(s1.spatial.areaMm2, 100);
  assert.equal(s1.spatial.per1000Mm2, 20);

  const s2 = quantifyDrc(verdictOf([item()]), { ir: { prims: [] } });
  assert.equal(s2.spatial.areaMm2, null);
  assert.equal(s2.spatial.per1000Mm2, null);
});

test('几何复核态度：支持/否定/未裁定直接来自分类计数', () => {
  const s = quantifyDrc(verdictOf([item()], {
    'real-short': 2, 'real-clearance': 3, 'engine-noise': 4, 'same-net-contact': 1, unexplained: 5,
  }));
  assert.deepEqual(
    { s: s.crossCheck.supported, c: s.crossCheck.contradicted, u: s.crossCheck.unresolved },
    { s: 5, c: 5, u: 5 },
  );
});

test('MARGIN_BINS 覆盖整个数轴（每条判词都必须落进某一档）', () => {
  for (const r of [-5, -0.0001, 0, 0.0001, 0.5, 0.999, 1, 7]) {
    assert.equal(MARGIN_BINS.filter((b) => b.test(r)).length, 1, `ratio=${r} 应恰好命中一档`);
  }
});

// ── 端到端：真实案例（case3-seeded 有 6 条几何类判词 + 440 条非几何）──────────

test('端到端（case3-seeded）：整条链 classify → quantify 的数字与文档一致', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { classifyViolations } = await import('../src/verdict/classify.js');

  const ir = JSON.parse(readFileSync(resolve('cases/case3-seeded/ir.json'), 'utf8'));
  const drc = JSON.parse(readFileSync(resolve('cases/case3-seeded/drc.json'), 'utf8'));
  const stats = quantifyDrc(classifyViolations(ir, drc), { ir });

  assert.equal(stats.totals.all, 446);
  assert.equal(stats.totals.geometric, 6);
  assert.equal(stats.totals.nonGeometric, 440);
  // 4 条真实违规被几何确认，2 条仍无法唯一对应 → unresolved（这批来自真实 DRC 报告）
  assert.equal(stats.crossCheck.supported, 4);
  assert.equal(stats.crossCheck.unresolved, 2);
  // 板框面积来自 outline 多边形（鞋带公式），密度才有分母
  assert.ok(stats.spatial.areaMm2 > 5000 && stats.spatial.areaMm2 < 7000);
  assert.equal(stats.spatial.occupiedCells, 3);
  assert.equal(stats.margins.samples, 6);
  // 最危险的那条：L_A × VM 实测 −0.001 mm，要求 0.152 mm
  assert.equal(stats.worst[0].netA, 'L_A');
  assert.equal(stats.worst[0].netB, 'VM');
});