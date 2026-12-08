import { test } from 'node:test';
import assert from 'node:assert/strict';

import { arcPoints, keyedId, parsePath, parseRecordLine, parseRecordStream, splitDocuments } from '../src/ir/epru.js';
import { isZip } from '../src/ir/zip.js';

/** 造一行记录：外壳 || 载荷 |（DOCHEAD 没有 id，真实文件里也不写） */
const rec = (type, id, body, ticket = 1) =>
  `{"type":"${type}","ticket":${ticket}${id === undefined ? '' : `,"id":${JSON.stringify(id)}`}}||${JSON.stringify(body)}|`;

test('记录行：外壳与载荷用 || 分开，行尾的 | 不算载荷', () => {
  const r = parseRecordLine('{"type":"NET","ticket":3,"id":"[\\"NET\\",\\"GND\\"]"}||{"netType":null}|');
  assert.equal(r.hdr.type, 'NET');
  assert.equal(r.hdr.ticket, 3);
  assert.equal(r.hdr.id, '["NET","GND"]');
  assert.equal(r.body.netType, null);
});

test('记录流：坏行被计数而不是被静默丢弃', () => {
  const text = [rec('CANVAS', 'CANVAS', { unit: 'mm' }), '{不是 JSON|', rec('META', 'META', { title: 'x' })].join('\n');
  const { records, badLines } = parseRecordStream(text);
  assert.equal(records.length, 2);
  assert.deepEqual(badLines, [2]);
});

test('DOCHEAD 之后的记录归它，出现新的 DOCHEAD 就换文档', () => {
  const text = [
    rec('DOCHEAD', undefined, { docType: 'PCB', uuid: 'aaa' }),
    rec('CANVAS', 'CANVAS', { unit: 'mm' }),
    rec('DOCHEAD', undefined, { docType: 'FOOTPRINT', uuid: 'bbb' }),
    rec('PAD', 'e1', { num: '1' }),
  ].join('\n');
  const docs = splitDocuments(parseRecordStream(text).records);
  assert.equal(docs.length, 2);
  assert.equal(docs[0].docType, 'PCB');
  assert.equal(docs[0].records.length, 1);
  assert.equal(docs[1].uuid, 'bbb');
  assert.equal(docs[1].records.length, 1);
});

test('键式 id：四种形态都能分辨', () => {
  assert.deepEqual(keyedId('["LAYER",1]'), ['LAYER', 1]);
  assert.deepEqual(keyedId('["PAD_NET","e1","1","e13"]'), ['PAD_NET', 'e1', '1', 'e13']);
  assert.equal(keyedId('CANVAS'), null);
  assert.equal(keyedId('4f9f7bc72dba4390'), null);
});

test('路径：矩形简写的高度沿 −y 展开（F12）', () => {
  const r = parsePath(['R', -100, 50, 200, 30, 0, 0], { scale: 1 });
  assert.equal(r.rings.length, 1);
  const ys = r.rings[0].map((p) => p.y);
  assert.equal(Math.min(...ys), 20);
  assert.equal(Math.max(...ys), 50);
});

test('路径：单位换算只做一次（多环 + 矩形子环的回归测试，F19）', () => {
  // 曾经在"多环分支"里把 parseRing 已经换算过的点再乘一次 scale，
  // 覆铜整体缩小到 1/3.94 —— 这条测试盯住它别回来。
  const k = 0.254;
  const multi = parsePath([['R', -1000, 500, 200, 100, 0, 0]], { scale: k });
  const single = parsePath(['R', -1000, 500, 200, 100, 0, 0], { scale: k });
  assert.equal(multi.rings.length, 1);
  assert.equal(single.rings.length, 1);
  assert.deepEqual(multi.rings[0], single.rings[0]);
  assert.equal(multi.rings[0][0].x, -1000 * k);

  const stream = parsePath([-1000, 500, 'L', -800, 500, -800, 400], { scale: k });
  const streamMulti = parsePath([[-1000, 500, 'L', -800, 500, -800, 400]], { scale: k });
  assert.deepEqual(stream.rings[0], streamMulti.rings[0]);
  assert.equal(stream.rings[0][0].x, -1000 * k);
});

test('路径：ARC 记号按 角度+终点 解析，终点精确落位', () => {
  const p = parsePath([0, 0, 'ARC', 90, 100, 100], { scale: 1, arcSense: 1 });
  assert.equal(p.unparsed.length, 0);
  const last = p.rings[0][p.rings[0].length - 1];
  assert.ok(Math.abs(last.x - 100) < 1e-9 && Math.abs(last.y - 100) < 1e-9);
  assert.ok(p.rings[0].length > 2, '圆弧应被离散成多个点，而不是取弦');
});

test('路径：圆弧不算数字，避免后续数字配对错位', () => {
  // 若把 'ARC' 后的角度当坐标，点数会变成奇数、形状错乱且末点跑飞。
  // 这里用"点必须有限、且末端点精确等于最后给的坐标"来盯这件事：
  // 圆弧本身允许鼓出 10×10 的方框（那是几何事实，不是解析错误）。
  const p = parsePath([0, 0, 'L', 10, 0, 'ARC', 90, 10, 10, 'L', 0, 10], { scale: 1, arcSense: 1 });
  const ring = p.rings[0];
  assert.equal(p.unparsed.length, 0);
  assert.ok(ring.length > 6, `应当包含圆弧离散点，实际 ${ring.length} 个`);
  for (const pt of ring) {
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), `出现非有限点 ${pt.x},${pt.y}`);
    assert.ok(Math.abs(pt.x) < 25 && Math.abs(pt.y) < 25, `点离谱，说明数字配对错位 ${pt.x},${pt.y}`);
  }
  const last = ring[ring.length - 1];
  assert.ok(Math.abs(last.x - 0) < 1e-9 && Math.abs(last.y - 10) < 1e-9);
});

test('路径：不认识的记号被记录，不当数字用', () => {
  const p = parsePath([0, 0, 'L', 10, 0, 'Q', 5, 5, 10, 10], { scale: 1 });
  assert.ok(p.unparsed.some((u) => u.startsWith('tok:Q')));
});

test('圆弧：跨角越大，离散出的点越多', () => {
  const small = arcPoints({ x: 0, y: 0 }, { x: 10, y: 10 }, 30, 1, 0.01);
  const big = arcPoints({ x: 0, y: 0 }, { x: 10, y: 10 }, 170, 1, 0.01);
  assert.ok(big.length > small.length);
});

test('zip 判别：普通文本不是 zip', () => {
  assert.equal(isZip(Buffer.from('{"type":"DOCHEAD"}||{}|', 'utf8')), false);
  assert.equal(isZip(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0])), true);
});