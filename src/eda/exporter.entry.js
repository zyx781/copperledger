// CopperLedger · 客户端导出器（在 EDA 编辑器命令空间内运行）
//
// 由 `copperledger ir` 通过 `lceda-pro invoke --code-file` 注入执行。
// 职责：把当前工程的 PCB 读成与 API 无关的 IR（mm 单位），并用原始 id / 原始单位
// 一并保留，供上层做单位归一化与对拍。
//
// 关键前置条件（见 docs/findings.md F9）：
//   图元遍历 / 网表 / DRC 均只对"已打开且激活"的文档有效。
//   因此必须先 dmt_EditorControl.openDocument + waitForDocumentReady。

const A = (typeof __CLI__ !== 'undefined' && __CLI__?.args)
  ? __CLI__.args
  : (typeof args !== 'undefined' && args ? args : {});
const out = { ok: true, warnings: [] };

const MIL = 0.0254; // mil → mm

// ---------- 等工程树就绪（F40）----------
//
// 用 CLI `open --path` 刚打开的工程，DMT 树不是同步装载的：
// 立刻调 getAllPcbsInfo() 会拿到空数组，被误判成"工程内没有 PCB"。
// 实测 V4.1.123：open 返回后立刻读为 0 块板，等一次 waitForReady 后是 1 块。
// 所以先等树就绪；没有 waitForReady 的老版本退化为轮询。
const waitProjectTree = async (timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  let uuid = null;
  try { uuid = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid ?? null; } catch { /* ignore */ }
  if (typeof eda.dmt_Project.waitForReady === 'function') {
    try { if (await eda.dmt_Project.waitForReady(uuid, timeoutMs)) return true; } catch { /* ignore */ }
  }
  while (Date.now() < deadline) {
    try { if ((await eda.dmt_Pcb.getAllPcbsInfo())?.length) return true; } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
};

const projectWaitMs = A.projectWaitMs ?? 30000;
const treeReady = await waitProjectTree(projectWaitMs);
out.treeReady = treeReady;

// ---------- 打开目标 PCB ----------
const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
if (!pcbs.length) {
  return {
    ok: false,
    error: treeReady
      ? '工程内没有 PCB（工程树已就绪，但一块板都没有）'
      : `工程树在 ${projectWaitMs} ms 内没就绪，读不到 PCB（可用 --project-wait 加大）`,
  };
}
out.pcbs = pcbs.map((p) => ({ uuid: p.uuid, name: p.name }));

const target = A.pcbUuid ? pcbs.find((p) => p.uuid === A.pcbUuid) : pcbs[0];
if (!target) return { ok: false, error: '找不到指定的 PCB: ' + A.pcbUuid };

const tabId = await eda.dmt_EditorControl.openDocument(target.uuid);
if (!tabId) return { ok: false, error: 'openDocument 返回空，PCB 打开失败' };
const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, A.readyTimeoutMs ?? 90000);
if (!ready) {
  const st = await eda.dmt_EditorControl.getDocumentReadyState(tabId);
  return { ok: false, error: 'PCB 文档未就绪: ' + st };
}
out.pcb = { uuid: target.uuid, name: target.name, tabId };
// 引擎按当前画布读取。读前和读后核对焦点，避免把另一块板的结果标成目标板。
const checkFocus = async () => {
  if (typeof eda.dmt_SelectControl?.getCurrentDocumentInfo !== 'function') return true;
  try {
    const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    return active?.uuid === target.uuid && active.tabId === tabId;
  } catch { return false; }
};
if (!await checkFocus()) return { ok: false, error: '当前画布与目标 PCB 不一致或无法确认，停止采集' };

// ---------- 工具 ----------
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 把多边形源原样取出（不猜结构，解析留给上层） */
const polySrc = (v) => {
  if (!v) return null;
  try {
    if (typeof v.getSource === 'function') return v.getSource();
  } catch { /* ignore */ }
  if (Array.isArray(v)) return v;
  if (Array.isArray(v.polygon)) return v.polygon;
  if (typeof v.polygon === 'string') return v.polygon;
  return null;
};

const netName = (v) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));

// ---------- 层 ----------
/** @type {any[]} */
let layers = [];
let copperLayerCount = null;
try {
  const raw = (await eda.pcb_Layer.getAllLayers()) ?? [];
  try { copperLayerCount = await eda.pcb_Layer.getTheNumberOfCopperLayers(); } catch { /* ignore */ }
  const nCu = copperLayerCount ?? 2;
  const copperIds = new Set([1, 2]);
  for (let i = 0; i < Math.max(0, nCu - 2); i++) copperIds.add(15 + i);
  // 只保留与判定相关的层：实际铜层、丝印、阻焊、钢网、板框、多层；丢掉 Custom/Dielectric/InnerN 备用层
  const KEEP = ['SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK'];
  layers = raw
    .filter((l) => {
      if (l.type === 'SIGNAL') return copperIds.has(l.id);
      if (KEEP.includes(l.type)) return l.id <= 8;
      return l.type === 'OTHER' && (l.id === 11 || l.id === 12);
    })
    .map((l) => ({ id: l.id, name: l.name, type: l.type }));
} catch (e) {
  out.warnings.push('读取层失败: ' + String(e?.message ?? e));
}
out.copperLayerCount = copperLayerCount;

/** @type {any[]} */
let nets = [];
try {
  const raw = (await eda.pcb_Net.getAllNets()) ?? [];
  nets = raw.map((n) => ({
    name: netName(n.name ?? n.netName ?? n),
    padCount: num(n.padCount) ?? null,
  }));
} catch (e) {
  out.warnings.push('读取网络失败: ' + String(e?.message ?? e));
}

// ---------- 图元 ----------
let uid = 0;
const prims = [];
const counts = {};

const readClass = async (cls, kind, mapFn) => {
  if (!cls || typeof cls.getAll !== 'function') {
    counts[kind] = 'missing';
    return;
  }
  let list = [];
  try {
    list = (await cls.getAll()) ?? [];
  } catch (e) {
    counts[kind] = 'ERR ' + String(e?.message ?? e);
    return;
  }
  counts[kind] = list.length;
  for (const it of list) {
    const rec = mapFn(it, ++uid);
    if (rec) prims.push(rec);
  }
};

// 走线：长度字段为 mil
await readClass(eda.pcb_PrimitiveLine, 'track', (it, u) => {
  const w = num(it.lineWidth);
  return {
    uid: u, id: String(it.primitiveId ?? ''), kind: 'track',
    net: netName(it.net), layerIds: [num(it.layer) ?? 0],
    locked: !!it.primitiveLock,
    width: w === null ? null : w * MIL,
    points: [
      { x: (num(it.startX) ?? 0) * MIL, y: (num(it.startY) ?? 0) * MIL },
      { x: (num(it.endX) ?? 0) * MIL, y: (num(it.endY) ?? 0) * MIL },
    ],
    raw: { lineWidth: w, startX: it.startX, startY: it.startY, endX: it.endX, endY: it.endY, layer: it.layer, unit: 'mil' },
  };
});

// 过孔：直径/孔径为 mil
await readClass(eda.pcb_PrimitiveVia, 'via', (it, u) => {
  const d = num(it.diameter);
  const h = num(it.holeDiameter);
  return {
    uid: u, id: String(it.primitiveId ?? ''), kind: 'via',
    net: netName(it.net), layerIds: [1, 2],
    locked: !!it.primitiveLock,
    x: (num(it.x) ?? 0) * MIL, y: (num(it.y) ?? 0) * MIL,
    diameter: d === null ? null : d * MIL,
    hole: h === null ? null : h * MIL,
    raw: { diameter: d, holeDiameter: h, viaType: it.viaType, unit: 'mil' },
  };
});

// 焊盘：坐标与尺寸为 mil；pad 为形状数组，第 0 个元素是类型名，其后是尺寸（mil）
//
// 注意：形状数组里混着"尺寸"和"计数/角度"两类数字（例如 POLYGON 的顶点数）。
// 这里对 POLYGON 的第 0 个数字不做换算，其余按长度换算。原始数组原样保留在 raw 里，
// 上层若要严格建模可复核。
const padShapeHistogram = {};
const toMmShape = (shape) => {
  if (!Array.isArray(shape) || !shape.length) return [];
  const type = String(shape[0] ?? '').toUpperCase();
  if (type === 'POLYGON') {
    // POLYGON 的第 2 项是绝对坐标点流（mil，绝对板坐标），不是相对尺寸
    const inner = Array.isArray(shape[1]) ? shape[1] : [];
    const conv = inner.map((v) => (typeof v === 'number' ? v * MIL : v));
    return ['POLYGON', conv];
  }
  const rest = shape.slice(1);
  return [type, ...rest.map((v) => (typeof v === 'number' ? v * MIL : v))];
};

/** POLYGON 焊盘：把绝对点流抽成 mm 点集；其它类型返回 null（由上层按尺寸+旋转建模） */
const padPolyMm = (shape) => {
  if (!Array.isArray(shape) || String(shape[0] ?? '').toUpperCase() !== 'POLYGON') return null;
  const inner = Array.isArray(shape[1]) ? shape[1] : [];
  const nums = inner.filter((v) => typeof v === 'number');
  if (nums.length < 6) return null;
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i] * MIL, y: nums[i + 1] * MIL });
  return pts;
};

await readClass(eda.pcb_PrimitivePad, 'pad', (it, u) => {
  const shape = Array.isArray(it.pad) ? it.pad : [];
  const type = String(shape[0] ?? 'UNKNOWN').toUpperCase();
  padShapeHistogram[type] = (padShapeHistogram[type] ?? 0) + 1;
  return {
    uid: u, id: String(it.primitiveId ?? ''), kind: 'pad',
    net: netName(it.net), layerIds: [num(it.layer) ?? 0],
    locked: !!it.primitiveLock,
    x: (num(it.x) ?? 0) * MIL, y: (num(it.y) ?? 0) * MIL,
    rotation: num(it.rotation) ?? 0,
    padNumber: it.padNumber ?? '',
    padType: it.padType ?? null,
    metallization: it.metallization ?? null,
    shape,
    shapeMm: toMmShape(shape),
    polyAbsoluteMm: padPolyMm(shape),
    raw: { x: it.x, y: it.y, rotation: it.rotation, pad: shape, unit: 'mil' },
  };
});

// 覆铜：坐标基元见 poly 源码；lineWidth 读回单位与走线不同（见 findings F10）
await readClass(eda.pcb_PrimitivePour, 'pour', (it, u) => {
  const src = polySrc(it.complexPolygon);
  const lw = num(it.lineWidth);
  return {
    uid: u, id: String(it.primitiveId ?? ''), kind: 'pour',
    net: netName(it.net), layerIds: [num(it.layer) ?? 0],
    locked: !!it.primitiveLock,
    name: it.pourName ?? '',
    priority: num(it.pourPriority) ?? 0,
    fillMethod: it.pourFillMethod ?? '',
    lineWidthMm: lw, // 原样保留：此处读回已是 mm（F10）
    src,
    raw: { lineWidth: it.lineWidth, pourFillMethod: it.pourFillMethod, unit: 'mm(lineWidth)' },
  };
});

// 板框 / 折线
await readClass(eda.pcb_PrimitivePolyline, 'outline', (it, u) => {
  const src = polySrc(it.polygon);
  return {
    uid: u, id: String(it.primitiveId ?? ''), kind: 'polyline',
    net: netName(it.net), layerIds: [num(it.layer) ?? 0],
    locked: !!it.primitiveLock,
    lineWidth: (num(it.lineWidth) ?? 0) * MIL,
    src,
    raw: { layer: it.layer, lineWidth: it.lineWidth, unit: 'mil' },
  };
});

// 文本与器件只计数量，用于零丢失对拍
for (const [cls, kind] of [
  [eda.pcb_PrimitiveString, 'string'],
  [eda.pcb_PrimitiveComponent, 'component'],
  [eda.pcb_PrimitiveFill, 'fill'],
  [eda.pcb_PrimitiveRegion, 'region'],
  [eda.pcb_PrimitiveArc, 'arc'],
]) {
  if (!cls || typeof cls.getAll !== 'function') { counts[kind] = 'missing'; continue; }
  try {
    counts[kind] = ((await cls.getAll()) ?? []).length;
  } catch (e) {
    counts[kind] = 'ERR ' + String(e?.message ?? e);
  }
}

// 板框范围：由板框折线点集的包围盒给出（若解析得到）
const bboxOf = (src) => {
  if (!Array.isArray(src)) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < src.length - 1; i++) {
    if (typeof src[i] !== 'number' || typeof src[i + 1] !== 'number') continue;
    if (src[i] < minX) minX = src[i];
    if (src[i] > maxX) maxX = src[i];
    if (src[i + 1] < minY) minY = src[i + 1];
    if (src[i + 1] > maxY) maxY = src[i + 1];
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
};

// ---------- 规则（尽力而为，失败不阻塞） ----------
let rules = null;
try {
  const cfg = await eda.pcb_Drc.getCurrentRuleConfiguration();
  rules = cfg ?? null;
} catch (e) {
  out.warnings.push('读取规则配置失败: ' + String(e?.message ?? e));
}

const outline = prims.find((p) => p.kind === 'polyline' && p.layerIds[0] === 11) ?? null;

out.ir = {
  irVersion: 1,
  project: A.projectName ?? target.name ?? 'untitled',
  source: `嘉立创EDA专业版 ${(eda.sys_Environment?.getVersion?.() ?? '') || '4.1.x'} / CLI export`,
  units: 'mm',
  exportedAt: new Date().toISOString(),
  layers,
  nets,
  primCounts: counts,
  padShapeHistogram,
  outlineBBoxMil: outline ? bboxOf(outline.src) : null,
  prims,
  rules,
};

if (!await checkFocus()) return { ok: false, error: '采集期间画布发生变化或无法确认目标 PCB，丢弃本次结果' };
out.ok = true;
// 客户端的单次返回上限是 8 MiB。只在调用方支持且大板确有需要时压缩。
// 整份数据取自同一次读取，不能丢弃图元或分多次重新读一块可能在变化的板。
if (A.compressLarge && typeof TextEncoder === 'function') {
  const bytes = new TextEncoder().encode(JSON.stringify(out));
  if (bytes.length > 7 * 1024 * 1024) {
    if (typeof CompressionStream !== 'function' || typeof btoa !== 'function') {
      if (bytes.length < 8 * 1024 * 1024 - 4096) return out;
      return { ok: false, error: '客户端无法压缩过大的导出结果。请从编辑器导出 .epro2，用 import 离线复核。' };
    }
    const gzip = new CompressionStream('gzip');
    const writer = gzip.writable.getWriter();
    const reader = gzip.readable.getReader();
    const write = writer.write(bytes).then(() => writer.close());
    const chunks = [];
    let compressed = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      compressed += value.length;
      for (let i = 0; i < value.length; i += 24576) {
        chunks.push(String.fromCharCode(...value.subarray(i, i + 24576)));
      }
    }
    await write;
    if (compressed > 6 * 1024 * 1024 - 4096) {
      return { ok: false, error: '完整板数据压缩后仍超过客户端返回上限。请导出 .epro2，用 import 离线复核。' };
    }
    return { encoding: 'gzip-base64', bytes: bytes.length, data: btoa(chunks.join('')) };
  }
}
return out;
