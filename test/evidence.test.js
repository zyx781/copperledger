/**
 * 证据包（W4）测试。
 *
 * 要点：**完整性验证**与**独立复算**是两件事，必须分别证明：
 *   · 只改数字（不改摘要）→ 完整性就要红；
 *   · 改了数字并把摘要一起重算（模拟有心人）→ 完整性会放过，但**复算必须抓出来**；
 *   · 版本不一致 → 不许假装能复现；
 *   · 跳过复算 → 只能报"已跳过"，不能报"通过"。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { packEvidence, verifyEvidence, EVIDENCE_FORMAT, CLASSIFIER_VERSION } from '../src/evidence/pack.js';
import { digestOf, sha256Hex, canonicalJson } from '../src/evidence/hash.js';
import { REPAIR_ALGORITHM_VERSION } from '../src/verdict/repair.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];
const MIL = 1 / 0.0254;
const DRC_UNIT = 0.254;

let uid = 0;
const track = (net, y, w = 0.2) => ({
  uid: ++uid, id: `t${uid}`, kind: 'track', net, layerIds: [1], locked: false,
  width: w, points: [{ x: 0, y }, { x: 5, y }],
});

function fixture() {
  uid = 0;
  const ir = {
    project: 'evidence', layers: LAYERS, nets: [], rules: [],
    prims: [track('GND', 0), track('VCC', 0.4)],
  };
  const drc = {
    totalCount: 1, drcState: 'failed',
    violations: [{
      ruleName: 'spacing', errorType: 'Safe Spacing', layerIds: [1],
      position: { x: 2.5 * MIL, y: 0.2 * MIL },
      obj1Type: 'Track', obj2Type: 'Track', obj1: 'a', obj2: 'b',
      clearance: 0.3 / DRC_UNIT, minDistance: 0.2 / DRC_UNIT,
      explanation: 'x', globalIndex: 'e1',
    }],
  };
  return { ir, drc };
}

/** 模拟"改了内容又把摘要一起重算"的伪造者 */
function forgeAndReseal(pack) {
  const p = JSON.parse(JSON.stringify(pack));
  const parts = [];
  for (const [name, value] of Object.entries(p.parts)) {
    const d = digestOf(value);
    parts.push({ name, digest: d.digest, bytes: d.bytes });
  }
  p.manifest = { parts, digest: sha256Hex(parts.map((x) => `${x.name}:${x.digest}`).join('\n')) };
  p.inputDigest = digestOf({ ir: p.parts['inputs.ir'], drc: p.parts['inputs.drc'] }).digest;
  p.selfDigest = sha256Hex(canonicalJson({ ...p, createdAt: null }));
  return p;
}

test('打包 → 校验：完整性通过、复算一致，两块结论分开报告', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, { withRepair: true });
  assert.equal(pack.format, EVIDENCE_FORMAT);
  assert.match(pack.inputDigest, /^[0-9a-f]{64}$/);
  assert.ok(pack.manifest.parts.length >= 6);

  const r = verifyEvidence(pack);
  assert.equal(r.ok, true);
  assert.equal(r.integrity.ok, true);
  assert.equal(r.recomputation.ok, true);
  assert.equal(r.recomputation.skipped, false);
  // 两块必须是独立字段，不能只给一个布尔
  assert.ok(Array.isArray(r.integrity.checks) && Array.isArray(r.recomputation.checks));
  assert.ok(r.recomputation.checks.some((c) => c.part === 'verdict.counts'));
});

test('只改结论里的数字（不动摘要）→ 完整性验证必须红', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, {});
  const bad = JSON.parse(JSON.stringify(pack));
  bad.parts['results.verdict'].realCount += 1;
  const r = verifyEvidence(bad);
  assert.equal(r.ok, false);
  assert.equal(r.integrity.ok, false);
  assert.ok(r.integrity.tampered.includes('results.verdict'));
  assert.ok(r.issues.some((m) => m.includes('篡改')));
});

test('改了输入并把摘要一起重算（有心人）→ 完整性放过，但复算必须抓出来', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, {});
  const forged = forgeAndReseal(pack);
  //  forge：把间距改成"满足"，结论也一起改成 0 条真实违规
  forged.parts['inputs.ir'].prims[1].points = forged.parts['inputs.ir'].prims[1].points.map((p) => ({ x: p.x, y: 1.2 }));
  forged.parts['results.verdict'].counts['real-clearance'] = 0;
  forged.parts['results.verdict'].counts['engine-noise'] = 1;
  forged.parts['results.verdict'].realCount = 0;
  const resealed = forgeAndReseal(forged);

  const r = verifyEvidence(resealed);
  assert.equal(r.integrity.ok, true, '摘要被重算过，完整性这一层确实看不出来');
  assert.equal(r.recomputation.ok, false, '复算必须发现结论与输入不符');
  assert.ok(r.issues.some((m) => m.includes('复算结论与记录不一致')));
  assert.equal(r.ok, false);
});

test('缺段落 → 明确列出缺了哪几段', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, {});
  const bad = JSON.parse(JSON.stringify(pack));
  delete bad.parts['inputs.drc'];
  const r = verifyEvidence(bad);
  assert.equal(r.ok, false);
  assert.ok(r.integrity.missingParts.includes('inputs.drc'));
});

test('算法版本不一致 → 不许声称"可复算当前结论"', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, {});
  const old = forgeAndReseal({
    ...pack,
    parts: { ...pack.parts, algorithm: { ...pack.parts.algorithm, repair: 'v0-old', classifier: CLASSIFIER_VERSION } },
  });
  const r = verifyEvidence(old);
  assert.equal(r.recomputation.ok, false);
  assert.ok(r.issues.some((m) => m.includes('算法版本不一致')));
  assert.equal(r.ok, false);

  // 明确允许版本差异时才继续算（并留下记录）
  const r2 = verifyEvidence(old, { allowVersionMismatch: true });
  assert.equal(r2.integrity.ok, true);
});

test('--no-recompute → 必须报"已跳过"，不许写成通过', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, {});
  const r = verifyEvidence(pack, { recompute: false });
  assert.equal(r.recomputation.skipped, true);
  assert.equal(r.recomputation.ok, null, '跳过时不能给"通过"');
  assert.equal(r.integrity.ok, true);
  assert.equal(r.ok, true, '整体结论只表示完整性通过');
});

test('证据包内嵌了复算所需的全部输入（不依赖原始工程文件）', () => {
  const { ir, drc } = fixture();
  const pack = packEvidence(ir, drc, { withRepair: true });
  // 内嵌输入必须与原输入逐字段一致（规范化后哈希相等）
  assert.equal(digestOf(pack.parts['inputs.ir']).digest, digestOf({
    project: ir.project, layers: ir.layers, prims: ir.prims, approx: null,
  }).digest);
  assert.equal(pack.parts['inputs.drc'].violations.length, 1);
  // 参数也在包里（否则同输入不同参数会得出不同结论）
  assert.equal(typeof pack.parts.params.localRadiusMm, 'number');
  assert.equal(pack.parts.algorithm.repair, REPAIR_ALGORITHM_VERSION);
});