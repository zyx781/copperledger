import { test } from 'node:test';
import assert from 'node:assert/strict';

import { netRoutability, padWireGap, WIRE_PROX_MM, WIRE_CONTACT_MM } from '../src/verdict/intent.js';

/** 造一块只有焊盘/走线/过孔的合成板 */
function board({ pads = [], tracks = [], vias = [] } = {}) {
  let uid = 1;
  const prims = [];
  for (const p of pads) {
    prims.push({ kind: 'pad', uid: String(uid++), net: p.net, x: p.x, y: p.y, shapeMm: p.shapeMm ?? ['RECT', 1, 1] });
  }
  for (const t of tracks) {
    prims.push({
      kind: 'track', uid: String(uid++), net: t.net, width: t.width ?? 0.2,
      points: [{ x: t.x0, y: t.y0 }, { x: t.x1, y: t.y1 }],
    });
  }
  for (const v of vias) {
    prims.push({ kind: 'via', uid: String(uid++), net: v.net, x: v.x, y: v.y, diameter: v.diameter ?? 0.4 });
  }
  return { prims };
}

test('净距离 = 中心线距 − 走线半宽 − 焊盘半边长', () => {
  // 焊盘 RECT 1×1 → 半边 0.5；走线宽 0.2 → 半宽 0.1；中心线距 2.0
  const pad = { x: 0, y: 0, shapeMm: ['RECT', 1, 1] };
  const gap = padWireGap(pad, [{ kind: 'track', width: 0.2, points: [{ x: 2, y: 0 }, { x: 4, y: 0 }] }]);
  assert.equal(+gap.toFixed(6), 1.4);
});

test('走线压住焊盘中心 → 净距离为负，不算孤儿', () => {
  const ir = board({
    pads: [{ net: 'N1', x: 0, y: 0 }],
    tracks: [{ net: 'N1', x0: -2, y0: 0, x1: 2, y1: 0 }],
  });
  const r = netRoutability(ir);
  assert.equal(r.orphanPads, 0);
  assert.equal(r.perNet.get('N1').routed, true);
});

test('同网走线差 1.4 mm 够不到焊盘 → 孤儿，该网未布通', () => {
  const ir = board({
    pads: [{ net: 'N1', x: 0, y: 0 }],
    tracks: [{ net: 'N1', x0: 2, y0: 0, x1: 4, y1: 0 }],
  });
  const r = netRoutability(ir);
  assert.equal(r.orphanPads, 1);
  assert.equal(r.perPad.get('1').orphan, true);
  assert.equal(r.perNet.get('N1').routed, false);
});

test('孤儿率口径的两侧：净距 0.04 不算孤儿，0.06 算孤儿', () => {
  // 距离 = 净距 + 半宽 0.1 + 半边 0.5
  // 不拿"恰好 0.05"当契约：0.65 − 0.1 − 0.5 在浮点里是 0.05000000000000004，
  // 正好站在边界外——这是构造误差，不是判据行为。
  const ok = board({
    pads: [{ net: 'N1', x: 0, y: 0 }],
    tracks: [{ net: 'N1', x0: 0.64, y0: 0, x1: 2, y1: 0 }],
  });
  assert.equal(+padWireGap(ok.prims[0], [ok.prims[1]]).toFixed(6), 0.04);
  assert.equal(netRoutability(ok).perPad.get('1').orphan, false);
  // 但"已布通"用更严的 10µm 口径：差 40µm 不算接触
  assert.equal(netRoutability(ok).perNet.get('N1').routed, false);

  const bad = board({
    pads: [{ net: 'N1', x: 0, y: 0 }],
    tracks: [{ net: 'N1', x0: 0.66, y0: 0, x1: 2, y1: 0 }],
  });
  assert.equal(netRoutability(bad).perPad.get('1').orphan, true);
});

test('过孔按半径算（不是按中心点）', () => {
  const near = board({ pads: [{ net: 'N1', x: 0, y: 0 }], vias: [{ net: 'N1', x: 0.6, y: 0 }] });
  // 0.6 − 0.2(半径) − 0.5(半边) = −0.1
  assert.equal(netRoutability(near).perNet.get('N1').routed, true);

  const far = board({ pads: [{ net: 'N1', x: 0, y: 0 }], vias: [{ net: 'N1', x: 1, y: 0 }] });
  // 1.0 − 0.2 − 0.5 = 0.3 > 0.05
  assert.equal(netRoutability(far).perNet.get('N1').routed, false);
});

test('一个网里连上一个没连上 → 整网算未布通（只报它，不报"全板都没布"）', () => {
  const ir = board({
    pads: [{ net: 'N1', x: 0, y: 0 }, { net: 'N1', x: 10, y: 0 }],
    tracks: [{ net: 'N1', x0: -2, y0: 0, x1: 2, y1: 0 }],
  });
  const r = netRoutability(ir);
  assert.equal(r.orphanPads, 1);
  assert.equal(r.countedPads, 2);
  assert.equal(r.orphanRate, 0.5);
  assert.deepEqual(
    { pads: r.perNet.get('N1').pads, orphans: r.perNet.get('N1').orphans, routed: r.perNet.get('N1').routed },
    { pads: 2, orphans: 1, routed: false },
  );
});

test('没有任何走线的网络：全部焊盘都是孤儿，hasWire=false', () => {
  const ir = board({ pads: [{ net: 'N1', x: 0, y: 0 }, { net: 'N1', x: 5, y: 0 }] });
  const r = netRoutability(ir);
  assert.equal(r.perNet.get('N1').routed, false);
  assert.equal(r.perNet.get('N1').hasWire, false);
  assert.equal(r.orphanPads, 2);
  assert.equal(r.orphanRate, 1);
});

test('不同网络的走线不算数（串网不能把孤儿焊盘"救活"）', () => {
  const ir = board({
    pads: [{ net: 'N1', x: 0, y: 0 }],
    tracks: [{ net: 'N2', x0: -2, y0: 0, x1: 2, y1: 0 }],
  });
  assert.equal(netRoutability(ir).perNet.get('N1').routed, false);
});

test('无焊盘的板：orphanRate 为 null 而不是 0', () => {
  const r = netRoutability({ prims: [] });
  assert.equal(r.countedPads, 0);
  assert.equal(r.orphanRate, null);
  assert.equal(r.layerAware, false); // 没有层信息时不做层过滤
});

// ── "已布通"必须用严格口径（F59 第五节）──────────────────────────────────

test('差 11.6 µm 没接上：不算孤儿（0.05 宽松口径），但**不算已布通**', () => {
  // 焊盘半边 0.5、走线半宽 0.1；中心距 = 0.5+0.1+0.0116
  const ir = {
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['RECT', 1, 1] },
      { kind: 'track', uid: 't1', net: 'N1', width: 0.2, points: [{ x: 0.6116, y: 0 }, { x: 2, y: 0 }] },
    ],
  };
  const r = netRoutability(ir);
  assert.equal(r.perPad.get('p1').orphan, false, '0.0116 ≤ 0.05，按孤儿率口径算"开始布了"');
  assert.equal(r.perPad.get('p1').contacted, false, '但没接触');
  assert.equal(r.perNet.get('N1').routed, false, '所以整网不算已布通');
});

test('真接触（净距 ≤10 µm）才算已布通', () => {
  const ir = {
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['RECT', 1, 1] },
      { kind: 'track', uid: 't1', net: 'N1', width: 0.2, points: [{ x: 0.605, y: 0 }, { x: 2, y: 0 }] },
    ],
  };
  const r = netRoutability(ir);
  assert.equal(+r.perPad.get('p1').gapMm.toFixed(6), 0.005);
  assert.equal(r.perNet.get('N1').routed, true);
  assert.equal(r.contactMm, WIRE_CONTACT_MM);
  assert.ok(WIRE_CONTACT_MM < WIRE_PROX_MM);
});

test('两个阈值可分别覆盖（诊断与门禁用不同口径时不互相牵连）', () => {
  const ir = {
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['RECT', 1, 1] },
      { kind: 'track', uid: 't1', net: 'N1', width: 0.2, points: [{ x: 0.62, y: 0 }, { x: 2, y: 0 }] },
    ],
  };
  // 净距 0.02：默认两口径都不算已布通；把 contactMm 放宽到 0.05 才算
  assert.equal(netRoutability(ir).perNet.get('N1').routed, false);
  assert.equal(netRoutability(ir, { contactMm: 0.05 }).perNet.get('N1').routed, true);
});

// ── 层匹配（F55 的坑：只算二维投影会生出一批假"已布通"）──────────────────

const TWO_LAYER = { layers: [{ id: 1, kind: 'copper' }, { id: 2, kind: 'copper' }] };

test('顶层同网走线正上方压着底层焊盘 → 不算已布线（投影 0 mm 也没用）', () => {
  const ir = {
    ...TWO_LAYER,
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['RECT', 0.6, 0.6], layerIds: [2] },
      { kind: 'track', uid: 't1', net: 'N1', width: 0.2, layerIds: [1], points: [{ x: -2, y: 0 }, { x: 2, y: 0 }] },
    ],
  };
  const r = netRoutability(ir);
  assert.equal(r.layerAware, true);
  assert.equal(r.perNet.get('N1').routed, false);
  assert.equal(r.perPad.get('p1').orphan, true);
  assert.equal(r.perPad.get('p1').gapMm, null); // 没有同层走线可比
});

test('同一条走线放到焊盘那层 → 布通', () => {
  const ir = {
    ...TWO_LAYER,
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['RECT', 0.6, 0.6], layerIds: [2] },
      { kind: 'track', uid: 't1', net: 'N1', width: 0.2, layerIds: [2], points: [{ x: -2, y: 0 }, { x: 2, y: 0 }] },
    ],
  };
  assert.equal(netRoutability(ir).perNet.get('N1').routed, true);
});

test('过孔贯通全部铜层：另一层的过孔打在焊盘上也算已布线', () => {
  const ir = {
    ...TWO_LAYER,
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['RECT', 0.6, 0.6], layerIds: [2] },
      { kind: 'via', uid: 'v1', net: 'N1', x: 0.2, y: 0, diameter: 0.4, layerIds: [1, 2] },
    ],
  };
  assert.equal(netRoutability(ir).perNet.get('N1').routed, true);
});

test('通孔焊盘（layer 12）对所有铜层都算', () => {
  const ir = {
    ...TWO_LAYER,
    prims: [
      { kind: 'pad', uid: 'p1', net: 'N1', x: 0, y: 0, shapeMm: ['CIRCLE', 1, 1], layerIds: [12] },
      { kind: 'track', uid: 't1', net: 'N1', width: 0.2, layerIds: [1], points: [{ x: -2, y: 0 }, { x: 2, y: 0 }] },
    ],
  };
  assert.equal(netRoutability(ir).perNet.get('N1').routed, true);
});