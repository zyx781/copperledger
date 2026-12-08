import test from 'node:test';
import assert from 'node:assert/strict';

import { checkIsolation, netMatches } from '../src/verdict/elec.js';

const LAYERS = [
  { id: 1, name: 'Top', kind: 'copper' },
  { id: 2, name: 'Bottom', kind: 'copper' },
];

let uid = 0;
const track = (net, x0, y0, x1, y1, w = 0.254, layer = 1) => ({
  uid: ++uid, id: 't' + uid, kind: 'track', net, layerIds: [layer], locked: false,
  width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
});
const ir = (prims) => ({ project: 'test', layers: LAYERS, nets: [], prims, rules: [] });

test('网络匹配：精确与前缀通配', () => {
  assert.equal(netMatches('GND', ['GND']), true);
  assert.equal(netMatches('GND_S', ['GND']), false);
  assert.equal(netMatches('GND_S', ['GND*']), true);
  assert.equal(netMatches('+5V', ['+3V3', '+5V']), true);
  assert.equal(netMatches('VM', ['L', 'N']), false);
});

test('两个域距离足够 → pass', () => {
  uid = 0;
  const r = checkIsolation(ir([
    track('HV', 0, 0, 10, 0, 0.254, 1),
    track('LV', 0, 5, 10, 5, 0.254, 1),
  ]), {
    domains: { PRIMARY: ['HV'], SECONDARY: ['LV'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 4 }],
  });
  const x = r.isolation[0];
  assert.equal(x.verdict, 'pass');
  // 中心距 5mm − 两条线各 0.127 半宽 = 4.746mm
  assert.ok(Math.abs(x.minDistanceMm - 4.746) < 1e-3, `实测 ${x.minDistanceMm}`);
  assert.equal(r.breaches, 0);
});

test('两个域距离不足 → breach，并指出具体网络与层', () => {
  uid = 0;
  const r = checkIsolation(ir([
    track('HV', 0, 0, 10, 0, 0.254, 1),
    track('LV', 0, 2, 10, 2, 0.254, 1),
  ]), {
    domains: { PRIMARY: ['HV'], SECONDARY: ['LV'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 4 }],
  });
  const x = r.isolation[0];
  assert.equal(x.verdict, 'breach');
  assert.equal(x.primA.net, 'HV');
  assert.equal(x.primB.net, 'LV');
  assert.deepEqual(x.layers, [1]);
  assert.equal(r.breaches, 1);
});

test('两个域在铜上已连通 → shorted（比 breach 更严重）', () => {
  uid = 0;
  const r = checkIsolation(ir([
    track('HV', 0, 0, 10, 0, 0.254, 1),
    track('LV', 0, 0.2, 10, 0.2, 0.254, 1),
  ]), {
    domains: { PRIMARY: ['HV'], SECONDARY: ['LV'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 4 }],
  });
  assert.equal(r.isolation[0].verdict, 'shorted');
});

test('没有同层铜时明确报错，不返回 0', () => {
  uid = 0;
  const r = checkIsolation(ir([
    track('HV', 0, 0, 10, 0, 0.254, 1),
    track('LV', 0, 5, 10, 5, 0.254, 2),
  ]), {
    domains: { PRIMARY: ['HV'], SECONDARY: ['LV'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 4 }],
  });
  assert.ok(r.isolation[0].error, '应给出无法计算的原因');
  assert.equal(r.isolation[0].minDistanceMm, null);
});

test('未给要求值 → unknown，不当成通过', () => {
  uid = 0;
  const r = checkIsolation(ir([
    track('HV', 0, 0, 10, 0, 0.254, 1),
    track('LV', 0, 5, 10, 5, 0.254, 1),
  ]), {
    domains: { PRIMARY: ['HV'], SECONDARY: ['LV'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'] }],
  });
  assert.equal(r.isolation[0].verdict, 'unknown');
  assert.equal(r.breaches, 0);
});

test('一个网络同时匹配多个域会被报出来（避免配置歧义被静默吞掉）', () => {
  uid = 0;
  const r = checkIsolation(ir([
    track('GND', 0, 0, 10, 0, 0.254, 1),
    track('HV', 0, 5, 10, 5, 0.254, 1),
  ]), {
    domains: { PRIMARY: ['HV', 'GND'], SECONDARY: ['GND'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 1 }],
  });
  assert.ok(r.multiDomainNets.some((m) => m.net === 'GND' && m.domains.length === 2));
});

test('域内没有铜时给出明确说明', () => {
  uid = 0;
  const r = checkIsolation(ir([track('HV', 0, 0, 10, 0)]), {
    domains: { PRIMARY: ['HV'], SECONDARY: ['NOTHING'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 1 }],
  });
  assert.ok(r.isolation[0].error);
});