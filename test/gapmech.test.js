import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  trackProjKind, gapMechanism, mechanismNote, mechanismFamily, gapFix, FAB_ACTIONABLE_MM, MECHANISM_NOTE,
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

test('机制说明：每种已知机制都有一句人话', () => {
  for (const k of ['track-endpoint', 'track-interior', 'via-standoff', 'pad-to-pad', 'no-wire-on-net',
    'track-via-gap', 'route-break', 'via-via-gap', 'pour-split', 'pour-unreached']) {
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