/**
 * 原理图页 → 网络（v1：页内重建 + 项目级合并）。
 *
 * 数据形状（实测，见 F78/F79）：原理图的连线是 `WIRE`（分组）+ 挂在组下的 `LINE` 线段；
 * 网名是 `ATTR key=NET`，它可能挂在 `WIRE` 上（普通网络标签），也可能挂在
 * **没有位号的器件**上（电源符号，例如 GND/VCC）。
 *
 * 器件引脚来自 `SYMBOL` 文档的 `PIN` 记录（局部坐标），要按器件的位置/角度/镜像变换到页坐标。
 * 变换约定不是猜的：拿"引脚点必须落在导线端点上"做打分（F78：旋转取负 + 镜像取 x 轴，99.44%）。
 *
 * v1 相比 v0 的三处改动：
 *   1. **网名是项目级的**（F79：H610 上 495 个网名、70 个跨页出现，495/495 与 PCB 网络一一对应）。
 *      所以 `buildProjectNets` 按名字跨页合并，不再把 `页|网名` 当作独立网络；
 *   2. **线段中段接触也算连通**：引脚/线端点落在另一段线的中间（T 型接法、网标压在段中）时并入同网，
 *      不再只认端点重合；
 *   3. **悬空端点单独计数**：一个连通体上有几个"谁也不接"的线端，用来区分
 *    "引脚直连的匿名网（正常）" 与 "画了一半的线（可疑）"。
 *
 * 仍然不做的：
 *   · 不做跨页端口/网络符号之间的隐式连通（`SCH_SourceNetConnections` 那套引擎语义我没有等价实现）；
 *   · 不判 `NO_CONNECT` 标记（实测它的 parentId 形如 `e4294-ie1269`，是**实例引脚 id**，
 *     与符号 PIN 记录的 id 不同，没有可靠映射，不猜）；
 *   · `ELE_PLACEHOLDER` **不是**层次块，而是记录流占位符（`{dataType, max}`），所以没有"块内页"可展开（F85）。
 */

/** 几何量化：1 µm（页坐标以 mm 量级给出，量化后转成整数做精确比较） */
const Q = 1000;
/** 页坐标量化：1 µm */
const keyOf = (x, y) => `${Math.round(x * Q)},${Math.round(y * Q)}`;
const qi = (v) => Math.round(Number(v ?? 0) * Q);

/**
 * 器件引脚 → 页坐标。
 *
 * 约定（由 F78 的标定得到）：先按 `isMirror` 取局部 x 的负号，再旋转 `-rotation`。
 * @param {{x:number,y:number,rotation:number,mirror:boolean}} comp
 * @param {{x:number,y:number}} pin
 */
export function pinPoint(comp, pin) {
  const th = (-(comp.rotation ?? 0) * Math.PI) / 180;
  const cs = Math.cos(th);
  const sn = Math.sin(th);
  const px = comp.mirror ? -pin.x : pin.x;
  const py = pin.y;
  return { x: comp.x + px * cs - py * sn, y: comp.y + px * sn + py * cs };
}

/**
 * 从一页 SCH_PAGE 抽"连线 + 标签 + 器件"三样东西。
 * @param {{uuid?:string, records?:any[]}} pageDoc
 */
export function extractPageCircuit(pageDoc) {
  const recs = Array.isArray(pageDoc.records) ? pageDoc.records : [];
  /** @type {Map<string, any[]>} */
  const attrs = new Map();
  for (const r of recs) {
    if (r?.hdr?.type !== 'ATTR' || !r.body?.parentId) continue;
    const list = attrs.get(r.body.parentId) ?? [];
    list.push(r.body);
    attrs.set(r.body.parentId, list);
  }
  const get = (id, k) => String((attrs.get(id) ?? []).find((a) => a.key === k)?.value ?? '').trim();

  const components = [];
  for (const r of recs) {
    if (r?.hdr?.type !== 'COMPONENT') continue;
    components.push({
      id: String(r.hdr.id),
      designator: get(r.hdr.id, 'Designator'),
      symbolUuid: get(r.hdr.id, 'Symbol'),
      name: get(r.hdr.id, 'Name') || get(r.hdr.id, 'Value'),
      net: get(r.hdr.id, 'NET') || get(r.hdr.id, 'Global Net Name'),
      x: Number(r.body?.x ?? 0),
      y: Number(r.body?.y ?? 0),
      rotation: Number(r.body?.rotation ?? 0),
      mirror: !!r.body?.isMirror,
    });
  }

  /** @type {Map<string, {x1:number,y1:number,x2:number,y2:number}[]>} */
  const wireSegs = new Map();
  for (const r of recs) {
    if (r?.hdr?.type !== 'LINE' || !r.body?.lineGroup) continue;
    const g = String(r.body.lineGroup);
    const list = wireSegs.get(g) ?? [];
    list.push({ x1: Number(r.body.startX), y1: Number(r.body.startY), x2: Number(r.body.endX), y2: Number(r.body.endY) });
    wireSegs.set(g, list);
  }

  /** @type {Map<string, string>} 导线组 → 网名 */
  const wireLabels = new Map();
  for (const [parentId, list] of attrs) {
    for (const a of list) {
      if (a.key === 'NET' && String(a.value ?? '').trim()) wireLabels.set(parentId, String(a.value).trim());
    }
  }

  return { uuid: pageDoc.uuid ?? '', components, wireSegs, wireLabels };
}

/**
 * 点是否落在**线段内部**（不含端点）。端点重合由"端点并查集"处理，这里只管 T 型/压中段。
 * 用整数坐标做精确判断，不引入浮点容差。
 */
function onSegmentInterior(px, py, s) {
  const cross = (s.bx - s.ax) * (py - s.ay) - (s.by - s.ay) * (px - s.ax);
  if (cross !== 0) return false;
  const len2 = (s.bx - s.ax) ** 2 + (s.by - s.ay) ** 2;
  if (len2 === 0) return false;
  const dot = (px - s.ax) * (s.bx - s.ax) + (py - s.ay) * (s.by - s.ay);
  return dot > 0 && dot < len2;
}

/**
 * 页内网络重建。
 * @param {{uuid?:string, records?:any[]}} pageDoc
 * @param {Map<string, {number:string,x:number,y:number}[]>} symbolPins
 * @param {{contacts?:'endpoint'|'pin'|'all'}} [opts]
 *   `contacts` 控制"线压中段"算不算连通（默认 `endpoint`，理由见 F82）：
 *   · `endpoint`：只认端点重合（EasyEDA 在 T 型接点处会把线拆成两段，顶点共享）；
 *   · `pin`：另外允许**引脚**落在别的线段内部；
 *   · `all`：允许任何点（含线端点）落在别的线段内部——会把它只是"画在一起"的两条线焊成一个网。
 * @returns {{pins:any[], nets:any[], stats:any, notes:string[]}}
 */
export function buildSheetNets(pageDoc, symbolPins, opts = {}) {
  const contacts = opts.contacts ?? 'endpoint';
  const circuit = extractPageCircuit(pageDoc);
  const page = circuit.uuid;
  const notes = [];
  const parent = new Map();
  const find = (k) => {
    let p = parent.get(k);
    if (p === undefined) { parent.set(k, k); return k; }
    while (p !== k) {
      const n = parent.get(p);
      if (n === undefined) { parent.set(p, p); break; }
      k = p;
      p = n;
    }
    return k;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  // 0) 线段整数化 + 退化段统计
  /** @type {{gid:string,ax:number,ay:number,bx:number,by:number}[]} */
  const segs = [];
  let degenerate = 0;
  for (const [gid, list] of circuit.wireSegs) {
    for (const s of list) {
      const ax = qi(s.x1); const ay = qi(s.y1); const bx = qi(s.x2); const by = qi(s.y2);
      if (ax === bx && ay === by) { degenerate += 1; union(`${ax},${ay}`, `${ax},${ay}`); continue; }
      segs.push({ gid, ax, ay, bx, by });
    }
  }

  // 1) 线段端点入图、同段相连、同组内连通
  for (const s of segs) {
    const a = `${s.ax},${s.ay}`;
    const b = `${s.bx},${s.by}`;
    union(a, b);
  }
  for (const [, list] of circuit.wireSegs) {
    const first = list.length ? `${qi(list[0].x1)},${qi(list[0].y1)}` : null;
    if (!first) continue;
    for (const s of list) union(first, `${qi(s.x1)},${qi(s.y1)}`);
  }

  // 2) 引脚落点（所有器件，含电源符号）——先建索引，供"中段接触"与"悬空判定"共用
  /** @type {Map<string, {designator:string,pinNumber:string}[]>} */
  const pinAt = new Map();
  const compPins = [];
  for (const c of circuit.components) {
    const sp = symbolPins.get(c.symbolUuid) ?? [];
    for (const pin of sp) {
      const pt = pinPoint(c, pin);
      const k = keyOf(pt.x, pt.y);
      const list = pinAt.get(k) ?? [];
      list.push({ designator: c.designator, pinNumber: String(pin.number) });
      pinAt.set(k, list);
      compPins.push({ comp: c, pin, pt, k });
    }
  }

  // 3) 中段接触（可选，见 F82）：点落在另一段线内部 → 并入同网
  const candidates = new Map();
  if (contacts === 'pin' || contacts === 'all') for (const k of pinAt.keys()) candidates.set(k, true);
  if (contacts === 'all') for (const s of segs) { candidates.set(`${s.ax},${s.ay}`, true); candidates.set(`${s.bx},${s.by}`, true); }
  let midContacts = 0;
  for (const k of candidates.keys()) {
    const [px, py] = k.split(',').map(Number);
    for (const s of segs) {
      if (px < Math.min(s.ax, s.bx) || px > Math.max(s.ax, s.bx)) continue;
      if (py < Math.min(s.ay, s.by) || py > Math.max(s.ay, s.by)) continue;
      if (!onSegmentInterior(px, py, s)) continue;
      midContacts += 1;
      union(k, `${s.ax},${s.ay}`);
    }
  }

  // 4) 导线组上的网名：落到该组的每个端点上
  /** @type {Map<string, Set<string>>} 连通体根 → 网名（根在合并中会变，最后统一收敛） */
  const labelPairs = [];
  let labeledWires = 0;
  for (const [gid, name] of circuit.wireLabels) {
    const segsOf = circuit.wireSegs.get(gid);
    if (!segsOf?.length) continue;
    labeledWires += 1;
    for (const s of segsOf) {
      labelPairs.push([keyOf(s.x1, s.y1), name]);
      labelPairs.push([keyOf(s.x2, s.y2), name]);
    }
  }

  // 5) 电源符号（没有位号、但有 NET 名/Global Net Name 的器件）：引脚点即"网名源"
  let powerSources = 0;
  for (const c of circuit.components) {
    if (c.designator || !c.net) continue;
    powerSources += 1;
    for (const pin of symbolPins.get(c.symbolUuid) ?? []) {
      const pt = pinPoint(c, pin);
      labelPairs.push([keyOf(pt.x, pt.y), c.net]);
    }
  }
  const labeledKeys = new Set(labelPairs.map(([k]) => k));
  /** @type {Map<string, Set<string>>} */
  const rootLabels = new Map();
  for (const [k, name] of labelPairs) {
    if (!parent.has(k)) continue;
    const root = find(k);
    const set = rootLabels.get(root) ?? new Set();
    set.add(name);
    rootLabels.set(root, set);
  }

  // 6) 悬空端点：只被一段线用到、没有引脚、也没有网名
  const endUse = new Map();
  for (const s of segs) {
    for (const k of [`${s.ax},${s.ay}`, `${s.bx},${s.by}`]) endUse.set(k, (endUse.get(k) ?? 0) + 1);
  }
  const rootDead = new Map();
  for (const [k, n] of endUse) {
    if (n !== 1) continue;
    if (pinAt.has(k)) continue;
    if (labeledKeys.has(k)) continue;
    const root = find(k);
    rootDead.set(root, (rootDead.get(root) ?? 0) + 1);
  }

  // 7) 器件引脚落点 → 网络
  const pins = [];
  for (const { comp, pin, pt, k } of compPins) {
    if (!comp.designator) continue;
    const exists = parent.has(k);
    const root = exists ? find(k) : null;
    const names = root === null ? [] : [...(rootLabels.get(root) ?? [])];
    let name = null;
    let reason = null;
    if (!exists) reason = 'unattached';
    else if (names.length === 0) reason = 'unnamed';
    else if (names.length > 1) reason = 'label-conflict';
    else name = names[0];
    const siblings = root === null ? [] : (pinAt.get(k) ?? []);
    pins.push({
      designator: comp.designator,
      pinNumber: String(pin.number),
      page,
      point: { x: +pt.x.toFixed(4), y: +pt.y.toFixed(4) },
      name,
      reason,
      labels: names,
      group: root === null ? null : `${page}#${root}`,
      openEnds: root === null ? 0 : (rootDead.get(root) ?? 0),
      pinsAtPoint: siblings.filter((s) => s.designator).length,
    });
  }

  const nets = [];
  const byRoot = new Map();
  for (const p of pins) {
    if (!p.name) continue;
    const k = `${p.page}|${p.name}`;
    const n = byRoot.get(k) ?? { page: p.page, name: p.name, pins: [] };
    n.pins.push({ designator: p.designator, pinNumber: p.pinNumber });
    byRoot.set(k, n);
  }
  for (const n of byRoot.values()) nets.push(n);

  const counts = pins.reduce((m, p) => { const r = p.reason ?? 'ok'; m[r] = (m[r] ?? 0) + 1; return m; }, {});
  if (degenerate) notes.push(`${degenerate} 段零长度导线（端点重合），按点处理`);
  if (midContacts) notes.push(`${midContacts} 处"线压中段"接触已按连通处理`);
  return {
    pins,
    nets,
    stats: {
      page,
      components: circuit.components.length,
      segments: segs.length + degenerate,
      wires: circuit.wireSegs.size,
      labeledWires,
      powerSources,
      midContacts,
      deadEnds: [...rootDead.values()].reduce((a, b) => a + b, 0),
      pins: pins.length,
      namedPins: pins.filter((p) => p.name).length,
      unnamedOpenPins: pins.filter((p) => !p.name && p.openEnds > 0).length,
      counts,
    },
    notes,
  };
}

/**
 * 项目级网络：把各页的引脚网络合并成"一个工程一套网络"。
 *
 * 为什么可以按名字合并（F79）：H610 上 495 个网名、70 个跨页出现，
 * 每个网名落到 PCB 上都是**唯一一个网络**（495/495），跨页同名从不指向两个不同网络。
 * 所以 EasyEDA Pro 的 `NET` 标签在本项目里是**项目级**语义；按页切断会把同一条网络拆成两半。
 *
 * `opts.globalLabels === false` 时退回 v0 的页内语义（只用于对照实验/回归测试）。
 *
 * @param {{uuid?:string, records?:any[]}[]} pages
 * @param {Map<string, any[]>} symbolPins
 * @param {{globalLabels?:boolean}} [opts]
 */
export function buildProjectNets(pages, symbolPins, opts = {}) {
  const globalLabels = opts.globalLabels !== false;
  const sheets = [];
  const pins = [];
  for (const d of pages ?? []) {
    const s = buildSheetNets(d, symbolPins, { contacts: opts.contacts });
    sheets.push(s.stats);
    pins.push(...s.pins);
  }
  for (const p of pins) {
    p.netId = p.name ? (globalLabels ? `N:${p.name}` : `L:${p.page}|${p.name}`) : p.group;
  }

  /** @type {Map<string, {name:string, pages:Set<string>, pins:any[]}>} */
  const byName = new Map();
  for (const p of pins) {
    if (!p.name) continue;
    const key = globalLabels ? p.name : `${p.page}|${p.name}`;
    const n = byName.get(key) ?? { name: p.name, pages: new Set(), pins: [] };
    n.pages.add(p.page);
    n.pins.push({ designator: p.designator, pinNumber: p.pinNumber, page: p.page });
    byName.set(key, n);
  }
  const nets = [...byName.values()]
    .map((n) => ({ name: n.name, pages: [...n.pages].sort(), pinCount: n.pins.length, pins: n.pins }))
    .sort((a, b) => b.pinCount - a.pinCount || (a.name < b.name ? -1 : 1));

  const unnamedGroups = new Set();
  for (const p of pins) if (!p.name && p.group) unnamedGroups.add(p.group);

  const counts = pins.reduce((m, p) => { const r = p.reason ?? 'ok'; m[r] = (m[r] ?? 0) + 1; return m; }, {});
  const notes = [];
  if (!pins.length) notes.push('原理图里没有读到任何器件引脚——不能据此说"网络一致"');
  return {
    pins,
    nets,
    sheets,
    stats: {
      pages: sheets.length,
      pins: pins.length,
      named: pins.filter((p) => p.name).length,
      unnamed: pins.filter((p) => !p.name && p.reason === 'unnamed').length,
      unattached: pins.filter((p) => p.reason === 'unattached').length,
      conflicts: pins.filter((p) => p.reason === 'label-conflict').length,
      nets: nets.length,
      multiPageNets: nets.filter((n) => n.pages.length > 1).length,
      unnamedNets: unnamedGroups.size,
      pinsOnOpenNets: pins.filter((p) => !p.name && p.openEnds > 0).length,
      counts,
    },
    notes,
  };
}