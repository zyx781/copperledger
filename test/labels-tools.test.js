/**
 * 标注工具链（抽样 + 校验）的测试。
 *
 * 守三件事：
 *   1. 抽样是**确定性**的（同一 seed 两次结果一致），否则评测集会自己漂移；
 *   2. 只抽几何判词（连通性/网表不一致不进 M3 的分母）；
 *   3. 校验器对"候选当标注集""重复 id""双人不一致没裁决"必须报错。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { pickCandidates, loadVerdicts, GEOMETRIC } from '../tools/pick-labels.mjs';
import { checkLabels, LABELS } from '../tools/label-check.mjs';
import { compareReviews } from '../tools/label-pilot.mjs';

const ROOT = resolve(import.meta.dirname, '..');

const pilot = ['a','b','c','d'].map((id,x)=>({id,case:'corpus/board',positionMm:{x,y:1}}));
const answer = (name,tags) => pilot.map((item,i)=>JSON.stringify({...item,split:'dev',why:'已对照几何',
  label:tags[i],reviewers:[{name,label:tags[i]}]})).join('\n');
const pilotTags = ['real-clearance','real-clearance','engine-noise','engine-noise'];

test('F158：双人按 ID 配对，保留分歧，计算 Cohen κ，第三人裁决后严格校验', () => {
  const a = answer('A',pilotTags);
  const b = answer('B',['engine-noise',...pilotTags.slice(1)]).split('\n').reverse().join('\n');
  const {merged,agreed,kappa} = compareReviews(pilot,a,b);
  assert.equal(agreed,3);
  assert.equal(kappa,0.5);
  assert.equal(merged[0].label,null);
  const strict = () => checkLabels(JSON.stringify(merged[0]),{strict:true}).ok;
  assert.equal(strict(),false);
  merged[0].label='engine-noise';
  merged[0].adjudicated={by:'a',label:'engine-noise'};
  assert.equal(strict(),false);
  merged[0].adjudicated={by:'C',label:'unclear'};
  assert.equal(strict(),false);
  merged[0].adjudicated.label='engine-noise';
  assert.equal(strict(),true);
});

test('F158：代号重复、漏题、错板、无理由和单审冒充双审均拒绝', () => {
  const a = answer('A',pilotTags), b = answer('B',pilotTags);
  for (const s of [answer(' a ',pilotTags),b.split('\n').slice(1).join('\n'),
    b.replace('corpus/board','corpus/other'),b.replace('已对照几何',' '),answer('assistant-preaudit',pilotTags)]) {
    assert.throws(()=>compareReviews(pilot,a,s));
  }
  const r=compareReviews(pilot,a,b).merged[0];
  for (const name of [' A ','assistant-preaudit']) {
    r.reviewers[1].name=name;
    assert.equal(checkLabels(JSON.stringify(r),{strict:true}).ok,false);
  }
  const same = Array(4).fill('unclear');
  assert.equal(compareReviews(pilot,answer('A',same),answer('B',same)).kappa,null);
});

test('loadVerdicts：只收带 drc.json 的案例（case5 合成夹具没有 DRC）', () => {
  // 关掉语料层：`datasets/engine-drc/` 是本机跑量产物（gitignore），带上它测试就会随机器而变
  const sources = loadVerdicts(ROOT, { corpus: false });
  const slugs = sources.map((s) => s.slug);
  assert.ok(slugs.includes('case3-seeded'));
  assert.ok(slugs.includes('case4-pfc'));
  assert.ok(!slugs.includes('case5-mech'));
  assert.ok(!slugs.some((s) => s.startsWith('corpus/')), '关掉语料层后不该出现 corpus/ 来源');
});

test('pickCandidates：确定性、只抽几何类、id 唯一', () => {
  const sources = loadVerdicts(ROOT, { corpus: false });
  const a = pickCandidates(sources, { target: 40, seed: 7 });
  const b = pickCandidates(sources, { target: 40, seed: 7 });
  assert.deepEqual(a.candidates.map((x) => x.id), b.candidates.map((x) => x.id));
  assert.equal(new Set(a.candidates.map((x) => x.id)).size, a.candidates.length);
  for (const c of a.candidates) {
    assert.ok(GEOMETRIC.includes(c.cls), `${c.id} 不是几何判词`);
    assert.equal(c.label, null, '候选必须留空标签');
    assert.equal(c.split, 'unlabeled');
  }
  // 只算仓库内案例：池子随案例增减（2026-12 起含 case3 / case7 两块植入板），
  // 所以这里不钉死绝对数，只钉「缺口必须如实报」这条规则。
  assert.ok(a.available >= 6, '至少应有 case3 的 6 条');
  assert.equal(a.candidates.length, Math.min(40, a.available));
  assert.equal(a.shortfall, Math.max(0, 40 - a.available));
});

test('pickCandidates：目标小于可用量时按目标截断', () => {
  const sources = loadVerdicts(ROOT, { corpus: false });
  const r = pickCandidates(sources, { target: 3 });
  assert.equal(r.candidates.length, Math.min(3, r.available));
  assert.equal(r.shortfall, Math.max(0, 3 - r.available));
});

test('pickCandidates：每类保底配额（balanced）不让某一类被大池子挤掉', () => {
  // 造一个比例悬殊的池子：unexplained 100 条、其余各 2 条
  const mk = (cls, n, slug) => ({
    slug,
    verdict: { items: Array.from({ length: n }, (_, i) => ({ cls, errorType: 'x', positionMm: { x: i, y: 0 }, primA: { uid: i }, primB: { uid: i + 1 } })) },
  });
  const sources = [mk('unexplained', 100, 'a'), mk('real-short', 2, 'b'), mk('real-clearance', 2, 'c'), mk('same-net-contact', 2, 'd')];
  const r = pickCandidates(sources, { target: 12 });
  const byClass = {};
  for (const c of r.candidates) byClass[c.cls] = (byClass[c.cls] ?? 0) + 1;
  assert.equal(r.candidates.length, 12);
  assert.equal(byClass['real-short'], 2, '小池子要先拿满');
  assert.equal(byClass['real-clearance'], 2);
  assert.equal(byClass['same-net-contact'], 2);
  assert.equal(byClass.unexplained, 6, '余量补给大池子');
});

const row = (over = {}) => ({
  id: 'case3-seeded#real-short#001',
  case: 'case3-seeded',
  cls: 'real-short',
  positionMm: { x: 61.944, y: -5.763 },
  measuredMm: 0,
  requiredMm: 0.102,
  label: 'real-short',
  why: '异网接触，实测间距 0',
  reviewers: [
    { name: 'A', label: 'real-short' },
    { name: 'B', label: 'real-short' },
  ],
  split: 'dev',
  ...over,
});

test('label-check：合法标注集通过，并要求 split/坐标/标签可识别', () => {
  const r = checkLabels(JSON.stringify(row()), { requireLabels: true, strict: true });
  assert.equal(r.ok, true, r.issues.join('; '));
  assert.equal(r.labeled, 1);
  assert.deepEqual(r.agreement, { pairs: 1, same: 1, rate: 1 });
});

test('label-check：候选文件（label=null）不能当标注集用', () => {
  const r = checkLabels(JSON.stringify(row({ label: null, reviewers: [], split: 'unlabeled' })), { requireLabels: true });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((m) => m.includes('label 为空')));
});

test('label-check：重复 id、非法标签、越界坐标都要报', () => {
  const bad = [
    JSON.stringify(row()),
    JSON.stringify(row({ label: 'looks-fine' })),
    JSON.stringify(row({ positionMm: { x: null, y: 0 } })),
  ].join('\n');
  const r = checkLabels(bad, { requireLabels: true });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((m) => m.includes('id 重复')));
  assert.ok(r.issues.some((m) => m.includes('不在允许集合')));
  assert.ok(r.issues.some((m) => m.includes('positionMm')));
});

test('label-check：双人不一致但没裁决 → strict 失败并报一致性', () => {
  const r = checkLabels(JSON.stringify(row({
    reviewers: [{ name: 'A', label: 'real-short' }, { name: 'B', label: 'unclear' }],
  })), { strict: true });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((m) => m.includes('adjudicated')));
  assert.deepEqual(r.agreement, { pairs: 1, same: 0, rate: 0 });

  const ok = checkLabels(JSON.stringify(row({
    reviewers: [{ name: 'A', label: 'real-short' }, { name: 'B', label: 'unclear' }],
    adjudicated: { by: 'C', label: 'real-short' },
  })), { strict: true });
  assert.equal(ok.ok, true, ok.issues.join('; '));
  assert.ok(LABELS.includes('unclear'));
});

test('label-check：现有受控标注集（bench 期望值格式）整份通过', () => {
  const text = readFileSync(join(ROOT, 'bench', 'labels-controlled.jsonl'), 'utf8');
  const r = checkLabels(text, { requireLabels: true });
  assert.equal(r.ok, true, r.issues.join('; '));
  assert.equal(r.labeled, 15);
  assert.equal(r.unlabeled, 0);
});
test('label-check：200 条真实板预标注通过 schema，且明确是单审（没有双人一致性）', () => {
  const text = readFileSync(join(ROOT, 'bench', 'labels-reviewed-preliminary.jsonl'), 'utf8');
  const r = checkLabels(text, { requireLabels: true });
  assert.equal(r.ok, true, r.issues.join('; '));
  assert.equal(r.labeled, 200);
  assert.equal(r.unlabeled, 0);
  assert.equal(r.agreement, null, '单审预标注不能冒充双人标注');
  const strict = checkLabels(text, { requireLabels: true, strict: true });
  assert.equal(strict.ok, false, '单审必须过不了 --strict');
});

test('label-check CLI 的文件读不到时退出 2（不静默通过）', async () => {
  const { spawnSync } = await import('node:child_process');
  const p = spawnSync(process.execPath, [join(ROOT, 'tools', 'label-check.mjs'), join(ROOT, 'bench', '__no_such__.jsonl')], { encoding: 'utf8' });
  assert.equal(p.status, 2);
});
