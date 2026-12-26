import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { controlCases, controlFiles, checkControl } from '../tools/kicad-controls.mjs';
import { limitCases, limitFixture, checkLimitReport } from '../tools/lib/kicad-limit.mjs';
import { validateDrcReport } from '../tools/lib/kicad-cli.mjs';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { sweepClearance } from '../src/verdict/sweep.js';
import { compareWithKiCadDrc } from '../src/evidence/drcCompare.js';

// 全部测试使用合成判词，不解析或运行本机的 kicad-cli。
const cases = controlCases();
test('KiCad 条数实验：独立违规对的几何与 UUID 已知，两个半板恰好拼回整板', () => {
  assert.equal(cases.length, 18);
  const panels = limitCases.map(limitFixture);
  assert.deepEqual(panels.map(p => p.expected.size), [498, 499, 500, 501, 510, 510, 255, 255]);
  const [full, defaults, a, b] = panels.slice(-4);
  assert.equal(defaults.pcb, full.pcb);
  assert.deepEqual(new Set([...a.expected, ...b.expected]), full.expected);
  for (const p of [full, a, b]) {
    const {ir} = kicadPcbToIr(p.pcb);
    const scan = sweepClearance(ir, {requiredByNetPair:new Map()}, {assumedRequiredMm:0.2});
    const ids = new Map(ir.prims.map(prim => [prim.uid, prim.raw.uuid]));
    const hits = scan.findings.filter(f => f.state === 'violation');
    assert.equal(ir.prims.length, 1020);
    assert.ok(hits.every(f => f.gapMm === 0.14));
    assert.deepEqual(new Set(hits.map(f => [ids.get(f.aUid), ids.get(f.bUid)].sort().join('|'))), p.expected);
  }
});

test('KiCad 条数实验：原生记录按双 UUID 核验，不预设其他版本的报告上限', () => {
  const {expected} = limitFixture(limitCases[4]);
  const violations = [...expected].map(key => ({type:'clearance', severity:'error',
    items:key.split('|').reverse().map(uuid => ({uuid}))}));
  const report = {source:'independent.kicad_pcb', kicad_version:'test', coordinate_units:'mm',
    included_severities:['error','warning'], violations, unconnected_items:[]};
  const check = changes => checkLimitReport({...report, ...changes}, 'test', expected);
  assert.deepEqual(check({}), expected);
  assert.equal(check({violations:violations.slice(0, 499)}).size, 499);
  for (const changes of [{source:'other.kicad_pcb'}, {kicad_version:'other'}, {included_severities:['error']},
    {violations:[]}, {violations:[violations[0], violations[0]]}, {violations:[{...violations[0], excluded:true}]},
    {violations:[{...violations[0], items:[{uuid:'x'}, {uuid:'y'}]}]}]) assert.throws(() => check(changes));
});
const fixture = id => cases.find(c => c.id === id);
function scan(c) {
  const { ir, warnings } = kicadPcbToIr(controlFiles(c).kicad_pcb);
  assert.deepEqual(warnings, []);
  const sweep = sweepClearance(ir, { requiredByNetPair: new Map() }, { assumedRequiredMm: c.requiredMm });
  return { ir, sweep };
}
function simulated(c) {
  const type = c.expected.contact ? 'tracks_crossing' : c.expected.clearance ? 'clearance' : null;
  const items = c.ids.slice(0, 2).reverse().map(uuid => ({ uuid }));
  return {
    type: 'drc', source: c.id + '.kicad_pcb', coordinate_units: 'mm', kicad_version: 'test-fixture',
    included_severities: ['error', 'warning'], unconnected_items: [],
    violations: type ? [{ type, severity: 'error', layer: 'F.Cu', items }] : [],
  };
}

test('KiCad 对照板：两档规则及 ±1 µm 的几何、状态、对象对都可离线复算', () => {
  const expected = [
    [140, 200, 'violation'], [180, 200, 'violation'], [270, 300, 'violation'],
    [199, 200, 'violation'], [200, 200, 'unresolved'], [201, 200, 'safe'],
    [299, 300, 'violation'], [300, 300, 'unresolved'], [301, 300, 'safe'],
  ];
  for (const [gap, rule, state] of expected) {
    const c = cases.find(r => r.gapUm === gap && r.requiredMm === rule / 1000 && !r.movedFrom);
    assert.ok(c, `缺少 ${gap}/${rule} µm`);
    assert.equal(c.state, state);
    const files = controlFiles(c);
    assert.equal(JSON.parse(files.kicad_pro).net_settings.classes[0].clearance, rule / 1000);
    assert.ok(files.kicad_dru.includes(`(constraint clearance (min ${rule / 1000}mm))`));
    const { sweep } = scan(c);
    assert.equal(sweep.findings.length, 1);
    assert.equal(sweep.findings[0].gapMm, gap / 1000);
    assert.equal(sweep.findings[0].state, state);
  }
  for (const c of cases) {
    const { ir, sweep } = scan(c);
    const raw = simulated(c);
    const parsed = validateDrcReport(raw, raw.source);
    const cmp = compareWithKiCadDrc(parsed, { ir, sweep, assumedRequiredMm: c.requiredMm });
    assert.deepEqual(checkControl(c, parsed, { cmp, sweep, requiredMm: c.requiredMm }), [], c.id);
  }
});

test('KiCad 对照板：移开时只平移第二条走线及其端点焊盘，保留 UUID、网络、规则和板框', () => {
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  for (const c of cases.filter(r => r.expected.contact || r.expected.clearance)) {
    const moved = cases.find(r => r.movedFrom === c.id);
    assert.ok(moved, c.id);
    const src = controlFiles(c), dst = controlFiles(moved);
    assert.equal(src.kicad_dru, dst.kicad_dru);
    assert.equal(src.kicad_pro, dst.kicad_pro);
    assert.ok(src.kicad_pcb.includes('(layer "Edge.Cuts")'));
    assert.equal(new Set(c.ids).size, 3);
    for (const uuid of c.ids) {
      assert.match(uuid, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      assert.ok(dst.kicad_pcb.includes(uuid));
    }
    const before = scan(c).ir.prims;
    const after = scan(moved);
    assert.deepEqual(after.ir.prims[0], before[0]);
    const b = before[1], a = after.ir.prims[1];
    assert.deepEqual({ ...a, points: b.points }, b);
    assert.notDeepEqual(a.points, b.points);
    assert.equal(after.sweep.counts.safe, c.kind === 'cross' ? 2 : 1);
    if (c.kind === 'cross') {
      assert.deepEqual(after.ir.prims.map(p => p.raw.uuid), before.map(p => p.raw.uuid));
      assert.deepEqual(after.sweep.findings.map(f => f.gapMm), [0.22, 0.22]);
    }
  }
  for (const id of ['cross-net', 'cross-net-moved', 'same-net', 'other-layer']) {
    const { ir, sweep } = scan(fixture(id));
    const tracks = ir.prims.filter(p => p.kind === 'track');
    const pads = ir.prims.filter(p => p.kind === 'pad');
    assert.equal(tracks.length, 2);
    assert.equal(pads.length, 4);
    assert.equal(new Set(ir.prims.map(p => p.raw.uuid)).size, 6);
    for (const track of tracks) {
      for (const point of track.points) {
        const anchors = pads.filter(p => p.x === point.x && p.y === point.y);
        assert.equal(anchors.length, 1);
        assert.equal(anchors[0].net, track.net);
        assert.deepEqual(anchors[0].layerIds, track.layerIds);
      }
    }
    assert.equal(tracks[0].net === tracks[1].net, id === 'same-net');
    assert.equal(tracks[0].layerIds[0] !== tracks[1].layerIds[0], id === 'other-layer');
    assert.equal(sweep.counts.contact, id === 'cross-net' ? 1 : 0);
    if (id === 'same-net' || id === 'other-layer') assert.equal(sweep.findings.length, 0);
  }
});

test('KiCad 对照板：双方漏检、错误对象、分类不同或假安全都必须失败', () => {
  for (const id of ['gap140-rule200', 'equal-200', 'cross-net']) {
    const c = fixture(id);
    const { ir, sweep } = scan(c);
    const raw = simulated(c);
    const parsed = validateDrcReport(raw, raw.source);
    const cmp = compareWithKiCadDrc(parsed, { ir, sweep, assumedRequiredMm: c.requiredMm });
    const result = { cmp, sweep, requiredMm: c.requiredMm };
    assert.deepEqual(checkControl(c, parsed, result), []);
    if (id === 'equal-200') {
      sweep.counts.safe = 1;
      sweep.counts.unresolved = 0;
    } else {
      const axis = c.expected.contact ? 'contact' : 'clearance';
      cmp[axis].matched = 0;
      assert.ok(checkControl(c, parsed, result).some(m => m.includes('matched')));
      cmp[axis].matched = 1;
      parsed.violations[0].items[0].uuid = c.ids[2];
      assert.ok(checkControl(c, parsed, result).some(m => m.includes('对象对')));
      if (id === 'cross-net') {
        parsed.violations[0].items[0].uuid = c.ids[1];
        parsed.violations[0].type = 'clearance';
      } else {
        parsed.violations = [];
        cmp.clearance.kicad = cmp.clearance.ours = cmp.clearance.matched = sweep.counts.violation = 0;
      }
    }
    assert.ok(checkControl(c, parsed, result).length > 0);
  }
});

test('KiCad 对照板：回放读取同板合成报告，已有输出目录不会被覆盖', t => {
  const dir = mkdtempSync(join(tmpdir(), '铜账 KiCad controls-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (tool, ...args) => spawnSync(process.execPath,
    [fileURLToPath(new URL('../tools/' + tool, import.meta.url)), ...args],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, KICAD_CLI: join(dir, 'no-program') } });
  const c = fixture('gap270-rule300');
  for (const [ext, contents] of Object.entries(controlFiles(c))) writeFileSync(join(dir, c.id + '.' + ext), contents);
  const raw = simulated(c);
  writeFileSync(join(dir, 'raw.json'), JSON.stringify(raw));
  const result = run('kicad-drc.mjs', raw.source, '--report', 'raw.json', '--required', '0.3',
    '--json', 'comparison.json', '--fail-on-mismatch', '--severity', 'all');
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(readFileSync(join(dir, 'comparison.json'), 'utf8'));
  assert.deepEqual(checkControl(c, validateDrcReport(raw, raw.source), evidence), []);
  const bad = run('kicad-controls.mjs', '--out', dir);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /已存在/);
  assert.equal(readFileSync(join(dir, 'raw.json'), 'utf8'), JSON.stringify(raw));
});
