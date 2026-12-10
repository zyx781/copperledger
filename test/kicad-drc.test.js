import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseKiCadDrcReport, classifyKiCadTypes, KICAD_CLEARANCE_TYPES } from '../src/evidence/kicadDrc.js';
import { compareWithKiCadDrc, summarizeComparison, DEFAULT_ASSUMED_CLEARANCE_MM, POS_TOL_MM } from '../src/evidence/drcCompare.js';

/**
 * 夹具照 KiCad 源码 `include/rc_json_schema.h` 的字段写（不是照我们想要的样子写）：
 *   DRC_REPORT = { $schema, source, date, kicad_version, type:'drc', coordinate_units,
 *                  violations[], unconnected_items[], schematic_parity[],
 *                  included_severities[], ignored_checks[] }
 *   VIOLATION  = { type, description, severity, items[{uuid, description, pos{x,y}}], pos?, layer?, excluded? }
 */
const REPORT = {
  $schema: 'https://schemas.kicad.org/drc.v1.json',
  source: 'demo.kicad_pcb',
  date: '2026-12-10T00:00:00',
  kicad_version: '10.0.8',
  type: 'drc',
  coordinate_units: 'mm',
  included_severities: ['error', 'warning'],
  violations: [
    {
      type: 'clearance',
      description: "Clearance violation (netclass 'Default' clearance 0.2 mm; actual 0.15 mm)",
      severity: 'error',
      items: [
        { uuid: 'uuid-a', description: 'Track [GND] on F.Cu', pos: { x: 10, y: 20 } },
        { uuid: 'uuid-b', description: 'Pad 1 [VCC] of J1', pos: { x: 10.15, y: 20 } },
      ],
      layer: 'F.Cu',
    },
    {
      type: 'shorting_items',
      description: 'Items shorting two nets (nets GND and VCC)',
      severity: 'error',
      items: [
        { uuid: 'uuid-c', description: 'Zone [GND]', pos: { x: 30, y: 30 } },
        { uuid: 'uuid-d', description: 'Track [VCC]', pos: { x: 30.05, y: 30 } },
      ],
    },
    {
      type: 'courtyard_overlap',
      description: 'Footprints overlap',
      severity: 'warning',
      items: [{ uuid: 'uuid-e', description: 'Footprint C1' }, { uuid: 'uuid-f', description: 'Footprint C2' }],
      excluded: true,
    },
    // 只有一项的判词（对不成对）—— 必须单独计数，不许当成"配对成功"
    {
      type: 'clearance',
      description: 'Clearance violation (single item form)',
      severity: 'error',
      items: [{ uuid: 'uuid-g', description: 'Track [XML]' }],
    },
  ],
  unconnected_items: [
    {
      type: 'unconnected_items',
      description: 'Missing connection between items',
      severity: 'error',
      items: [
        { uuid: 'uuid-a', description: 'Track [GND]' },
        { uuid: 'uuid-h', description: 'Pad 2 [GND]' },
      ],
    },
  ],
  schematic_parity: [],
  ignored_checks: [{ key: 'silk_over_copper', description: 'Silkscreen overlap' }],
};

const ir = {
  prims: [
    { uid: 1, kind: 'track', net: 'GND', raw: { uuid: 'uuid-a' }, points: [{ x: 10, y: 19 }, { x: 10, y: 21 }] },
    { uid: 2, kind: 'pad', net: 'VCC', raw: { uuid: 'uuid-b' }, x: 10.15, y: 20 },
    { uid: 3, kind: 'pour', net: 'GND', raw: { uuid: 'uuid-c' }, poly: [] },
    { uid: 4, kind: 'track', net: 'VCC', raw: { uuid: 'uuid-d' }, points: [{ x: 30, y: 30 }, { x: 31, y: 30 }] },
    { uid: 5, kind: 'track', net: 'XML', raw: { uuid: 'uuid-g' }, points: [{ x: 50, y: 50 }, { x: 51, y: 50 }] },
    { uid: 6, kind: 'pad', net: 'GND', raw: { uuid: 'uuid-h' }, x: 12, y: 20 },
    // 没有 uuid 的图元：对账时只能按位置兜底，必须单独计数
    { uid: 7, kind: 'track', net: 'A', raw: {}, points: [{ x: 70, y: 70 }, { x: 71, y: 70 }] },
    { uid: 8, kind: 'track', net: 'B', raw: {}, points: [{ x: 70, y: 70.1 }, { x: 71, y: 70.1 }] },
  ],
};

const sweep = {
  counts: { contact: 2, violation: 1, safe: 0, unresolved: 0 },
  findings: [
    // 对得上 shorting_items：uuid-c × uuid-d
    { aUid: 3, bUid: 4, netA: 'GND', netB: 'VCC', gapMm: -0.5, state: 'contact' },
    // 对得上 clearance：uuid-a × uuid-b
    { aUid: 1, bUid: 2, netA: 'GND', netB: 'VCC', gapMm: 0.15, state: 'violation' },
    // 没有 uuid 的一对：位置也不在 KiCad 报的点附近 → 既不配对也不兜底
    { aUid: 7, bUid: 8, netA: 'A', netB: 'B', gapMm: -0.1, state: 'contact' },
  ],
};

const conn = { opens: [{ net: 'GND', parts: 2 }], summary: {} };

test('解析：认 KiCad 的字段，不解释、不补默认值', () => {
  const p = parseKiCadDrcReport(REPORT);
  assert.equal(p.kicadVersion, '10.0.8');
  assert.equal(p.units, 'mm');
  assert.equal(p.unitToMm, 1);
  assert.deepEqual(p.includedSeverities, ['error', 'warning']);
  assert.equal(p.violations.length, 4);
  assert.equal(p.violations[0].type, 'clearance');
  assert.equal(p.violations[0].layer, 'F.Cu');
  assert.deepEqual(p.violations[0].items[0].pos, { x: 10, y: 20 });
  assert.equal(p.violations[2].excluded, true, 'excluded 必须原样带出来');
  assert.deepEqual(p.unknown, []);
});

test('解析：不是 DRC 报告要拒绝，不许当成"没有违规"', () => {
  assert.throws(() => parseKiCadDrcReport({ type: 'erc', violations: [] }), /不是 kicad-cli 的 DRC 报告/);
  assert.throws(() => parseKiCadDrcReport([]), /顶层不是对象/);
  assert.throws(() => parseKiCadDrcReport({ hello: 1 }), /没有 violations 数组/);
});

test('解析：认不出的坐标单位要拒绝（不许当 mm 用）', () => {
  assert.throws(() => parseKiCadDrcReport({ ...REPORT, coordinate_units: 'px' }), /认不出坐标单位/);
  const inches = parseKiCadDrcReport({ ...REPORT, coordinate_units: 'in' });
  assert.equal(inches.unitToMm, 25.4);
  assert.equal(inches.units, 'in');
});

test('解析：字段缺失要记进 unknown，而不是静默补空', () => {
  const p = parseKiCadDrcReport({ violations: [] });
  assert.ok(p.unknown.some((u) => u.includes('source')));
  assert.ok(p.unknown.some((u) => u.includes('kicad_version')));
});

test('分类：只把 clearance/shorting_items/tracks_crossing 算进对账口径，其余如实列出', () => {
  const p = parseKiCadDrcReport(REPORT);
  const c = classifyKiCadTypes(p);
  assert.equal(c.clearance.length, 3, '两条 clearance + 一条 shorting_items');
  assert.equal(c.outOfScope.length, 1);
  assert.equal(c.outOfScope[0].type, 'courtyard_overlap');
  assert.ok(KICAD_CLEARANCE_TYPES.has('tracks_crossing'));
  assert.deepEqual(c.byType['clearance/error'], 2);
});

test('对账：接触轴零假设——uuid 对得上就算对得上', () => {
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir });
  assert.equal(cmp.contact.kicad, 1);
  assert.equal(cmp.contact.kicadPairs, 1);
  assert.equal(cmp.contact.matched, 1);
  assert.equal(cmp.contact.onlyKiCad.length, 0);
  // 我方 2 个 contact：一个对上（uuid-c|uuid-d），一个没有 uuid → 记进 ourWithoutUuid
  assert.equal(cmp.contact.ours, 2);
  assert.equal(cmp.contact.ourWithoutUuid, 1);
  assert.deepEqual(cmp.contact.onlyOurs, ['uuid-c|uuid-d'].filter(() => false), '配对成功的不许再算成"只有我们"');
});

test('对账：间距轴要显式带假设值，并写进 assumptions', () => {
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir, assumedRequiredMm: 0.15 });
  assert.equal(cmp.clearance.matched, 1, 'uuid-a × uuid-b');
  assert.ok(cmp.assumptions[0].includes('0.15'));
  assert.ok(cmp.assumptions[0].includes('不是从板子里读出来的'));
  const dflt = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir });
  assert.ok(dflt.assumptions[0].includes(String(DEFAULT_ASSUMED_CLEARANCE_MM)));
});

test('对账：KiCad 只有一项的判词算"对不成对"，不许算进配对', () => {
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir });
  assert.equal(cmp.clearance.kicad, 2, '两条 clearance');
  assert.equal(cmp.clearance.kicadPairs, 1, '其中一条只有单项');
  assert.equal(cmp.clearance.kicadUnpaired, 1);
});

test('对账：KiCad 报了、我们没报的必须逐条列出来（这是"我们漏了"的候选）', () => {
  const empty = { counts: {}, findings: [] };
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep: empty, conn: { opens: [] }, ir });
  assert.equal(cmp.contact.onlyKiCad.length, 1);
  assert.equal(cmp.clearance.onlyKiCad.length, 1);
  assert.ok(cmp.clearance.onlyKiCad[0].description.includes('Clearance violation'));
});

test('对账：KiCad 报的接触对位置接近时，缺 uuid 的一对能被位置兜底捞回（且单独计数）', () => {
  const nearReport = {
    ...REPORT,
    violations: [{
      type: 'shorting_items', severity: 'error', description: 'short',
      pos: { x: 70, y: 70 },   // 正好落在 uid=7 那条走线的起点上
      items: [{ uuid: '', description: 'a' }, { uuid: '', description: 'b' }],
    }],
    unconnected_items: [],
  };
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(nearReport), { sweep, conn, ir });
  assert.equal(cmp.contact.kicadPairs, 0, '两边都没有 uuid → 配不成对');
  assert.equal(cmp.contact.rescuedByPos, 1, '但位置能兜底，且必须单独计数');
  assert.ok(POS_TOL_MM <= 0.01);
});

test('未连接：KiCad 是对象对、我们是网络名，按网络对齐并分开报', () => {
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir });
  assert.equal(cmp.unconnected.kicadItems, 1);
  assert.equal(cmp.unconnected.kicadNets, 1, 'uuid-a 与 uuid-h 都在 GND');
  assert.equal(cmp.unconnected.ourOpenNets, 1);
  assert.equal(cmp.unconnected.both, 1);
  assert.equal(cmp.unconnected.kicadItemsWithoutKnownNet, 0);
});

test('口径外的判词要计数上报（courtyard 之类不许进分母）', () => {
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir });
  assert.deepEqual(cmp.outOfScope, { courtyard_overlap: 1 });
  assert.equal(cmp.violationTypes.clearance, 2, 'violationTypes 按 type 计数（不带 severity）');
});

test('汇总句：三行，且不许出现"通过"这种自动判定', () => {
  const lines = summarizeComparison(compareWithKiCadDrc(parseKiCadDrcReport(REPORT), { sweep, conn, ir }));
  assert.equal(lines.length, 3);
  const text = lines.join('\n');
  assert.ok(text.includes('接触轴'));
  assert.ok(!/通过|PASS/i.test(text), '对账工具不许自己下"通过"的结论');
});