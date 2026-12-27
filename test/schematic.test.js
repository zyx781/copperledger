/**
 * 原理图 ↔ PCB 器件级一致性（位号集合）的测试。
 *
 * 这条链的关键不在"能跑"，而在三件事：
 *   1. 原理图侧的多单元符号（CPU1 拆成几个单元）不能算重复位号 —— H610 上实测有 4 个；
 *   2. 读不到位号必须是 unknown，不能当成 pass；
 *   3. 合成夹具（1 KB .epro2）能端到端跑通：读 zip → 切文档 → 抽 SCH 位号 → 与 PCB 比。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readProjectFile, indexDocs } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { extractSchParts, extractSymbolPins } from '../src/ir/schdoc.js';
import { buildSheetNets, buildProjectNets, pinPoint } from '../src/ir/schnet.js';
import { compareDesignators, comparePinNumbers, comparePinNets, comparePinConnectivity, applyReuseBlockCaveat } from '../src/verdict/schematic.js';
import { cmdSchematic, chooseBoardDoc } from '../src/cli/schematic.js';

const ROOT = resolve(import.meta.dirname, '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'mini.epro2');

const schDocs = (comps) => [{
  docType: 'SCH_PAGE',
  uuid: 'p1',
  records: [
    { hdr: { type: 'META' }, body: { title: 'P1' } },
    ...comps.flatMap(([id, attrs]) => [
      { hdr: { type: 'COMPONENT', id }, body: {} },
      ...attrs.map(([k, v], i) => ({ hdr: { type: 'ATTR' }, body: { parentId: id, key: k, value: v } })),
    ]),
  ],
}];

test('extractSchParts：位号、电源符号、页信息、网标各自分开', () => {
  const docs = schDocs([
    ['c1', [['Designator', 'R1'], ['Name', '10k'], ['PCB Footprint', '0402'], ['NET', 'A']]],
    ['c2', [['Name', 'GND'], ['NET', 'GND']]],
  ]);
  const r = extractSchParts(docs);
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0].designator, 'R1');
  assert.equal(r.parts[0].name, '10k');
  assert.equal(r.parts[0].footprint, '0402');
  assert.equal(r.parts[0].page, 'P1');
  assert.equal(r.symbols.length, 1);
  assert.equal(r.symbols[0].name, 'GND');
  assert.equal(r.pages.length, 1);
  assert.equal(r.pages[0].netLabels, 2);
});

test('extractSchParts：没有 SCH_PAGE 时给 note，不说"一致"', () => {
  const r = extractSchParts([{ docType: 'PCB', uuid: 'x', records: [] }]);
  assert.equal(r.parts.length, 0);
  assert.ok(r.notes.some((m) => m.includes('没有 SCH_PAGE')));
});

test('compareDesignators：集合相同 → pass', () => {
  const r = compareDesignators([{ designator: 'R1' }, { designator: 'C2' }], [{ designator: 'r1' }, { designator: 'C2' }]);
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.missingInPcb, []);
  assert.deepEqual(r.missingInSch, []);
});

test('compareDesignators：两侧缺件都要点名，且方向不能反', () => {
  const r = compareDesignators(
    [{ designator: 'R1' }, { designator: 'R2' }],
    [{ designator: 'R1' }, { designator: 'C9' }],
  );
  assert.equal(r.verdict, 'mismatch');
  assert.deepEqual(r.missingInPcb, ['C9'], '原理图有、PCB 没有');
  assert.deepEqual(r.missingInSch, ['R2'], 'PCB 有、原理图没有');
});

test('compareDesignators：PCB 侧位号重复是真问题；原理图侧多单元符号不是', () => {
  const dupPcb = compareDesignators([{ designator: 'R1' }, { designator: 'R1' }], [{ designator: 'R1' }]);
  assert.equal(dupPcb.verdict, 'mismatch');
  assert.deepEqual(dupPcb.duplicates.pcb, ['R1']);

  const units = compareDesignators(
    [{ designator: 'CPU1' }],
    [{ designator: 'CPU1' }, { designator: 'CPU1' }, { designator: 'CPU1' }],
  );
  assert.equal(units.verdict, 'pass');
  assert.deepEqual(units.multiUnit, ['CPU1']);
  assert.match(units.notes.join(' '), /多单元符号/);
});

test('compareDesignators：一侧为空 → unknown（不是 pass）', () => {
  assert.equal(compareDesignators([], [{ designator: 'R1' }]).verdict, 'unknown');
  assert.equal(compareDesignators([{ designator: 'R1' }], []).verdict, 'unknown');
});

test('端到端：1 KB 合成 .epro2 里原理图 R1 与 PCB R1 一致', () => {
  const proj = readProjectFile(FIXTURE);
  const { map } = indexDocs(proj.docs);
  const { board } = docToBoard(pickBoardDoc(proj.docs), map, { project: proj.title });
  const sch = extractSchParts(proj.docs);

  assert.ok(Array.isArray(board.components) && board.components.length === 1, 'PCB 侧应有 1 个器件实例');
  assert.equal(board.components[0].designator, 'R1');
  const r = compareDesignators(board.components, sch.parts, { schPages: sch.pages.length });
  assert.equal(r.verdict, 'pass', r.notes.join('; '));
  assert.equal(sch.symbols.length, 1, 'GND 电源符号不应进位号集合');

  // 引脚编号：符号两脚（1/2）↔ 封装两焊盘（1/2）
  const pins = comparePinNumbers(board.prims, sch.parts, extractSymbolPins(proj.docs));
  assert.equal(pins.verdict, 'pass');
  assert.equal(pins.compared, 1);
  assert.equal(pins.mismatch, 0);
});

test('comparePinNumbers：符号脚数 ≠ 焊盘数要报，方向要说清（缺脚 / 多脚）', () => {
  const pads = [
    { kind: 'pad', padNumber: '1', net: 'A', raw: { designator: 'U1' } },
    { kind: 'pad', padNumber: '2', net: 'B', raw: { designator: 'U1' } },
  ];
  const sym = new Map([['sym1', [{ number: '1' }, { number: '2' }, { number: '3' }]]]);
  const r = comparePinNumbers(pads, [{ designator: 'U1', symbolUuid: 'sym1' }], sym);
  assert.equal(r.verdict, 'mismatch');
  assert.deepEqual(r.rows[0].missingPads, ['3'], '符号有、焊盘无');

  const sym2 = new Map([['sym1', [{ number: '1' }]]]);
  const r2 = comparePinNumbers(pads, [{ designator: 'U1', symbolUuid: 'sym1' }], sym2);
  assert.deepEqual(r2.rows[0].extraPads, ['2'], '焊盘有、符号无');
});

test('comparePinNumbers：无网络焊盘（机械/安装孔）不多报', () => {
  const pads = [
    { kind: 'pad', padNumber: '1', net: 'A', raw: { designator: 'J1' } },
    { kind: 'pad', padNumber: '2', net: 'B', raw: { designator: 'J1' } },
    // 机械焊盘：编号 3、没有网络、符号上没有对应脚
    { kind: 'pad', padNumber: '3', net: '', raw: { designator: 'J1' } },
  ];
  const sym = new Map([['s', [{ number: '1' }, { number: '2' }]]]);
  const r = comparePinNumbers(pads, [{ designator: 'J1', symbolUuid: 's' }], sym);
  assert.equal(r.verdict, 'pass', r.notes.join('; '));
  assert.equal(r.rows[0].toleratedNoNet, 1);
  assert.equal(r.noNetPads, 1);
});

test('comparePinNumbers：一侧空 → unknown（不据此说一致）', () => {
  assert.equal(comparePinNumbers([], [{ designator: 'U1', symbolUuid: 's' }], new Map([['s', [{ number: '1' }]]])).verdict, 'unknown');
  assert.equal(comparePinNumbers([{ kind: 'pad', padNumber: '1', net: 'A', raw: { designator: 'U1' } }], [{ designator: 'U1' }], new Map()).verdict, 'unknown');
});

const pageDoc = (wires, comp = { x: 100, y: 100, rotation: 0, mirror: false }) => ({
  docType: 'SCH_PAGE',
  uuid: 'pg',
  records: [
    { hdr: { type: 'COMPONENT', id: 'c1' }, body: comp },
    { hdr: { type: 'ATTR' }, body: { parentId: 'c1', key: 'Designator', value: 'R1' } },
    { hdr: { type: 'ATTR' }, body: { parentId: 'c1', key: 'Symbol', value: 'sym' } },
    ...wires.flatMap((w, i) => [
      { hdr: { type: 'WIRE', id: `w${i}` }, body: {} },
      { hdr: { type: 'LINE' }, body: { lineGroup: `w${i}`, startX: w.x1, startY: w.y1, endX: w.x2, endY: w.y2 } },
      ...(w.net ? [{ hdr: { type: 'ATTR' }, body: { parentId: `w${i}`, key: 'NET', value: w.net } }] : []),
    ]),
  ],
});
const SYM = new Map([['sym', [{ number: '1', x: -100, y: 0 }, { number: '2', x: 100, y: 0 }]]]);

test('引脚变换（F78）：镜像取局部 x 负号，再旋转 −rotation', () => {
  const p = pinPoint({ x: 0, y: 0, rotation: 90, mirror: true }, { x: 100, y: 0 });
  assert.ok(Math.abs(p.x - 0) < 1e-9 && Math.abs(p.y - 100) < 1e-9, JSON.stringify(p));
  const q = pinPoint({ x: 100, y: 100, rotation: 0, mirror: false }, { x: -100, y: 0 });
  assert.deepEqual(q, { x: 0, y: 100 });
});

test('页内网络 v0：导线端点接引脚 + 网标 → 引脚拿到网名', () => {
  const page = pageDoc([
    { x1: 0, y1: 100, x2: -50, y2: 100, net: 'A' },
    { x1: 200, y1: 100, x2: 250, y2: 100, net: 'B' },
  ]);
  const r = buildSheetNets(page, SYM);
  const byNum = new Map(r.pins.map((p) => [p.pinNumber, p]));
  assert.equal(byNum.get('1').name, 'A');
  assert.equal(byNum.get('2').name, 'B');
  assert.equal(r.stats.namedPins, 2);
});

test('页内网络：没网名的导线算 unnamed，不硬塞一个名字', () => {
  const page = pageDoc([
    { x1: 0, y1: 100, x2: -50, y2: 100, net: 'A' },
    { x1: 200, y1: 100, x2: 250, y2: 100 },
  ]);
  const r = buildSheetNets(page, SYM);
  const p2 = r.pins.find((p) => p.pinNumber === '2');
  assert.equal(p2.name, null);
  assert.equal(p2.reason, 'unnamed');
});

test('页内网络 v0：同一连通体上两个网名 → label-conflict，不挑一个', () => {
  // 两段线共端点，各自带 A / B
  const page = pageDoc([
    { x1: 0, y1: 100, x2: -50, y2: 100, net: 'A' },
    { x1: 0, y1: 100, x2: 0, y2: 50, net: 'B' },
  ]);
  const r = buildSheetNets(page, SYM);
  const p1 = r.pins.find((p) => p.pinNumber === '1');
  assert.equal(p1.name, null);
  assert.equal(p1.reason, 'label-conflict');
  assert.deepEqual(p1.labels.sort(), ['A', 'B']);
});

test('comparePinNets：一致/不一致/未标注分别计数', () => {
  const pads = [
    { kind: 'pad', padNumber: '1', net: 'A', raw: { designator: 'R1' } },
    { kind: 'pad', padNumber: '2', net: 'B', raw: { designator: 'R1' } },
  ];
  const ok = comparePinNets(pads, [
    { designator: 'R1', pinNumber: '1', name: 'A' },
    { designator: 'R1', pinNumber: '2', name: 'B' },
  ]);
  assert.equal(ok.verdict, 'pass');
  assert.equal(ok.compared, 2);

  const bad = comparePinNets(pads, [
    { designator: 'R1', pinNumber: '1', name: 'A' },
    { designator: 'R1', pinNumber: '2', name: 'A' },
  ]);
  assert.equal(bad.verdict, 'mismatch');
  assert.equal(bad.rows[0].pinNumber, '2');
  assert.equal(bad.rows[0].pcbNet, 'B');

  const unl = comparePinNets(pads, [
    { designator: 'R1', pinNumber: '1', name: 'A' },
    { designator: 'R1', pinNumber: '2', name: null, reason: 'unnamed' },
  ]);
  assert.equal(unl.compared, 1);
  assert.equal(unl.unlabeled, 1);
});

test('引脚落在某段线内部：默认不认（F82），显式 contacts:"pin" 才认', () => {
  // 一段横线 y=100 从 x=-50 拉到 250；两个引脚分别在 (0,100) 与 (200,100)，都在这段线的**内部**。
  // EasyEDA 在真接线时会在线与引脚/线端相交处拆分线段（顶点共享），所以默认口径不认中段接触。
  const page = pageDoc([{ x1: -50, y1: 100, x2: 250, y2: 100, net: 'BUS' }]);
  const def = buildSheetNets(page, SYM);
  assert.equal(def.pins.find((p) => p.pinNumber === '1').reason, 'unattached');

  const pin = buildSheetNets(page, SYM, { contacts: 'pin' });
  assert.equal(pin.pins.find((p) => p.pinNumber === '1').name, 'BUS');
  assert.equal(pin.pins.find((p) => p.pinNumber === '2').name, 'BUS');
});

test('线端压在另一段中段（没有共享端点）：contacts:"all" 下才并成一个网', () => {
  const page = pageDoc([
    { x1: -50, y1: 100, x2: 250, y2: 100, net: 'X' },
    { x1: 0, y1: 100, x2: 0, y2: 50 }, // 端点 (0,100) 落在上一段内部
    { x1: 0, y1: 50, x2: 0, y2: 0, net: 'Y' },
  ]);
  const r = buildSheetNets(page, SYM, { contacts: 'all' });
  const p1 = r.pins.find((p) => p.pinNumber === '1');
  assert.equal(p1.reason, 'label-conflict');
  assert.deepEqual(p1.labels.sort(), ['X', 'Y']);
  assert.ok(r.stats.midContacts >= 1, '应当记录了中段接触');
});

test('悬空端：匿名网区分"引脚直连"与"线端悬空"', () => {
  // 引脚 2 的线另一端 (250,100) 谁也不接 → openEnds=1
  const dangling = buildSheetNets(pageDoc([{ x1: 200, y1: 100, x2: 250, y2: 100 }]), SYM);
  assert.equal(dangling.pins.find((p) => p.pinNumber === '2').openEnds, 1);
  assert.equal(dangling.stats.unnamedOpenPins, 1);

  // 两脚直连的匿名网：没有悬空端
  const direct = buildSheetNets(pageDoc([{ x1: 0, y1: 100, x2: 200, y2: 100 }]), SYM);
  assert.equal(direct.pins.find((p) => p.pinNumber === '1').openEnds, 0);
  assert.equal(direct.stats.unnamedOpenPins, 0);
  assert.equal(direct.pins.find((p) => p.pinNumber === '2').reason, 'unnamed');
});

test('项目级网络（F79）：同名网标跨页合并；关掉 globalLabels 退回页内语义', () => {
  const mk = (uuid) => ({
    docType: 'SCH_PAGE',
    uuid,
    records: [
      { hdr: { type: 'COMPONENT', id: 'c' }, body: { x: 100, y: 100, rotation: 0, mirror: false } },
      { hdr: { type: 'ATTR' }, body: { parentId: 'c', key: 'Designator', value: 'R1' } },
      { hdr: { type: 'ATTR' }, body: { parentId: 'c', key: 'Symbol', value: 'sym' } },
      { hdr: { type: 'WIRE', id: 'w' }, body: {} },
      { hdr: { type: 'LINE' }, body: { lineGroup: 'w', startX: 0, startY: 100, endX: -50, endY: 100 } },
      { hdr: { type: 'ATTR' }, body: { parentId: 'w', key: 'NET', value: 'GND' } },
    ],
  });
  const g = buildProjectNets([mk('p1'), mk('p2')], SYM);
  assert.equal(g.stats.nets, 1);
  assert.equal(g.stats.multiPageNets, 1);
  assert.deepEqual(g.nets[0].pages, ['p1', 'p2']);
  assert.equal(g.nets[0].pinCount, 2);

  const local = buildProjectNets([mk('p1'), mk('p2')], SYM, { globalLabels: false });
  assert.equal(local.stats.nets, 2, '页内语义下同名网标是两个网络');
  assert.equal(local.stats.multiPageNets, 0);
});

test('comparePinConnectivity：划分一致 → pass；两个方向的分裂都要点出来', () => {
  const pads = [
    { kind: 'pad', padNumber: '1', net: 'A', raw: { designator: 'U1' } },
    { kind: 'pad', padNumber: '2', net: 'A', raw: { designator: 'U1' } },
    { kind: 'pad', padNumber: '3', net: 'B', raw: { designator: 'U1' } },
  ];
  const ok = comparePinConnectivity(pads, [
    { designator: 'U1', pinNumber: '1', netId: 'N:A' },
    { designator: 'U1', pinNumber: '2', netId: 'N:A' },
    { designator: 'U1', pinNumber: '3', netId: 'N:B' },
  ]);
  assert.equal(ok.verdict, 'pass');
  assert.equal(ok.schNets, 2);
  assert.equal(ok.pcbNets, 2);

  // 原理图把 1、2、3 连成一个匿名连通体，PCB 上是 A/B 两个网络
  const schSplit = comparePinConnectivity(pads, [
    { designator: 'U1', pinNumber: '1', netId: 'G1' },
    { designator: 'U1', pinNumber: '2', netId: 'G1' },
    { designator: 'U1', pinNumber: '3', netId: 'G1' },
  ]);
  assert.equal(schSplit.verdict, 'mismatch');
  assert.equal(schSplit.schSplit.length, 1);
  assert.deepEqual(schSplit.schSplit[0].pcbNets, ['A', 'B']);

  // PCB 把 1、2 连在一起，原理图上却是两个连通体
  const pcbSplit = comparePinConnectivity(pads, [
    { designator: 'U1', pinNumber: '1', netId: 'G1' },
    { designator: 'U1', pinNumber: '2', netId: 'G2' },
    { designator: 'U1', pinNumber: '3', netId: 'G3' },
  ]);
  assert.equal(pcbSplit.verdict, 'mismatch');
  assert.equal(pcbSplit.pcbSplit.length, 1);
  assert.equal(pcbSplit.pcbSplit[0].pcbNet, 'A');

  assert.equal(comparePinConnectivity([], []).verdict, 'unknown');
});

test('中段接触（F82）：默认只认端点重合，显式 contacts 才把"压在段中"当连通', () => {
  const page = pageDoc([
    { x1: -50, y1: 100, x2: 250, y2: 100, net: 'X' }, // 穿过两个引脚，但没有共享顶点
    { x1: 0, y1: 50, x2: 0, y2: 0, net: 'Y' },        // 与引脚无关的第二段
  ]);
  const def = buildSheetNets(page, SYM);
  assert.equal(def.pins.find((p) => p.pinNumber === '1').reason, 'unattached');
  assert.equal(def.stats.midContacts, 0);

  const all = buildSheetNets(page, SYM, { contacts: 'all' });
  assert.ok(all.stats.midContacts >= 2);
  assert.equal(all.pins.find((p) => p.pinNumber === '1').name, 'X');
  assert.equal(all.pins.find((p) => p.pinNumber === '2').name, 'X');
});

test('选板（F81）：按位号命中率挑板，且要求命中率 ≥90% 且领先次优 ≥10 个百分点', () => {
  const boardDoc = (uuid, designators) => ({
    docType: 'PCB',
    uuid,
    records: designators.flatMap((d, i) => [
      { hdr: { type: 'COMPONENT', id: `${uuid}-c${i}` }, body: {} },
      { hdr: { type: 'ATTR' }, body: { parentId: `${uuid}-c${i}`, key: 'Designator', value: d } },
    ]),
  });
  const sch = ['R1', 'R2', 'C1', 'C2', 'C3'].map((designator) => ({ designator }));

  const clear = chooseBoardDoc([boardDoc('A', ['R1', 'R2', 'C1', 'C2', 'C3']), boardDoc('B', ['X1'])], sch);
  assert.equal(clear.mode, 'scored');
  assert.equal(clear.chosen.uuid, 'A');
  assert.equal(clear.best.matched, 5);

  // 并列（两块板都是同样 5 个位号）→ ambiguous，不挑
  const tie = chooseBoardDoc([boardDoc('A', ['R1', 'R2', 'C1', 'C2', 'C3']), boardDoc('B', ['R1', 'R2', 'C1', 'C2', 'C3'])], sch);
  assert.equal(tie.mode, 'ambiguous');
  assert.equal(tie.chosen, null);

  // 最高只有 3/5 → weak（不够确定）
  const weak = chooseBoardDoc([boardDoc('A', ['R1', 'R2', 'C1']), boardDoc('B', ['R9'])], sch);
  assert.equal(weak.mode, 'weak');
  assert.equal(weak.chosen, null);
});

test('分裂归因（F85）：同一铜网两个名字 / 网名+匿名体 / 全匿名 要分开报', () => {
  const pads = [
    { kind: 'pad', padNumber: '1', net: 'N1', raw: { designator: 'U1' } },
    { kind: 'pad', padNumber: '2', net: 'N1', raw: { designator: 'U1' } },
    { kind: 'pad', padNumber: '3', net: 'N1', raw: { designator: 'U1' } },
  ];
  // 两个不同网名落在同一个 PCB 网络上 → multi-label
  const multi = comparePinConnectivity(pads, [
    { designator: 'U1', pinNumber: '1', netId: 'N:OLD_NAME' },
    { designator: 'U1', pinNumber: '2', netId: 'N:NEW_NAME' },
    { designator: 'U1', pinNumber: '3', netId: 'G-abc' },
  ]);
  assert.equal(multi.verdict, 'mismatch');
  assert.equal(multi.splitKinds.multiLabel, 1);
  assert.equal(multi.splitKinds.mixedAnonymous, 0);
  assert.deepEqual(multi.pcbSplit[0].names.sort(), ['NEW_NAME', 'OLD_NAME']);
  assert.equal(multi.pcbSplit[0].anonymous, 1);

  // 只有匿名体 + 一个网名 → mixed-anonymous
  const mixed = comparePinConnectivity(pads, [
    { designator: 'U1', pinNumber: '1', netId: 'N:VCC' },
    { designator: 'U1', pinNumber: '2', netId: 'G-a' },
    { designator: 'U1', pinNumber: '3', netId: 'G-b' },
  ]);
  assert.equal(mixed.splitKinds.mixedAnonymous, 1);
  assert.equal(mixed.pcbSplit[0].kind, 'mixed-anonymous');

  // 全匿名 → anonymous-only
  const anon = comparePinConnectivity(pads, [
    { designator: 'U1', pinNumber: '1', netId: 'G-a' },
    { designator: 'U1', pinNumber: '2', netId: 'G-b' },
  ]);
  assert.equal(anon.splitKinds.anonymousOnly, 1);
  assert.equal(anon.pcbSplit[0].kind, 'anonymous-only');
});

test('ELE_PLACEHOLDER / Reuse Block 不是层次块（F85）：不再据此降级', () => {
  // 真实工程里 Block 相关属性全是空的（三块板非空计数 0）；这里钉住"函数的入口已被封掉"，
  // 防止有人再把"复用块未展开"当成免责理由接回来。
  assert.throws(() => applyReuseBlockCaveat({ verdict: 'mismatch', schSplit: [], pcbSplit: [] }, 728), /已废弃/);
});

test('CLI：夹具返回 0；不存在的文件返回 2', () => {
  const log = console.log;
  const err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    assert.equal(cmdSchematic([FIXTURE]), 0);
    assert.equal(cmdSchematic([join(ROOT, 'test', 'fixtures', '__nope__.epro2')]), 2);
    assert.equal(cmdSchematic([]), 2);
  } finally {
    console.log = log;
    console.error = err;
  }
});
test('F209 原理图选板跳过位号完全命中但已删除的 PCB', () => {
  const doc = { docType: 'PCB', uuid: 'old', records: [
    { hdr: { type: 'COMPONENT', id: 'c' }, body: {} },
    { hdr: { type: 'ATTR' }, body: { parentId: 'c', key: 'Designator', value: 'U1' } },
    { hdr: { type: 'DELETE_DOC' }, body: { isDelete: true } },
  ] };
  const sch = [{ designator: 'U1' }];
  const current = { docType: 'PCB', uuid: 'live', records: [] };
  assert.deepEqual(chooseBoardDoc([doc, current], sch).candidates.map(t => t.uuid), ['live']);
  assert.equal(chooseBoardDoc([doc], sch).chosen, null);
});
