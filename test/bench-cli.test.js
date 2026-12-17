/**
 * 评测器（`tools/bench.mjs`）的命令级测试。
 *
 * 守的是评审提的两条真问题（2026-12-11 检查，提交 7b313cc）：
 *   B01 `--json` 被当成目录：`argv[argv.indexOf('--dir') + 1]` 在参数缺失时读到 `argv[0]`。
 *   B02 标注入口没接通：`--labels` 不存在时**静默退回**受控集，退出码 0。
 * 还守一件事：人工复核集的"真实缺陷被误豁免"必须被报出来并退出 1。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parseBenchArgs, normalizeLabels, evaluate, wilson } from '../tools/bench.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const BENCH = join(ROOT, 'tools', 'bench.mjs');
const FIXTURE = join(ROOT, 'bench', 'fixtures', 'labels-reviewed-sample.jsonl');

test('F158：规则预标注不展示成人工正确率，缺正常样本时误报率不可估计', () => {
  const rep = evaluate({labelsPath:join(ROOT,'bench','labels-reviewed-preliminary.jsonl'),
    verdictOf:()=>({items:[]})});
  assert.equal(rep.preliminary,true);
  assert.match(rep.scope,/不能据此宣称 M3/);
  assert.equal(rep.metrics.falseAlarmRate,null);
  assert.ok(rep.caveats.some(c=>c.includes('没有正常样本')));
});

/** 跑真 CLI：返回 {code, stdout, stderr, json} */
function run(args) {
  const r = spawnSync(process.execPath, [BENCH, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 300_000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 非 JSON 输出（人读模式） */ }
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json };
}

test('B01：--json 单独使用应当是布尔开关，不是目录名', () => {
  const a = parseBenchArgs(['--json']);
  assert.equal(a.json, true);
  assert.equal(a.labels, null);
  assert.equal(a.dir, 'bench');
});

test('B01：参数解析不猜——未知参数 / 缺值 / --k=v 一律抛错', () => {
  assert.throws(() => parseBenchArgs(['--nope']), /未知参数/);
  assert.throws(() => parseBenchArgs(['--dir']), /缺少取值/);
  assert.throws(() => parseBenchArgs(['--dir', '--json']), /缺少取值/);
  assert.throws(() => parseBenchArgs(['--json=true']), /不支持 --k=v/);
  assert.throws(() => parseBenchArgs(['stray']), /多余的参数/);
});

test('B01：node tools/bench.mjs --json 退出 0，stdout 可直接解析', () => {
  const r = run(['--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.json, 'stdout 不是 JSON：' + r.stdout.slice(0, 200));
  assert.equal(r.json.kind, 'controlled-labels');
  assert.equal(r.json.metrics.labelled, 15);
  assert.equal(r.json.metrics.positives, 7);
  assert.equal(r.json.metrics.negatives, 8);
  assert.ok(r.json.caveats.some(s => s.includes(`受控样本量 ${r.json.metrics.labelled} 条`)));
  assert.equal(r.json.metrics.waivedReal, 0);
});

test('B02：--labels 指向不存在的文件 → 退出 2，且不静默改用受控集', () => {
  const r = run(['--labels', 'bench/__missing-review-labels__.jsonl']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /找不到标注集/);
  assert.match(r.stderr, /不会自动改用受控集/);
  assert.doesNotMatch(r.stdout, /受控标注集评测/, '不该退回默认受控集还打印报告');
});

test('B02：未标注的候选文件不能被当标注集用（退出 2）', () => {
  const r = run(['--labels', 'bench/candidates.jsonl']);
  assert.equal(r.code, 2, r.stdout.slice(0, 300));
  assert.match(r.stderr + r.stdout, /label|标注/);
});

test('复核集：新格式（label + positionMm）能评测，指标与逐条可追溯', () => {
  const r = run(['--labels', FIXTURE, '--json']);
  assert.ok(r.json, 'stdout 不是 JSON：' + r.stdout.slice(0, 300));
  assert.equal(r.json.kind, 'reviewed-labels');
  assert.equal(r.json.metrics.labelled, 4);
  assert.equal(r.json.metrics.positives, 3);
  assert.equal(r.json.metrics.negatives, 1);
  assert.ok(Math.abs(r.json.metrics.recall - 2 / 3) < 1e-9, `recall 应为 2/3，实际 ${r.json.metrics.recall}`);
  // 逐条可追溯到板与判词
  for (const row of r.json.rows) {
    assert.ok(row.case, `${row.id} 缺 case`);
    assert.ok(['hit', 'clean', 'waived', 'unresolved', 'miss', 'false-alarm', 'unclear'].includes(row.outcome));
  }
});

test('复核集：真实缺陷被误豁免 → waivedReal=1、退出 1（安全门禁）', () => {
  const r = run(['--labels', FIXTURE, '--json']);
  assert.equal(r.code, 1, '有误豁免时必须退出 1');
  assert.equal(r.json.metrics.waivedReal, 1);
  assert.equal(r.json.rows.find((x) => x.id === 'rev-waived').outcome, 'waived');
  // 混淆矩阵要把"人标 real-short、工具判 same-net-contact"显式列出来
  assert.ok(Object.keys(r.json.byClass).includes('real-short → same-net-contact'),
    '混淆矩阵缺少这一格：' + JSON.stringify(r.json.byClass));
});

test('复核集：全部判对时退出 0（门禁不会误红）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-bench-'));
  try {
    const lines = readFileSync(FIXTURE, 'utf8').trim().split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.id !== 'rev-waived')
      .map((r) => JSON.stringify(r));
    const p = join(dir, 'labels-ok.jsonl');
    writeFileSync(p, lines.join('\n') + '\n', 'utf8');
    const r = run(['--labels', p, '--json']);
    assert.equal(r.code, 0, r.stderr + r.stdout.slice(0, 300));
    assert.equal(r.json.metrics.waivedReal, 0);
    assert.equal(r.json.metrics.falseAlarmOnClean, 0);
    assert.equal(r.json.metrics.missedReal, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('归一化：两套格式都收，缺 label / 非法 label / 缺坐标都要拒绝', () => {
  const okControlled = normalizeLabels([{ id: 'a', case: 'c', expect: 'real', cls: 'real-short', position: { x: 0, y: 0 }, split: 'dev' }]);
  assert.equal(okControlled.rows[0].expect, 'real');
  assert.equal(okControlled.format, 'controlled');

  const okReviewed = normalizeLabels([{ id: 'b', case: 'c', label: 'board-edge', positionMm: { x: 1, y: 2 }, split: 'dev' }]);
  assert.equal(okReviewed.rows[0].expect, 'real');
  assert.equal(okReviewed.rows[0].label, 'board-edge');
  assert.equal(okReviewed.format, 'reviewed');

  const unclear = normalizeLabels([{ id: 'c', case: 'c', label: 'unclear', positionMm: { x: 0, y: 0 }, split: 'dev' }]);
  assert.equal(unclear.rows[0].expect, 'unclear', '「看不清」是有效答案，要单独成一类');

  const bad = normalizeLabels([
    { id: 'd', case: 'c', label: null, positionMm: { x: 0, y: 0 }, split: 'dev' },
    { id: 'e', case: 'c', label: 'nonsense', positionMm: { x: 0, y: 0 }, split: 'dev' },
    { id: 'f', case: 'c', label: 'real-short', positionMm: null, split: 'dev' },
  ]);
  assert.equal(bad.rows.length, 0);
  assert.equal(bad.rejected.length, 3);
  assert.match(bad.rejected.join('\n'), /没有 label/);
  assert.match(bad.rejected.join('\n'), /不在允许集合/);
  assert.match(bad.rejected.join('\n'), /positionMm/);
});

test('Wilson 区间：n=3 全中也要报出宽区间，不许写成 100% 定论', () => {
  const w = wilson(3, 3);
  assert.equal(w.p, 1);
  assert.ok(w.lo < 0.6, `下界应当很低，实际 ${w.lo}`);
  assert.equal(wilson(0, 0), null);
});

test('评测不接受"IR-only 夹具"（没有 DRC 就没有判词可评）', () => {
  assert.throws(
    () => evaluate({ labelsPath: FIXTURE, verdictOf: () => { throw new Error('找不到 case9-multilayer 的 DRC'); } }),
    /DRC/,
  );
});
