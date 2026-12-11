#!/usr/bin/env node
/**
 * 生成 `cases/case6-sch/project.epro2`：**合成**的原理图↔PCB 分歧夹具（几 KB）。
 *
 * 为什么需要它：`schematic` 的四条链路（位号 / 引脚编号 / 引脚网络 / 网络划分）此前只有单元级用例，
 * 而真正的风险在"整条链一起跑时数字是否还对"。这块夹具把**四类已知分歧**各放一处，
 * 谁改坏了哪一层，`copperledger cases` 立刻红：
 *
 *   1. **改名**：C1 的 2 脚，原理图叫 `GND_OLD`，PCB 叫 `GND`（同一根铜、两个名字）；
 *   2. **互换**：R2 的两脚，原理图 1=C / 2=B，PCB 1=B / 2=C；
 *   3. **漏件**：原理图有 D1，PCB 上没有；
 *   4. **匿名网**：U1 的 1、2 脚只用导线相连、没有网标，而 PCB 把它们分在 A 与 D 两个网络。
 *
 * 顺带覆盖两种"分裂归因"：`multi-label`（同名网 B 的两脚在 PCB 上是 B/C）与
 * `mixed-anonymous`（PCB 的 A 网同时挂着网名 A 和一段匿名体）。
 *
 * 用法：node tools/make-case6-sch.mjs [out.epro2]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeZip } from './make-fixture-epro2.mjs';

const rec = (type, id, body, ticket = 1) =>
  `{"type":"${type}","ticket":${ticket}${id === undefined ? '' : `,"id":${JSON.stringify(id)}`}}||${JSON.stringify(body)}|`;

const LAYERS = [
  rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top Layer', use: true }),
  rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
  rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline', use: true }),
];

const pad = (id, num, centerX) => rec('PAD', id, {
  netName: '', layerId: 12, num, centerX, centerY: 0, padAngle: 0,
  hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 },
  specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL',
});

/** 两脚封装（局部 ±100 mil） */
const FP2 = [
  rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'fp2p00000000000' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  ...LAYERS,
  pad('f1', '1', -100),
  pad('f2', '2', 100),
].join('\n');

/** 四脚封装（局部 -150 / -50 / 50 / 150 mil，模仿 SOP4） */
const FP4 = [
  rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'fp4p00000000000' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  ...LAYERS,
  pad('g1', '1', -150),
  pad('g2', '2', -50),
  pad('g3', '3', 50),
  pad('g4', '4', 150),
].join('\n');

/**
 * PCB：R1 / R2 / C1 / U1 四个器件（D1 故意不在板上）
 *   R1: 1=A 2=B      R2: 1=B 2=C      C1: 1=A 2=GND      U1: 1=A 2=D 3=X 4=X
 */
const PCB_DOC = [
  rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb0000000000001' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  ...LAYERS,
  ...['A', 'B', 'C', 'GND', 'X', 'D'].map((n) => rec('NET', `["NET","${n}"]`, {})),
  rec('META', 'META', { title: 'case6' }),
  rec('POLY', 'outline1', {
    layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE',
    path: ['R', 0, 1181.1, 787.4, 1181.1, 0, 0],
  }),
  // R1 (300,300)  R2 (300,600)  C1 (300,900)  U1 (600,600)
  rec('COMPONENT', 'cR1', { layerId: 1, x: 300, y: 300, angle: 0, locked: false, attrs: {} }),
  rec('ATTR', 'cR1f', { parentId: 'cR1', key: 'Footprint', value: 'fp2p00000000000' }),
  rec('ATTR', 'cR1d', { parentId: 'cR1', key: 'Designator', value: 'R1' }),
  rec('PAD_NET', '["PAD_NET","cR1","1","f1"]', { padNet: 'A', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","cR1","2","f2"]', { padNet: 'B', padLen: 0 }),

  rec('COMPONENT', 'cR2', { layerId: 1, x: 300, y: 600, angle: 0, locked: false, attrs: {} }),
  rec('ATTR', 'cR2f', { parentId: 'cR2', key: 'Footprint', value: 'fp2p00000000000' }),
  rec('ATTR', 'cR2d', { parentId: 'cR2', key: 'Designator', value: 'R2' }),
  rec('PAD_NET', '["PAD_NET","cR2","1","f1"]', { padNet: 'B', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","cR2","2","f2"]', { padNet: 'C', padLen: 0 }),

  rec('COMPONENT', 'cC1', { layerId: 1, x: 300, y: 900, angle: 0, locked: false, attrs: {} }),
  rec('ATTR', 'cC1f', { parentId: 'cC1', key: 'Footprint', value: 'fp2p00000000000' }),
  rec('ATTR', 'cC1d', { parentId: 'cC1', key: 'Designator', value: 'C1' }),
  rec('PAD_NET', '["PAD_NET","cC1","1","f1"]', { padNet: 'A', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","cC1","2","f2"]', { padNet: 'GND', padLen: 0 }),

  rec('COMPONENT', 'cU1', { layerId: 1, x: 600, y: 600, angle: 0, locked: false, attrs: {} }),
  rec('ATTR', 'cU1f', { parentId: 'cU1', key: 'Footprint', value: 'fp4p00000000000' }),
  rec('ATTR', 'cU1d', { parentId: 'cU1', key: 'Designator', value: 'U1' }),
  rec('PAD_NET', '["PAD_NET","cU1","1","g1"]', { padNet: 'A', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","cU1","2","g2"]', { padNet: 'D', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","cU1","3","g3"]', { padNet: 'X', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","cU1","4","g4"]', { padNet: 'X', padLen: 0 }),
].join('\n');

/**
 * 原理图页：R1(A/B)、R2(C/B ← 与 PCB 互换)、C1(A/GND_OLD ← 改名)、D1(只有原理图有)、
 * U1(1-2 匿名直连、3-4 标 X)
 */
const SCH_DOC = [
  rec('DOCHEAD', undefined, { docType: 'SCH_PAGE', uuid: 'schpage000000001' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  rec('META', 'META', { title: 'P1' }),
  // R1 at (100,100) → pins at (0,100) / (200,100)
  rec('COMPONENT', 'sR1', { x: 100, y: 100, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 'sR1d', { parentId: 'sR1', key: 'Designator', value: 'R1' }),
  rec('ATTR', 'sR1s', { parentId: 'sR1', key: 'Symbol', value: 'sym2p00000000000' }),
  rec('WIRE', 'wR1a', { groupId: '', locked: false, zIndex: 10 }),
  rec('LINE', 'lR1a', { lineGroup: 'wR1a', startX: 0, startY: 100, endX: -50, endY: 100 }),
  rec('ATTR', 'wR1an', { parentId: 'wR1a', key: 'NET', value: 'A' }),
  rec('WIRE', 'wR1b', { groupId: '', locked: false, zIndex: 11 }),
  rec('LINE', 'lR1b', { lineGroup: 'wR1b', startX: 200, startY: 100, endX: 250, endY: 100 }),
  rec('ATTR', 'wR1bn', { parentId: 'wR1b', key: 'NET', value: 'B' }),

  // R2 at (100,300) → pins (0,300) / (200,300)；原理图 1=C / 2=B（与 PCB 互换）
  rec('COMPONENT', 'sR2', { x: 100, y: 300, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 'sR2d', { parentId: 'sR2', key: 'Designator', value: 'R2' }),
  rec('ATTR', 'sR2s', { parentId: 'sR2', key: 'Symbol', value: 'sym2p00000000000' }),
  rec('WIRE', 'wR2a', { groupId: '', locked: false, zIndex: 12 }),
  rec('LINE', 'lR2a', { lineGroup: 'wR2a', startX: 0, startY: 300, endX: -50, endY: 300 }),
  rec('ATTR', 'wR2an', { parentId: 'wR2a', key: 'NET', value: 'C' }),
  rec('WIRE', 'wR2b', { groupId: '', locked: false, zIndex: 13 }),
  rec('LINE', 'lR2b', { lineGroup: 'wR2b', startX: 200, startY: 300, endX: 250, endY: 300 }),
  rec('ATTR', 'wR2bn', { parentId: 'wR2b', key: 'NET', value: 'B' }),

  // C1 at (100,500) → pins (0,500) / (200,500)；2 脚叫 GND_OLD（PCB 叫 GND）
  rec('COMPONENT', 'sC1', { x: 100, y: 500, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 'sC1d', { parentId: 'sC1', key: 'Designator', value: 'C1' }),
  rec('ATTR', 'sC1s', { parentId: 'sC1', key: 'Symbol', value: 'sym2p00000000000' }),
  rec('WIRE', 'wC1a', { groupId: '', locked: false, zIndex: 14 }),
  rec('LINE', 'lC1a', { lineGroup: 'wC1a', startX: 0, startY: 500, endX: -50, endY: 500 }),
  rec('ATTR', 'wC1an', { parentId: 'wC1a', key: 'NET', value: 'A' }),
  rec('WIRE', 'wC1b', { groupId: '', locked: false, zIndex: 15 }),
  rec('LINE', 'lC1b', { lineGroup: 'wC1b', startX: 200, startY: 500, endX: 250, endY: 500 }),
  rec('ATTR', 'wC1bn', { parentId: 'wC1b', key: 'NET', value: 'GND_OLD' }),

  // D1 只在原理图里
  rec('COMPONENT', 'sD1', { x: 100, y: 700, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 'sD1d', { parentId: 'sD1', key: 'Designator', value: 'D1' }),
  rec('ATTR', 'sD1s', { parentId: 'sD1', key: 'Symbol', value: 'sym2p00000000000' }),

  // U1 at (600,600) 四脚 → (450,600) (550,600) (650,600) (750,600)
  rec('COMPONENT', 'sU1', { x: 600, y: 600, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 'sU1d', { parentId: 'sU1', key: 'Designator', value: 'U1' }),
  rec('ATTR', 'sU1s', { parentId: 'sU1', key: 'Symbol', value: 'sym4p00000000000' }),
  // 1-2 脚之间一根线，没有网标 → 匿名连通体（PCB 上是 A 与 D）
  rec('WIRE', 'wU1anon', { groupId: '', locked: false, zIndex: 16 }),
  rec('LINE', 'lU1anon', { lineGroup: 'wU1anon', startX: 450, startY: 600, endX: 550, endY: 600 }),
  // 3-4 脚标 X
  rec('WIRE', 'wU1x', { groupId: '', locked: false, zIndex: 17 }),
  rec('LINE', 'lU1x', { lineGroup: 'wU1x', startX: 650, startY: 600, endX: 750, endY: 600 }),
  rec('ATTR', 'wU1xn', { parentId: 'wU1x', key: 'NET', value: 'X' }),
].join('\n');

const SYM2 = [
  rec('DOCHEAD', undefined, { docType: 'SYMBOL', uuid: 'sym2p00000000000' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  rec('PART', '0.1', { BBOX: [-0.5, -50.5, 140.5, 0.5], title: '0.1' }),
  rec('PIN', 'p1', { partId: '0.1', x: -100, y: 0, length: 10, rotation: 0, display: true, pinShape: 'NONE' }),
  rec('ATTR', 'p1n', { parentId: 'p1', key: 'Pin Number', value: '1' }),
  rec('PIN', 'p2', { partId: '0.1', x: 100, y: 0, length: 10, rotation: 180, display: true, pinShape: 'NONE' }),
  rec('ATTR', 'p2n', { parentId: 'p2', key: 'Pin Number', value: '2' }),
].join('\n');

const SYM4 = [
  rec('DOCHEAD', undefined, { docType: 'SYMBOL', uuid: 'sym4p00000000000' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  rec('PART', '0.1', { BBOX: [-0.5, -150.5, 150.5, 0.5], title: '0.1' }),
  ...[-150, -50, 50, 150].flatMap((x, i) => [
    rec('PIN', `q${i + 1}`, { partId: '0.1', x, y: 0, length: 10, rotation: i < 2 ? 0 : 180, display: true, pinShape: 'NONE' }),
    rec('ATTR', `q${i + 1}n`, { parentId: `q${i + 1}`, key: 'Pin Number', value: String(i + 1) }),
  ]),
].join('\n');

export function buildEpru() {
  return [FP2, FP4, PCB_DOC, SCH_DOC, SYM2, SYM4].join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const out = resolve(process.argv[2] ?? 'cases/case6-sch/project.epro2');
  const epru = buildEpru();
  const zip = makeZip([
    { name: 'project2.json', data: Buffer.from(JSON.stringify({ title: 'case6-sch', cbb_project: false, editorVersion: '4.1.123' }, null, 2), 'utf8') },
    { name: 'case6.epru', data: Buffer.from(epru, 'utf8') },
  ]);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, zip);
  console.log(`写出 ${out}（${zip.length} 字节，记录流 ${Buffer.byteLength(epru)} 字节）`);
}