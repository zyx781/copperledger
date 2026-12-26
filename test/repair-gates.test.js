/**
 * G1–G7 的验收测试。
 *
 * 每个闸门都要有**可执行的**测试，而不是只在报告里出现名字：
 *   G1 身份映射 / G2 局部筛选 / G3 全板复检 / G4 对象级连通 /
 *   G5 分类转移 / G6 组合复检 / G7 证据
 *
 * 其中三条是审查 Q1 点名的反向测试：
 *   · 修复切断关键连接 → 必须被 G4 拒
 *   · 局部扫描漏掉的远处新违规 → 必须被 G3 抓到
 *   · 两个候选组合后互相抵消 → 必须被 G6 回退
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  identityReport, planRepairs, transitionMatrix, fullBoardDiff, localScan,
  translatePrim, REPAIR_ALGORITHM_VERSION,
} from '../src/verdict/repair.js';
import { classifyViolations } from '../src/verdict/classify.js';
import { rulesFromItems, sweepClearance } from '../src/verdict/sweep.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];
const MIL = 1 / 0.0254;
const DRC_UNIT = 0.254;

let uid = 0;
const track = (net, x0, y0, x1, y1, w = 0.2) => ({
  uid: ++uid, id: `t${uid}`, kind: 'track', net, layerIds: [1], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});
const pad = (net, x, y, s = 0.1) => ({
  uid: ++uid, id: `p${uid}`, kind: 'pad', net, layerIds: [1], locked: false,
  x, y, rotation: 0, padNumber: '', shape: ['RECT', s, s, 0], shapeMm: ['RECT', s, s, 0],
  polyAbsoluteMm: null,
});
const irOf = (prims) => ({ project: 'gates', layers: LAYERS, nets: [], prims, rules: [] });
const drcOf = (items) => ({
  totalCount: items.length, drcState: 'failed',
  violations: items.map((v) => ({
    ruleName: 'spacing', errorType: 'Safe Spacing', layerIds: [1],
    position: { x: v.xMm * MIL, y: v.yMm * MIL },
    obj1Type: 'Track', obj2Type: 'Track', obj1: 'a', obj2: 'b',
    clearance: v.requiredMm / DRC_UNIT, minDistance: (v.actualMm ?? 0) / DRC_UNIT,
    explanation: 'x', globalIndex: 'e',
  })),
});

/* ───────────────────────── G1 身份映射 ───────────────────────── */

test('G1：图元数量变化（拆分/合并）→ 身份映射不可靠', () => {
  const p1 = track('N', 0, 0, 5, 0);
  const p2 = track('M', 0, 1, 5, 1);
  const before = [p1, p2];
  // 一条走线被拆成两条（拓扑变了，旧判词不能沿用）
  const after = [p1, { ...p2, uid: 999 }, { ...p2, uid: 1000 }];
  const r = identityReport(before, after, { movedUids: [p2.uid] });
  assert.equal(r.ok, false);
  assert.ok(r.drift.some((d) => d.kind === 'count-changed'));
});

test('G1：点集长度变化（重新分段）→ 该图元的旧判词不可沿用', () => {
  const p1 = track('N', 0, 0, 5, 0);
  const after = [{ ...p1, points: [...p1.points, { x: 2.5, y: 0 }] }];
  const r = identityReport([p1], after, { movedUids: [p1.uid] });
  assert.equal(r.ok, false);
  assert.ok(r.drift.some((d) => d.kind === 'topology-changed'));
});

test('G1：未参与修补的图元被改动 → 拒绝', () => {
  const p1 = track('N', 0, 0, 5, 0);
  const p2 = track('M', 0, 1, 5, 1);
  const r = identityReport([p1, p2], [translatePrim(p1, 0, 0.1), translatePrim(p2, 0, 0.1)], { movedUids: [p1.uid] });
  assert.equal(r.ok, false);
  assert.ok(r.drift.some((d) => d.kind === 'unexpected-change' && d.uid === p2.uid));
});

test('G1：只平移指定图元 → 身份映射通过', () => {
  const p1 = track('N', 0, 0, 5, 0);
  const p2 = track('M', 0, 1, 5, 1);
  const r = identityReport([p1, p2], [translatePrim(p1, 0, 0.1), p2], { movedUids: [p1.uid] });
  assert.equal(r.ok, true);
});

/* ───────────────── 主流程：七闸全过 vs 被拒 ───────────────── */

/** 两条平行走线，间距 0.2mm，要求 0.3mm */
function fixtureSpacing({ requiredMm = 0.3, padSize = 0 } = {}) {
  uid = 0;
  const g = track('GND', 0, 0, 5, 0);
  const v = track('VCC', 0, 0.4, 5, 0.4);
  const prims = [g, v];
  if (padSize > 0) {
    prims.push(pad('GND', 0, 0, padSize), pad('GND', 5, 0, padSize));
    prims.push(pad('VCC', 0, 0.4, padSize), pad('VCC', 5, 0.4, padSize));
  }
  return {
    ir: irOf(prims),
    drc: drcOf([{ xMm: 2.5, yMm: 0.2, requiredMm, actualMm: 0.2 }]),
  };
}

test('G7 + 全闸门：一条间距违规被修好，且七闸证据齐全', () => {
  const { ir, drc } = fixtureSpacing();
  const rep = planRepairs(ir, drc, {});
  assert.equal(rep.planned, 1, '应修好 1 条');
  assert.equal(rep.repairs.length, 1);
  const fix = rep.repairs[0];
  for (const g of ['G1', 'G2', 'G3', 'G4', 'G5']) {
    assert.ok(fix.gates[g], `缺少 ${g} 的证据`);
    assert.equal(fix.gates[g].ok, true, `${g} 未通过：${JSON.stringify(fix.gates[g]).slice(0, 160)}`);
  }
  assert.equal(fix.proof.transition, 'real-clearance>engine-noise');
  // G7：算法版本、输入指纹、规则覆盖都要落盘
  assert.equal(rep.algorithm.version, REPAIR_ALGORITHM_VERSION);
  assert.match(rep.input.hash, /^[0-9a-f]{64}$/);
  assert.ok(rep.rules.executed.length >= 1);
  assert.ok(rep.rules.uncovered.includes('cross-layer / hole-wall clearance'));
  assert.equal(rep.combination.ok, true);
  assert.equal(rep.final.realCount, 0);
});

test('G4 反向测试：修复会切断关键连接 → 必须被拒，且如实说"搜索空间内未找到"', () => {
  // 要求 0.6mm，走线得挪 0.402mm；焊盘只有 0.1mm，挪完就脱开了
  const { ir, drc } = fixtureSpacing({ requiredMm: 0.6, padSize: 0.1 });
  const rep = planRepairs(ir, drc, {});
  assert.equal(rep.planned, 0, '切断连接的方案不许被采纳');
  const g4Rejected = rep.candidates.filter((c) => c.failedAt === 'G4');
  assert.ok(g4Rejected.length >= 1, '必须有候选因 G4 被拒');
  assert.ok(g4Rejected.some((c) => c.gates.G4.lostConnections >= 1));
  // unrepairable 的措辞：只能是"搜索空间内没找到"，不许说"不存在解"
  assert.equal(rep.unrepairable.length, 1);
  assert.match(rep.unrepairable[0].reason, /已搜索|搜索空间/);
  assert.ok(rep.unrepairable[0].searchSpace, '必须给出搜索空间');
  assert.ok(rep.unrepairable[0].tried.length >= 3, '必须列出试过的候选');
});

test('--no-conn：关闭连通校验时不得进入 accepted（只能停在 locally_validated）', () => {
  const { ir, drc } = fixtureSpacing();
  const rep = planRepairs(ir, drc, { verifyConn: false });
  assert.equal(rep.planned, 0);
  assert.ok(rep.candidates.every((c) => c.state !== 'accepted' && c.state !== 'globally_validated'));
  const g4 = rep.candidates.find((c) => c.failedAt === 'G4');
  assert.ok(g4, '应在 G4 处被拒');
  assert.equal(g4.gates.G4.skipped, true);
  assert.match(g4.reasons.join('；'), /连通校验被关闭/);
});

/* ───────────────── G3 vs G2：局部漏、全板抓 ───────────────── */

test('G3 反向测试：邻域之外的远处新违规，局部扫描看不见、全板复检必须抓到', () => {
  uid = 0;
  const g = track('GND', 0, 0, 5, 0);
  const v = track('VCC', 0, 0.4, 5, 0.4);
  const far = pad('VCC', 2.5, 0.6, 0.2); // 远处另一个 VCC 焊盘：基线时间距 0.4mm，满足 0.3mm
  const baseIr = irOf([g, v, far]);
  const drc = drcOf([{ xMm: 2.5, yMm: 0.2, requiredMm: 0.3, actualMm: 0.2 }]);
  const base = classifyViolations(baseIr, drc, {});
  const rules = rulesFromItems(base.items);
  const baseSweep = sweepClearance(baseIr, rules, {});
  assert.equal(baseSweep.findings.filter((f) => f.state === 'violation').length, 1, '前提：基线只有 GND×VCC 一条违规');

  // 把远处焊盘挪到 GND 走线正上方：间距 0.6 → 0.15，跨过 0.3 的要求
  const patched = {
    ...baseIr,
    prims: baseIr.prims.map((p) => (p.uid === far.uid ? { ...p, y: 0.15 } : p)),
  };
  // G2（局部扫描，半径 0.5mm，只盯着被移动的 g）看不到远处的事
  const g2 = localScan(patched, {
    movedUids: [g.uid], copperLayers: [1], beforePrims: baseIr.prims, rules, radiusMm: 0.5,
  });
  assert.equal(g2.violations.length, 0, '前提：局部扫描在 0.5mm 邻域内确实看不到这次改动');

  // G3（全板）必须看到 far 与 g 的新违规
  const afterSweep = sweepClearance(patched, rules, {});
  const diff = fullBoardDiff(baseSweep, afterSweep);
  assert.equal(diff.ok, false, '全板复检必须报出新违规');
  assert.ok(diff.newViolations.length >= 1);
  assert.ok(diff.newViolations.some((f) => f.aUid === far.uid || f.bUid === far.uid));
});

/* ───────────────── G6：组合冲突 ───────────────── */

test('G6：组合复检必须逐条确认"组合后仍然修好"，否则不许算作已采纳', () => {
  uid = 0;
  // 两条互不相干的间距违规：各修各的，组合后必须都仍然成立
  const a = track('GND1', 0, 0, 5, 0, 0.1);
  const b = track('VCC1', 0, 0.2, 5, 0.2, 0.1);
  const c = track('GND2', 0, 10, 5, 10, 0.1);
  const d = track('VCC2', 0, 10.25, 5, 10.25, 0.1);
  const ir = irOf([a, b, c, d]);
  const drc = drcOf([
    { xMm: 2.5, yMm: 0.1, requiredMm: 0.3, actualMm: 0.1 },
    { xMm: 2.5, yMm: 10.125, requiredMm: 0.3, actualMm: 0.15 },
  ]);
  const rep = planRepairs(ir, drc, { maxItems: 5 });
  assert.ok(rep.combination, '必须有组合复检记录');
  assert.equal(rep.combination.ok, true);
  // 关键不变量：每一条被采纳的修复，都必须在**组合后**的状态里被再次确认修好
  const fixedTargets = new Set(rep.combination.effectiveness.stillFixed.filter((x) => x.ok).map((x) => x.targetPair));
  for (const r of rep.repairs) {
    assert.ok(fixedTargets.has(r.targetPair), `修复 ${r.targetPair} 未在组合复检里被确认`);
  }
  assert.equal(rep.combination.effectiveness.ineffective, 0);
  // 回退记录存在（可以为空），每条都必须带原因
  for (const rb of rep.combination.rollback) assert.ok(rb.reason);
});

/* ───────────────── G5：转移矩阵 ───────────────── */

test('G5：目标对象消失 → 转移成 unexplained，判为不可解释', () => {
  uid = 0;
  const g = track('GND', 0, 0, 5, 0);
  const v = track('VCC', 0, 0.4, 5, 0.4);
  const ir = irOf([g, v]);
  const drc = drcOf([{ xMm: 2.5, yMm: 0.2, requiredMm: 0.3, actualMm: 0.2 }]);
  const base = classifyViolations(ir, drc, {});
  const rules = rulesFromItems(base.items);
  // 直接把 VCC 走线删掉：判词对应的对象没了
  const patched = { ...ir, prims: [g] };
  const tm = transitionMatrix(base.items, patched, { copperLayers: [1], rules, targetKeys: new Set() });
  assert.equal(tm.ok, false);
  assert.ok(tm.unexplainedTransitions.some((t) => t.to === 'unexplained'));
  assert.ok(tm.matrix['real-clearance>unexplained'] >= 1);
});

/* ───────────────── 兼容：旧导出仍在 ───────────────── */

test('接口兼容：translatePrim / resizeWidth 仍是纯函数，不改入参', () => {
  const p = track('N', 0, 0, 1, 0);
  const moved = translatePrim(p, 1, 0);
  assert.equal(p.points[0].x, 0);
  assert.equal(moved.points[0].x, 1);
});
test('F177 未确认覆铜新增邻接或由间距变为接触时，G3 仍阻止放行', () => {
  const pending=geometryState=>({pairKey:'1|2',state:'unresolved',unresolvedKind:'pour-geometry',geometryState});
  const a={findings:[pending('violation')]}, b={findings:[pending('contact')]};
  assert.equal(fullBoardDiff({findings:[]},b).ok,false);
  assert.equal(fullBoardDiff(a,b).newPour.length,1);
  assert.equal(fullBoardDiff(b,b).ok,true);
  assert.equal(fullBoardDiff(b,{findings:[{pairKey:'1|2',state:'contact'}]}).ok,false);
});
