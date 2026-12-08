// CopperLedger · 受控实验：在空白区域植入已知间距的走线对
//
// 目的不是"制造错误"，而是**测出引擎的真实行为**：
//   不同网络、边缘间距 = 0.00 / 0.05 / 0.09 / 0.15 mm 时，DRC 分别报什么？
//   相同网络、边缘间距 = 0.00（完全重叠）时，DRC 报不报？
// 只有先测出这张行为表，上层"判词归因"才不是猜的。
//
// 运行后返回 manifest：每对走线的 id / 坐标 / 参数 / 期望，供上层核对。

const A = typeof args !== 'undefined' && args ? args : {};
const out = { ok: true, warnings: [] };

const MIL = 0.0254;
const mm2mil = (mm) => mm / MIL;

// 前置：打开并激活 PCB（F9）
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const target = A.pcbUuid ? pcbs.find((p) => p.uuid === A.pcbUuid) : pcbs[0];
const tabId = await eda.dmt_EditorControl.openDocument(target.uuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 90000))) {
  return { ok: false, error: 'PCB 未就绪' };
}

// 找一个空白区域：按 2 mm 网格统计占用，挑一块连续空白
const pads = (await eda.pcb_PrimitivePad.getAll()) ?? [];
const lines = (await eda.pcb_PrimitiveLine.getAll()) ?? [];
const vias = (await eda.pcb_PrimitiveVia.getAll()) ?? [];

let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
const touch = (x, y) => {
  if (x < minX) minX = x;
  if (x > maxX) maxX = x;
  if (y < minY) minY = y;
  if (y > maxY) maxY = y;
};
for (const p of pads) touch(p.x, p.y);
for (const l of lines) { touch(l.startX, l.startY); touch(l.endX, l.endY); }
for (const v of vias) touch(v.x, v.y);

const CELL = 2; // mm
const occupied = new Set();
const mark = (x, y) => occupied.add(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`);
for (const p of pads) mark(p.x, p.y);
for (const v of vias) mark(v.x, v.y);
for (const l of lines) {
  const steps = Math.ceil(Math.hypot(l.endX - l.startX, l.endY - l.startY) / CELL);
  for (let i = 0; i <= steps; i++) {
    mark(l.startX + ((l.endX - l.startX) * i) / Math.max(1, steps), l.startY + ((l.endY - l.startY) * i) / Math.max(1, steps));
  }
}

// 需要的空白块：14 mm 宽 × 22 mm 高
const NEED_W = 14;
const NEED_H = 22;
let spot = null;
const x0 = Math.floor(minX / CELL) - 1;
const x1 = Math.ceil(maxX / CELL) + 1;
const y0 = Math.floor(minY / CELL) - 1;
const y1 = Math.ceil(maxY / CELL) + 1;
for (let gy = y1 - NEED_H / CELL; gy >= y0 && !spot; gy--) {
  for (let gx = x0; gx <= x1 - NEED_W / CELL && !spot; gx++) {
    let free = true;
    for (let i = 0; i < NEED_W / CELL && free; i++) {
      for (let j = 0; j < NEED_H / CELL && free; j++) {
        if (occupied.has(`${gx + i},${gy + j}`)) free = false;
      }
    }
    if (free) spot = { x: gx * CELL, y: gy * CELL };
  }
}
if (!spot) return { ok: false, error: '找不到足够大的空白区域' };
out.spot = spot;

// 实验矩阵：边缘间距（edge gap, mm）
const cases = [
  { name: 'diff-overlap', netA: 'GND', netB: 'VCC_3.3V', gapMm: 0.0 },
  { name: 'diff-005', netA: 'GND', netB: 'VCC_3.3V', gapMm: 0.05 },
  { name: 'diff-009', netA: 'GND', netB: 'VCC_3.3V', gapMm: 0.09 },
  { name: 'diff-015', netA: 'GND', netB: 'VCC_3.3V', gapMm: 0.15 },
  { name: 'same-overlap', netA: 'GND', netB: 'GND', gapMm: 0.0 },
  { name: 'same-005', netA: 'GND', netB: 'GND', gapMm: 0.05 },
];

const WIDTH_MIL = 10;      // 走线宽 10 mil
const WIDTH_MM = WIDTH_MIL * MIL;
const LEN_MM = 8;
const PITCH_MM = 3.5;

const made = [];
let k = 0;
for (const c of cases) {
  // 注意：工程内部坐标单位是 mil，几何量要用 mm 换算后再转回 mil
  const cxMm = spot.x * MIL + 6;
  const cyMm = spot.y * MIL + 3 + k * PITCH_MM;
  const centerSepMm = c.gapMm + WIDTH_MM; // 边缘间距 = 中心距 - 线宽
  const yA = mm2mil(cyMm);
  const yB = mm2mil(cyMm + centerSepMm);
  const xa = mm2mil(cxMm - LEN_MM / 2);
  const xb = mm2mil(cxMm + LEN_MM / 2);

  const la = await eda.pcb_PrimitiveLine.create(c.netA, 1, xa, yA, xb, yA, WIDTH_MIL, false);
  const lb = await eda.pcb_PrimitiveLine.create(c.netB, 1, xa, yB, xb, yB, WIDTH_MIL, false);

  made.push({
    name: c.name,
    netA: c.netA, netB: c.netB,
    gapMm: c.gapMm,
    centerSepMm: +centerSepMm.toFixed(4),
    idA: la?.getState_PrimitiveId?.() ?? null,
    idB: lb?.getState_PrimitiveId?.() ?? null,
    yAMm: +cyMm.toFixed(4),
    yBMm: +(cyMm + centerSepMm).toFixed(4),
    xRangeMm: [+(cxMm - LEN_MM / 2).toFixed(4), +(cxMm + LEN_MM / 2).toFixed(4)],
  });
  k++;
}

out.manifest = made;
out.widthMm = WIDTH_MM;
out.ok = true;
return out;