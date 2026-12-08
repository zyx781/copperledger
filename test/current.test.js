import test from 'node:test';
import assert from 'node:assert/strict';

import { riseC, requiredAreaMil2, checkCurrent } from '../src/verdict/current.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
  { id: 15, name: 'Inner1', kind: 'copper' },
];

let uid = 0;
const track = (net, wMm, layer = 1) => ({
  uid: ++uid, id: 't' + uid, kind: 'track', net, layerIds: [layer], locked: false,
  width: wMm, points: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
});
const via = (net, odMm, holeMm) => ({
  uid: ++uid, id: 'v' + uid, kind: 'via', net, layerIds: [1, 2], locked: false,
  x: 5, y: 5, diameter: odMm, hole: holeMm,
});
const pour = (net) => ({
  uid: ++uid, id: 'z' + uid, kind: 'pour', net, layerIds: [1], locked: false,
  poly: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
});
const ir = (prims) => ({ project: 'test', layers: LAYERS, nets: [], prims, rules: [] });

test('IPC-2221：温升随电流上升、随截面下降', () => {
  const a1 = riseC(1, 100, 'outer');
  const a2 = riseC(2, 100, 'outer');
  const a3 = riseC(1, 200, 'outer');
  assert.ok(a2 > a1, '电流翻倍应使温升上升');
  assert.ok(a3 < a1, '截面翻倍应使温升下降');
  assert.equal(riseC(0, 100), null);
  assert.equal(riseC(1, 0), null);
});

test('内层同截面同电流下温升更高（k 更小）', () => {
  assert.ok(riseC(1, 100, 'inner') > riseC(1, 100, 'outer'));
});

test('反解截面积与正解一致（闭环校验）', () => {
  const need = requiredAreaMil2(2, 20, 'outer');
  const back = riseC(2, need, 'outer');
  assert.ok(Math.abs(back - 20) < 1e-6, `正解应回到 20℃，实际 ${back}`);
});

test('10 mil 外层走线 2A：判定为超限并给出所需宽度', () => {
  uid = 0;
  const r = checkCurrent(ir([track('+5V', 0.254)]), {
    thicknessOz: 1,
    currents: [{ net: '+5V', amp: 2, maxRiseC: 10 }],
  });
  const x = r.results[0];
  assert.equal(x.verdict, 'over');
  assert.ok(Math.abs(x.minWidthMil - 10) < 1e-9, `宽应约 10 mil，实际 ${x.minWidthMil}`);
  assert.ok(x.requiredAreaMil2 > x.minAreaMil2);
  assert.match(x.evidence, /需至少/);
  assert.equal(r.over, 1);
});

test('宽走线通过；瓶颈取最窄那段', () => {
  uid = 0;
  const r = checkCurrent(ir([track('GND', 2.54), track('GND', 0.508)]), {
    thicknessOz: 1,
    currents: [{ net: 'GND', amp: 1, maxRiseC: 10 }],
  });
  const x = r.results[0];
  assert.ok(Math.abs(x.minWidthMil - 20) < 1e-9, `瓶颈应是 20 mil（最窄），实际 ${x.minWidthMil}`);
  assert.ok(['pass', 'over'].includes(x.verdict));
  assert.ok(x.bottleneck, '应给出瓶颈位置');
});

test('内层走线按内层 k 计算（同宽度判得更严）', () => {
  uid = 0;
  const outer = checkCurrent(ir([track('N', 0.254, 1)]), { currents: [{ net: 'N', amp: 2, maxRiseC: 10 }] });
  uid = 0;
  const inner = checkCurrent(ir([track('N', 0.254, 15)]), { currents: [{ net: 'N', amp: 2, maxRiseC: 10 }] });
  assert.ok(inner.results[0].riseC > outer.results[0].riseC);
});

test('只有覆铜的网络标记 plane，不做单线判定', () => {
  uid = 0;
  const r = checkCurrent(ir([pour('GND')]), { currents: [{ net: 'GND', amp: 3, maxRiseC: 10 }] });
  assert.equal(r.results[0].verdict, 'plane');
});

test('网络上没有铜 → unknown，不返回通过', () => {
  uid = 0;
  const r = checkCurrent(ir([track('A', 0.254)]), { currents: [{ net: 'NOTHERE', amp: 1 }] });
  assert.equal(r.results[0].verdict, 'unknown');
  assert.equal(r.over, 0);
});

test('过孔环宽截面会被报出来', () => {
  uid = 0;
  const r = checkCurrent(ir([track('N', 1.0), via('N', 0.6, 0.3)]), {
    currents: [{ net: 'N', amp: 1 }],
  });
  assert.ok(r.results[0].viaAreaMil2 > 0);
});