/**
 * 机制夹具（`cases/case5-mech`）的测试。
 *
 * 这块合成板的价值不是"多一个案例"，而是把 F69/F71/F73 的机制分类**逐格钉住**：
 * 每个网络代表一种断口，机制、类别、净间距都是设计值。
 *
 * 它同时是 F74/F75 的回归门禁：
 *   · F74 —— 只有覆铜、没有任何走线的网络，"被切成两岛"必须报 `pour-split`，
 *            不能因为 `netHasWire=false` 就被说成"整组只有焊盘"；
 *   · F75 —— 同层量不到断口、但两端点重合的跨层断口，机制要报 `missing-via`，
 *            不许落到 `other`。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { buildMechBoard } from '../tools/make-fixture-mech.mjs';
import { buildConnectivity } from '../src/verdict/connect.js';
import { gapMechanism, mechanismNote } from '../src/verdict/gapmech.js';
import { validateIR } from '../src/ir/schema.js';

const ROOT = resolve(import.meta.dirname, '..');

/** 设计值：每个网络应当得到的结果 */
const DESIGN = [
  { net: 'N_END', verdict: 'pad-unreached', mechanism: 'track-endpoint', gap: 0.05 },
  { net: 'N_BREAK', verdict: 'near-miss', mechanism: 'route-break', gap: 0.05 },
  { net: 'N_TRACKVIA', verdict: 'near-miss', mechanism: 'track-via-gap', gap: 0.1 },
  { net: 'N_VIAVIA', verdict: 'near-miss', mechanism: 'via-via-gap', gap: 0.1 },
  { net: 'N_NOWIRE', verdict: 'not-routed', mechanism: 'no-wire-on-net', gap: 4 },
  { net: 'N_PAD2PAD', verdict: 'not-routed', mechanism: 'pad-to-pad', gap: 2 },
  { net: 'N_SPLIT', verdict: 'near-miss', mechanism: 'pour-split', gap: 0.2 },
  { net: 'N_POURGAP', verdict: 'not-routed', mechanism: 'pour-unreached:pad', gap: 4.5 },
  { net: 'N_MICRO', verdict: 'microgap', mechanism: 'route-break', gap: 0.005 },
  { net: 'N_MISSVIA', verdict: 'missing-via', mechanism: 'missing-via', gap: null },
  // F96：同网铜皮在焊盘周围挖了一圈洞（洞里就是它自己），辐条一根没连上。
  // 净距按"焊盘边 ↔ 洞壁"算：焊盘 1×1 在正中，洞 2.6×2.6，四周各留 0.8 mm。
  { net: 'N_ANTIPAD', verdict: 'not-routed', mechanism: 'pour-antipad', gap: 0.8 },
];

test('机制夹具：IR 校验通过，且与仓库里的文件逐字节一致（防手改漂移）', () => {
  const board = buildMechBoard();
  assert.deepEqual(validateIR(board), []);
  const file = readFileSync(join(ROOT, 'cases', 'case5-mech', 'ir.json'), 'utf8');
  assert.equal(JSON.stringify(board, null, 1), file, 'cases/case5-mech/ir.json 与生成器不一致：跑 node tools/make-fixture-mech.mjs --write');
});

test('机制夹具：每个网络落到设计好的机制与净间距', () => {
  const conn = buildConnectivity(buildMechBoard(), { topN: 100 });
  const byNet = new Map(conn.opens.map((o) => [o.net, o]));
  assert.equal(conn.opens.length, DESIGN.length);

  for (const d of DESIGN) {
    const o = byNet.get(d.net);
    assert.ok(o, `${d.net} 应当出现在断口里`);
    assert.equal(o.gap.verdict, d.verdict, `${d.net} 的类别`);
    assert.equal(o.gap.mechanism, d.mechanism, `${d.net} 的机制`);
    if (d.gap === null) assert.equal(o.gap.gapMm, null, `${d.net} 跨层断口不该有同层净间距`);
    else assert.ok(Math.abs(o.gap.gapMm - d.gap) < 1e-6, `${d.net} 净间距应为 ${d.gap}，实际 ${o.gap.gapMm}`);
    // 覆铜没有"中心点"，给不出平移方向；这里如实要求 null，别编一个方向出来
    if (d.gap !== null && !d.mechanism.startsWith('pour')) {
      assert.ok(o.gap.fix && Math.abs(o.gap.fix.mm - d.gap) < 1e-6, `${d.net} 修复方向应按净间距给`);
    }
    if (d.mechanism.startsWith('pour')) assert.equal(o.gap.fix, null, `${d.net} 覆铜断口不该给平移方向`);
  }
});

test('机制夹具：短路由几何接触判出，且两侧网络都在', () => {
  const conn = buildConnectivity(buildMechBoard(), { topN: 100 });
  assert.equal(conn.shorts.length, 1);
  assert.deepEqual(conn.shorts[0].nets.sort(), ['N_SHORT_A', 'N_SHORT_B']);
});

test('F74：只有覆铜的网络被切成两岛 → pour-split（不是 no-wire-on-net）', () => {
  const m = gapMechanism({ kind: 'pour' }, { kind: 'pour' }, false);
  assert.equal(m, 'pour-split');
  assert.match(mechanismNote(m), /切成两块/);
});

test('F75：跨层端点重合的断口 → missing-via（不落 other）', () => {
  const m = gapMechanism(null, null, true, { missingVia: true });
  assert.equal(m, 'missing-via');
  assert.match(mechanismNote(m), /补一个过孔|少放了一个过孔/);
});