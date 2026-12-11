import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  trackProjKind, gapMechanism, mechanismNote, mechanismFamily, gapFix, FAB_ACTIONABLE_MM, mechGate, MECHANISM_NOTE,
} from '../src/verdict/gapmech.js';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { buildConnectivity } from '../src/verdict/connect.js';

const pad = (x, y) => ({ kind: 'pad', x, y });
const via = (x, y) => ({ kind: 'via', x, y });
const trk = (...pts) => ({ kind: 'track', points: pts.map(([x, y]) => ({ x, y })) });

test('机制：走线从焊盘旁边路过 → interior；端点对着焊盘 → endpoint', () => {
  // 焊盘在 (0,0)，走线沿 y=1 从 x=-5 到 x=5：最近点在中段
  assert.equal(trackProjKind(pad(0, 0), trk([-5, 1], [5, 1])), 'interior');
  // 走线从 (0,1) 出发向 +x：最近点就是它的端点
  assert.equal(trackProjKind(pad(0, 0), trk([0, 1], [5, 1])), 'endpoint');
  // 折线：只要有一段的中段更近，就算 interior
  assert.equal(trackProjKind(pad(0, 0), trk([0, 1], [0, 5], [3, 5])), 'endpoint');
});

test('机制：五种情况各归各位', () => {
  assert.equal(gapMechanism(pad(0, 0), trk([0, 1], [5, 1]), true), 'track-endpoint');
  assert.equal(gapMechanism(pad(0, 0), trk([-5, 1], [5, 1]), true), 'track-interior');
  assert.equal(gapMechanism(pad(0, 0), via(0.3, 0), true), 'via-standoff');
  assert.equal(gapMechanism(pad(0, 0), pad(1, 0), true), 'pad-to-pad');
  assert.equal(gapMechanism(pad(0, 0), pad(1, 0), false), 'no-wire-on-net', '网络里没有任何走线时优先说这个');
});

const pour = (x, y) => ({ kind: 'pour', x, y });

test('机制：F71 把原来掉进 other 的组合也认下来', () => {
  // 之前这些都是 `other:track↔via` 之类，占全语料断口 39.9%
  assert.equal(gapMechanism(trk([0, 0], [1, 0]), via(2, 0), true), 'track-via-gap');
  assert.equal(gapMechanism(trk([0, 0], [1, 0]), trk([1.1, 0], [3, 0]), true), 'route-break');
  assert.equal(gapMechanism(via(0, 0), via(1, 0), true), 'via-via-gap');
  assert.equal(gapMechanism(pour(0, 0), pour(5, 0), true), 'pour-split');
  // F74：只有覆铜、没有任何走线的网络，也要先说 pour-split，不能落成 no-wire-on-net
  assert.equal(gapMechanism(pour(0, 0), pour(5, 0), false), 'pour-split');
  // 铜皮那一侧要带上"另一侧是什么"，因为修法不一样（改铜皮边界 vs 拉走线）
  assert.equal(gapMechanism(pour(0, 0), pad(2, 0), true), 'pour-unreached:pad');
  assert.equal(gapMechanism(trk([0, 0], [1, 0]), pour(5, 0), true), 'pour-unreached:track');
  assert.equal(gapMechanism(via(0, 0), pour(5, 0), true), 'pour-unreached:via');
});

test('机制：分不出来的组合要自述种类，不留黑桶', () => {
  const m = gapMechanism({ kind: 'keepout' }, pad(0, 0), true);
  assert.equal(m, 'other:keepout↔pad');
  assert.ok(mechanismNote(m).includes('keepout↔pad'), `说明里要带上种类：${mechanismNote(m)}`);
  assert.equal(gapMechanism(null, pad(0, 0), true), 'other');
  assert.equal(mechanismNote('other'), MECHANISM_NOTE.other);
  // 门禁按类别看：子类不能把分母切碎，other 的后缀也归到 other
  assert.equal(mechanismFamily(m), 'other');
  assert.equal(mechanismFamily('pour-unreached:pad'), 'pour-unreached');
  assert.equal(mechanismFamily('track-endpoint'), 'track-endpoint');
});

test('机制（F73）：同网铜皮在自己的焊盘周围挖了洞 → pour-antipad，不是 pour-unreached', () => {
  assert.equal(gapMechanism(pour(0, 0), pad(0, 0), true, { inPourHole: true }), 'pour-antipad');
  assert.equal(gapMechanism(pour(0, 0), pad(0, 0), true), 'pour-unreached:pad', '没有洞的信息时不许猜');
  assert.equal(gapMechanism(pour(0, 0), via(0, 0), true, { inPourHole: true }), 'pour-antipad');
  assert.ok(MECHANISM_NOTE['pour-antipad'].includes('洞'));
  assert.equal(mechanismNote('pour-antipad'), MECHANISM_NOTE['pour-antipad']);
});

test('机制（F73 端到端）：铜皮把同网焊盘圈在洞里 → 断口诊断为 pour-antipad', () => {
  // 焊盘在 (0,0)，同网铜皮盖住 -2..20 的方块，但在焊盘周围挖了一个 3×3 的洞：
  // 铜皮与焊盘同网、几何上不相连 → 这就是"热焊盘辐条一根都没连上"的形态。
  // 用合成 IR 而不是 KiCad 文本：这里要验的是我们自己的洞语义（F22/F73），
  // 不该被 KiCad 的 filled_polygon 写法差异干扰。
  const LAYERS = [{ id: 1, name: 'Top', kind: 'copper' }];
  const square = [[{ x: -2, y: -2 }, { x: 20, y: -2 }, { x: 20, y: 12 }, { x: -2, y: 12 }]];
  const hole = [{ x: -1.5, y: -1.5 }, { x: 1.5, y: -1.5 }, { x: 1.5, y: 1.5 }, { x: -1.5, y: 1.5 }];
  let uid = 0;
  const prims = [
    { uid: ++uid, id: 'p1', kind: 'pad', net: 'N1', layerIds: [1], x: 0, y: 0, rotation: 0, padNumber: '1', shape: ['RECT', 1, 1, 0], shapeMm: ['RECT', 1, 1, 0] },
    { uid: ++uid, id: 't1', kind: 'track', net: 'N1', layerIds: [1], width: 0.2, points: [{ x: 8, y: 8 }, { x: 9, y: 8 }] },
    { uid: ++uid, id: 'z1', kind: 'pour', net: 'N1', layerIds: [1], name: 'P', priority: 0, fillMethod: 'solid', lineWidthMm: 0.2, poly: square[0], holes: [hole] },
  ];
  const conn = buildConnectivity({ project: 't', layers: LAYERS, nets: [{ name: 'N1' }], prims, rules: [] }, { full: true, topN: 9 });
  assert.equal(conn.opens.length, 1, `应当只有一个未连接网络，实际 ${conn.opens.length}`);
  const g = conn.opens[0].gap;
  assert.equal(g.mechanism, 'pour-antipad', `焊盘被同网铜皮挖洞圈住，实际机制 ${g.mechanism}`);
  assert.equal(g.pair.a.includes('pour') || g.pair.a.includes('pad'), true);

  // 对照组：同一个洞、但洞大到把焊盘之外也一起圈进来不会改变结论；
  // 把洞拿掉（铜皮连成一片）则网络直接连通，不再有断口
  const flat = prims.map((p) => (p.kind === 'pour' ? { ...p, holes: [] } : p));
  const conn2 = buildConnectivity({ project: 't', layers: LAYERS, nets: [{ name: 'N1' }], prims: flat, rules: [] }, { full: true, topN: 9 });
  assert.equal(conn2.opens.length, 0, '铜皮盖上焊盘后不该再报断口');
});

test('机制门禁（F71）：other 占比超过上限就算失败，且按家族聚合子类', () => {
  const ok = mechGate({ 'track-endpoint': 90, 'pour-unreached:pad': 9, 'other:keepout↔pad': 1 });
  assert.equal(ok.total, 100);
  assert.equal(ok.other, 1);
  assert.equal(ok.share, 0.01);
  assert.equal(ok.ok, true);

  // 子类不许把分母切碎：other:xxx 全部计进 other
  const bad = mechGate({ 'track-endpoint': 50, 'other:a↔b': 30, 'other:c↔d': 20 });
  assert.equal(bad.other, 50);
  assert.equal(bad.share, 0.5);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.over.sort(), ['other:a↔b', 'other:c↔d']);

  // 边界：正好等于上限算通过；空表不算失败
  assert.equal(mechGate({ 'other': 10, 'track-endpoint': 90 }, { maxOther: 0.1 }).ok, true);
  assert.equal(mechGate({}, {}).ok, true);
  assert.equal(mechGate({}, {}).share, 0);
});

test('机制说明：每种已知机制都有一句人话', () => {
  for (const k of ['track-endpoint', 'track-interior', 'via-standoff', 'pad-to-pad', 'no-wire-on-net',
    'track-via-gap', 'route-break', 'via-via-gap', 'pour-split', 'pour-unreached', 'pour-antipad', 'missing-via']) {
    assert.ok(MECHANISM_NOTE[k] && MECHANISM_NOTE[k].length > 6, k);
    assert.equal(mechanismNote(k), MECHANISM_NOTE[k]);
  }
  // 带子类的说明要能落到父类那句上，并把另一侧补出来
  assert.equal(mechanismNote('pour-unreached:track'), MECHANISM_NOTE['pour-unreached'] + '（断口另一侧是 track）');
});

test('修复方向（F71）：给的是几何下界，方向从这一侧指到对方最近点', () => {
  const f = gapFix(pad(0, 0), trk([0, 1], [5, 1]), 0.15);
  assert.ok(f, '有间隙就要给方向');
  assert.equal(f.mm, 0.15);
  assert.equal(f.actionable, true);
  assert.deepEqual(f.from, { x: 0, y: 0 });
  assert.deepEqual(f.toward, { x: 0, y: 1 }, '走线取离焊盘最近的折点');
  assert.ok(f.note.includes('几何下界'), '必须说清这不是"改完就合规"');

  // 走线取的是**离对方最近**的折点，不是第一个点
  const g = gapFix(trk([9, 9], [1, 0.5], [0.2, 0]), pad(0, 0), 0.2);
  assert.deepEqual(g.from, { x: 0.2, y: 0 });
  assert.deepEqual(g.toward, { x: 0, y: 0 });

  // 没有间隙 / 没有图元 → 不给假方向
  assert.equal(gapFix(pad(0, 0), pad(1, 0), 0), null);
  assert.equal(gapFix(null, pad(1, 0), 0.1), null);
  assert.equal(gapFix({ kind: 'pad' }, { kind: 'pad' }, 0.1), null, '没有参考点就不编');
});

test('修复方向（F71）：低于 0.05mm 的间距要标成微缝，别当"再拉一点"的活', () => {
  const micro = gapFix(pad(0, 0), pour(0, 0.014), 0.014);
  assert.equal(micro.actionable, false);
  assert.ok(micro.note.includes('14.0 µm'), `要把微米数写出来：${micro.note}`);
  assert.ok(micro.note.includes('铜皮/焊盘数据自身的缝隙'));
  assert.equal(FAB_ACTIONABLE_MM, 0.05);
  // 边界：正好等于阈值算可执行
  assert.equal(gapFix(pad(0, 0), pad(0, 0.05), 0.05).actionable, true);
  assert.equal(gapFix(pad(0, 0), pad(0, 0.0499), 0.0499).actionable, false);
});

test('产品里要能看见：同网走线端点差 0.1mm 没够到焊盘 → pad-unreached + track-endpoint', () => {
  const text = `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fp" (layer "F.Cu") (at 0 0)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "N1")))
  (segment (start -3 1.5) (end 6 1.5) (width 0.2) (layer "F.Cu") (net 1))
)`;
  // 焊盘半高 0.5，走线中心 y=1.5、半宽 0.1 → 净距 = 1.5 - 0.1 - 0.5 = 0.9 > 0.2（not-routed）
  const a = kicadPcbToIr(text, { project: 't' });
  const ca = buildConnectivity(a.ir, { topN: 9 });
  assert.equal(ca.opens.length, 1);
  assert.equal(ca.opens[0].gap.verdict, 'not-routed');
  assert.equal(ca.opens[0].gap.mechanism, 'track-interior', '走线从焊盘旁边路过（最近点在中段）');

  // 把走线挪到离焊盘 0.15mm（中心线 y = 0.5 + 0.1 + 0.15 = 0.75）→ pad-unreached，机制是端点
  const text2 = text.replace('(start -3 1.5) (end 6 1.5)', '(start 0 0.75) (end 6 0.75)');
  const b = kicadPcbToIr(text2, { project: 't' });
  const cb = buildConnectivity(b.ir, { topN: 9 });
  assert.equal(cb.opens.length, 1, '焊盘与走线仍不接触');
  const g = cb.opens[0].gap;
  assert.equal(g.mechanism, 'track-endpoint', '走线端点正对焊盘、差 0.15mm 没够到');
  assert.equal(g.verdict, 'pad-unreached');
  assert.ok(g.gapMm > 0.1 && g.gapMm < 0.2, `净距应在 0.1~0.2 之间，实际 ${g.gapMm}`);
  assert.ok(String(g.mechanismNote).length > 6, '必须带一句人话');
});