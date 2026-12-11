/**
 * 原理图 ↔ PCB 的**器件级**一致性（位号集合）。
 *
 * 这一层只回答一个问题：**原理图上声明的器件，PCB 上是不是都有（且没有多出来）**。
 * 它不判断封装是否正确、不判断引脚连到哪个网——那些需要原理图网表重建，另做（roadmap P1-4）。
 *
 * 为什么值得单独成层：
 *   · 位号集合是**声明 vs 声明**的比对，不依赖几何，也不受 DRC 影响；
 *   · 它是"原理图改了忘记同步 PCB"这类事故最快的抓手；
 *   · 结论只有三种，且 `unknown` 永远不许被当成 `pass`（读不到就是读不到）。
 */

/** 位号比较按大写归一（EDA 里 R1 与 r1 是同一个；但输出保留原始写法） */
const norm = (s) => String(s ?? '').trim().toUpperCase();

/**
 * @typedef {Object} DesignatorDiff
 * @property {'pass'|'mismatch'|'unknown'} verdict
 * @property {{pcb:number, sch:number}} counts
 * @property {string[]} missingInPcb   原理图有、PCB 没有
 * @property {string[]} missingInSch   PCB 有、原理图没有
 * @property {{pcb:string[], sch:string[]}} duplicates 同一侧位号重复
 * @property {string[]} notes
 */

/**
 * @param {{designator?:string, footprint?:string}[]} pcbComponents  IR 里的 `components`
 * @param {{designator?:string, footprint?:string}[]} schParts       `extractSchParts().parts`
 * @param {{schPages?:number}} [opts]
 * @returns {DesignatorDiff}
 */
export function compareDesignators(pcbComponents, schParts, opts = {}) {
  const notes = [];
  // 原理图里一个位号出现多次通常是**多单元符号**（CPU1 拆成 A/B/C… 几个单元），
  // 那是正常表示，不是"重复位号"。PCB 侧重复才是真问题。
  const multiUnitSch = opts.multiUnitSch !== false;
  const pcb = (pcbComponents ?? []).filter((c) => norm(c?.designator));
  const sch = (schParts ?? []).filter((p) => norm(p?.designator));

  const index = (list) => {
    const map = new Map();
    const dups = [];
    for (const x of list) {
      const k = norm(x.designator);
      if (map.has(k)) dups.push(String(x.designator).trim());
      else map.set(k, x);
    }
    return { map, dups: [...new Set(dups)].sort() };
  };

  const P = index(pcb);
  const S = index(sch);

  const missingInPcb = [...S.map.keys()].filter((k) => !P.map.has(k)).map((k) => String(S.map.get(k).designator).trim()).sort();
  const missingInSch = [...P.map.keys()].filter((k) => !S.map.has(k)).map((k) => String(P.map.get(k).designator).trim()).sort();

  if (!pcb.length) notes.push('PCB 侧没有器件位号（IR 缺 components 字段或全为空）——不能据此说"原理图一致"');
  if (!sch.length) notes.push('原理图侧没有读到位号（没有 SCH_PAGE 或没有 Designator）');
  if (opts.schPages === 0) notes.push('工程里没有原理图页');
  if (P.dups.length) notes.push(`PCB 侧位号重复 ${P.dups.length} 个：${P.dups.slice(0, 8).join(', ')}`);
  if (S.dups.length) {
    notes.push(multiUnitSch
      ? `原理图侧有 ${S.dups.length} 个位号出现在多个单元（多单元符号，属正常，已按同一器件合并）：${S.dups.slice(0, 8).join(', ')}`
      : `原理图侧位号重复 ${S.dups.length} 个：${S.dups.slice(0, 8).join(', ')}`);
  }

  const verdict = (!pcb.length || !sch.length)
    ? 'unknown'
    : (missingInPcb.length || missingInSch.length || P.dups.length || (!multiUnitSch && S.dups.length))
      ? 'mismatch'
      : 'pass';

  return {
    verdict,
    counts: { pcb: pcb.length, sch: sch.length },
    missingInPcb,
    missingInSch,
    duplicates: { pcb: P.dups, sch: S.dups },
    multiUnit: multiUnitSch ? S.dups : [],
    notes,
  };
}

/**
 * 引脚编号一致性：**符号画了几个脚，PCB 上就有几个焊盘编号**。
 *
 * 位号集合只回答"器件在不在"。器件在、但封装选错（符号 6 脚 / 封装 5 焊盘）时，
 * 位号集合是 pass——这正是这一层要补的。
 *
 * 口径（写死，避免以后各说各话）：
 *   · 只比**编号集合**，不比引脚坐标/网络；
 *   · 多单元符号按位号取并集（PCB 上它们本就是同一个器件的焊盘）；
 *   · PCB 侧没有带编号焊盘的器件 → 记 `skipped`，不计入 mismatch（机械件/无脚件很常见）；
 *   · 一侧全空 → `unknown`，不是 pass。
 *
 * @param {any[]} pads              IR 图元（只取 kind==='pad' 且 raw.designator/padNumber 有值）
 * @param {any[]} schParts          extractSchParts().parts
 * @param {Map<string, any[]>|Record<string, any[]>} symbolPins  extractSymbolPins()
 * @returns {{verdict:'pass'|'mismatch'|'unknown', compared:number, mismatch:number,
 *            skipped:{designator:string, reason:string}[], rows:any[], notes:string[]}}
 */
export function comparePinNumbers(pads, schParts, symbolPins, opts = {}) {
  const notes = [];
  const lookup = (uuid) => {
    if (!uuid) return null;
    if (symbolPins instanceof Map) return symbolPins.get(String(uuid)) ?? null;
    return symbolPins?.[String(uuid)] ?? null;
  };

  /** @type {Map<string, Set<string>>} */
  const pcbPads = new Map();
  /** 无网络焊盘的 `${位号}|${编号}`（机械/安装焊盘容忍用） */
  const noNet = new Set();
  let noNetPads = 0;
  for (const pad of pads ?? []) {
    if (pad?.kind !== 'pad') continue;
    const des = pad?.raw?.designator;
    const num = pad?.padNumber;
    if (!des || num === undefined || num === null || String(num).trim() === '') continue;
    const k = norm(des);
    const n = String(num).trim().toUpperCase();
    if (!pcbPads.has(k)) pcbPads.set(k, new Set());
    pcbPads.get(k).add(n);
    if (String(pad.net ?? '').trim() === '') { noNet.add(`${k}|${n}`); noNetPads += 1; }
  }

  /** @type {Map<string, {set:Set<string>, display:string}>} */
  const schPins = new Map();
  for (const p of schParts ?? []) {
    const k = norm(p?.designator);
    if (!k) continue;
    const pins = lookup(p.symbolUuid);
    if (!pins?.length) continue;
    if (!schPins.has(k)) schPins.set(k, { set: new Set(), display: String(p.designator).trim() });
    const s = schPins.get(k).set;
    for (const pin of pins) s.add(String(pin.number).trim().toUpperCase());
  }

  const rows = [];
  const skipped = [];
  let compared = 0;
  let mismatch = 0;
  for (const [k, { set, display }] of schPins) {
    const pcb = pcbPads.get(k);
    if (!pcb || !pcb.size) {
      skipped.push({ designator: display, reason: 'PCB 侧没有带编号的焊盘（或无该位号）' });
      continue;
    }
    compared += 1;
    const missingPads = [...set].filter((x) => !pcb.has(x)).sort();
    // PCB 有、符号没有的编号：无网络焊盘按机械/安装焊盘容忍（H610 的 PEX16 有一个空的 95 mil 孔），
    // 有网络的才算"封装选错/多脚"。
    const extraAll = [...pcb].filter((x) => !set.has(x)).sort();
    const extraPads = extraAll.filter((x) => !noNet.has(`${k}|${x}`));
    const tolerated = extraAll.length - extraPads.length;
    const ok = !missingPads.length && !extraPads.length;
    if (!ok) mismatch += 1;
    rows.push({
      designator: display, schPins: set.size, pcbPads: pcb.size,
      missingPads, extraPads, toleratedNoNet: tolerated, status: ok ? 'ok' : 'mismatch',
    });
  }

  if (!compared) notes.push('没有可比较的器件：符号引脚编号或 PCB 焊盘编号至少一侧为空——不据此说"一致"');
  if (noNetPads) notes.push(`${noNetPads} 个无网络焊盘参与编号匹配；其中编号在符号里找不到的按机械/安装焊盘容忍，不判不一致`);
  rows.sort((a, b) => (a.status === b.status ? byDesignator(a.designator, b.designator) : a.status === 'mismatch' ? -1 : 1));

  return {
    verdict: compared === 0 ? 'unknown' : mismatch ? 'mismatch' : 'pass',
    compared,
    mismatch,
    skipped,
    noNetPads,
    rows,
    notes,
  };
}

/** R2 < R10（自然序，别让 R10 排到 R2 前面） */
function byDesignator(a, b) {
  const na = String(a).match(/^([A-Za-z_]+)(\d+)/);
  const nb = String(b).match(/^([A-Za-z_]+)(\d+)/);
  if (na && nb && na[1] === nb[1]) return Number(na[2]) - Number(nb[2]);
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/**
 * 引脚网络一致性（按名字）：原理图引脚上的网名 vs PCB 焊盘上的网名。
 *
 * 只比**两侧都有网名**的引脚：
 *   · 原理图侧 `unattached`（引脚没接任何导线）/ `unnamed`（接了但没网标，即匿名网）/
 *     `label-conflict`（一个连通体上多个网名）都不算"一致"，单独计数；
 *    匿名网不看名字，交给 `comparePinConnectivity` 按划分核对（F80）；
 *   · PCB 侧没有网络的焊盘（机械孔/未分配）不参与。
 *
 * 结论：有真不一致 → `mismatch`；一个都没比到 → `unknown`；否则 `pass`。
 *
 * @param {any[]} pads IR 图元
 * @param {{designator:string,pinNumber:string,name:string|null,reason:string|null,page?:string}[]} schPins
 * @returns {{verdict:'pass'|'mismatch'|'unknown', compared:number, mismatch:number,
 *            unlabeled:number, unattached:number, conflicts:number,
 *            rows:any[], notes:string[]}}
 */
export function comparePinNets(pads, schPins) {
  const notes = [];
  /** @type {Map<string, {net:string, designator:string, num:string}>} */
  const pcb = new Map();
  for (const pad of pads ?? []) {
    if (pad?.kind !== 'pad') continue;
    const des = pad?.raw?.designator;
    const num = pad?.padNumber;
    const net = String(pad?.net ?? '').trim();
    if (!des || num === undefined || num === null || !net) continue;
    pcb.set(`${norm(des)}|${String(num).trim().toUpperCase()}`, { net, designator: String(des).trim(), num: String(num).trim() });
  }

  /** @type {Map<string, any>} */
  const sch = new Map();
  for (const p of schPins ?? []) {
    if (!p?.designator || p.pinNumber === undefined) continue;
    sch.set(`${norm(p.designator)}|${String(p.pinNumber).trim().toUpperCase()}`, p);
  }

  const rows = [];
  let compared = 0;
  let mismatch = 0;
  let unlabeled = 0;
  let unattached = 0;
  let conflicts = 0;
  for (const [k, s] of sch) {
    if (s.reason === 'unattached') { unattached += 1; continue; }
    if (s.reason === 'label-conflict') { conflicts += 1; continue; }
    if (!s.name) { unlabeled += 1; continue; }
    const p = pcb.get(k);
    if (!p) continue; // PCB 侧没这个焊盘/没网络：不参与
    compared += 1;
    if (p.net !== s.name) {
      mismatch += 1;
      rows.push({
        designator: s.designator, pinNumber: s.pinNumber,
        schNet: s.name, pcbNet: p.net, status: 'mismatch',
      });
    }
  }
  rows.sort((a, b) => byDesignator(a.designator, b.designator) || a.pinNumber.localeCompare(b.pinNumber));

  if (!compared) notes.push('没有可比较的引脚网络：原理图侧没有带网名的引脚，或 PCB 侧对应焊盘没有网络');
  if (unlabeled) notes.push(`${unlabeled} 个引脚接了导线但没有网名（匿名网，按连通划分核对，不按名字比）`);
  if (unattached) notes.push(`${unattached} 个引脚没有接到任何导线（未连接/跨页端口）`);
  if (conflicts) notes.push(`${conflicts} 个引脚所在连通体上有多个不同网名（不挑一个）`);

  return {
    verdict: compared === 0 ? 'unknown' : mismatch ? 'mismatch' : 'pass',
    compared,
    mismatch,
    unlabeled,
    unattached,
    conflicts,
    rows,
    notes,
  };
}

/**
 * 网络**划分**一致性：不看名字，只看"哪些引脚连在一起"。
 *
 * 为什么需要这一层：H610 上 526 个引脚落在**没有网名**的导线上（F80：466 个是引脚直连的匿名网，
 * 60 个连着悬空线端）。按名字比对这些引脚永远比不到，等于四分之一的设计没被检查。
 * 划分比对绕开名字：原理图里同一个连通体上的引脚，PCB 上必须在同一个网络；反之亦然。
 *
 * 双向都要查，两侧都真：
 *   · `schSplit`：原理图把几个引脚连在一起，但 PCB 把它们分在 ≥2 个网络（漏画/多画线、网络标签错）；
 *   · `pcbSplit`：PCB 把它们连在一起，原理图里却是 ≥2 个连通体（少了一根线/少了一个网标）。
 *
 * 只比两侧都有网络的引脚；PCB 没网络的焊盘（机械孔）不参与，也不当作"分裂"。
 *
 * @param {any[]} pads IR 图元
 * @param {{designator:string,pinNumber:string,netId?:string|null,name?:string|null}[]} schPins
 * @returns {{verdict:'pass'|'mismatch'|'unknown', compared:number, schNets:number, pcbNets:number,
 *            schSplit:any[], pcbSplit:any[], notes:string[]}}
 */
export function comparePinConnectivity(pads, schPins) {
  const notes = [];
  /** @type {Map<string,string>} 引脚 → PCB 网络 */
  const pcb = new Map();
  for (const pad of pads ?? []) {
    if (pad?.kind !== 'pad') continue;
    const des = pad?.raw?.designator;
    const num = pad?.padNumber;
    const net = String(pad?.net ?? '').trim();
    if (!des || num === undefined || num === null || !net) continue;
    pcb.set(`${norm(des)}|${String(num).trim().toUpperCase()}`, net);
  }

  /** @type {{key:string, designator:string, pinNumber:string, schNet:string, pcbNet:string}[]} */
  const both = [];
  for (const p of schPins ?? []) {
    if (!p?.designator || p.pinNumber === undefined) continue;
    const id = p.netId ?? (p.name ? `N:${p.name}` : null);
    if (!id) continue;
    const k = `${norm(p.designator)}|${String(p.pinNumber).trim().toUpperCase()}`;
    const net = pcb.get(k);
    if (!net) continue;
    both.push({ key: k, designator: String(p.designator).trim(), pinNumber: String(p.pinNumber).trim(), schNet: id, pcbNet: net });
  }

  /** @type {Map<string, Set<string>>} */
  const schToPcb = new Map();
  /** @type {Map<string, Set<string>>} */
  const pcbToSch = new Map();
  for (const r of both) {
    const a = schToPcb.get(r.schNet) ?? new Set();
    a.add(r.pcbNet); schToPcb.set(r.schNet, a);
    const b = pcbToSch.get(r.pcbNet) ?? new Set();
    b.add(r.schNet); pcbToSch.set(r.pcbNet, b);
  }

  const schSplit = [];
  for (const [id, nets] of schToPcb) {
    if (nets.size <= 1) continue;
    schSplit.push({
      schNet: id,
      pcbNets: [...nets].sort(),
      pins: both.filter((r) => r.schNet === id).map((r) => ({ designator: r.designator, pinNumber: r.pinNumber, pcbNet: r.pcbNet })),
    });
  }
  const pcbSplit = [];
  for (const [net, ids] of pcbToSch) {
    if (ids.size <= 1) continue;
    pcbSplit.push({
      pcbNet: net,
      schNets: [...ids].sort(),
      pins: both.filter((r) => r.pcbNet === net).map((r) => ({ designator: r.designator, pinNumber: r.pinNumber, schNet: r.schNet })),
    });
  }
  schSplit.sort((a, b) => a.schNet < b.schNet ? -1 : 1);
  pcbSplit.sort((a, b) => a.pcbNet < b.pcbNet ? -1 : 1);

  if (!both.length) notes.push('没有两侧都能定位到网络的引脚——划分比对无从谈起（不算通过）');
  if (schSplit.length) notes.push(`${schSplit.length} 个原理图连通体在 PCB 上被拆成多个网络`);
  if (pcbSplit.length) notes.push(`${pcbSplit.length} 个 PCB 网络在原理图上被拆成多个连通体`);

  return {
    verdict: both.length === 0 ? 'unknown' : (schSplit.length || pcbSplit.length) ? 'mismatch' : 'pass',
    compared: both.length,
    schNets: schToPcb.size,
    pcbNets: pcbToSch.size,
    schSplit,
    pcbSplit,
    notes,
  };
}

/**
 * 复用块（层次块）未展开时的结论降级（F83）。
 *
 * 工程用了复用块，块内页没有展开 → 跨块连通我没重建。此时**出现分裂**不能全算设计的错：
 * 少展开只可能造成假分裂，不可能造成假合并，所以：
 *   · 分裂数 0 → 原结论照旧（`pass` 不会被这个缺口污染）；
 *   · 有分裂 → 降级 `unknown`，把"可能是建模缺口"写清楚，别让读的人去改一个可能不存在的错。
 *
 * @param {ReturnType<typeof comparePinConnectivity>} conn
 * @param {number} reuseBlocks 复用块实例数（`ATTR key='Reuse Block'` 的条数）
 */
export function applyReuseBlockCaveat(conn, reuseBlocks) {
  if (!reuseBlocks || conn.verdict !== 'mismatch') return conn;
  const splits = conn.schSplit.length + conn.pcbSplit.length;
  return {
    ...conn,
    verdict: 'unknown',
    downgraded: `网络划分：工程含 ${reuseBlocks} 个复用块实例，块内页未展开、跨块连通没重建——`
      + `${splits} 处分裂可能是建模缺口，也可能是真实分歧，不裁定`,
  };
}