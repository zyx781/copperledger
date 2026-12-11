/**
 * 原理图页 → 页内网络（**v0，只做页内连通**）。
 *
 * 数据形状（实测，见 F78）：原理图的连线是 `WIRE`（分组）+ 挂在组下的 `LINE` 线段；
 * 网名是 `ATTR key=NET`，它可能挂在 `WIRE` 上（普通网络标签），也可能挂在
 * **没有位号的器件**上（电源符号，例如 GND/VCC）。
 *
 * 器件引脚来自 `SYMBOL` 文档的 `PIN` 记录（局部坐标），要按器件的位置/角度/镜像变换到页坐标。
 * 变换约定不是猜的：拿"引脚点必须落在导线端点上"做打分（F78：旋转取负 + 镜像取 x 轴，99.44%），
 * 打分表写在 `tools/sch-calibrate.mjs` 的可复现脚本里（本次一次性探针已固化到测试夹具）。
 *
 * 边界：
 *   · **只做页内**。跨页同名网标不做合并（大多数设计用全局标签/端口，v0 不猜）；
 *   · 只做点对点连通（线段端点重合），不做"线压线中段"的特判；
 *   · 一个连通体上出现多个不同网名 → 该网络的引脚记为 `label-conflict`，不挑一个。
 */

/** 页坐标量化：1 µm */
const keyOf = (x, y) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;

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
 * 页内网络重建。
 * @param {{uuid?:string, records?:any[]}} pageDoc
 * @param {Map<string, {number:string,x:number,y:number}[]>} symbolPins
 * @returns {{pins:any[], nets:any[], stats:any, notes:string[]}}
 */
export function buildSheetNets(pageDoc, symbolPins) {
  const circuit = extractPageCircuit(pageDoc);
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

  // 1) 导线段：端点入图、同段相连、同组内连通
  let segCount = 0;
  for (const [, segs] of circuit.wireSegs) {
    let first = null;
    for (const s of segs) {
      segCount += 1;
      const a = keyOf(s.x1, s.y1);
      const b = keyOf(s.x2, s.y2);
      union(a, b);
      if (!first) first = a;
      else union(first, a);
    }
  }

  // 2) 导线组上的网名：落到该组的每个端点上
  /** @type {Map<string, Set<string>>} 端点根 → 网名 */
  const rootLabels = new Map();
  const addLabel = (key, name) => {
    const root = find(key);
    const set = rootLabels.get(root) ?? new Set();
    set.add(name);
    rootLabels.set(root, set);
  };
  let labeledWires = 0;
  for (const [gid, name] of circuit.wireLabels) {
    const segs = circuit.wireSegs.get(gid);
    if (!segs?.length) continue;
    labeledWires += 1;
    for (const s of segs) {
      addLabel(keyOf(s.x1, s.y1), name);
      addLabel(keyOf(s.x2, s.y2), name);
    }
  }

  // 3) 电源符号（没有位号、但有 NET 名的器件）：把它的引脚点当成"网名源"
  let powerSources = 0;
  for (const c of circuit.components) {
    if (c.designator || !c.net) continue;
    const pins = symbolPins.get(c.symbolUuid) ?? [];
    powerSources += 1;
    for (const pin of pins) {
      const pt = pinPoint(c, pin);
      addLabel(keyOf(pt.x, pt.y), c.net);
    }
  }

  // 4) 器件引脚落点 → 网络
  const pins = [];
  for (const c of circuit.components) {
    if (!c.designator) continue;
    const sp = symbolPins.get(c.symbolUuid) ?? [];
    for (const pin of sp) {
      const pt = pinPoint(c, pin);
      const k = keyOf(pt.x, pt.y);
      const exists = parent.has(k);
      const root = exists ? find(k) : null;
      const labels = root === null ? null : (rootLabels.get(root) ?? null);
      const names = labels ? [...labels] : [];
      let name = null;
      let reason = null;
      if (!exists) reason = 'unattached';
      else if (names.length === 0) reason = 'unlabeled';
      else if (names.length > 1) reason = 'label-conflict';
      else name = names[0];
      pins.push({
        designator: c.designator,
        pinNumber: String(pin.number),
        page: circuit.uuid,
        point: { x: +pt.x.toFixed(4), y: +pt.y.toFixed(4) },
        name,
        reason,
        labels: names,
      });
    }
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
  return {
    pins,
    nets,
    stats: {
      page: circuit.uuid,
      components: circuit.components.length,
      segments: segCount,
      wires: circuit.wireSegs.size,
      labeledWires,
      powerSources,
      pins: pins.length,
      namedPins: pins.filter((p) => p.name).length,
      counts,
    },
    notes,
  };
}