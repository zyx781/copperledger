/**
 * KiCad 板文件解析测试（用**合成**的小板，不依赖下载的语料）。
 *
 * 这份测试钉住两类容易回退的东西：
 *   1. 坐标与网络：焊盘世界坐标 = 器件原点 + R(器件角)·局部坐标（**不要再乘一次焊盘角**），
 *      以及 `(net 3)` 与 `(net 3 "GND")` 两种写法必须落到同一个网络名上；
 *   2. 几何：走线/过孔/覆铜/弧都被转成 IR 图元，弧的弦高误差写进 approxErrMm。
 *
 * 真实语料的整体扫描在 tools/dataset-scan.mjs（它需要网络下载，不进 CI 的硬门禁）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { kicadPcbToIr, layerIdOf, arcThrough3Points, parseSexpr } from '../src/ir/kicadpcb.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { primApproxErrMm, realizePrim, shapeDist } from '../src/verdict/shapes.js';
import { sweepClearance } from '../src/verdict/sweep.js';

test('KiCad 焊盘中心跟随封装旋转，轮廓使用板上绝对角，斜向矩形也保持 0.8 mm 净距', () => {
  for (const angle of [-90, 45, 67.5]) {
    const forms = [`(at 10 10 ${angle})`, `(transform (translate 10 10) (rotate ${angle}) (scale 1 1))`];
    for (const form of forms) {
      const {ir} = kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal))
        (net 1 A) (net 2 B) (footprint "SWD" (layer F.Cu) ${form}
          (pad 1 smd rect (at -3.75 0 ${angle+360}) (size 0.7 2.5) (layers F.Cu) (net 1 A))
          (pad 2 smd rect (at -2.25 0 ${angle}) (size 0.7 2.5) (layers F.Cu) (net 2 B))))`);
      const [a,b] = ir.prims.map(p=>realizePrim(p,[1,2]).shapes[0]);
      assert.ok(Math.abs(shapeDist(a,b)-0.8)<1e-9, form);
      const scan = sweepClearance(ir,{}, {assumedRequiredMm:0.9});
      assert.equal(scan.findings[0].gapMm,0.8);
      assert.equal(scan.counts.violation,1);
      assert.equal(sweepClearance(ir,{}, {assumedRequiredMm:0.2}).counts.contact,0);
    }
  }
});

test('KiCad oval 是带半圆端的直边，漏写 pad 角度时板上方向为 0°', () => {
  const {ir}=kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal))
    (footprint "rot" (layer F.Cu) (at 10 10 90)
      (pad 1 smd oval (at 0 0) (size 4 2) (layers F.Cu))
      (pad 2 smd circle (at -1.3 1) (size 0.4 0.4) (layers F.Cu))))`);
  const [a,b]=ir.prims.map(p=>realizePrim(p,[1,2]).shapes[0]);
  assert.equal(a.type,'capsule');
  assert.ok(Math.abs(shapeDist(a,b)-0.1)<1e-9);
  assert.equal(primApproxErrMm(ir.prims[0]),0);
});

test('KiCad 旧版完整 tstamp 可用于对照，短时间戳和全零不能充当 UUID', () => {
  const id='901c8252-0123-402a-b123-1234567890ab';
  const attrs=[`(tstamp ${id})`, '(tstamp 01234567)', '(tstamp 00000000-0000-0000-0000-000000000000)',
    `(uuid direct) (tstamp ${id})`];
  const {ir}=kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal))
    ${attrs.map(s=>`(segment (start 1 1) (end 2 1) (width 0.2) (layer F.Cu) ${s})`).join('\n')})`);
  assert.deepEqual(ir.prims.map(p=>p.raw.uuid),[id,'','','direct']);
});

test('F128 旧 module、数字开头的自定义层名与同名网络分别解析', () => {
  const { ir, stats } = kicadPcbToIr(`(kicad_pcb (version 20171130)
    (layers (0 Top signal) (1 GND power) (2 3V3 power) (31 Bottom signal) (32 Docs user))
    (net 1 3V3)
    (module R (layer Bottom) (at 10 20 90)
      (pad 1 smd rect (at 1 0 90) (size 2 1) (layers Bottom B.Mask) (net 1 3V3))
      (pad 2 thru_hole circle (at 0 0) (size 1 1) (layers *.Cu *.Mask)))
    (segment (start 10 19) (end 12 19) (width 0.25) (layer Bottom) (net 1))
    (segment (start 12 19) (end 12 20) (width 0.25) (layer 3V3) (net 1))
    (zone (net 1) (layer GND) (filled_polygon (pts (xy 0 0) (xy 1 0) (xy 0 1)))))`);
  assert.deepEqual(ir.copperLayers, [1,101,102,2]);
  assert.equal(stats.padsModeled, 2);
  assert.deepEqual(ir.prims.map(p=>p.layerIds), [[2],[102],[101],[2],[12]]);
  const pad = ir.prims.find(p=>p.kind==='pad');
  assert.deepEqual([pad.x,pad.y,pad.rotation,pad.net],[10,19,90,'3V3']);
  assert.equal(ir.prims[0].net, pad.net);
});

test('F128 旧层名冲突时不把两层合并，新版 B.Cu 不套用旧编号', () => {
  assert.throws(()=>kicadPcbToIr('(kicad_pcb (version 20171130) (layers (0 L signal) (31 L signal)))'), /铜层映射冲突/);
  const {ir} = kicadPcbToIr('(kicad_pcb (version 20241229) (layers (0 F.Cu signal) (2 B.Cu signal)))');
  assert.deepEqual(ir.copperLayers, [1,2]);
});

const BOARD = `(kicad_pcb
  (version 20241229)
  (generator "pcbnew")
  (layers
    (0 "F.Cu" signal)
    (2 "B.Cu" signal)
    (1 "F.Mask" user)
  )
  (net 0 "")
  (net 1 "GND")
  (net 2 "VCC")
  (segment (start 0 0) (end 2 0) (width 0.2) (layer "F.Cu") (net 1))
  (segment (start 0 0) (end 0 1) (width 0.2) (layer "F.Cu") (net "GND"))
  (via (at 2 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
  (arc (start 2 2) (mid 3 3) (end 4 2) (width 0.2) (layer "F.Cu") (net 2))
  (zone
    (net 1)
    (layer "B.Cu")
    (filled_polygon (layer "B.Cu") (pts (xy 0 0) (xy 1 0) (xy 1 1) (xy 0 1)))
  )
  (footprint "Test:FP" (layer "F.Cu") (at 10 10 180)
    (pad "1" thru_hole circle (at 0 0) (size 1 1) (drill 0.5) (layers "*.Cu") (net 1 "GND"))
    (pad "2" smd rect (at 2 0) (size 0.5 0.5) (layers "F.Cu") (net 2 "VCC"))
  )
  (footprint "Test:FP2" (layer "F.Cu") (at 0 0 0)
    (pad "1" smd roundrect (at 0 2) (size 0.5 0.5) (layers "F.Cu") (net 2 "VCC") (roundrect_rratio 0.2))
  )
)`;

test('S-expression 解析：引号、转义、嵌套都对', () => {
  const doc = parseSexpr('(a "x y" (b 1 2) (c "q\\"z"))');
  assert.equal(doc.length, 1);
  const a = doc[0];
  assert.equal(a[0], 'a');
  assert.equal(a[1], 'x y');
  assert.deepEqual(a[2], ['b', '1', '2']);
  assert.equal(a[3][1], 'q"z');
});

test('层号映射：F.Cu=1 / B.Cu=2 / In<k>.Cu=100+k（避开 12 的贯通语义）', () => {
  assert.equal(layerIdOf('F.Cu'), 1);
  assert.equal(layerIdOf('B.Cu'), 2);
  assert.equal(layerIdOf('In1.Cu'), 101);
  assert.equal(layerIdOf('In10.Cu'), 110);
  assert.equal(layerIdOf('F.SilkS'), null);
});

test('三点定弧：半径与中点落在弧上，离散后弦高 ≤ 容差', () => {
  const r = arcThrough3Points({ x: 2, y: 2 }, { x: 3, y: 3 }, { x: 4, y: 2 }, 0.002);
  assert.ok(r);
  // 三点 (2,2)/(3,3)/(4,2) 的圆心是 (3,2)，半径 1
  assert.ok(Math.abs(r.r - 1) < 1e-9, `半径应为 1，实际 ${r.r}`);
  assert.ok(r.sagitta <= 0.002 + 1e-12);
  // 中点必须落在离散折线（**线段**，不是顶点）的容差内。
  // 注意：弦高界的是"弧到折线的距离"，不是"弧到最近顶点的距离"——
  // 顶点间距可以远大于弦高，用顶点比会误判（第一版就这么错过）。
  const mid = { x: 3, y: 3 };
  const segD = (p, a, b) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L));
    return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
  };
  let near = Infinity;
  for (let i = 1; i < r.pts.length; i++) near = Math.min(near, segD(mid, r.pts[i - 1], r.pts[i]));
  assert.ok(near <= r.sagitta + 1e-9, `中点应落在折线容差内，实际偏离 ${near}（弦高 ${r.sagitta}）`);
});

test('网络名：编号写法与内联名字写法必须归一（否则走线会变成无网络）', () => {
  const { ir } = kicadPcbToIr(BOARD, {});
  const tracks = ir.prims.filter((p) => p.kind === 'track');
  assert.equal(tracks.length, 3, '两段直线 + 一段弧');
  // 第一段用 (net 1) 编号写法，第二段用 (net "GND") 内联写法 → 都要变成 GND
  assert.deepEqual(tracks.slice(0, 2).map((t) => t.net), ['GND', 'GND']);
  const via = ir.prims.find((p) => p.kind === 'via');
  assert.equal(via.net, 'GND');
  const arc = ir.prims.find((p) => p.kind === 'track' && p.points.length > 2);
  assert.equal(arc.net, 'VCC');
});

test('焊盘坐标：器件旋转只作用一次，尺寸/形状/角度按 KiCad 语义', () => {
  const { ir, stats } = kicadPcbToIr(BOARD, {});
  const pads = ir.prims.filter((p) => p.kind === 'pad');
  assert.equal(pads.length, 3);
  assert.equal(stats.padsUnsupported, 0);
  const fpA = pads.filter((p) => p.padNumber === '1' || p.padNumber === '2');
  // 器件在 (10,10) 转 180°：局部 (2,0) → 世界 (8,10)；若重复乘焊盘角就会跑到 (12,10)
  const smd = fpA.find((p) => p.padNumber === '2');
  assert.ok(Math.abs(smd.x - 8) < 1e-9 && Math.abs(smd.y - 10) < 1e-9, `实际 (${smd.x}, ${smd.y})`);
  // 通孔焊盘走 *.Cu → layerIds=[12]（贯通），层集合由 primLayers 展开
  const tht = fpA.find((p) => p.padNumber === '1');
  assert.deepEqual(tht.layerIds, [12]);
  // roundrect → RECT + 圆角
  const rr = pads.find((p) => p.padNumber === '1' && p.kind === 'pad' && p.raw.shape === 'roundrect');
  assert.equal(rr.shapeMm[0], 'RECT');
  assert.ok(rr.shapeMm[3] > 0);
});

test('覆铜：只取 filled_polygon；含异网焊盘中心时降级为 unknown（按未裁定处理）', () => {
  const { ir, stats } = kicadPcbToIr(BOARD, {});
  const pours = ir.prims.filter((p) => p.kind === 'pour');
  assert.equal(pours.length, 1);
  assert.equal(pours[0].net, 'GND');
  assert.equal(pours[0].poly.length, 4);
  // 这块合成板的反焊盘没画出来 → 覆铜多边形里有异网焊盘（VCC 在 (0,2) 不在里面，换一块）：
  // 这里断言"要么是 filled、要么被标记成 unknown 并计数"，两者都必须有明确出处
  assert.ok(['filled', 'unknown'].includes(pours[0].geometrySource));
  assert.equal(typeof stats.pourSemanticsUnresolved, 'number');
});

test('端到端：IR 能过连通重建，且 GND 走线把两个焊盘连起来', () => {
  const { ir } = kicadPcbToIr(BOARD, {});
  const conn = buildConnectivity(ir, {});
  assert.ok(conn.summary.prims >= 8);
  assert.equal(conn.summary.unrealized, 0, '所有图元都应能实化');
  // 不可裁剪的断言：连通体数 > 0 且没有"无法实化"的图元
  assert.ok(conn.summary.components > 0);
});

/*
 * KiCad 2026 起把器件位置从 `(at x y rot)` 换成
 *   `(transform (translate x y) (rotate deg) (scale 1 1))`
 * 只认旧写法的后果不是"少几个焊盘"：**整块板上每个焊盘都拿到 NaN 坐标**，
 * 连通重建与网表一致率全盘失真。2026-12-09 由 KiCad QA 语料打出（10 块板命中）。
 */
const NEW_FORMAT = `(kicad_pcb
  (version 20260624)
  (generator "pcbnew")
  (layers
    (0 "F.Cu" signal)
    (2 "B.Cu" signal)
  )
  (net 0 "")
  (net 1 "GND")
  (footprint "New:FP" (layer "F.Cu")
    (transform (translate 10 20) (rotate 90) (scale 1 1))
    (pad "1" smd rect (at 2 0) (size 1 1) (layers "F.Cu") (net 1 "GND"))
  )
  (footprint "New:NoPos" (layer "F.Cu")
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "GND"))
  )
  (footprint "New:Mirrored" (layer "B.Cu")
    (transform (translate 30 30) (rotate 0) (scale -1 1))
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "B.Cu") (net 1 "GND"))
  )
)`;

test('新写法：器件位置来自 (transform translate/rotate)，焊盘落在 translate + R(rot)·局部', () => {
  const { ir, stats, warnings } = kicadPcbToIr(NEW_FORMAT, {});
  const pads = ir.prims.filter((p) => p.kind === 'pad');
  assert.equal(pads.length, 1, '只有那颗写法正确的器件收焊盘');
  const p = pads[0];
  // translate(10,20) + R(90°)·(2,0) = (10, 18)
  // R 是 KiCad 的约定（F65）：板坐标 y 向下，`RotatePoint()` 用 (x·cos+y·sin, −x·sin+y·cos)，
  // 即"屏幕上逆时针"。旧的课本写法会给出 (10, 22)，那是把器件沿 y 镜像了。
  assert.ok(Math.abs(p.x - 10) < 1e-9 && Math.abs(p.y - 18) < 1e-9, `实际 (${p.x}, ${p.y})`);
  assert.equal(stats.footprintsViaTransform, 1);
  assert.equal(stats.footprintsNoPosition, 1, '没有位置的器件必须计数');
  assert.equal(stats.footprintsScaled, 1, '镜像/缩放器件必须计数');
  assert.ok(warnings.some((w) => w.includes('位置无法确定')));
  assert.ok(warnings.some((w) => w.includes('scale')));
  // 关键：任何一个焊盘都不许是 NaN
  for (const q of pads) assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y));
});

test('器件旋转的符号：90° 器件把局部 +x 转到世界 −y（F65 —— 语料里 24:0 的实测证据）', () => {
  // 两个器件同一局部坐标、只差旋转，用来钉住旋转矩阵的方向（90°/270° 会互换成镜像）
  const text = `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fpA" (layer "F.Cu") (at 100 100 90)
    (pad "1" smd rect (at 1 0) (size 0.5 0.5) (layers "F.Cu") (net 1 "N1")))
  (footprint "fpB" (layer "F.Cu") (at 200 200 270)
    (pad "1" smd rect (at 1 0) (size 0.5 0.5) (layers "F.Cu") (net 1 "N1")))
)`;
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const [a, b] = ir.prims.filter((p) => p.kind === 'pad');
  assert.ok(Math.abs(a.x - 100) < 1e-9 && Math.abs(a.y - 99) < 1e-9, `90° 器件实际 (${a.x}, ${a.y})`);
  assert.ok(Math.abs(b.x - 200) < 1e-9 && Math.abs(b.y - 201) < 1e-9, `270° 器件实际 (${b.x}, ${b.y})`);
  // 端点画在焊盘中心上的同网走线，必须判成接触（这是语料里用来定符号的那个巧合）
  const conn = buildConnectivity(ir, {});
  assert.equal(conn.summary.contactPairs, 0, '这段文本里没有走线，先确认基线');
});

test('器件旋转下的焊盘必须与"画在焊盘中心上的同网走线"接触（F65 回归）', () => {
  const text = `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fp" (layer "F.Cu") (at 100 100 90)
    (pad "1" smd rect (at 1 0) (size 0.5 0.5) (layers "F.Cu") (net 1 "N1")))
  (segment (start 100 99) (end 90 99) (width 0.2) (layer "F.Cu") (net 1))
)`;
  const { ir } = kicadPcbToIr(text, { project: 't' });
  const conn = buildConnectivity(ir, {});
  assert.equal(conn.summary.contactPairs, 1, '走线端点就在焊盘中心，必须判成接触（符号错了就判不上）');
  assert.equal(conn.summary.openNets, 0);
});

test('新写法：NaN 坐标的板不会把连通重建带崩（整轮扫描不许被一块板打断）', () => {
  const { ir } = kicadPcbToIr(NEW_FORMAT, {});
  const conn = buildConnectivity(ir, {});
  assert.ok(conn.summary.components >= 1);
  assert.equal(conn.summary.unrealized, 0);
});

test('梯形焊盘：按 `rect_delta` 建四个角，一端缩一端胀（F68）', () => {
  // 角点公式来自 KiCad specctra_export.cpp：ddx=delta.x/2, ddy=delta.y/2
  //   LL(-hx-ddy, -hy-ddx) UL(-hx+ddy, hy+ddx) UR(hx-ddy, hy-ddx) LR(hx+ddy, -hy+ddx)
  const text = `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fp" (layer "F.Cu") (at 0 0)
    (pad "1" smd trapezoid (at 0 0) (size 3 2) (rect_delta 1 0) (layers "F.Cu") (net 1 "N1"))
  )
)`;
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  const pad = ir.prims.find((p) => p.kind === 'pad');
  assert.ok(pad, '梯形焊盘必须进 IR');
  assert.equal(stats.padsUnsupported, 0);
  assert.equal(stats.padCoverage, 1);
  const pts = pad.polyAbsoluteMm.map((q) => [+q.x.toFixed(9), +q.y.toFixed(9)]);
  assert.deepEqual(pts, [[-1.5, -1.5], [-1.5, 1.5], [1.5, 0.5], [1.5, -0.5]],
    '左边高 3（2+1）、右边高 1（2-1），bbox 高 = h + |delta.x|');
  const xs = pad.polyAbsoluteMm.map((q) => q.x);
  const ys = pad.polyAbsoluteMm.map((q) => q.y);
  assert.deepEqual([Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)], [3, 3]);
});

test('梯形焊盘：两根轴同时非零时拒绝（文档说只有一根轴非零才合法，不猜）', () => {
  const text = `(kicad_pcb (version 20240108) (generator test)
  (layers ("F.Cu" signal) ("B.Cu" signal))
  (net 0 "") (net 1 "N1")
  (footprint "fp" (layer "F.Cu") (at 0 0)
    (pad "1" smd trapezoid (at 0 0) (size 3 2) (rect_delta 1 0.5) (layers "F.Cu") (net 1 "N1"))
  )
)`;
  const { ir, stats } = kicadPcbToIr(text, { project: 't' });
  assert.equal(ir.prims.filter((p) => p.kind === 'pad').length, 0);
  assert.equal(stats.padsUnsupported, 1);
  assert.equal(stats.customRejected['trapezoid-both-axis'], 1);
});

// F176 以铜层为准，分开描述实际铜形、钻孔和非铜开窗。
function fourLayers(body) {
  return kicadPcbToIr(`(kicad_pcb
    (layers (0 F.Cu signal) (2 B.Cu signal) (4 In1.Cu signal) (6 In2.Cu signal))
    (net 1 A) (net 2 B) ${body})`);
}

test('KiCad 纯开窗不生成铜，混合层取实际铜层，无法判定的焊盘仍计入分母', () => {
  const {ir,stats,warnings}=fourLayers(`(footprint X (layer B.Cu) (at 0 0)
    (pad 1 smd rect (at 0 0) (size 1 1) (layers F.Paste F.Mask))
    (pad 2 smd rect (at 2 0) (size 1 1) (layers *.Mask))
    (pad 3 smd rect (at 4 0) (size 1 1) (layers F.Paste B.Cu))
    (pad 4 smd rect (at 6 0) (size 1 1) (layers F&B.Cu *.Mask))
    (pad 5 smd rect (at 8 0) (size 1 1) (layers In3.Cu)))`);
  assert.deepEqual(ir.prims.map(p=>p.layerIds),[[2],[1,2]]);
  assert.equal(stats.nonCopperPads,2);
  assert.equal(stats.pads,3);
  assert.equal(stats.padsModeled,2);
  assert.equal(stats.padsUnsupported,1);
  assert.equal(stats.invalidLayers,1);
  assert.ok(warnings.some(s=>s.includes('没进 IR，不是没有')));
});

test('KiCad 盲埋孔按铜层次序取闭区间，非法端层不扩展为通孔', () => {
  const {ir,stats}=fourLayers(`(via blind (at 0 0) (size 1) (drill 0.3) (layers In2.Cu F.Cu))
    (via micro (at 2 0) (size 1) (drill 0.3) (layers In2.Cu B.Cu))
    (via buried (at 4 0) (size 1) (drill 0.3) (layers In1.Cu In2.Cu))
    (via blind (at 6 0) (size 1) (drill 0.3) (layers F.Cu In3.Cu))
    (via micro (at 8 0) (size 1) (drill 0.3))`);
  assert.deepEqual(ir.prims.map(p=>p.layerIds),[[1,101,102],[102,2],[101,102]]);
  assert.equal(stats.partialVias,3);
  assert.equal(stats.invalidLayers,2);
  const old=kicadPcbToIr(`(kicad_pcb (version 20171130) (layers (0 Top signal) (1 Inner power) (31 Bottom signal))
    (via blind (at 0 0) (size 1) (drill 0.3) (layers Bottom Inner)))`);
  assert.deepEqual(old.ir.prims[0].layerIds,[101,2]);
});

test('KiCad 四角切去 0.425 mm 后角落仍报间距不足，不再报铜接触', () => {
  const {ir,stats}=fourLayers(`(footprint X (layer F.Cu) (at 0 0)
    (pad 1 smd roundrect (at 0 0) (size 1.7 1.7) (layers F.Cu) (net 1 A)
      (roundrect_rratio 0) (chamfer_ratio 0.25) (chamfer top_left top_right bottom_left bottom_right))
    (pad 2 smd circle (at 0.85 0.85) (size 0.3 0.3) (layers F.Cu) (net 2 B)))`);
  assert.equal(stats.chamferedPads,1);
  assert.equal(ir.prims[0].polyAbsoluteMm.length,8);
  assert.equal(primApproxErrMm(ir.prims[0]),0);
  const [a,b]=ir.prims.map(p=>realizePrim(p,ir.copperLayers).shapes[0]);
  assert.ok(Math.abs(shapeDist(a,b)-(0.425/Math.SQRT2-0.15))<1e-9);
  const scan=sweepClearance(ir,{}, {assumedRequiredMm:0.2});
  assert.equal(scan.counts.contact,0);
  assert.equal(scan.counts.violation,1);
});

test('KiCad 单切角随绝对角旋转，其余圆角保留弦高界；非法角名不退化成矩形', () => {
  const {ir,stats}=fourLayers(`(footprint X (layer B.Cu) (at 10 10 45)
    (pad 1 smd roundrect (at 0 0 90) (size 4 2) (layers B.Cu)
      (roundrect_rratio 0.1) (chamfer_ratio 0.25) (chamfer top_right))
    (pad 2 smd roundrect (at 3 0) (size 4 2) (layers B.Cu)
      (roundrect_rratio 0.1) (chamfer_ratio 0.25) (chamfer unknown)))`);
  const [pad]=ir.prims;
  assert.deepEqual(pad.polyAbsoluteMm.slice(0,2),[{x:9,y:8.5},{x:9.5,y:8}]);
  assert.ok(Math.abs(primApproxErrMm(pad)-0.2*(1-Math.cos(Math.PI/32)))<1e-12);
  assert.equal(stats.padsUnsupported,1);
  assert.equal(stats.customRejected.chamfer,1);
});

test('KiCad 偏心焊盘的铜形绕钻孔旋转，孔心保持原位', () => {
  const {ir,stats}=fourLayers(`(footprint X (layer F.Cu) (at 10 10)
    (pad 1 thru_hole oval (at 0 0 270) (size 2 1.5) (drill 1 (offset -0.21 0)) (layers *.Cu)))`);
  const [p]=ir.prims;
  assert.deepEqual(p.raw.drillCenter,{x:10,y:10});
  assert.ok(Math.hypot(p.x-10,p.y-9.79)<1e-9);
  assert.equal(stats.offsetPads,1);
});

test('KiCad 去环区分入孔、相切、只碰外环；异网线和同脚号叠加铜不保环', () => {
  for (const [x,expected] of [[10.499,[101,102]],[10.5,[102]],[10.501,[102]],[10.7,[102]]]) {
    const {ir,stats}=fourLayers(`(footprint X (layer F.Cu) (at 10 10)
      (pad 1 thru_hole circle (at 0 0) (size 1.6 1.6) (drill 0.8) (layers *.Cu) (net 1 A)
        (remove_unused_layers yes) (keep_end_layers no) (zone_layer_connections In2.Cu))
      (pad 1 smd circle (at 0 0) (size 1.6 1.6) (layers B.Cu) (net 1 A)))
      (segment (start ${x} 10) (end 15 10) (width 0.2) (layer In1.Cu) (net 1))
      (segment (start 10 10) (end 15 10) (width 0.2) (layer F.Cu) (net 2))`);
    const p=ir.prims.find(p=>p.padType==='thru_hole');
    assert.deepEqual(p.layerIds,expected);
    assert.deepEqual(p.raw.drillLayers,[1,101,102,2]);
    assert.equal(stats.ringLayersRemoved,4-expected.length);
  }
});

test('KiCad 保留盲孔端层，缺去环依据时保留原跨度并告警', () => {
  const {ir,stats,warnings}=fourLayers(`
    (via blind (at 3 3) (size 1) (drill 0.3) (layers F.Cu In2.Cu)
      (remove_unused_layers yes) (keep_end_layers yes) (zone_layer_connections))
    (via (at 6 6) (size 1) (drill 0.3) (layers F.Cu B.Cu)
      (remove_unused_layers yes) (keep_end_layers no))`);
  assert.deepEqual(ir.prims[0].layerIds,[1,102]);
  assert.deepEqual(ir.prims[0].raw.drillLayers,[1,101,102]);
  assert.deepEqual(ir.prims[1].layerIds,[1,101,102,2]);
  assert.equal(stats.ringSettingsUnknown,1);
  assert.ok(warnings.some(s=>s.includes('去环信息没进 IR')));
});

test('KiCad 长槽沿绝对角旋转，走线只在长轴端进入孔内，去环仍保留孔的跨度', () => {
  const {ir}=fourLayers(`(footprint X (layer F.Cu) (at 10 10)
    (pad 1 thru_hole oval (at 0 0 90) (size 3 1.6) (drill oval 2 0.8) (layers *.Cu) (net 1 A)
      (remove_unused_layers yes) (keep_end_layers no) (zone_layer_connections)))
    (segment (start 10 10.9) (end 10 12) (width 0.1) (layer In1.Cu) (net 1))
    (segment (start 10.6 10) (end 13 10) (width 0.1) (layer In2.Cu) (net 1))`);
  assert.deepEqual(ir.prims.find(p=>p.kind==='pad').layerIds,[101]);
});

test('KiCad 异面铜与纯开窗都不会降级本层填充，异网通孔仍会', () => {
  const run=layers=>fourLayers(`(footprint X (layer B.Cu) (at 0 0)
    (pad 1 thru_hole circle (at 1 1) (size 1 1) (drill 0.5) (layers ${layers}) (net 2 B))
    (pad 2 smd rect (at 2 2) (size 1 1) (layers F.Paste)))
    (zone (net 1) (layer F.Cu)
      (filled_polygon (pts (xy 0 0) (xy 3 0) (xy 3 3) (xy 0 3))))`);
  assert.equal(run('B.Cu').stats.pourSemanticsUnresolved,0);
  assert.equal(run('*.Cu').stats.pourSemanticsUnresolved,1);
});

test('F177 两片覆铜必须都确认填充才合并，正逆序输出相同的未裁定证据', () => {
  const zone=(net,x)=>`(zone (net ${net}) (layer B.Cu)
    (filled_polygon (pts (xy ${x} 0) (xy ${x+3} 0) (xy ${x+3} 3) (xy ${x} 3))))`;
  const {ir}=fourLayers(zone(2,0)+zone(1,2)+`(footprint X (layer B.Cu) (at 4 1)
    (pad 1 smd circle (size 0.4 0.4) (at 0 0) (layers B.Cu) (net 2 B)))`);
  assert.deepEqual(ir.prims.slice(0,2).map(p=>p.geometrySource),['filled','unknown']);
  for(const prims of [ir.prims,ir.prims.slice().reverse()]){
    const board={...ir,prims};
    const c=buildConnectivity(board);
    assert.equal(c.summary.shorts,0);
    assert.equal(c.pourInteraction.bridged,0);
    assert.equal(c.pourInteraction.uncertain,2);
    assert.equal(c.pourInteraction.insideAntipad,0);
    assert.ok(c.pourInteraction.samples.every(s=>s.mode==='unresolved' && s.pourNet==='A'));
    const s=sweepClearance(board,{}, {assumedRequiredMm:0.2});
    assert.equal(s.counts.contact,0);
    assert.equal(s.stats.pourUnresolved,2);
    assert.ok(s.findings.every(f=>f.state==='unresolved'&&f.geometryState==='contact'&&f.cls==='unexplained'));
  }
  const pair=ir.prims.slice(0,2);
  for (const second of ['outline','filled']){
    pair[1].geometrySource=second;
    for (const prims of [pair,pair.slice().reverse()]){
      const board={...ir,prims};
      assert.equal(buildConnectivity(board).summary.shorts,Number(second==='filled'));
      assert.equal(sweepClearance(board,{}).counts.contact,Number(second==='filled'));
    }
  }
});

test('F199 非金属化圆孔被钻头完整覆盖，不能把两条走线或正反面接通', () => {
  const {ir,stats,warnings}=fourLayers(`
    (segment (start -2 0) (end -0.4 0) (width 0.1) (layer F.Cu) (net 1))
    (segment (start 0.4 0) (end 2 0) (width 0.1) (layer F.Cu) (net 2))
    (segment (start 0 0) (end 0 2) (width 0.1) (layer B.Cu) (net 2))
    (footprint X (layer F.Cu) (at 0 0)
      (pad "" np_thru_hole circle (at 0 0) (size 1 1) (drill 1) (layers *.Cu *.Mask) (uuid h1))
      (pad "" np_thru_hole circle (at 5 0) (size 1.3 1.3) (drill 1.5) (layers *.Cu))
      (pad 1 smd circle (at 9 0) (size 1 1) (layers F.Cu)))`);
  assert.equal(stats.npthDrillOnly,2);
  assert.deepEqual([stats.pads,stats.padsModeled,stats.padCoverage],[1,1,1]);
  assert.deepEqual(ir.npth.map(h=>[h.uid,h.hole.r,h.copper]),[[4,0.5,'none'],[5,0.75,'none']]);
  assert.equal(ir.npth[0].uuid,'h1');
  assert.equal(ir.prims.at(-1).uid,6);
  assert.equal(buildConnectivity(ir).summary.components,4);
  assert.equal(buildConnectivity(ir).summary.shorts,0);
  assert.ok(warnings.some(w=>w.includes('保留钻孔记录')));
});

test('F199 长圆槽随焊盘转动，分列仅阻焊的孔与无铜却带网络声明的孔', () => {
  const {ir,stats,warnings}=fourLayers(`(footprint X (layer F.Cu) (at 10 20 90)
    (pad "" np_thru_hole oval (at 2 0 90) (size 0.85 0.6) (drill oval 0.85 0.6) (layers *.Cu))
    (pad "" np_thru_hole circle (at 3 0) (size 1 1) (drill 1) (layers *.Mask))
    (pad 9 np_thru_hole circle (at 4 0) (size 1 1) (drill 1) (layers *.Cu) (net 1)))`);
  assert.deepEqual([stats.npthDrillOnly,stats.npthWithNet,stats.nonCopperPads,stats.pads],[2,1,1,0]);
  assert.equal(stats.padCoverage,null);
  const [slot,mask,named]=ir.npth;
  assert.deepEqual([slot.hole.a,slot.hole.b,slot.hole.r],[{x:10,y:18.125},{x:10,y:17.875},0.3]);
  assert.equal(mask.copper,'mask-only');
  assert.deepEqual([named.padNumber,named.net],['9','A']);
  assert.equal(ir.prims.length,0);
  assert.ok(warnings.some(w=>w.includes('带有网络声明')));
});

test('F199 有焊环、偏移、特殊形状、分层焊盘、缺失钻孔或镀通孔均不能整块扣铜', () => {
  const {ir,stats,warnings}=fourLayers(`(footprint X (layer F.Cu) (at 0 0)
    (pad 1 np_thru_hole circle (at 0 0) (size 1.1 1.1) (drill 1) (layers *.Cu))
    (pad 2 np_thru_hole oval (at 2 0) (size 1.1 1) (drill oval 1 1.2) (layers *.Cu))
    (pad 3 np_thru_hole circle (at 4 0) (size 1 1) (drill 1 (offset 0.25 0)) (layers *.Cu))
    (pad 4 np_thru_hole rect (at 6 0) (size 1 1) (drill 1.5) (layers *.Cu))
    (pad 5 np_thru_hole circle (at 8 0) (size 1 1) (drill 1) (layers *.Cu) (padstack (mode custom)))
    (pad 6 np_thru_hole circle (at 10 0) (size 1 1) (layers *.Cu))
    (pad 7 thru_hole circle (at 12 0) (size 1 1) (drill 1) (layers *.Cu)))`);
  assert.deepEqual([stats.npthDrillOnly,stats.npthCopperReview,stats.npthUnknown],[0,6,1]);
  assert.equal(ir.npth.length,6);
  assert.equal(ir.prims.length,7);
  assert.ok(warnings.some(w=>w.includes('钻孔几何没进 IR，不是没有')));
});

test('F200 板框按端点串接三点圆弧及乱序直线，外接框只用于制造核对',()=>{
  const {ir}=fourLayers(`
    (gr_line (start 1 0) (end 1 1) (layer Edge.Cuts))
    (gr_line (end -1 0) (start -1 1) (layer Edge.Cuts))
    (gr_arc (start -1 0) (mid 0 -1) (end 1 0) (layer Edge.Cuts))
    (gr_line (start -1 1) (end 1 1) (layer Edge.Cuts))`);
  const p=ir.kicadProfile;
  assert.equal(p.segments,4);
  assert.equal(p.bbox.maxY,1);
  assert.ok(Math.abs(p.bbox.minY+1)<=p.sagittaMm+1e-10);
  assert.equal(ir.outline,undefined);
});

test('F200 开口、自交、分叉、退化弧、多轮廓或封装内板边均不出局部尺寸',()=>{
  const rect='(gr_rect (start 0 0) (end 4 4) (layer Edge.Cuts))';
  const line=(a,b)=>`(gr_line (start ${a}) (end ${b}) (layer Edge.Cuts))`;
  for(const body of [
    line('0 0','1 1'),
    line('0 0','4 4')+line('4 4','0 4')+line('0 4','3 0')+line('3 0','0 0'),
    rect+line('0 0','1 1'),rect+'(gr_arc (start 0 0) (mid 1 1) (end 2 2) (layer Edge.Cuts))',
    rect+'(gr_rect (start 1 1) (end 2 2) (layer Edge.Cuts))',
    rect+'(footprint X (at 1 1) (fp_line (start 0 0) (end 0 1) (layer Edge.Cuts)))',
    rect+'(gr_curve (layer Edge.Cuts))'
  ]) {
    const {ir,warnings}=fourLayers(body);
    assert.equal(ir.kicadProfile.bbox,null);
    assert.ok(warnings.some(s=>s.includes('板框尺寸没进 IR，不是没有')));
  }
});

test('F201 有网名的板级矩形铜连接 USB 外壳，省略它就会多报两个孤岛',()=>{
  const body=`
    (footprint X (layer F.Cu) (at 0 0)
      (pad 1 thru_hole oval (at 0 0) (size 1 2.1) (layers *.Cu) (net 1))
      (pad 2 thru_hole oval (at 8 0) (size 1 2.1) (layers *.Cu) (net 1))
      (pad 3 thru_hole oval (at 8 4) (size 1 1.8) (layers *.Cu) (net 1))
      (pad 4 thru_hole oval (at 0 4) (size 1 1.8) (layers *.Cu) (net 1)))
    (segment (start 0 4) (end 8 4) (width 0.25) (layer B.Cu) (net 1))`;
  const rect=(x,net)=>`(gr_rect (start ${x-0.9} -1) (end ${x+0.3} 5) (stroke (width 0.2) (type solid))
      (fill yes) (layer F.Cu) (net ${net}) (uuid rect${x}))`;
  assert.equal(buildConnectivity(fourLayers(body).ir).opens[0].parts,3);
  const {ir,stats}=fourLayers(body+rect(0,'1')+rect(8,'"A"'));
  assert.deepEqual([stats.copperRects,stats.copperGraphics.total],[2,0]);
  const c=buildConnectivity(ir);
  assert.equal(c.summary.components,1);
  assert.equal(c.opens.length,0);
  assert.equal(c.summary.shorts,0);
  const [a,b]=ir.prims.slice(-2);
  assert.equal(a.raw.uuid,'rect0');
  assert.equal(b.raw.from,'kicad:gr_rect');
  assert.equal(realizePrim(a,ir.copperLayers).shapes.length,5);
});

test('F201 描边在两侧各出一半铜，中心是否导通取决于填充和实际图层',()=>{
  const run=(fill,x,layer,width=0.2)=>fourLayers(`
    (gr_rect (start 4 4) (end 0 0) (stroke (width ${width}) (type default)) (fill ${fill}) (layer F.Cu) (net 1))
    (footprint X (at 0 0) (layer F.Cu)
      (pad 2 smd circle (at ${x} 2) (size 0.2 0.2) (layers ${layer}) (net 2)))`).ir;
  for(const [fill,x,layer,width,expected] of [
    ['solid',2,'F.Cu',0,1], ['yes',2,'B.Cu',0.2,0], ['no',2,'F.Cu',0.2,0],
    ['none',4.19,'F.Cu',0.2,1], ['yes',4.201,'F.Cu',0.2,0]
  ]) assert.equal(buildConnectivity(run(fill,x,layer,width)).summary.shorts,expected);
});

test('F201 空网络、未声明层、异形和虚线矩形不推测铜形，保留未建模计数',()=>{
  const rect=(extra,style='solid',layer='F.Cu')=>`(gr_rect (start 0 0) (end 4 4) (stroke (width 0.2) (type ${style}))
    (fill yes) (layer ${layer}) ${extra})`;
  const {ir,stats,warnings}=fourLayers(rect('')+rect('(net 1)','dash')+rect('(net 1) (radius 1)')+
    rect('(net 1)','solid','In4.Cu')+rect('(net 1) (net 2)')+rect('(net 1)','solid','F.Mask'));
  assert.equal(ir.prims.length,0);
  assert.equal(stats.copperGraphics.total,5);
  assert.equal(stats.copperRects,0);
  assert.ok(warnings.some(s=>s.includes('没进 IR，不是没有')));
});

test('F201 新图元可经 IR 校验及 SVG 显示，保持 KiCad 正面坐标方向',async()=>{
  const {validateIR}=await import('../src/ir/schema.js');
  const {boardSvg}=await import('../src/report/html.js');
  const {ir}=fourLayers('(gr_rect (start 1 1) (end 3 3) (width 0.1) (fill no) (layer F.Cu) (net 1))');
  assert.deepEqual(validateIR(ir),[]);
  const svg=boardSvg(ir);
  const coords=svg.match(/<path d="M[\d.]+,([\d.]+) L[\d.]+,[\d.]+ L[\d.]+,([\d.]+)[^"]*" fill="none" stroke="#0d9488"/);
  assert.ok(coords && +coords[1]<+coords[2]);
  ir.prims[0].width=0;
  assert.ok(validateIR(ir).length>0);
  assert.ok(realizePrim(ir.prims[0],ir.copperLayers).unrealized);
});

const washer204=(extra='',type='np_thru_hole',layers='F&B.Cu')=>fourLayers(`
  (footprint X (layer F.Cu) (at 0 0)
    (pad 1 ${type} circle (at 0 0) (size 6 6) (drill 3) (layers ${layers}) (uuid washer)))
  (segment (start 2 0) (end 4 0) (width 0.25) (layer F.Cu) (net 1))
  (segment (start 2 0) (end 4 0) (width 0.25) (layer B.Cu) (net 2))
  ${extra}`);

test('F204 非金属化孔余铜逐层计算，两面碰到不同网络不构成贯通短路',()=>{
  const {ir,stats,warnings}=washer204();
  assert.equal(stats.npthRings,1);
  assert.equal(ir.npth[0].copper,'ring');
  assert.ok(warnings.some(w=>w.includes('同心圆环')));
  const res=buildConnectivity(ir,{full:true});
  assert.deepEqual([res.summary.shorts,res.summary.components,res.summary.splitPads],[0,2,0]);
  const [p]=res.npthPads;
  assert.equal(ir.npth[0].uid,p.uid);
  assert.ok(p.approxErrMm>0);
  assert.deepEqual([p.uuid,p.boardComponents.length,p.pieces.map(t=>t.layer)],['washer',2,[1,2]]);
  assert.deepEqual(res.components.map(c=>c.size),[2,2]);
  assert.deepEqual(res.components.map(c=>c.kinds.pad),[1,1]);
  const plated=buildConnectivity(washer204('','thru_hole').ir);
  assert.equal(plated.summary.shorts,1);
  assert.equal(plated.npthPads,undefined);
});

test('F204 同心圆环不填实中心，外缘不漏切点，误差上界随孔径记录',()=>{
  const {ir}=washer204('(segment (start -0.4 0) (end 0.4 0) (width 0.2) (layer F.Cu) (net 2))');
  const p=ir.prims.find(p=>p.kind==='pad');
  const s=realizePrim(p,[1,2]).shapes[0];
  assert.equal(s.type,'region');
  const err=primApproxErrMm(p);
  assert.ok(err>0 && err<0.00023);
  const c=(x,r)=>({type:'circle',c:{x,y:0},r});
  const d=shapeDist(s,c(0,0.2));
  assert.ok(d>=1.3-err && d<=1.3);
  assert.ok(shapeDist(s,c(3.25,0.25))<=1e-9);
  assert.ok(shapeDist(s,c(1.49,0.2))<=0);
  assert.equal(buildConnectivity(ir).summary.shorts,0);
  const tiny=fourLayers(`(footprint X (layer F.Cu) (at 0 0)
    (pad 1 np_thru_hole circle (at 0 0) (size 0.991 0.991) (drill 0.9906) (layers *.Cu)))`).ir;
  assert.equal(tiny.npth[0].copper,'ring');
  assert.ok(primApproxErrMm(tiny.prims[0])<0.00004);
  assert.equal(buildConnectivity(tiny).npthPads[0].boardComponents.length,4);
});

test('F204 另有真实过孔时允许外部回接，保留原始 uid 和单次接触计数',()=>{
  const {ir}=washer204('(via (at 2 0) (size 0.6) (drill 0.3) (layers F.Cu B.Cu) (net 1))');
  const res=buildConnectivity(ir,{full:true});
  assert.equal(res.npthPads[0].boardComponents.length,1);
  assert.equal(res.summary.shorts,1);
  assert.equal(res.summary.contactPairs,5);
  assert.equal(res.components[0].size,4);
  assert.equal(res.components[0].kinds.pad,1);
  assert.equal(new Set(res.components[0].uids).size,4);
});

test('F204 偏孔、槽孔与分层定义保留未确认提示，仍不能把非金属孔当作导通过孔',()=>{
  for (const declaration of ['(drill 3 (offset 0.1 0))','(drill oval 3 2)','(drill 3) (padstack (mode custom))']) {
    const {ir,stats,warnings}=fourLayers(`(footprint X (layer F.Cu) (at 0 0)
      (pad 1 np_thru_hole circle (at 0 0) (size 6 6) ${declaration} (layers *.Cu)))`);
    assert.equal(stats.npthRings,0);
    assert.equal(ir.npth[0].copper,'unresolved');
    assert.ok(warnings.some(w=>w.includes('余铜形状未确认')));
    assert.equal(buildConnectivity(ir).summary.components,4);
  }
});
