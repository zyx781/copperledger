// CopperLedger · 12 类植入的第 1 批（真实板，线/走线级）
//
// 目的：在**真实板**上（不是合成夹具）造出已知几何的缺陷，再用引擎 DRC + 我们的判定层去认它。
// 12 类清单里，走线/线宽能表达的有 8 类，本脚本一次植完，剩下的分别是：
//   跨域直连（要 elec 域配置）、载流不足（要 current 配置）、反焊盘缺失 / 热焊盘辐条（要覆铜）、
//   网表不一致（要改 PAD_NET）——它们不是"线"能表达的，另行处理（见 docs/findings F89）。
//
// **单位**（踩过一次，写在这里）：`pcb_Primitive*.getAll()` 给的坐标是 **mil**，
// `create()` 收的也是 **mil**；几何换算一律先换成 mm 算，再用 mm2mil 回写（F89）。
//
// 入参（`__CLI__.args`）：
//   pcbUuid   多板工程指定板
//   requiredMm 该板的"异网最小间距"要求值（从跑前 DRC 里读到；给了才植 ε 跨阈对）

const A = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) ? __CLI__.args
  : (typeof args !== 'undefined' && args ? args : {});
const out = { ok: true, warnings: [] };

const MIL = 0.0254;
const mm2mil = (mm) => mm / MIL;
const mil2mm = (mil) => mil * MIL;
const WIDTH_MIL = 10;
const WIDTH_MM = WIDTH_MIL * MIL;

// 前置：打开并激活 PCB（F9）
const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
if (!pcbs.length) return { ok: false, error: '工程里没有 PCB' };
const target = A.pcbUuid ? pcbs.find((p) => p.uuid === A.pcbUuid) : pcbs[0];
if (!target) return { ok: false, error: '找不到指定的 PCB: ' + A.pcbUuid };
const tabId = await eda.dmt_EditorControl.openDocument(target.uuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 90_000))) {
  return { ok: false, error: 'PCB 未就绪' };
}
out.pcb = { uuid: target.uuid, name: target.name };

// 找一块空白区域：**先把所有坐标换成 mm**，再用 2 mm 网格统计占用
const linesAll = (await eda.pcb_PrimitiveLine.getAll()) ?? [];
const padsAll = (await eda.pcb_PrimitivePad.getAll?.()) ?? [];
let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
const touch = (xmm, ymm) => {
  if (xmm < minX) minX = xmm; if (xmm > maxX) maxX = xmm;
  if (ymm < minY) minY = ymm; if (ymm > maxY) maxY = ymm;
};
for (const p of padsAll) touch(mil2mm(p.x), mil2mm(p.y));
for (const l of linesAll) {
  touch(mil2mm(l.startX), mil2mm(l.startY));
  touch(mil2mm(l.endX), mil2mm(l.endY));
}
if (!Number.isFinite(minX)) return { ok: false, error: '板上没有任何走线/焊盘，找不到可用空白区' };
out.boardMm = { minX: +minX.toFixed(2), minY: +minY.toFixed(2), maxX: +maxX.toFixed(2), maxY: +maxY.toFixed(2) };

const CELL = 2; // mm
const occupied = new Set();
const mark = (xmm, ymm) => occupied.add(`${Math.floor(xmm / CELL)},${Math.floor(ymm / CELL)}`);
for (const p of padsAll) mark(mil2mm(p.x), mil2mm(p.y));
for (const l of linesAll) {
  const x1 = mil2mm(l.startX); const y1 = mil2mm(l.startY);
  const x2 = mil2mm(l.endX); const y2 = mil2mm(l.endY);
  const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / CELL);
  for (let i = 0; i <= steps; i++) mark(x1 + ((x2 - x1) * i) / Math.max(1, steps), y1 + ((y2 - y1) * i) / Math.max(1, steps));
}

const NEED_W = 16; const NEED_H = 26; // mm（要放 8–10 对走线）
// 空位选择：**离全板质心最近的空位**。
//
// 第一版"第一个放得下就放"把走线植到了板框外 70 mm（bbox 里混着板外图元），
// 第二版"周围铜最密"仍旧落在 L 形板框的凹口外面。质心法简单且稳：
// 板子无论什么形状，元件/走线密集区的中心一定在板内。
let cx0 = 0; let cy0 = 0; let nPts = 0;
for (const p of padsAll) { cx0 += mil2mm(p.x); cy0 += mil2mm(p.y); nPts += 1; }
for (const l of linesAll) {
  cx0 += (mil2mm(l.startX) + mil2mm(l.endX)) / 2;
  cy0 += (mil2mm(l.startY) + mil2mm(l.endY)) / 2;
  nPts += 1;
}
const centroid = { x: nPts ? cx0 / nPts : (minX + maxX) / 2, y: nPts ? cy0 / nPts : (minY + maxY) / 2 };
out.centroidMm = { x: +centroid.x.toFixed(2), y: +centroid.y.toFixed(2) };

let spot = null;
let bestScore = -Infinity;
const gxMax = Math.ceil(maxX / CELL) + 1;
const gyMin = Math.floor(minY / CELL) - 1;
const padPts = padsAll.map((p) => ({ x: mil2mm(p.x), y: mil2mm(p.y) }));
// 首选：调用方（离线侧，拿得到板框多边形）直接给坐标——比在会话里瞎猜可靠
if (Number.isFinite(Number(A.spotX)) && Number.isFinite(Number(A.spotY))) {
  spot = { gx: Math.round(Number(A.spotX) / CELL), gy: Math.round(Number(A.spotY) / CELL) };
  out.spotSource = 'caller';
}
for (let gy = Math.ceil(maxY / CELL) + 1 - NEED_H / CELL; gy >= gyMin && !spot; gy--) {
  for (let gx = Math.floor(minX / CELL) - 1; gx <= gxMax - NEED_W / CELL && !spot; gx++) {
    let free = true;
    for (let i = 0; i < NEED_W / CELL && free; i++) {
      for (let j = 0; j < NEED_H / CELL && free; j++) {
        if (occupied.has(`${gx + i},${gy + j}`)) free = false;
      }
    }
    if (!free) continue;
    const mx = (gx + NEED_W / CELL / 2) * CELL;
    const my = (gy + NEED_H / CELL / 2) * CELL;
    // 判"在板上"最可靠的低成本代理：离最近的**焊盘**够近（焊盘一定在板内）。
    // 这块板是 L 形，光看 bbox 会把走线放到凹口外面 70 mm（实测踩过两次）。
    let nearestPad = Infinity;
    for (const p of padPts) nearestPad = Math.min(nearestPad, Math.hypot(p.x - mx, p.y - my));
    if (nearestPad > 14) continue;
    const score = -nearestPad;
    if (score > bestScore) { bestScore = score; spot = { gx, gy }; }
  }
}
if (!spot) out.warnings.push('没有找到"离焊盘 ≤14 mm"的空白区：退回质心最近（植入可能落在板框边缘，需人工确认）');
if (!spot) {
  bestScore = -Infinity;
  for (let gy = Math.ceil(maxY / CELL) + 1 - NEED_H / CELL; gy >= gyMin; gy--) {
    for (let gx = Math.floor(minX / CELL) - 1; gx <= gxMax - NEED_W / CELL; gx++) {
      let free = true;
      for (let i = 0; i < NEED_W / CELL && free; i++) {
        for (let j = 0; j < NEED_H / CELL && free; j++) {
          if (occupied.has(`${gx + i},${gy + j}`)) free = false;
        }
      }
      if (!free) continue;
      const mx = (gx + NEED_W / CELL / 2) * CELL;
      const my = (gy + NEED_H / CELL / 2) * CELL;
      const score = -Math.hypot(mx - centroid.x, my - centroid.y);
      if (score > bestScore) { bestScore = score; spot = { gx, gy }; }
    }
  }
}
// 显式植入区（A.spotX/spotY，单位 mm）：给了就不搜板内空位。
// 真实板常常没有 16×26 mm 的整块无铜区（F89/F90），这时"机制验证"与"可放置性"要分开记：
// 显式给一块可控空区先证机制，板内可放置性另行记录为已知缺陷。
const explicitSpot = Number.isFinite(Number(A.spotX)) && Number.isFinite(Number(A.spotY));
if (!explicitSpot && !spot) return { ok: false, error: `找不到 ${NEED_W}×${NEED_H} mm 的空白区域（板 ${minX.toFixed(1)}..${maxX.toFixed(1)} × ${minY.toFixed(1)}..${maxY.toFixed(1)} mm）` };
const baseXmm = explicitSpot ? Number(A.spotX) : spot.gx * CELL + 2;
const baseYmm = explicitSpot ? Number(A.spotY) : spot.gy * CELL + 2;
out.spotMm = { x: +baseXmm.toFixed(3), y: +baseYmm.toFixed(3) };
out.spotSource = explicitSpot ? 'explicit' : 'search';

// 网络：从板上已有网络里取两个不同的
const nets = [...new Set(linesAll.map((l) => String(l.net ?? '').trim()).filter(Boolean))].sort();
if (nets.length < 2) return { ok: false, error: '板上可用的网络不足 2 个，无法构造异网/同网对照' };
const netA = nets[0];
const netB = nets[1];
out.nets = { A: netA, B: netB };

const LEN_MM = 8;
const PITCH_MM = 2.6;
const made = [];
const mkLine = (net, x1mm, y1mm, x2mm, y2mm) => eda.pcb_PrimitiveLine.create(
  net, 1, mm2mil(x1mm), mm2mil(y1mm), mm2mil(x2mm), mm2mil(y2mm), WIDTH_MIL, false,
);

/** 一对平行线：edgeGapMm > 0 为间隙，< 0 为重叠 */
async function pair(name, cls, net1, net2, edgeGapMm) {
  const k = made.length;
  const cy = baseYmm + k * PITCH_MM;
  const sepMm = WIDTH_MM + edgeGapMm;
  const la = await mkLine(net1, baseXmm, cy, baseXmm + LEN_MM, cy);
  const lb = await mkLine(net2, baseXmm, cy + sepMm, baseXmm + LEN_MM, cy + sepMm);
  made.push({
    name, cls, netA: net1, netB: net2,
    edgeGapMm: +edgeGapMm.toFixed(4),
    centerSepMm: +sepMm.toFixed(4),
    aId: la?.getState_PrimitiveId?.() ?? null,
    bId: lb?.getState_PrimitiveId?.() ?? null,
    xRangeMm: [+baseXmm.toFixed(3), +(baseXmm + LEN_MM).toFixed(3)],
    yAMm: +cy.toFixed(3), yBMm: +(cy + sepMm).toFixed(3),
    kind: 'pair',
  });
}

/** 同网共线两段，中间留 gapMm 缝（0 = 相接） */
async function collinear(name, cls, net, gapMm, lenMm = 5) {
  const k = made.length;
  const cy = baseYmm + k * PITCH_MM;
  const la = await mkLine(net, baseXmm, cy, baseXmm + lenMm, cy);
  const lb = await mkLine(net, baseXmm + lenMm + gapMm, cy, baseXmm + lenMm + gapMm + lenMm, cy);
  made.push({
    name, cls, netA: net, netB: net, gapMm: +gapMm.toFixed(4),
    aId: la?.getState_PrimitiveId?.() ?? null,
    bId: lb?.getState_PrimitiveId?.() ?? null,
    yAMm: +cy.toFixed(3),
    xRangeMm: [+baseXmm.toFixed(3), +(baseXmm + lenMm * 2 + gapMm).toFixed(3)],
    kind: 'collinear',
  });
}

// ── 正例（应当被报出来）────────────────────────────────────────────
await pair('clearance-005', 'real-clearance', netA, netB, 0.05);
await pair('short-020', 'real-short', netA, netB, -0.02);
await pair('same-overlap', 'same-net-contact', netA, netA, -0.02);
await collinear('route-break-005', 'route-break', netA, 0.05);
await collinear('micro-gap-002', 'microgap', netA, 0.002);
// ── 负例（不该被报）────────────────────────────────────────────────
await collinear('route-touch', 'ok', netA, 0);
await pair('ok-gap-500', 'ok', netA, netB, 0.5);
await pair('ok-same-gap-254', 'ok', netB, netB, 0.254);

// 间距临界（ε 跨阈）：值必须来自该板自己的规则
if (Number.isFinite(Number(A.requiredMm)) && Number(A.requiredMm) > 0.02) {
  const req = Number(A.requiredMm);
  await pair('eps-below', 'real-clearance', netA, netB, req - 0.005);
  await pair('eps-above', 'ok', netA, netB, req + 0.005);
  out.requiredMm = req;
} else {
  out.warnings.push('没给 requiredMm：跳过"间距临界(ε 跨阈)"一对（该值必须来自该板自己的规则，不能猜）');
}

// ── 过孔未连（P1-2b 第 9 类）─────────────────────────────────────
// 造一个 netA 的过孔，再让一段 netA 走线**差 0.1 mm** 没够到它。
// 判定层期望：连通层报 `track-via-gap`（case5 机制族），引擎报 No Connection。
if (A.withVia !== false) {
  const k = made.length;
  const vy = baseYmm + k * PITCH_MM + 1;
  const vx = baseXmm + 1;
  const VIA_R = 0.3;      // 外径 0.6 mm → 环半径 0.3 mm
  const VIA_HOLE_R = 0.15; // 孔径 0.3 mm（必须 < 外径，否则环宽为 0，引擎直接拒绝创建）
  const HALF_W = WIDTH_MM / 2; // 10 mil 线半宽 0.127 mm
  const VIA_GAP = 0.1;    // 想要的铜-铜净缝
  const offMm = VIA_R + HALF_W + VIA_GAP; // 0.527 mm：中心距，使外缘净缝正好 0.1 mm
  let via = null;
  try {
    via = await eda.pcb_PrimitiveVia.create(netA, mm2mil(vx), mm2mil(vy), mm2mil(VIA_HOLE_R * 2), mm2mil(VIA_R * 2));
  } catch (e) {
    out.warnings.push('过孔创建失败：' + String(e?.message ?? e));
  }
  if (via) {
    const line = await mkLine(netA, vx + offMm, vy, vx + 4, vy);
    made.push({
      name: 'via-gap-010', cls: 'track-via-gap', netA, netB: netA,
      viaId: via?.getState_PrimitiveId?.() ?? null,
      aId: line?.getState_PrimitiveId?.() ?? null,
      centerMm: { x: +vx.toFixed(3), y: +vy.toFixed(3) },
      viaRadiusMm: VIA_R, viaHoleMm: +(VIA_HOLE_R * 2).toFixed(4), halfWidthMm: +HALF_W.toFixed(4), centerGapMm: +offMm.toFixed(4),
      gapMm: VIA_GAP, kind: 'via',
      yAMm: +vy.toFixed(3), xRangeMm: [+vx.toFixed(3), +(vx + 4).toFixed(3)],
    });
  }
}

// ── 网表不一致（P1-2b 第 11 类）──────────────────────────────────
// 不改铜，只改**声明**：挑一个焊盘，把它的网络改成另一个已存在的网络。
// 引擎对"声明网 ≠ 铜连到的网"会报 Netlist Error；我们按 `netlist-mismatch` 归类。
//
// 注意：`pcb_PrimitivePad` **没有** `modify()`（查过 API 文档），只有
//   `toAsync() → setState_Net() → done()`
// 三步提交；而 `getAll()` 给的是状态快照，改它不落盘。所以必须先 `get(id)` 拿活对象。
if (A.withNetlist !== false) {
  const pads = (await eda.pcb_PrimitivePad.getAll?.()) ?? [];
  const otherNets = [...new Set(pads.map((p) => String(p.net ?? '').trim()))].filter((n) => n && n !== netA && n !== netB);
  const targetPad = pads.find((p) => String(p.net ?? '').trim() === netA) ?? null;
  if (targetPad && otherNets.length) {
    const pid = targetPad.getState_PrimitiveId?.() ?? targetPad.primitiveId ?? null;
    const nowNet = otherNets[0];
    let how = null;
    try {
      if (pid && typeof eda.pcb_PrimitivePad.get === 'function') {
        const live = await eda.pcb_PrimitivePad.get(pid);
        if (live && typeof live.toAsync === 'function') {
          const a = live.toAsync();
          a.setState_Net(nowNet);
          await a.done();
          how = 'get/toAsync/setState_Net/done';
        }
      }
      if (!how && typeof targetPad.toAsync === 'function') {
        const a = targetPad.toAsync();
        a.setState_Net(nowNet);
        await a.done();
        how = 'getAll/toAsync/setState_Net/done';
      }
    } catch (e) {
      out.warnings.push('改焊盘网络失败：' + String(e?.message ?? e));
    }
    if (how) {
      made.push({
        name: 'netlist-mismatch', cls: 'netlist-mismatch', netA, netB: nowNet,
        padId: pid, wasNet: netA, nowNet, how,
        centerMm: {
          x: +mil2mm(Number(targetPad.x) || 0).toFixed(3),
          y: +mil2mm(Number(targetPad.y) || 0).toFixed(3),
        },
        kind: 'netlist',
        yAMm: +mil2mm(Number(targetPad.y) || 0).toFixed(3),
        xRangeMm: [+mil2mm(Number(targetPad.x) || 0).toFixed(3), +mil2mm(Number(targetPad.x) || 0).toFixed(3)],
      });
    } else if (!out.warnings.some((w) => w.startsWith('改焊盘网络'))) {
      out.warnings.push('焊盘对象上没有可用的网络写入口（get/toAsync 都不可用），跳过"网表不一致"');
    }
  } else {
    out.warnings.push('没有可用于"网表不一致"的焊盘/备用网络，跳过该类');
  }
}

// ── 热焊盘辐条不足 / 反焊盘缺失（P1-2b 第 5 类，默认关闭：要 `withThermal: true`）──
//
// 做法：挑一个"通孔焊盘、网络与某块覆铜同网"的焊盘，把它的热焊盘连接方式改成
// **无连接**（`Non-connected`）→ 该焊盘与覆铜之间只剩反焊盘，一根辐条都没有；再重灌铜让铜区重算。
//
// 期望（这一条是**验证引擎能力边界**，不是为了凑数）：
// 引擎只看"连没连"，不看"辐条够不够"，所以它应该报 No Connection，而不是报热焊盘相关的规则。
// 判定层侧这一类的几何证据（同网铜皮在焊盘周围挖了一圈洞）由 `cases/case5-mech` 的
// `N_ANTIPAD` 固定（F96）——离线 IR 拿不到"编辑器里改过参数之后"的灌铜结果，
// 所以真实板这一侧只能出**引擎证据**，不能假装判定层也看到了。
if (A.withThermal === true) {
  const pours = (await eda.pcb_PrimitivePour.getAll?.()) ?? [];
  const pourNets = [...new Set(pours.map((p) => String(p.net ?? '').trim()).filter(Boolean))];
  const allPads = (await eda.pcb_PrimitivePad.getAll?.()) ?? [];
  // 钻孔是**元组**不是数字：`['ROUND', 直径]` 或 `['SLOT', 直径, 长度]`，无孔为 null。
  // 第一版按 `Number(p.hole) > 0` 判，NaN 一律 false，于是整类被判成"没有可用焊盘"（F97）。
  const holeDia = (p) => {
    const h = p?.hole;
    if (Array.isArray(h)) return Number(h[1]) || 0;
    return Number(h) || 0;
  };
  const thPads = allPads.filter((p) => holeDia(p) > 0 && pourNets.includes(String(p.net ?? '').trim()));
  const t = thPads[0] ?? null;
  if (!t) {
    out.warnings.push('没有"通孔焊盘 + 同网覆铜"的焊盘，跳过热焊盘/反焊盘这一类');
  } else {
    const tPid = t.getState_PrimitiveId?.() ?? t.primitiveId ?? null;
    const tNet = String(t.net ?? '').trim();
    const cx = mil2mm(Number(t.x) || 0);
    const cy = mil2mm(Number(t.y) || 0);
    let how = null;
    try {
      const live = tPid && typeof eda.pcb_PrimitivePad.get === 'function'
        ? await eda.pcb_PrimitivePad.get(tPid) : t;
      if (live && typeof live.toAsync === 'function') {
        const a = live.toAsync();
        a.setState_HeatWelding({ connectionMethod: 'Non-connected' });
        await a.done();
        how = 'get/toAsync/setState_HeatWelding(Non-connected)/done';
      }
    } catch (e) {
      out.warnings.push('改热焊盘连接方式失败：' + String(e?.message ?? e));
    }
    // 重灌铜：改了热焊盘参数必须让铜区重算，否则看到的还是旧灌铜
    const rebuilt = [];
    for (const pour of pours) {
      try {
        const pid = pour.getState_PrimitiveId?.() ?? pour.primitiveId ?? null;
        const live = pid && typeof eda.pcb_PrimitivePour.get === 'function'
          ? await eda.pcb_PrimitivePour.get(pid) : pour;
        if (live && typeof live.rebuildCopperRegion === 'function') {
          await live.rebuildCopperRegion();
          rebuilt.push(String(pour.name ?? pour.pourName ?? pid ?? '?'));
        }
      } catch (e) {
        out.warnings.push('重灌铜失败：' + String(e?.message ?? e));
      }
    }
    if (how) {
      made.push({
        name: 'thermal-nospoke', cls: 'pour-antipad', netA: tNet, netB: tNet,
        padId: tPid, how, poursRebuilt: rebuilt.length,
        centerMm: { x: +cx.toFixed(3), y: +cy.toFixed(3) },
        kind: 'thermal',
        yAMm: +cy.toFixed(3), xRangeMm: [+cx.toFixed(3), +cx.toFixed(3)],
      });
    }
  }
}

out.manifest = made;
out.widthMm = +WIDTH_MM.toFixed(4);
out.ok = true;
return out;