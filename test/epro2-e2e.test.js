import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { makeZip, buildEpru } from '../tools/make-fixture-epro2.mjs';
import { listZipEntries, readZipEntry } from '../src/ir/zip.js';
import { indexDocs, readProjectFile } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { outlinePolys } from '../src/ir/outline.js';
import { boardStats, validateIR } from '../src/ir/schema.js';
import { buildConnectivity } from '../src/verdict/connect.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, 'fixtures', 'mini.epro2');

/**
 * 这份夹具是**合成**的，不含任何真实工程内容：
 *   - 板框 20×30 mm
 *   - 两脚封装，器件在 (500,600) mil → 焊盘落在 (400,600)/(600,600) mil = (10.16,15.24)/(15.24,15.24) mm
 *   - 走线各连一个焊盘
 *   - 覆铜 net A，中间挖一个洞正好套住 net B 的焊盘（反焊盘）
 */
test('合成夹具：zip 写入器与读取器能互相往返', () => {
  const entries = [
    { name: 'a.txt', data: Buffer.from('你好，copperledger', 'utf8') },
    { name: 'b.bin', data: Buffer.from([0, 1, 2, 250, 255]) },
  ];
  for (const method of [0, 8]) {
    const zip = makeZip(entries, { method });
    const list = listZipEntries(zip);
    assert.equal(list.length, 2);
    assert.equal(readZipEntry(zip, list[0]).toString('utf8'), '你好，copperledger');
    assert.deepEqual([...readZipEntry(zip, list[1])], [0, 1, 2, 250, 255]);
  }
});

test('端到端：读 .epro2 → 切文档 → 实例化封装 → IR', () => {
  const proj = readProjectFile(FIXTURE);
  assert.equal(proj.container, 'zip');
  assert.equal(proj.badLines.length, 0, '夹具里不该有坏行');
  assert.equal(proj.docs.length, 4);
  assert.deepEqual(proj.docs.map((d) => d.docType).sort(), ['FOOTPRINT', 'PCB', 'SCH_PAGE', 'SYMBOL']);

  const { map } = indexDocs(proj.docs);
  const pcb = pickBoardDoc(proj.docs);
  assert.equal(pcb.uuid, 'pcb0000000000001');

  const { board, meta } = docToBoard(pcb, map, { project: 'mini' });
  assert.deepEqual(validateIR(board), []);

  // 板框：一条 20×30 mm 的矩形
  const polys = outlinePolys(board.outline);
  assert.equal(polys.length, 1);
  const stats = boardStats(board);
  assert.equal(stats.boardAreaMm2, 600);
  assert.equal(board.outline.raw.complete, true);

  // 封装实例化：两个焊盘落在 (10.16,15.24) 与 (15.24,15.24)
  const pads = board.prims.filter((p) => p.kind === 'pad');
  assert.equal(pads.length, 2);
  const byNet = Object.fromEntries(pads.map((p) => [p.net, p]));
  assert.ok(Math.abs(byNet.A.x - 10.16) < 1e-6 && Math.abs(byNet.A.y - 15.24) < 1e-6, `A 焊盘在 ${byNet.A.x},${byNet.A.y}`);
  assert.ok(Math.abs(byNet.B.x - 15.24) < 1e-6 && Math.abs(byNet.B.y - 15.24) < 1e-6, `B 焊盘在 ${byNet.B.x},${byNet.B.y}`);

  // 覆铜：外壳 + 一个洞（反焊盘）
  const pour = board.prims.find((p) => p.kind === 'pour');
  assert.ok(pour, '应有覆铜');
  assert.equal(pour.net, 'A');
  assert.equal(pour.holes.length, 1, '填充结果里的内环必须被识别成洞');
  assert.equal(meta.pours.holes, 1);

  // 两个走线、两个铜层
  assert.equal(board.prims.filter((p) => p.kind === 'track').length, 2);
  assert.deepEqual(meta.copperLayers, [1, 2]);
});

test('端到端：连通重建把"洞里的焊盘"判成不连通（反焊盘生效）', () => {
  const proj = readProjectFile(FIXTURE);
  const { map } = indexDocs(proj.docs);
  const { board } = docToBoard(pickBoardDoc(proj.docs), map, { project: 'mini' });
  const c = buildConnectivity(board, {});
  // net A：焊盘 + 走线 + 覆铜连成一个；net B：焊盘 + 走线自成另一个
  assert.equal(c.summary.components, 2);
  assert.equal(c.summary.shorts, 0, 'B 的焊盘落在 A 覆铜的洞里，绝不能判成短路');
  assert.equal(c.summary.openNets, 0);
  assert.equal(c.summary.floating, 0);
});

test('合成夹具：记录流结构可读，且重新生成是确定性的', () => {
  const epru = buildEpru();
  assert.match(epru, /"type":"DOCHEAD"/);
  assert.match(epru, /"polyType":"BOARD_OUTLINE"/);
  assert.match(epru, /"POURED"/);
  // 每条记录以 | 结尾
  const lines = epru.split('\n').filter(Boolean);
  assert.ok(lines.every((l) => l.endsWith('|')), '每条记录都应以 | 结尾');
  // 同一次调用两次结果一致（夹具可重建）
  assert.equal(epru, buildEpru());
});

test('合成夹具：仓库里的 mini.epro2 与生成器输出逐字节一致（防止夹具漂移）', () => {
  const rebuilt = makeZip([
    {
      name: 'project2.json',
      data: Buffer.from(JSON.stringify({ title: 'mini-fixture', cbb_project: false, editorVersion: '4.1.123' }, null, 2), 'utf8'),
    },
    { name: 'mini.epru', data: Buffer.from(buildEpru(), 'utf8') },
  ]);
  const onDisk = readFileSync(FIXTURE);
  assert.ok(
    rebuilt.equals(onDisk),
    `夹具与生成器不一致（磁盘 ${onDisk.length} 字节 / 生成 ${rebuilt.length} 字节）。` +
    '改了生成器就请重跑 `node tools/make-fixture-epro2.mjs` 并一起提交。',
  );
});

test('容器无关：同一条记录流，装进 .epro2（zip）与裸流文件（.epru/.epcb2），导出同一个 IR', () => {
  // 2026-12-09 实测：官方 X86 主板的 epro2 打包版与 eprj3 目录里的 pcb/PCB.epcb2
  // 给出**完全一致**的图元构成（48910 个图元、37634 走线、4542 过孔、246 覆铜、6488 焊盘、1104 个网络）。
  // 那条实测依赖 27 MB 语料，进不了 CI；这里用合成夹具钉住同一条性质：
  // 容器（zip 打包 / 裸流）不该影响解析结果。
  const zip = readFileSync(FIXTURE);
  const entry = listZipEntries(zip).find((e) => /\.epru$/i.test(e.name));
  const text = readZipEntry(zip, entry).toString('utf8');

  const tmpDir = mkdtempSync(join(tmpdir(), 'copperledger-'));
  const bare = join(tmpDir, 'bare.epcb2');
  writeFileSync(bare, text, 'utf8');

  const load = (p) => {
    const proj = readProjectFile(p);
    const { map } = indexDocs(proj.docs);
    return docToBoard(pickBoardDoc(proj.docs), map, { project: 'mini' }).board;
  };
  const a = load(FIXTURE);
  const b = load(bare);

  assert.equal(b.container ?? 'stream', 'stream');
  assert.equal(a.prims.length, b.prims.length);
  assert.deepEqual(
    a.prims.map((p) => [p.kind, p.net, p.layerIds.join('/'), p.points ? p.points.length : 0]),
    b.prims.map((p) => [p.kind, p.net, p.layerIds.join('/'), p.points ? p.points.length : 0]),
  );
  assert.equal(a.exportMeta.pours.rings, b.exportMeta.pours.rings);
  assert.equal(outlinePolys(a.outline).length, outlinePolys(b.outline).length);
  rmSync(tmpDir, { recursive: true, force: true });
});

test('合成夹具：器件变换的"两种旋向落点相同"被正确识别为无歧义', () => {
  const proj = readProjectFile(FIXTURE);
  const { map } = indexDocs(proj.docs);
  const { board } = docToBoard(pickBoardDoc(proj.docs), map, { project: 'mini' });
  const s = board.exportMeta.transformSearch;
  assert.equal(s.identical, true, '角度为 0 的对称器件，两种旋向落点必须完全相同');
  assert.equal(s.confident, true, '落点相同 → 选择不影响结果，不该判"不可信"');
  assert.match(s.reason, /完全相同/);
});