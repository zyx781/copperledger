/**
 * 制造输出侧的连通重建，以及与版图网络声明的交叉核对。
 *
 * 只计算制造铜形，不依赖文件中的网络标注。
 * 把版图的网络名贴到 Gerber 的连通体上，就能回答两个之前回答不了的问题：
 *
 *  1. 版图判为短路的两个网络，制造输出里**真的**连在一起吗？（印证）
 *  2. 制造输出里连在一起、版图却当成两个网络的地方，有没有？（漏判）
 *
 * 第 2 问是纯 Gerber 侧才能发现的——因为版图的连通结论里，覆铜与异网铜
 * 一律不合并（F15 的保守规则），而 Gerber 里是**真实的铜**，该连就是连。
 *
 * ## 已知口径
 *
 *  - 贯通连接：同一坐标、同一孔径的 flash 若出现在 ≥2 个铜层上，视为贯通（过孔/插件焊盘）。
 *    只连接实际有同形闪绘的层，排除明示的表贴焊盘和非金属化孔垫环。推定结果不能替代钻孔文件。
 *  - 长圆光圈（O）按椭圆近似，矩形/长圆光圈画出来的线按 max(w,h) 宽的胶囊近似。
 *  - 丝印/阻焊/钢网不参与。
 */

import { buildConnectivity } from '../verdict/connect.js';
import { realizePrim, shapeDist, pourGeometrySource } from '../verdict/shapes.js';
import { UniformGrid, suggestCellSize } from '../geom/grid.js';
import { gerberToPrims } from './toPrims.js';
import { layerOfFile } from './reconcile.js';

/**
 * 把多份 Gerber 合成一块"只有铜、没有网络"的板，并跑一遍连通重建。
 *
 * @param {{name:string, parsed:any, layer?:number|string|null}[]} layers 每份 Gerber 的解析结果
 * @returns {{board:any, conn:any, meta:any}}
 */
export function gerberConnectivity(layers, separateFlashes=new Set()) {
  /** @type {any[]} */
  const prims = [];
  const copperLayerIds = [];
  const perLayer = [];
  let skipped = 0;
  let approx = 0;

  // 只在实际闪绘过的层间建立推定连接。移除内层焊环时，孔壁不能替代整块焊盘铜。
  /** @type {Map<string, any[]>} */
  const byPosition = new Map();
  for (const { name, parsed, layer:layerId = layerOfFile(name) } of layers) {
    if (layerId === null || layerId === 'outline') continue;
    copperLayerIds.push(layerId);
    const t = gerberToPrims(parsed, layerId);
    skipped += t.meta.skipped;
    approx += t.meta.approxDraws + t.meta.approxFlashes;
    perLayer.push({ name, layerId, ...t.meta });
    for (const p of t.prims) {
      prims.push(p);
      if (p.kind !== 'pad' || p.raw?.macro) continue;
      const flash = parsed.flashes[p.raw.flashIndex];
      // 独立圆形填充重复在多个层上也不能证明有钻孔。
      if (parsed.easyEdaFrame && (flash.circleFill || separateFlashes.has(flash))) continue;
      const ap = parsed.apertures.get(flash.ap);
      if (ap.smdPad || ap.washerPad || !ap.params?.length || !(ap.params[0] > 0)) continue;
      // 不把近邻坐标四舍五入成同一孔。保留光圈类型、多边形边数、转角和孔参数。
      const key = [p.x, p.y, ap.shape, ...ap.params].join('|');
      const arr = byPosition.get(key);
      if (arr) arr.push(p); else byPosition.set(key, [p]);
    }
  }

  let throughCount = 0, partialThroughConnections = 0;
  const layerCount = new Set(copperLayerIds).size;
  for (const arr of byPosition.values()) {
    const hit = [...new Set(arr.map(p => p.raw.plotLayer))].sort((a,b) => a-b);
    if (hit.length < 2) continue;
    for (const p of arr) {
      p.layerIds = hit.slice();
      p.raw.through = true;
    }
    throughCount++;
    if (hit.length < layerCount) partialThroughConnections++;
  }

  // 重新编号，避免跨层 uid 冲突
  prims.forEach((p, i) => { p.uid = i + 1; });

  const board = {
    irVersion: 1,
    project: 'gerber',
    units: 'mm',
    layers: copperLayerIds.map((id) => ({ id, name: `L${id}`, kind: 'copper' })),
    nets: [],
    outline: null,
    prims,
    rules: [],
  };

  const conn = buildConnectivity(board, { full: true });

  return {
    board,
    conn,
    meta: {
      copperLayerIds: copperLayerIds.sort((a, b) => a - b),
      perLayer,
      prims: prims.length,
      throughConnections: throughCount,
      partialThroughConnections,
      skipped,
      approximated: approx,
      components: conn.summary.components,
      unnamedGroups: conn.summary.unnamedGroups,
    },
  };
}

/**
 * 版图里的覆铜到底是不是"真实的铜"。
 *
 * 编辑器通道（`ir` 命令）拿到的覆铜是**区域轮廓**，不是填充出来的铜（findings F15）；
 * 拿轮廓多边形去贴合 Gerber 连通体会发生灾难：轮廓把整个铜岛都**包住**，
 * 于是任何落在这个区域里的岛都会被贴上覆铜的网络名 —— 实测造出 32 个假短路。
 *
 * 只有离线通道（`import`）里的覆铜是 POURED 填充结果（F18/F22），才可以当铜用。
 *
 * @param {any} ir
 */
export function irPoursAreRealCopper(ir) {
  if (ir?.channel === 'kicad-offline' || ir?.exportMeta?.channel === 'kicad-offline') {
    return (ir.prims ?? []).some(p => p.kind === 'pour' && pourGeometrySource(p) === 'filled');
  }
  const m = ir?.exportMeta;
  if (!m) return false;
  if (m.channel === 'epro2-offline') return true;
  // 兜底：覆铜图元带 holes 或来自 POURED，说明是填充结果
  return (ir.prims ?? []).some((p) => p.kind === 'pour' && (Array.isArray(p.holes) || p.raw?.from === 'POURED'));
}

/**
 * 把版图的网络名贴到 Gerber 的连通体上，找出"制造输出里已经连在一起"的多个网络。
 *
 * @param {any} ir 版图 IR（有 net）
 * @param {ReturnType<typeof gerberConnectivity>} g
 * @param {{tolMm?:number, queryMarginMm?:number, includeOutlines?:boolean, missingLines?:Set<number>}} [opts]
 */
export function joinNetsOntoGerber(ir, g, opts = {}) {
  // ⚠️ 阈值必须是"真正接触/重叠"而不是"邻近"。
  // 用邻近阈值（例如 0.02 mm）会把"离 PGND 走线 0.1 mm 但不在同一连通体里"的焊盘
  // 也算作贴着这个连通体，然后这个连通体就凭空"含有两个网络"。
  const contact = 0;
  const queryMargin = opts.queryMarginMm ?? 0.05;
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  // 覆铜轮廓不能当铜（见 irPoursAreRealCopper）
  const skipOutlines = opts.includeOutlines === true ? false : !irPoursAreRealCopper(ir);
  const kicad = ir.channel === 'kicad-offline' || ir.exportMeta?.channel === 'kicad-offline';
  const unmatchedItems = [];
  let outlinesSkipped = 0, fillsChecked = 0;

  // Gerber 图元 → 形状，并记录它属于哪个连通体
  const uidToComp = new Map();
  for (const c of g.conn.components ?? []) for (const u of c.uids) uidToComp.set(u, c.id);

  /** @type {{comp:number, shapes:any[], bbox:any, layers:number[]}[]} */
  const gItems = [];
  for (const p of g.board.prims) {
    const r = realizePrim(p, g.meta.copperLayerIds);
    if (!r.shapes.length) continue;
    const comp = uidToComp.get(p.uid);
    if (comp === undefined) continue;
    gItems.push({
      comp,
      shapes: r.shapes,
      layers: r.layers,
      bbox: r.shapes.reduce((b, s) => ({
        minX: Math.min(b.minX, s.bbox.minX), minY: Math.min(b.minY, s.bbox.minY),
        maxX: Math.max(b.maxX, s.bbox.maxX), maxY: Math.max(b.maxY, s.bbox.maxY),
      }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }),
    });
  }

  const grid = new UniformGrid(suggestCellSize(gItems.map((x) => x.bbox), 2));
  gItems.forEach((it, i) => grid.insert(i, it.bbox));

  /** comp → Set(net) */
  const compNets = new Map();
  const withheld = [];
  let matched = 0;
  let unmatched = 0;
  for (const p of ir.prims ?? []) {
    const net = p.net ?? '';
    if (!net) continue;
    if (p.kind === 'pour') {
      if (skipOutlines || (kicad && pourGeometrySource(p) !== 'filled')) { outlinesSkipped++; continue; }
    }
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) continue;
    if (p.kind === 'pour') fillsChecked++;
    let hit = false;
    const seen = new Set();
    for (const s of r.shapes) {
      for (const gi of grid.queryExpand(s.bbox, queryMargin)) {
        const it = gItems[gi];
        if (seen.has(it.comp)) continue;
        const a = it.bbox, b = s.bbox;
        if (a.minX>b.maxX+1e-9 || a.minY>b.maxY+1e-9 || a.maxX<b.minX-1e-9 || a.maxY<b.minY-1e-9) continue;
        if (!it.layers.some((l) => r.layers.includes(l))) continue;
        let d = Infinity;
        for (const s2 of it.shapes) {
          const dd = shapeDist(s, s2);
          if (dd < d) d = dd;
          if (d <= contact) break;
        }
        if (d <= contact) {
          seen.add(it.comp);
          hit = true;
          // 几何覆盖和网名来源分开。没有独立记录的 LINE 可能碰到邻网铜，
          // 仍计入覆盖和版图分析，但不能把自己的网名赋给这块制造铜。
          if (p.kind==='track' && p.raw?.from==='LINE' && opts.missingLines?.has(p.uid)) {
            withheld.push({uid:p.uid,id:p.id,net,comp:it.comp});
            continue;
          }
          const set = compNets.get(it.comp);
          if (set) set.add(net); else compNets.set(it.comp, new Set([net]));
        }
      }
    }
    if (hit) matched++;
    else {
      unmatched++;
      unmatchedItems.push({uid:p.uid, kind:p.kind, net, layers:r.layers,
        ref:p.raw?.designator, pin:p.padNumber, x:p.x, y:p.y});
    }
  }

  /** 制造输出里连在一起、但版图当成 ≥2 个网络的连通体 */
  const multiNet = [];
  for (const [comp, nets] of compNets) {
    if (nets.size < 2) continue;
    const c = (g.conn.components ?? []).find((x) => x.id === comp);
    multiNet.push({
      comp,
      nets: [...nets].sort(),
      size: c?.size ?? null,
      position: c?.center ? { x: +c.center.x.toFixed(4), y: +c.center.y.toFixed(4) } : null,
    });
  }
  multiNet.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));

  return {
    tolMm: contact,
    queryMarginMm: queryMargin,
    irPrimsWithNet: matched + unmatched,
    matched,
    unmatched,
    unmatchedItems,
    fillsChecked,
    outlinesSkipped,
    pourGeometryUsable: !skipOutlines,
    ...(withheld.length ? {withheld} : {}),
    componentsWithNets: compNets.size,
    multiNet,
    assumptions: [
      '版图图元只有在与 Gerber 铜**真正接触或重叠**（净间距 ≤ 0）时才把网络名贴给那个连通体；用邻近阈值会造出假短路',
      kicad ? 'KiCad 逐个核对覆铜，只使用已建模的确认填充。'
        : skipOutlines
        ? '编辑器通道的覆铜只有轮廓，不能当铜贴合（轮廓会把整个岛包住），本层已排除；离线通道的填充覆铜才会参与'
        : '本 IR 的覆铜是填充结果（POURED），参与贴合',
      '独立于 Gerber 的网名标注，贴在哪个连通体只由几何决定',
      '推定跨层连接只覆盖实际同坐标、同光圈的闪绘层，排除 SMDPad 表贴焊盘和 WasherPad 非金属化孔垫环。未核对钻孔和孔壁金属化。',
    ],
  };
}

/**
 * 把两边的短路结论摆在一起看。
 *
 * @param {any} irConn 版图的 conn 报告
 * @param {ReturnType<typeof joinNetsOntoGerber>} join
 */
export function compareShorts(irConn, join) {
  const irPairs = new Set();
  for (const s of irConn?.shorts ?? []) {
    const nets = (s.nets ?? []).slice().sort();
    for (let i = 0; i < nets.length; i++) {
      for (let j = i + 1; j < nets.length; j++) irPairs.add(`${nets[i]}|${nets[j]}`);
    }
  }
  const gPairs = new Set();
  for (const m of join.multiNet) {
    for (let i = 0; i < m.nets.length; i++) {
      for (let j = i + 1; j < m.nets.length; j++) gPairs.add(`${m.nets[i]}|${m.nets[j]}`);
    }
  }
  const both = [...irPairs].filter((k) => gPairs.has(k));
  const onlyIr = [...irPairs].filter((k) => !gPairs.has(k));
  const onlyGerber = [...gPairs].filter((k) => !irPairs.has(k));
  return {
    irShortPairs: irPairs.size,
    gerberJoinPairs: gPairs.size,
    confirmedByGerber: both,
    onlyInIr: onlyIr,
    onlyInGerber: onlyGerber,
  };
}