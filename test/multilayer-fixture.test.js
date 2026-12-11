/**
 * 四层板夹具（`cases/case9-multilayer`）的测试。
 *
 * 这块板补的是**分层语义**的空白：语料里 4 层板（H610 / x86）占大头，但此前没有任何夹具
 * 覆盖"内层铜 / 通孔跨层 / 盲孔只连一部分层"。改坏 shapes.js 的层处理或 connect.js 的分层连通，
 * 其它案例一条都不会红——这类回归会静默穿过去。
 *
 * 它同时钉住 F75（跨层端点重合 → `missing-via`）在**内层**上的行为，
 * 而不只是"顶层 ↔ 底层"这一种组合。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildMultilayerBoard } from '../tools/make-fixture-multilayer.mjs';
import { buildConnectivity } from '../src/verdict/connect.js';
import { validateIR } from '../src/ir/schema.js';

const ROOT = resolve(import.meta.dirname, '..');

/** 设计值：每个应当出现在断口里的网络 */
const DESIGN = [
  // 盲孔只跨 [1,15]：内层 2 那段跨不过去
  { net: 'N_BLIND', verdict: 'missing-via', mechanism: 'missing-via', gap: null },
  // 内层 1 上的 0.05 mm 断路
  { net: 'N_INNER_BREAK', verdict: 'near-miss', mechanism: 'route-break', gap: 0.05 },
  // 同坐标、不同层、中间没有孔
  { net: 'N_CROSSLAYER', verdict: 'missing-via', mechanism: 'missing-via', gap: null },
];

/** 不许出现在断口里的网络（负例） */
const MUST_CONNECT = ['N_THRU', 'N_OK_INNER'];

test('四层夹具：IR 校验通过，且与仓库里的文件逐字节一致（防手改漂移）', () => {
  const board = buildMultilayerBoard();
  assert.deepEqual(validateIR(board), []);
  const file = readFileSync(join(ROOT, 'cases', 'case9-multilayer', 'ir.json'), 'utf8');
  assert.equal(JSON.stringify(board, null, 1), file,
    'cases/case9-multilayer/ir.json 与生成器不一致：跑 node tools/make-fixture-multilayer.mjs --write');
});

test('四层夹具：四层铜都被认出来（1/2/15/16）', () => {
  const conn = buildConnectivity(buildMultilayerBoard(), {});
  assert.deepEqual(conn.summary.copperLayers.slice().sort((a, b) => a - b), [1, 2, 15, 16]);
  assert.equal(conn.summary.unrealized, 0);
});

test('四层夹具：通孔跨层连上、内层正常段不断（负例）', () => {
  const conn = buildConnectivity(buildMultilayerBoard(), {});
  const openNets = conn.opens.map((o) => o.net);
  for (const net of MUST_CONNECT) {
    assert.ok(!openNets.includes(net), `${net} 不该出现在断口里（实际断口：${openNets.join(',')}）`);
  }
});

test('四层夹具：盲孔只连部分层 → missing-via（内层也要能报）', () => {
  const conn = buildConnectivity(buildMultilayerBoard(), {});
  const o = conn.opens.find((x) => x.net === 'N_BLIND');
  assert.ok(o, 'N_BLIND 应当出现在断口里');
  assert.equal(o.gap.verdict, 'missing-via');
  assert.equal(o.gap.mechanism, 'missing-via');
  assert.equal(o.gap.gapMm, null, '跨层断口没有同层净间距');
});

test('四层夹具：内层走线断路 → route-break，净间距 0.05 mm', () => {
  const conn = buildConnectivity(buildMultilayerBoard(), {});
  const o = conn.opens.find((x) => x.net === 'N_INNER_BREAK');
  assert.ok(o, 'N_INNER_BREAK 应当出现在断口里');
  assert.equal(o.gap.verdict, 'near-miss');
  assert.equal(o.gap.mechanism, 'route-break');
  assert.ok(Math.abs(o.gap.gapMm - 0.05) < 1e-6, `净间距应为 0.05，实际 ${o.gap.gapMm}`);
});

test('四层夹具：同坐标不同层且没有孔 → missing-via（不是长短路、也不是没连）', () => {
  const conn = buildConnectivity(buildMultilayerBoard(), {});
  const o = conn.opens.find((x) => x.net === 'N_CROSSLAYER');
  assert.ok(o, 'N_CROSSLAYER 应当出现在断口里');
  assert.equal(o.gap.mechanism, 'missing-via');
  assert.equal(conn.summary.shorts, 0, '异层重合不算短路（F52 的口径）');
});