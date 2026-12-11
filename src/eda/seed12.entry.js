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
if (!spot) return { ok: false, error: `找不到 ${NEED_W}×${NEED_H} mm 的空白区域（板 ${minX.toFixed(1)}..${maxX.toFixed(1)} × ${minY.toFixed(1)}..${maxY.toFixed(1)} mm）` };
const baseXmm = spot.gx * CELL + 2;
const baseYmm = spot.gy * CELL + 2;
out.spotMm = { x: +baseXmm.toFixed(3), y: +baseYmm.toFixed(3) };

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

out.manifest = made;
out.widthMm = +WIDTH_MM.toFixed(4);
out.ok = true;
return out;