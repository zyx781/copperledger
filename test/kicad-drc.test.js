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
      pos: { x: 70, y: 70 },
      items: [
        { uuid: '', description: 'a', pos: { x: 70, y: 70 } },
        { uuid: '', description: 'b', pos: { x: 71, y: 70.1 } },
      ],
    }],
    unconnected_items: [],
  };
  const cmp = compareWithKiCadDrc(parseKiCadDrcReport(nearReport), { sweep, conn, ir });
  assert.equal(cmp.contact.kicadPairs, 0, '两边都没有 uuid → 配不成对');
  assert.equal(cmp.contact.rescuedByPos, 1, '但位置能兜底，且必须单独计数');
  assert.equal(cmp.contact.matched, 0);
  for (const item of nearReport.violations[0].items) delete item.pos;
  const single = compareWithKiCadDrc(parseKiCadDrcReport(nearReport), { sweep, conn, ir });
  assert.equal(single.contact.rescuedByPos, 0, '一处违规坐标不能替代两个对象的位置');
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
const NIL = '00000000-0000-0000-0000-000000000000';
const pads = [
  { uid: 1, kind: 'pad', x: 0, y: 0, layerIds: [1], raw: { uuid: 'a' }, net: 'A' },
  { uid: 2, kind: 'pad', x: 1, y: 0, layerIds: [1], raw: { uuid: 'b' }, net: 'B' },
];
const located = { type: 'clearance', severity: 'error', layer: 'F.Cu',
  items: [{ pos: { x: 0, y: 0 } }, { pos: { x: 1, y: 0 } }] };
const exact = { ...located, items: [{ uuid: 'a' }, { uuid: 'b' }] };
const finding = { state: 'violation', aUid: 1, bUid: 2 };
test('只有本地报的接触对保留定位信息，明确网络桥也不自动免除', () => {
  const parsed = parseKiCadDrcReport({...REPORT, violations:[], unconnected_items:[]});
  const prims = pads.map(p=>({...p, padNumber:String(p.uid),
    raw:{...p.raw, component:'fp1',designator:'NT1',netTieGroups:['1, 2']}}));
  const run = () => compareWithKiCadDrc(parsed, {ir:{prims},sweep:{findings:[{...finding,state:'contact'}]}});
  const cmp = run();
  assert.deepEqual(cmp.contact.onlyOurs,['a|b']);
  const [detail]=cmp.unmatchedContactDetails;
  assert.deepEqual(detail.declaredTie.members,['1','2']);
  assert.deepEqual(detail.items[0].anchor,{x:0,y:0});
  prims[1].raw.component='fp2';
  assert.equal(run().unmatchedContactDetails[0].declaredTie,null);
  prims[1].raw.component='fp1';
  prims[1].padNumber='3';
  assert.equal(run().unmatchedContactDetails[0].declaredTie,null);
});
test('网络桥邻接要有组内同网脚，外部走线与同脚号异网都保持单方接触', () => {
  const parsed = parseKiCadDrcReport({...REPORT,violations:[],unconnected_items:[]});
  const prims = pads.map(p=>({...p, padNumber:String(p.uid),
    raw:{...p.raw, component:'fp1',designator:'NT1',netTieGroups:['1, 2']}}));
  prims.push({uid:3,kind:'track',net:'B',raw:{uuid:'c'}});
  const run=()=>compareWithKiCadDrc(parsed,{ir:{prims},sweep:{
    findings:[{aUid:3,bUid:1,state:'contact'},{aUid:1,bUid:2,state:'contact'}]}});
  const c=run(), [ext,inner]=c.unmatchedContactDetails;
  assert.deepEqual(c.contact.onlyOurs,['a|c','a|b']);
  assert.equal(ext.declaredTie,null);
  assert.equal(ext.relatedTies[0].peerUid,2);
  assert.ok(inner.declaredTie);
  prims[2].net='C';
  assert.equal(run().unmatchedContactDetails[0].relatedTies,undefined);
  prims[1].padNumber='1';
  const r=run();
  assert.deepEqual(r.unmatchedContactDetails[1].samePin,{component:'fp1',pad:'1'});
  assert.equal(r.unmatchedContactDetails[1].declaredTie,null);
  assert.equal(r.contact.onlyOurs.length,2);
  prims[1].raw.component='fp2';
  assert.equal(run().unmatchedContactDetails[1].samePin,undefined);
});
function comparePairs(violations, prims = pads, findings = [finding], fields = {}) {
  const parsed = parseKiCadDrcReport({ ...REPORT, unconnected_items: [], violations, ...fields });
  return compareWithKiCadDrc(parsed, { ir: { prims }, sweep: { findings } }).clearance;
}

test('位置补充：先消耗 UUID，双向支持单侧缺失、逆序和单位换算，独立于严格计数', () => {
  const reversed = { ...located, items: [{ pos: { x: 1 / 25.4, y: 0 } }, located.items[0]] };
  const result = comparePairs([reversed], pads, [finding], { coordinate_units: 'in' });
  assert.equal(result.rescuedByPos, 1);
  assert.equal(result.kicadUnpaired, 1);
  assert.equal(result.matched, 0);
  assert.deepEqual(result.onlyOurs, ['a|b']);
  const missing = pads.map(p => ({ ...p, raw: {} }));
  const withIds = { ...located, items: located.items.map((it, i) => ({ ...it, uuid: pads[i].raw.uuid })) };
  assert.equal(comparePairs([withIds], missing).rescuedByPos, 1);
  for (const rows of [[located, exact], [exact, located]]) {
    const cmp = comparePairs(rows);
    assert.equal(cmp.matched, 1);
    assert.equal(cmp.rescuedByPos, 0);
    assert.equal(cmp.kicadUnpaired, 1);
  }
});

test('位置补充：单项、多项、空值、冲突 UUID、图层或另一端不符均不得救回', () => {
  const [a, b] = located.items;
  const cases = [
    { items: [a] }, { items: [a, b, a] }, { items: [{ pos: { x: null, y: null } }, b] },
    { items: [{ pos: { x: '', y: false } }, b] }, { items: [a, { pos: { x: 99, y: 99 } }] },
    { items: [{ ...a, uuid: 'wrong' }, b] }, { layer: 'B.Cu' },
    { items: [{ ...a, uuid: 'a' }, { ...b, uuid: 'a' }] },
  ];
  for (const extra of cases) {
    assert.equal(comparePairs([{ ...located, ...extra }]).rescuedByPos, 0, JSON.stringify(extra));
  }
  assert.equal(comparePairs([located], pads, [finding], { coordinate_units: undefined }).rescuedByPos, 0);
});

test('位置补充：多对一和一对多都保留歧义，不依赖扫描顺序', () => {
  const many = comparePairs([located, located, located]);
  assert.equal(many.rescuedByPos, 0);
  assert.equal(many.ambiguousByPos, 3);
  const second = { ...finding, bUid: 3 };
  const overlapping = [...pads, { ...pads[1], uid: 3, raw: {} }];
  for (const findings of [[finding, second], [second, finding]]) {
    const cmp = comparePairs([located], overlapping, findings);
    assert.equal(cmp.rescuedByPos, 0);
    assert.equal(cmp.ambiguousByPos, 1);
  }
});

test('UUID 对照：确定层不符或原生直线坐标远离铜时拒配，未知层与封装锚点不硬判', () => {
  const far = { ...exact, items: [{ uuid: 'a', pos: { x: 90, y: 70 } }, { uuid: 'b' }] };
  const line = { ...pads[0], kind: 'track', raw: { uuid: 'a', from: 'kicad:segment' },
    points: [{ x: 0, y: 0 }, { x: 2, y: 0 }], width: 0.25 };
  for (const v of [{ ...exact, layer: 'B.Cu' }, far]) {
    const cmp = comparePairs([v], [line, pads[1]]);
    assert.equal(cmp.matched, 0);
    assert.equal(cmp.onlyKiCad.length, 1);
    assert.deepEqual(cmp.onlyOurs, ['a|b']);
    assert.equal(cmp.uuidEvidenceConflicts, 1);
    assert.equal(cmp.rescuedByPos, 0);
  }
  assert.equal(comparePairs([far]).matched, 1, '焊盘锚点可能使用封装坐标');
  assert.equal(comparePairs([{ ...exact, layer: '未识别层' }]).matched, 1);
  assert.equal(comparePairs([{ ...exact, layer: 'B.Cu' }], pads.map(p => ({ ...p, layerIds: [12] }))).matched, 1);
});

test('UUID 对照：重复对象对先分配有层限制的项，只消费一份对应证据', () => {
  const both = [...pads, ...pads.map(p => ({ ...p, uid: p.uid + 2, layerIds: [2] }))];
  const second = { ...finding, aUid: 3, bUid: 4 };
  const unknown = { ...exact, layer: '' };
  for (const rows of [[unknown, exact], [exact, unknown]]) {
    const cmp = comparePairs(rows, both, [finding, second]);
    assert.equal(cmp.matched, 2);
    assert.equal(cmp.onlyKiCad.length, 0);
  }
  const dup = comparePairs([exact, exact], both, [finding, second]);
  assert.equal(dup.matched, 1);
  assert.equal(dup.onlyKiCad.length, 1);
  assert.equal(dup.onlyOurs.length, 1);
});

test('未连接：无效板内 UUID、异网、单端及同一 UUID 跨网冲突均不能制造网络交集', () => {
  function check(prims, ids) {
    const parsed = parseKiCadDrcReport({ ...REPORT, violations: [], unconnected_items: [
      { type: 'unconnected_items', severity: 'error', items: ids.map(uuid => ({ uuid })) },
    ] });
    return compareWithKiCadDrc(parsed, { ir: { prims }, conn: { opens: [{ net: 'B' }] } }).unconnected;
  }
  const aliased = { ...pads[0], uid: 3, raw: { uuid: 'b' } };
  const named = { ...pads[1], uid: 4, raw: { uuid: 'c' } };
  for (const [prims, ids] of [
    [pads, ['a', 'b']], [pads, ['b']], [pads, ['missing', 'b']], [pads, ['b', 'b']],
    [[...pads, { ...named, raw: { uuid: NIL } }], [NIL, 'b']],
    [[...pads, aliased, named], ['b', 'c']], [[aliased, ...pads, named], ['b', 'c']],
  ]) {
    const result = check(prims, ids);
    assert.equal(result.both, 0);
    assert.equal(result.kicadNets, 0);
    assert.equal(result.kicadItemsWithoutKnownNet, 1);
  }
  assert.equal(check([...pads, named, { ...aliased, net: 'B' }], ['b', 'c']).both, 1);
});

test('报告边界：仅 10.0.9 的有效间距记录达到 499 条时提示疑似截断，计数不变', () => {
  function run(n, version = '10.0.9') {
    const violations = [
      ...Array(n).fill(exact), { ...exact, excluded: true }, { ...exact, severity: 'exclusion' },
      { ...exact, type: 'shorting_items' },
    ];
    return compareWithKiCadDrc(parseKiCadDrcReport({ ...REPORT, kicad_version: version, violations }),
      { ir: { prims: pads }, sweep: { findings: [finding] } });
  }
  assert.deepEqual(run(498).reportLimits, []);
  assert.deepEqual(run(499, '10.0.8').reportLimits, []);
  assert.deepEqual(run(510, '10.0.10').reportLimits, []);
  for (const n of [499, 500]) {
    const cmp = run(n);
    assert.equal(cmp.reportLimits.length, 1);
    assert.equal(cmp.reportLimits[0].name, 'clearance');
    assert.equal(cmp.reportLimits[0].observed, n);
    assert.match(cmp.reportLimits[0].message, /10\.0\.9.*疑似截断.*499/);
    assert.equal(cmp.clearance.kicad, n);
    assert.equal(cmp.clearance.matched, 1);
    assert.equal(cmp.clearance.onlyKiCad.length, n - 1);
    assert.equal(cmp.clearance.repeatedAfterMatch, n - 1);
    const lines = summarizeComparison(cmp);
    assert.equal(lines.length, 3);
    assert.match(lines[1], /完全相同.*疑似截断/);
  }
});

test('同对多报：整条原始记录一致才计入 repeatedAfterMatch，字段顺序无关', () => {
  const row = { ...exact, description: '间距', comment: '原始注释', pos: { x: 10, y: 5 },
    items: [{ uuid: 'a', description: 'A', pos: { x: 0, y: 0 } }, { uuid: 'b' }] };
  const { items, ...fields } = row;
  const records = [
    row, structuredClone(row), { items, ...fields },
    { ...row, layer: '另一层' }, { ...row, description: '其它间距' }, { ...row, pos: { x: 10, y: 6 } },
    { ...row, comment: '另一条注释' }, { ...row, items: [...items].reverse() },
    { ...row, items: [{ ...items[0], pos: { x: 0.1, y: 0 } }, items[1]] },
    { ...row, items: [{ ...items[0], description: '坐标相同，说明不同' }, items[1]] },
  ];
  const cmp = comparePairs(records);
  assert.equal(cmp.matched, 1);
  assert.equal(cmp.onlyKiCad.length, records.length - 1);
  assert.equal(cmp.repeatedAfterMatch, 2);
  assert.equal(comparePairs(records, pads, []).repeatedAfterMatch, 0, '没有严格匹配时不计入');
});

test('同对多报：两轴分别统计，每条未匹配项最多标记一次，不免除单方判词', () => {
  const contact = { ...exact, type: 'shorting_items' };
  const parsed = parseKiCadDrcReport({ ...REPORT, violations: [contact, contact, contact, exact, exact] });
  const hit = { ...finding, state: 'contact' };
  const cmp = compareWithKiCadDrc(parsed, { ir: { prims: pads }, sweep: { findings: [hit, hit] } });
  assert.equal(cmp.contact.matched, 2);
  assert.equal(cmp.contact.onlyKiCad.length, 1);
  assert.equal(cmp.contact.repeatedAfterMatch, 1);
  assert.equal(cmp.clearance.onlyKiCad.length, 2);
  assert.equal(cmp.clearance.repeatedAfterMatch, 0);
});

test('F177 挂接相同 UUID 的间距原文，保留原始几何、排除项及单方计数边界', () => {
  const parsed=parseKiCadDrcReport({...REPORT,unconnected_items:[],violations:[
    {...exact,description:'clearance 0.0000 mm'}, {...exact,excluded:true,description:'excluded'},
    {...exact,items:[{uuid:'a'},{uuid:'c'}],description:'another pair'},
  ]});
  const pending={...finding,state:'unresolved',unresolvedKind:'pour-geometry',geometryState:'contact'};
  const run=rows=>compareWithKiCadDrc(parsed,{ir:{prims:pads},sweep:{findings:rows}});
  const cmp=run([pending]);
  assert.deepEqual(cmp.contact.onlyOurs,['a|b']);
  assert.deepEqual(cmp.pendingPour[0].relatedClearance,['clearance 0.0000 mm']);
  assert.equal(cmp.clearance.onlyKiCad.length,2);
  assert.deepEqual(run([{...pending,geometryState:'safe'}]).pendingPour,[]);
  assert.deepEqual(run([pending,finding]).pendingPour[0].relatedClearance,[]);
});

function savedPair(check=()=>{}){
  const pad={uid:1,kind:'pad',layerIds:[12],net:'P',x:3,y:4,shapeMm:['ELLIPSE',1.6,1.6,0],padNumber:'5',
    rotation:0,approxErrMm:0,raw:{from:'kicad:pad',shape:'circle',designator:'J1',uuid:'pad-a'}};
  const fill={uid:2,kind:'pour',layerIds:[1],net:'P',geometrySource:'filled',approxErrMm:0,
    raw:{from:'kicad:filled_polygon',uuid:'zone-a'},poly:[{x:1,y:1},{x:6,y:1},{x:6,y:5},{x:1,y:5}]};
  const ir={channel:'kicad-offline',layers:[{id:1,kind:'copper'},{id:2,kind:'copper'}],prims:[pad,fill]};
  const row={type:'unconnected_items',severity:'error',items:[
    {uuid:'pad-a',pos:{x:3,y:4}},{uuid:'zone-a',pos:{x:74,y:91}}]};
  const conn={opens:[]};
  const input={...REPORT,violations:[],unconnected_items:[row]};
  check({ir,pad,fill,row,conn,input});
  return compareWithKiCadDrc(parseKiCadDrcReport(input),{sweep:{pairs:[]},ir,conn});
}

test('F203 原生缺连接与保存填充直接重叠时单列重铺线索，不抵消原始计数',()=>{
  for(const change of [()=>{},({row})=>row.items.reverse(),({input,row})=>{
    input.coordinate_units='mil';row.items[0].pos={x:3/0.0254,y:4/0.0254};
  }]){
    const cmp=savedPair(change);
    assert.deepEqual(cmp.unconnected.onlyKiCad,['P']);
    assert.equal(cmp.unconnected.kicadItems,1);
    assert.equal(cmp.savedFillContacts.length,1);
    assert.deepEqual(cmp.savedFillContacts.map(a=>[a.padUid,a.zoneUid,a.pin,a.layer]),[[1,2,'5',1]]);
    assert.match(summarizeComparison(cmp).join(' '),/J1\.5 .*副本重铺/);
  }
});

test('F203 层、位置、岛、网名或填充不一致时不给重铺归因，双方已报的断开仍保留',()=>{
  for(const change of [
    ({row})=>row.items[0].pos.x+=1,
    ({row})=>delete row.items[0].pos,
    ({pad})=>pad.layerIds=[2],
    ({pad})=>pad.padType='np_thru_hole',
    ({fill})=>fill.approxErrMm=6,
    ({row})=>row.layer='B.Cu',
    ({row})=>row.layer='invalid',
    ({conn})=>delete conn.opens,
    ({fill})=>fill.geometrySource='unknown',
    ({fill})=>fill.net='OTHER',
    ({fill})=>fill.poly.forEach(p=>p.x+=10),
    ({fill,ir})=>ir.prims.push({...fill,uid:3}),
    ({pad,ir})=>ir.prims.push({...pad,uid:3}),
    ({fill})=>fill.holes=[fill.poly],
    ({row})=>row.severity='exclusion',
    ({conn})=>conn.opens=[{net:'P'}],
  ]) assert.deepEqual(savedPair(change).savedFillContacts,[]);
});
