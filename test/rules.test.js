/**
 * 规则自洽检查（F3 / acceptance F11）的测试。
 *
 * 重点不是"能跑"，而是**三组对照必须复现出 F3 的方向**：
 *   要求 0    → 假豁免（覆盖边界的规则永远不触发）
 *   要求 0.2  → 仍是假豁免（比 0.254 的回退小）
 *   要求 0.3  → 会误报（边界必然低于要求）
 * 以及：读不到规则时必须是 unknown，不许当成 pass。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { extractRuleSnapshot, checkRuleConsistency } from '../src/verdict/rules.js';
import { cmdRules } from '../src/cli/rules.js';

const ROOT = resolve(import.meta.dirname, '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** 把 Copper/Plane Zone 那一行/列的要求值全部改成 mm（模拟 F3 的三组实验） */
function withZoneRequirement(drc, mm) {
  const cfg = structuredClone(drc.rules.config);
  for (const group of Object.values(cfg.Spacing ?? {})) {
    for (const rule of Object.values(group ?? {})) {
      const row = rule?.row;
      const col = rule?.column;
      if (!Array.isArray(row) || !Array.isArray(col)) continue;
      const zi = row.indexOf('Copper/Plane Zone');
      const zj = col.indexOf('Copper/Plane Zone');
      for (const t of Object.values(rule?.tables ?? {})) {
        const content = t?.content;
        if (!Array.isArray(content)) continue;
        for (let i = 0; i < content.length; i++) {
          if (!Array.isArray(content[i])) continue;
          for (let j = 0; j < content[i].length; j++) {
            if (i === zi || j === zj) content[i][j] = mm;
          }
        }
      }
    }
  }
  return { ...drc, rules: { ...drc.rules, config: cfg } };
}

const caseDrc = () => readJson(join(ROOT, 'cases', 'case3-seeded', 'drc.json'));

test('真实案例：要求值 = 回退量（0.254）→ 自洽', () => {
  const r = checkRuleConsistency(extractRuleSnapshot(caseDrc()));
  assert.equal(r.retreatMm, 0.254);
  assert.equal(r.verdict, 'pass');
  assert.ok(r.stats.cellsChecked > 0);
  assert.deepEqual(r.stats.distinctRequiredMm, [0.254]);
  assert.ok(r.findings.every((f) => f.kind === 'consistent'));
  assert.deepEqual(r.safeRangeMm, { min: 0.253, max: 0.255 });
});

test('F3 对照 0：要求 0 → 假豁免窗口', () => {
  const r = checkRuleConsistency(extractRuleSnapshot(withZoneRequirement(caseDrc(), 0)));
  assert.equal(r.verdict, 'unsafe');
  const fake = r.findings.filter((f) => f.kind === 'fake-exempt');
  assert.ok(fake.length > 0);
  assert.match(fake[0].note, /永远不会触发/);
});

test('F3 对照 0.2：要求 0.2 < 回退 0.254 → 仍是假豁免', () => {
  const r = checkRuleConsistency(extractRuleSnapshot(withZoneRequirement(caseDrc(), 0.2)));
  assert.equal(r.verdict, 'unsafe');
  assert.ok(r.findings.every((f) => f.kind !== 'consistent'));
});

test('F3 对照 0.3：要求 0.3 > 回退 0.254 → 会误报', () => {
  const r = checkRuleConsistency(extractRuleSnapshot(withZoneRequirement(caseDrc(), 0.3)));
  assert.equal(r.verdict, 'false-positive');
  const bad = r.findings.filter((f) => f.kind === 'false-positive');
  assert.ok(bad.length > 0);
  assert.match(bad[0].note, /成批报假违规/);
});

test('读不到规则时是 unknown，不是 pass', () => {
  const r = checkRuleConsistency(extractRuleSnapshot({}));
  assert.equal(r.verdict, 'unknown');
  assert.ok(r.issues.length > 0);
});

test('CLI：--fail-on unsafe 对假豁免退出 1，对自洽退出 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-rules-'));
  try {
    const badPath = join(dir, 'bad-drc.json');
    writeFileSync(badPath, JSON.stringify(withZoneRequirement(caseDrc(), 0)));
    const log = console.log;
    console.log = () => {};
    try {
      assert.equal(cmdRules([badPath, '--fail-on', 'unsafe']), 1);
      assert.equal(cmdRules([join(ROOT, 'cases', 'case3-seeded', 'drc.json'), '--fail-on', 'unsafe']), 0);
    } finally {
      console.log = log;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});