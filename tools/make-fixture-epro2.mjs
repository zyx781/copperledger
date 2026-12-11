#!/usr/bin/env node
/**
 * 生成一个**合成**的 `.epro2` 夹具（几 KB），用来端到端覆盖离线通道：
 *
 *   文件（zip） → .epru 记录流 → 文档切分 → 封装实例化 → IR
 *
 * 为什么需要它：`cases/case2-sic` 用的是提交好的 IR，而"读 zip、切记录、实例化封装"
 * 这条链此前只在手工跑过。合成夹具让 CI 每次都走完整条链，且不含任何真实工程内容。
 *
 * 内容（刻意选了四种容易出错的几何）：
 *   - 板框：一条矩形闭合折线（20 × 30 mm）
 *   - 封装：两脚 ELLIPSE，局部坐标 ±100 mil
 *   - 器件：一个放在 (500,600) mil、角度 0、顶层
 *   - 走线：两条，各连一个焊盘
 *   - 覆铜：net A 的一块填充铜，**中间挖一个洞正好套住 net B 的焊盘与走线**（反焊盘）
 *
 * 注意（R07 的教训）：net B 的走线必须**整条**落在洞里。真实设计里覆铜会给
 * 异网走线留一整条 clearance 通道；如果夹具只把焊盘套住、让走线穿出洞边界，
 * 那在"填充铜按真实几何合并"的规则下就是一条真短路——夹具本身不自洽。
 *
 * 用法：
 *   node tools/make-fixture-epro2.mjs            # 写到 test/fixtures/mini.epro2
 *   node tools/make-fixture-epro2.mjs out.epro2  # 或指定路径
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';

// ---------- CRC32（zip 必需，表驱动） ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 最小 zip 写入器（deflate 或 store）。
 * @param {{name:string, data:Buffer}[]} entries
 * @param {{method?:0|8}} [opts]
 */
export function makeZip(entries, opts = {}) {
  const method = opts.method ?? 8;
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = e.data;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);        // version needed
    local.writeUInt16LE(0x0800, 6);    // UTF-8 名字
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);        // time
    local.writeUInt16LE(0x21, 12);     // date（1980-01-01，确定性输出）
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);          // version made by
    cen.writeUInt16LE(20, 6);          // version needed
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);          // extra
    cen.writeUInt16LE(0, 32);          // comment
    cen.writeUInt16LE(0, 34);          // disk
    cen.writeUInt16LE(0, 36);          // internal attrs
    cen.writeUInt32LE(0, 38);          // external attrs
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const cenBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cenBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, cenBuf, eocd]);
}

// ---------- 记录流 ----------
/** 一行记录：外壳 || 载荷 |（DOCHEAD 不带 id） */
const rec = (type, id, body, ticket = 1) =>
  `{"type":"${type}","ticket":${ticket}${id === undefined ? '' : `,"id":${JSON.stringify(id)}`}}||${JSON.stringify(body)}|`;

const LAYERS = [
  rec('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top Layer', use: true }),
  rec('LAYER', '["LAYER",2]', { layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true }),
  rec('LAYER', '["LAYER",11]', { layerType: 'OUTLINE', layerName: 'Board Outline', use: true }),
];

/** 两脚封装：局部坐标 ±100 mil，圆盘 40 mil */
const FOOTPRINT_DOC = [
  rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'fp00000000000001' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  ...LAYERS,
  rec('PAD', 'f1', {
    netName: '', layerId: 12, num: '1', centerX: -100, centerY: 0, padAngle: 0,
    hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 },
    specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL',
  }),
  rec('PAD', 'f2', {
    netName: '', layerId: 12, num: '2', centerX: 100, centerY: 0, padAngle: 0,
    hole: null, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 },
    specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL',
  }),
].join('\n');

/**
 * PCB 文档。
 * - 板框 0..787.4 × 0..1181.1 mil（= 20 × 30 mm）
 * - 器件在 (500,600) mil，两脚落在 (400,600) 与 (600,600)
 * - net A 走线从 (400,600) 往左；net B 走线从 (600,600) 往右，**止于洞内 (640,600)**
 * - 覆铜 net A：外壳 100..700 × 100..1100 mil，洞 550..650 × 550..650（10mil 单位：55..65）
 */
const PCB_DOC = [
  rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'pcb0000000000001' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  ...LAYERS,
  rec('NET', '["NET","A"]', {}),
  rec('NET', '["NET","B"]', {}),
  rec('META', 'META', { title: 'mini' }),
  rec('POLY', 'outline1', {
    layerId: 11, netName: '', width: 10, polyType: 'BOARD_OUTLINE',
    path: ['R', 0, 1181.1, 787.4, 1181.1, 0, 0],
  }),
  rec('COMPONENT', 'c1', { layerId: 1, x: 500, y: 600, angle: 0, locked: false, attrs: {} }),
  rec('ATTR', 'c1a1', { parentId: 'c1', key: 'Footprint', value: 'fp00000000000001' }),
  rec('ATTR', 'c1a2', { parentId: 'c1', key: 'Designator', value: 'R1' }),
  rec('PAD_NET', '["PAD_NET","c1","1","f1"]', { padNet: 'A', padLen: 0 }),
  rec('PAD_NET', '["PAD_NET","c1","2","f2"]', { padNet: 'B', padLen: 0 }),
  rec('LINE', 't1', { layerId: 1, netName: 'A', width: 10, startX: 400, startY: 600, endX: 150, endY: 600 }),
  rec('LINE', 't2', { layerId: 1, netName: 'B', width: 10, startX: 600, startY: 600, endX: 640, endY: 600 }),
  rec('POUR', 'pour1', {
    layerId: 1, netName: 'A', width: 0.2, name: 'POUR1', order: 0,
    path: [[100, 1100, 'L', 700, 1100, 700, 100, 100, 100, 100, 1100]],
  }),
  // 覆铜结果：外壳 + 一个洞（10 mil 单位）。洞 55..65 正好套住 net B 的焊盘 (60,60)
  rec('POURED', '["POURED","pour1"]', {
    pourFill: [{
      id: 'pf1', strokeWidth: 0, fill: true,
      path: [
        [10, 110, 'L', 70, 110, 70, 10, 10, 10, 10, 110],
        [55, 65, 'L', 65, 65, 65, 55, 55, 55, 55, 65],
      ],
    }],
  }),
].join('\n');

/** 原理图页：一个位号 R1（与 PCB 上的器件对得上）+ 一个无位号的电源符号 GND */
const SCH_DOC = [
  rec('DOCHEAD', undefined, { docType: 'SCH_PAGE', uuid: 'schpage000000001' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  rec('META', 'META', { title: 'P1' }),
  rec('COMPONENT', 's1', { x: 100, y: 100, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 's1a', { parentId: 's1', key: 'Designator', value: 'R1' }),
  rec('ATTR', 's1b', { parentId: 's1', key: 'Name', value: '10k' }),
  rec('ATTR', 's1c', { parentId: 's1', key: 'PCB Footprint', value: '0402' }),
  rec('ATTR', 's1e', { parentId: 's1', key: 'Symbol', value: 'sym0000000000001' }),
  rec('ATTR', 's1d', { parentId: 's1', key: 'NET', value: 'A' }),
  rec('COMPONENT', 's2', { x: 200, y: 100, rotation: 0, locked: false, attrs: {} }),
  rec('ATTR', 's2a', { parentId: 's2', key: 'Name', value: 'GND' }),
  rec('ATTR', 's2b', { parentId: 's2', key: 'NET', value: 'GND' }),
  // 两根导线把 R1 的两个脚接到网络 A / B：R1 在 (100,100)，符号引脚在 ±100
  // → 引脚 1 落在 (0,100)，引脚 2 落在 (200,100)
  rec('WIRE', 'w1', { groupId: '', locked: false, zIndex: 10 }),
  rec('LINE', 'l1', { lineGroup: 'w1', startX: 0, startY: 100, endX: -50, endY: 100 }),
  rec('ATTR', 'w1n', { parentId: 'w1', key: 'NET', value: 'A' }),
  rec('WIRE', 'w2', { groupId: '', locked: false, zIndex: 11 }),
  rec('LINE', 'l2', { lineGroup: 'w2', startX: 200, startY: 100, endX: 250, endY: 100 }),
  rec('ATTR', 'w2n', { parentId: 'w2', key: 'NET', value: 'B' }),
].join('\n');

/** 符号：两脚电阻（引脚编号 1 / 2），供"位号 + 引脚编号"两层对账使用 */
const SYMBOL_DOC = [
  rec('DOCHEAD', undefined, { docType: 'SYMBOL', uuid: 'sym0000000000001' }),
  rec('CANVAS', 'CANVAS', { unit: 'mm' }),
  rec('PART', '0.1', { BBOX: [-0.5, -50.5, 140.5, 0.5], title: '0.1' }),
  rec('PIN', 'sp1', { partId: '0.1', x: -100, y: 0, length: 10, rotation: 0, display: true, pinShape: 'NONE' }),
  rec('ATTR', 'sp1a', { parentId: 'sp1', key: 'Pin Number', value: '1' }),
  rec('ATTR', 'sp1b', { parentId: 'sp1', key: 'Pin Name', value: 'A' }),
  rec('PIN', 'sp2', { partId: '0.1', x: 100, y: 0, length: 10, rotation: 180, display: true, pinShape: 'NONE' }),
  rec('ATTR', 'sp2a', { parentId: 'sp2', key: 'Pin Number', value: '2' }),
  rec('ATTR', 'sp2b', { parentId: 'sp2', key: 'Pin Name', value: 'B' }),
].join('\n');

/** 完整 .epru 记录流（每条记录以 | 结尾，行间 LF） */
export function buildEpru() {
  return [FOOTPRINT_DOC, PCB_DOC, SCH_DOC, SYMBOL_DOC].join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const out = resolve(process.argv[2] ?? 'test/fixtures/mini.epro2');
  const epru = buildEpru();
  const zip = makeZip([
    { name: 'project2.json', data: Buffer.from(JSON.stringify({ title: 'mini-fixture', cbb_project: false, editorVersion: '4.1.123' }, null, 2), 'utf8') },
    { name: 'mini.epru', data: Buffer.from(epru, 'utf8') },
  ]);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, zip);
  console.log(`写出 ${out}（${zip.length} 字节，记录流 ${Buffer.byteLength(epru)} 字节）`);
}