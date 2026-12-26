/**
 * 工作台（视图模型 + 本地服务）的测试。
 *
 * 这里不测"画得好不好看"，只测三件会骗人的事：
 *   1. 视图模型有没有偷偷改判定语义（条数、排序、坐标）；
 *   2. "没列出来"会不会被写成"没有"（断口列表被 topN 截断时的总数）；
 *   3. 服务端接口在错误输入下会不会假装成功。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { padGeometry, compactPrim, buildViewModel, CLASS_WEIGHT } from '../src/web/model.js';
import { startServer, analyzeBoard } from '../src/web/server.js';
import { classifyViolations } from '../src/verdict/classify.js';
import { buildConnectivity } from '../src/verdict/connect.js';

const ROOT = resolve(import.meta.dirname, '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function caseFixture(name = 'case3-seeded') {
  const dir = join(ROOT, 'cases', name);
  const ir = readJson(join(dir, 'ir.json'));
  let drc = null;
  try { drc = readJson(join(dir, 'drc.json')); } catch { drc = null; }
  return { ir, drc };
}

test('padGeometry：四种焊盘形状都能给出画图几何', () => {
  const rect = padGeometry({ shapeMm: ['RECT', 1.2, 0.8, 0], rotation: 90 });
  assert.equal(rect.s, 'rect');
  assert.equal(rect.w, 1.2);
  assert.equal(rect.rot, 90);

  const round = padGeometry({ shapeMm: ['RECT', 2, 2, 0.4] });
  assert.equal(round.s, 'roundrect');
  assert.equal(round.r, 0.4);

  const oval = padGeometry({ shapeMm: ['OVAL', 1.8, 0.9] });
  assert.equal(oval.s, 'oval');
  assert.equal(oval.h, 0.9);

  const poly = padGeometry({ shapeMm: ['POLYGON', 0, 0], rotation: 45, polyAbsoluteMm: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }] });
  assert.equal(poly.s, 'poly');
  // 多边形坐标已经是绝对的，rotation 不能再叠一次（否则会转两遍）
  assert.equal(poly.rot, 0);
  assert.deepEqual(poly.ring[1], [1, 0]);
});

test('compactPrim：没有几何的图元如实跳过，不补默认值', () => {
  assert.equal(compactPrim({ uid: 1, kind: 'track', points: [{ x: 0, y: 0 }] }), null);
  assert.equal(compactPrim({ uid: 2, kind: 'pour', poly: [{ x: 0, y: 0 }] }), null);
  const track = compactPrim({ uid: 3, kind: 'track', net: 'GND', layerIds: [1], width: 0.254, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] });
  assert.equal(track.t, 'track');
  assert.equal(track.w, 0.254);
  assert.deepEqual(track.pts, [[0, 0], [1, 1]]);
});

test('buildViewModel：判词条数、排序与连通总数都不走样', () => {
  const { ir, drc } = caseFixture();
  const verdict = classifyViolations(ir, drc);
  const conn = buildConnectivity(ir, {});
  const model = buildViewModel({ ir, verdict, conn, meta: { slug: 'case3-seeded', name: 'case3-seeded' } });

  assert.equal(model.stats.prims, ir.prims.length);
  assert.ok(model.outline.length >= 1);
  assert.ok(Number.isFinite(model.bbox.minX) && model.bbox.maxX > model.bbox.minX);

  // 条数必须与判定层一致：视图模型不许过滤掉任何一条
  assert.equal(model.verdict.items.length, verdict.items.length);
  assert.equal(model.verdict.realCount, verdict.realCount);
  assert.deepEqual(model.verdict.counts, verdict.counts);

  // 排序：按严重度权重单调不减
  const weights = model.verdict.items.map((it) => CLASS_WEIGHT[it.cls]);
  for (let i = 1; i < weights.length; i++) assert.ok(weights[i] >= weights[i - 1], `第 ${i} 条排序错了`);

  // "没列出来"≠"没有"：断口列表被 topN 截断时，总数必须仍在
  assert.equal(model.conn.openTotal, conn.summary.openNets);
  assert.ok(model.conn.opens.length <= model.conn.openTotal);
  assert.equal(model.conn.opensListed, model.conn.opens.length);
});

test('buildViewModel：没有 DRC 通道时不伪造 verdict，连通仍然给出', () => {
  const { ir } = caseFixture('case2-sic');
  const conn = buildConnectivity(ir, {});
  const model = buildViewModel({ ir, verdict: null, conn, meta: { name: 'case2-sic' } });
  assert.equal(model.verdict, null);
  assert.ok(model.conn.summary.components > 0);
  assert.ok(model.stats.prims > 0);
});

test('analyzeBoard：IR 不合格时抛出，不返回"0 条真实违规"', () => {
  assert.throws(() => analyzeBoard({ ir: { prims: [] }, drc: null, meta: {} }), /IR 校验未通过/);
});

test('HTTP：健康检查 / 分析 / 导出 / 错误输入', async (t) => {
  const uploadsDir = await mkdtemp(join(tmpdir(), 'cl-ui-test-'));
  const { server, url } = await startServer({ port: 0, casesDir: join(ROOT, 'cases'), uploadsDir });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await rm(uploadsDir, { recursive: true, force: true });
  });

  const health = await (await fetch(`${url}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'copperledger-ui');

  const lib = await (await fetch(`${url}/api/library`)).json();
  assert.equal(lib.cases.length >= 4, true);
  assert.equal(lib.assertions.total > 0, true);
  assert.equal(lib.assertions.allOk, true);

  const res = await fetch(`${url}/api/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: 'case3-seeded' }),
  });
  assert.equal(res.status, 200);
  const { model } = await res.json();
  assert.equal(model.project, 'PCB1');
  assert.equal(model.verdict.realCount, 4);

  const missing = await fetch(`${url}/api/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: 'no-such-case' }),
  });
  assert.equal(missing.status, 404);

  // 案例名不能越出案例目录：`../` 一律当不存在
  const traversal = await fetch(`${url}/api/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: '../package.json' }),
  });
  assert.equal(traversal.status, 404);

  const html = await (await fetch(`${url}/api/export/case3-seeded/report.html`)).text();
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /真实违规/);

  const download = async kind => (await fetch(`${url}/api/export/case3-seeded/${kind}.json`)).json();
  const v = await download('verdict');
  const c = await download('conn');
  assert.ok(c.inputs.ir.fingerprint);
  assert.equal(c.inputs.ir.fingerprint, v.inputs.ir.fingerprint);
  assert.equal(c.summary.openNets, model.conn.summary.openNets);

  const csv = await (await fetch(`${url}/api/export/case3-seeded/opens.csv`)).text();
  assert.match(csv.split('\n')[0], /^net,parts,prims,verdict/);
  // CSV 必须是**完整**清单：行数 = 未连接网络总数（不是 buildConnectivity 的默认 topN=40）
  const csvRows = csv.trim().split('\n').length - 1;
  assert.equal(csvRows, model.conn.summary.openNets, `CSV 只有 ${csvRows} 行，未连接网络 ${model.conn.summary.openNets} 个`);

  // 证据包：必须能被 `copperledger verify` 独立复算（格式字段在包内）
  const ev = await fetch(`${url}/api/export/case3-seeded/evidence.json`);
  assert.equal(ev.status, 200);
  const packDoc = await ev.json();
  assert.equal(packDoc.format, 'copperledger-evidence/1');

  const bad = await fetch(`${url}/api/export/case3-seeded/nope`);
  assert.equal(bad.status, 404);
});

test('HTTP：上传 KiCad 和嘉立创工程时，工作台与导出报告都显示导入限制', async (t) => {
  const uploadsDir = await mkdtemp(join(tmpdir(), 'cl-ui-coverage-'));
  const { server, url } = await startServer({ port: 0, casesDir: join(ROOT, 'cases'), uploadsDir });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await rm(uploadsDir, { recursive: true, force: true });
  });
  const kicad = `(kicad_pcb (version 20171130) (layers (0 F.Cu signal) (31 B.Cu signal))
    (net 1 GND) (segment (start 1 1) (end 2 1) (width 0.25) (layer F.Cu) (net 1))
    (gr_line (start 0 0) (end 10 0) (stroke (width 0.25) (type default)) (layer "B.Cu")))`;
  const epru = [
    'broken',
    '{"type":"DOCHEAD","ticket":1}||{"docType":"PCB","uuid":"A"}|',
    '{"type":"LAYER","ticket":1,"id":"1"}||{"layerType":"TOP","layerName":"Top","use":true}|',
    '{"type":"LINE","ticket":1,"id":"t"}||{"layerId":1,"netName":"A","width":10,"startX":0,"startY":0,"endX":50,"endY":0}|',
  ].join('\n');
  for (const [session, name, body, warning] of [
    ['kiupload01', 'test.kicad_pcb', kicad, /1 个铜层图形/],
    ['jlupload02', 'test.epru', epru, /工程记录流有 1 行未解析/],
  ]) {
    const r = await fetch(`${url}/api/upload?name=${name}&session=${session}`, { method: 'POST', body });
    assert.equal(r.status, 200, await r.text());
    const res = await fetch(`${url}/api/analyze`, {
      method: 'POST', body: JSON.stringify({ upload: session }),
    });
    const { model, error } = await res.json();
    assert.equal(res.status, 200, error);
    assert.equal(model.verdict, null);
    assert.match(model.warnings.join(' '), warning);
    assert.match(model.power.warnings.join(' '), warning);
    const report = await (await fetch(`${url}/api/export/${session}/report.html`)).text();
    assert.match(report, warning);
    assert.match(report, /<title>.*连通性报告<\/title>/);
  }
});

test('HTTP：上传 ir.json + drc.json（同一个 session）后能分析并导出', async (t) => {
  const uploadsDir = await mkdtemp(join(tmpdir(), 'cl-ui-up-'));
  const { server, url } = await startServer({ port: 0, casesDir: join(ROOT, 'cases'), uploadsDir });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await rm(uploadsDir, { recursive: true, force: true });
  });

  const dir = join(ROOT, 'cases', 'case4-pfc');
  const session = 'testsession';
  for (const name of ['ir.json', 'drc.json']) {
    const bytes = readFileSync(join(dir, name));
    const r = await fetch(`${url}/api/upload?name=${name}&session=${session}`, { method: 'POST', body: bytes });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).uploadId, session);
  }

  const res = await fetch(`${url}/api/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ upload: session }),
  });
  assert.equal(res.status, 200);
  const { model } = await res.json();
  assert.equal(model.stats.prims, 2448);
  assert.equal(model.verdict.realCount, 0);

  const report = await (await fetch(`${url}/api/export/${session}/report.html`)).text();
  assert.match(report, /PCB2_V1\.1/);

  // 替换原 DRC 后不能继续导出旧结论，也不能用旧分析跳过新板号检查。
  const swap = await fetch(`${url}/api/upload?name=drc.json&session=${session}`, {
    method: 'POST', body: readFileSync(join(ROOT, 'cases', 'case3-seeded', 'drc.json')),
  });
  assert.equal(swap.status, 200);
  assert.equal((await fetch(`${url}/api/export/${session}/report.html`)).status, 404);
  const mixed = await fetch(`${url}/api/regress`, {
    method: 'POST', body: JSON.stringify({ beforeUpload: session, after: 'case4-pfc' }),
  });
  assert.equal(mixed.status, 422);
  assert.match((await mixed.json()).error, /PCB UUID 不一致/);
});

test('HTTP：上传两版对照（case3 修前 → case1 修后 PASS，反向 FAIL）', async (t) => {
  const uploadsDir = await mkdtemp(join(tmpdir(), 'cl-ui-regress-'));
  const { server, url } = await startServer({ port: 0, casesDir: join(ROOT, 'cases'), uploadsDir });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await rm(uploadsDir, { recursive: true, force: true });
  });

  const upload = async (session, caseName) => {
    for (const name of ['ir.json', 'drc.json']) {
      const bytes = readFileSync(join(ROOT, 'cases', caseName, name));
      const r = await fetch(`${url}/api/upload?name=${name}&session=${session}`, { method: 'POST', body: bytes });
      assert.equal(r.status, 200);
    }
  };
  await upload('before000001', 'case3-seeded');
  await upload('after0000002', 'case1-driver');

  const run = async (body) => {
    const res = await fetch(`${url}/api/regress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };

  const forward = await run({ beforeUpload: 'before000001', afterUpload: 'after0000002' });
  assert.equal(forward.status, 200);
  assert.equal(forward.json.verdict, 'pass');
  assert.equal(forward.json.counts.fixed, 4);
  assert.equal(forward.json.counts.introduced, 0);
  assert.equal(forward.json.before.kind, 'upload');
  assert.match(forward.json.before.name, /上传/);

  const backward = await run({ beforeUpload: 'after0000002', afterUpload: 'before000001' });
  assert.equal(backward.status, 200);
  assert.equal(backward.json.verdict, 'fail');
  assert.ok(backward.json.failures.length > 0);

  // 只传板、没有 DRC 的一侧：明确拒绝，不假装能对照
  const onlyIr = await fetch(`${url}/api/upload?name=ir.json&session=onlyir000001`, {
    method: 'POST',
    body: readFileSync(join(ROOT, 'cases', 'case2-sic', 'ir.json')),
  });
  assert.equal(onlyIr.status, 200);
  const noDrc = await run({ beforeUpload: 'before000001', afterUpload: 'onlyir000001' });
  assert.equal(noDrc.status, 422);
  assert.match(noDrc.json.error, /DRC/);
});

test('HTTP：上传里没有可读板时给出明确错误', async (t) => {
  const uploadsDir = await mkdtemp(join(tmpdir(), 'cl-ui-bad-'));
  const { server, url } = await startServer({ port: 0, casesDir: join(ROOT, 'cases'), uploadsDir });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await rm(uploadsDir, { recursive: true, force: true });
  });

  const dir = join(uploadsDir, 'junk');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'readme.txt'), 'not a board');
  const res = await fetch(`${url}/api/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ upload: 'junk' }),
  });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /没找到可读的板/);
});
