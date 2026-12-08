import test from 'node:test';
import assert from 'node:assert/strict';

import {
  drcUnitsToMm, mmToDrcUnits, mmToMil, milToMm, toMm, fmtMm, inferDrcBase,
  DRC_BASE_MM,
} from '../src/ir/units.js';

// docs/findings.md F1 的原始四组实测数据点。
// 这些数字来自真实客户端的 pcb_Drc.checkDetailed 返回，改动前请重跑复现步骤。
const F1_SAMPLES = [
  { reported: 0.40157, ruleMm: 0.10199878 },
  { reported: 0.59843, ruleMm: 0.15200122 },
  { reported: 1.0, ruleMm: 0.254 },
  { reported: 1.9685, ruleMm: 0.5 },
];

test('DRC 基准单位是 10 mil', () => {
  assert.equal(DRC_BASE_MM, 0.254);
  assert.ok(Math.abs(mmToMil(0.254) - 10) < 1e-12, '0.254 mm 应等于 10 mil');
});

test('报告值 ⇄ mm 双向一致', () => {
  assert.ok(Math.abs(drcUnitsToMm(1.0) - 0.254) < 1e-12);
  assert.ok(Math.abs(mmToDrcUnits(0.254) - 1.0) < 1e-12);
  for (const s of F1_SAMPLES) {
    const back = mmToDrcUnits(s.ruleMm);
    assert.ok(Math.abs(back - s.reported) < 1e-5, `rule ${s.ruleMm} → ${back} vs 实测 ${s.reported}`);
  }
});

test('mil / inch / cm 换算', () => {
  assert.ok(Math.abs(milToMm(1000) - 25.4) < 1e-12);
  assert.ok(Math.abs(toMm(1, 'inch') - 25.4) < 1e-12);
  assert.ok(Math.abs(toMm(1, 'cm') - 10) < 1e-12);
  assert.ok(Math.abs(toMm(10, 'drc') - 2.54) < 1e-12);
  assert.throws(() => toMm(1, 'furlong'));
});

test('基准推断：四组样本给出 0.254 mm', () => {
  const r = inferDrcBase(F1_SAMPLES);
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.baseMm - 0.254) < 1e-4, `推断 ${r.baseMm}`);
  assert.ok(r.maxRelError < 1e-5, `残差 ${r.maxRelError}`);
});

test('基准推断：若客户端换了基准能被识别出来', () => {
  // 模拟某天引擎改成直接输出 mm：报告值 = 规则值
  const wrong = F1_SAMPLES.map((s) => ({ reported: s.ruleMm, ruleMm: s.ruleMm }));
  const r = inferDrcBase(wrong);
  assert.ok(Math.abs(r.baseMm - 1) < 1e-6, '应推断出基准 1.0 mm');
});

test('格式化去掉浮点噪声', () => {
  assert.equal(fmtMm(0.1 + 0.2), '0.3 mm');
  assert.equal(fmtMm(0.254), '0.254 mm');
});