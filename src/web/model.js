/**
 * 交互式工作台的**视图模型**：把 IR / 判词 / 连通结果裁成浏览器能直接画的一份数据。
 *
 * 这一层只做三件事，判定的语义一个字都不改：
 *   1. **裁剪**：IR 里有 `raw`、`id`、`polyForm` 这些画图用不上的字段，掉了；
 *   2. **编号**：图元保留 `uid`（判定结果只引用它），并补齐画图要的尺寸/角度；
 *   3. **排序**：判词按严重度、断口按规模排好，免得前端各排一套。
 *
 * 约束：纯函数、不读文件、不碰网络——这样它能被单测直接喂夹具，
 * 也能被 `site` / `report` 之外的任何出口复用。
 */

import { contactWarnings } from '../verdict/contactRisks.js';
import { boardStats } from '../ir/schema.js';
import { outlinePolys } from '../ir/outline.js';
import { PALETTE } from '../report/style.js';

/** 模型结构版本；改动字段含义时递增 */
export const MODEL_VERSION = 1;

/** 焊盘"多层"伪层号（嘉立创内层 MULTI）。它不是一个真实叠层，画图时按"全部铜层"处理。 */
export const MULTI_LAYER = 12;

/** 铜层配色：顶层蓝、底层青，内层依次取紫/棕/玫红。与站点色系同源但不与判词色冲突。 */
export const COPPER_COLORS = ['#2563eb', '#0f766e', '#7c3aed', '#a16207', '#be123c', '#0891b2'];

/** 判词类别颜色：与 CLI / 报告 / 站点同一套（style.js 的 PALETTE） */
export const CLASS_COLORS = PALETTE;

function drawingBounds(prims) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  function include(x,y,r=0) {
    if (![x,y,r].every(Number.isFinite)) return;
    minX = Math.min(minX,x-r); minY = Math.min(minY,y-r);
    maxX = Math.max(maxX,x+r); maxY = Math.max(maxY,y+r);
  }
  for (const p of prims) {
    if (p.pts) for (const [x,y] of p.pts) include(x,y,p.w/2);
    if (p.t === 'via') include(p.x,p.y,p.d/2);
    if (p.t === 'pad') {
      include(p.x,p.y,Math.hypot(p.g.w ?? 0,p.g.h ?? 0)/2);
      for (const [x,y] of p.g.ring ?? []) include(x,y);
    }
    if (p.rings) for (const [x,y] of p.rings[0]) include(x,y,(p.edgeWidth ?? 0)/2);
  }
  return Number.isFinite(minX) ? { minX:minX-1,minY:minY-1,maxX:maxX+1,maxY:maxY+1 }
    : { minX:0,minY:0,maxX:1,maxY:1 };
}

import { CLASS_LABELS, CLASS_WEIGHT } from '../verdict/categories.js';
export { CLASS_LABELS, CLASS_WEIGHT };

const round = (v, n = 4) => (Number.isFinite(v) ? +v.toFixed(n) : null);
const pt = (p) => [round(p.x), round(p.y)];

/**
 * 板框多边形（可能有多个互不相连的轮廓）。
 * @param {any} ir
 * @returns {{x:number,y:number}[][]}
 */
export function outlinePolysOf(ir) {
  return outlinePolys(ir.outline);
}

/**
 * 焊盘的画图几何。
 *
 * 为什么不直接用 `shape`：那是**原始单位**（mil）和原始记号（`["RECT",31.5,35.4,0]`），
 * `shapeMm` 才是换算后的 mm。POLYGON 焊盘另给 `polyAbsoluteMm`（已含旋转），
 * 此时 `rotation` 不能再叠一次，否则会转两遍。
 *
 * @param {any} prim
 * @returns {{s:'rect'|'roundrect'|'oval'|'poly', w?:number, h?:number, r?:number, rot:number, ring?:number[][]}|null}
 */
export function padGeometry(prim) {
  const sh = Array.isArray(prim?.shapeMm) ? prim.shapeMm : [];
  const type = String(sh[0] ?? '').toUpperCase();
  const w = Number(sh[1] ?? prim?.width ?? 0);
  const h = Number(sh[2] ?? prim?.height ?? 0);
  const r = Number(sh[3] ?? 0);
  const rot = Number(prim?.rotation ?? 0);

  if (type === 'POLYGON' && Array.isArray(prim?.polyAbsoluteMm) && prim.polyAbsoluteMm.length >= 3) {
    return { s: 'poly', ring: prim.polyAbsoluteMm.map(pt), rot: 0 };
  }
  if (type === 'ELLIPSE') {
    // 长宽相等就是圆；不等是椭圆（画的时候按椭圆处理，别再区分一次）
    return { s: 'oval', w: round(w, 3), h: round(h, 3), rot };
  }
  if (type === 'OVAL') return { s: 'oval', w: round(w, 3), h: round(h, 3), rot };
  if (type === 'RECT') {
    return r > 0
      ? { s: 'roundrect', w: round(w, 3), h: round(h, 3), r: round(r, 3), rot }
      : { s: 'rect', w: round(w, 3), h: round(h, 3), rot };
  }
  if (!w && !h) return null;
  return { s: 'rect', w: round(w, 3), h: round(h, 3), rot };
}

/**
 * 单个图元 → 画布数据。返回 null 表示这个图元没有可画几何（如实跳过，不补默认值）。
 * @param {any} p
 */
export function compactPrim(p) {
  if (!p || typeof p !== 'object') return null;
  const base = {
    u: p.uid,
    t: p.kind,
    n: p.net ?? '',
    l: Array.isArray(p.layerIds) ? p.layerIds.slice(0, 4) : [],
  };
  if (p.kind === 'track' || (p.kind === 'pour' && p.stroke === true)) {
    if (!Array.isArray(p.points) || p.points.length < 2) return null;
    // 多点走线按每一段展开：画布只认线段，弧已经在 IR 里离散成 capsule 了
    return { ...base, pts: p.points.map(pt), w: round(p.width ?? 0, p.stroke ? 6 : 3) };
  }
  if (p.kind === 'via') {
    return { ...base, x: round(p.x), y: round(p.y), d: round(p.diameter ?? 0, 3), h: round(p.hole ?? 0, 3) };
  }
  if (p.kind === 'pad') {
    const g = padGeometry(p);
    if (!g) return null;
    return {
      ...base,
      x: round(p.x),
      y: round(p.y),
      g,
      // 非金属化孔（NPTH）在板上没有铜，画成空心，别让人以为它是焊盘
      mt: p.metallization !== false,
      pn: p.padNumber ?? '',
    };
  }
  if (p.kind === 'pour' || p.kind === 'teardrop') {
    if (!Array.isArray(p.poly) || p.poly.length < 3) return null;
    const holes = Array.isArray(p.holes) ? p.holes.filter((h) => Array.isArray(h) && h.length >= 3) : [];
    return {
      ...base,
      ...(p.edgeWidth ? {edgeWidth: p.edgeWidth} : {}),
      rings: [p.poly.map(pt), ...holes.map((ring) => ring.map(pt))],
    };
  }
  return null;
}

/**
 * 图层表：只留画图需要的字段，并给铜层分配颜色。
 * @param {any} ir
 */
export function compactLayers(ir) {
  let copperIndex = 0;
  return (ir.layers ?? []).map((l) => {
    const copper = l.kind === 'copper';
    const color = copper ? COPPER_COLORS[copperIndex % COPPER_COLORS.length] : null;
    if (copper) copperIndex += 1;
    return { id: l.id, name: l.name ?? `层 ${l.id}`, kind: l.kind ?? 'other', color };
  });
}

/**
 * 未连接网络：只保留"能定位、能解释"的字段。
 * `components[].position` 是每一段铜的代表点，用来在板图上画"这个网络被切成了几段"。
 * @param {any} c
 */
export function compactOpen(c, index) {
  const g = c.gap ?? null;
  return {
    id: index,
    net: c.net ?? '',
    parts: c.parts ?? (c.components?.length ?? 0),
    prims: c.prims ?? 0,
    ...(c.islandNote ? { islandNote: c.islandNote } : {}),
    gap: g
      ? {
        verdict: g.verdict ?? '',
        mm: round(g.gapMm, 4),
        mechanism: g.mechanism ?? '',
        note: g.mechanismNote ?? '',
        where: g.where ? { x: round(g.where.x), y: round(g.where.y) } : null,
        fix: g.fix
          ? {
            mm: round(g.fix.mm, 4),
            from: { x: round(g.fix.from?.x), y: round(g.fix.from?.y) },
            toward: { x: round(g.fix.toward?.x), y: round(g.fix.toward?.y) },
            actionable: !!g.fix.actionable,
            note: g.fix.note ?? '',
          }
          : null,
      }
      : null,
    segments: (c.components ?? []).map((k) => ({ x: round(k.position?.x), y: round(k.position?.y), size: k.size ?? 0 })),
  };
}

/**
 * 单条判词 → 面板字段。结论字段全部透传，只有坐标与派生量做了四舍五入。
 * @param {any} it
 * @param {number} index
 */
export function compactItem(it, index) {
  const dec = it.decision ?? null;
  return {
    i: index,
    cls: it.cls,
    errorType: it.errorType ?? '',
    rule: it.rule ?? '',
    x: round(it.positionMm?.x),
    y: round(it.positionMm?.y),
    layers: Array.isArray(it.layers) ? it.layers : [],
    requiredMm: it.requiredMm ?? null,
    engineActualMm: it.engineActualMm ?? null,
    measuredMm: it.measuredMm ?? null,
    epsMm: it.epsMm ?? null,
    dec: dec
      ? {
        state: dec.state,
        lower: round(dec.lowerMm, 6),
        upper: round(dec.upperMm, 6),
        required: dec.requiredMm ?? null,
        reason: dec.reason ?? '',
      }
      : null,
    primA: it.primA ?? null,
    primB: it.primB ?? null,
    evidence: it.evidence ?? '',
    alternatives: it.alternatives ?? null,
    association: it.association ?? null,
    unresolvedReason: it.unresolvedReason ?? null,
  };
}

/**
 * 构建工作台视图模型。
 *
 * @param {{
 *   ir:any,
 *   verdict?:any|null,
 *   conn?:any|null,
 *   meta?:{slug?:string,name?:string,title?:string,checks?:any[],sourceLabel?:string,expected?:any},
 *   limits?:{items?:number, opens?:number, segmentsPerOpen?:number}
 * }} p
 */
export function buildViewModel({ ir, verdict = null, conn = null, meta = {}, limits = {} }) {
  const maxItems = limits.items ?? 5000;
  const maxOpens = limits.opens ?? 400;

  const stats = boardStats(ir);
  const prims = [];
  for (const p of ir.prims ?? []) {
    const c = compactPrim(p);
    if (c) prims.push(c);
  }
  const skipped = (ir.prims ?? []).length - prims.length;
  // 绘图视口和工程板框分开。不能拿图元范围做板边判定。
  const bbox = stats.bbox ?? drawingBounds(prims);

  const items = (verdict?.items ?? []).map(compactItem);
  items.sort((a, b) => (CLASS_WEIGHT[a.cls] ?? 9) - (CLASS_WEIGHT[b.cls] ?? 9) || (a.i - b.i));

  const opensAll = (conn?.opens ?? [])
    .slice()
    .sort((a, b) => (b.parts ?? 0) - (a.parts ?? 0));
  const opens = opensAll.slice(0, maxOpens).map(compactOpen);

  const counts = verdict?.counts ?? null;

  return {
    version: MODEL_VERSION,
    generatedAt: new Date().toISOString(),
    project: ir.project ?? meta.name ?? '',
    source: ir.source ?? '',
    stats: {
      prims: (ir.prims ?? []).length,
      drawable: prims.length,
      skippedPrims: skipped,
      nets: stats.nets,
      netsWithPrims: stats.netsWithPrims,
      layers: stats.layerCount,
      copperLayers: stats.copperLayers,
      byKind: stats.byKind,
      areaMm2: stats.boardAreaMm2,
      outlineCCW: stats.outlineCCW,
    },
    bbox,
    bboxSource: stats.bbox ? 'outline' : 'drawing',
    outline: outlinePolysOf(ir).map((poly) => poly.map(pt)),
    layers: compactLayers(ir),
    prims,
    verdict: verdict
      ? {
        project: verdict.project ?? '',
        engine: verdict.engine ?? null,
        counts,
        realCount: verdict.realCount ?? 0,
        waivableCount: verdict.waivableCount ?? 0,
        bridges:verdict.bridges??[],
        unboundGroups:(verdict.unboundGroups??[]).map(g=>({ref:g.ref,id:g.id,pins:g.pins.length,count:g.count})),
        association: verdict.association ?? null,
        assumptions: verdict.assumptions ?? [],
        units: verdict.units ?? null,
        items,
        itemTotal: items.length,
        itemTruncated: items.length > maxItems ? items.length - maxItems : 0,
      }
      : null,
    conn: conn
      ? {
        summary: conn.summary ?? null,
        contactWarnings:contactWarnings(conn),
        outsideGraphic:conn.contactReview?.rows?.filter(r=>r.outsideGraphic).length ?? 0,
        assumptions: conn.assumptions ?? [],
        opens,
        // 注意：`conn.opens` 只保留前 topN 条（按规模排序），真正的"未连接网络数"在 summary 里。
        // 两个数必须一起出现，否则读者会把"没列出来"当成"没有"（F25/F59 同型错误）。
        openTotal: conn.summary?.openNets ?? opensAll.length,
        opensListed: opens.length,
        shorts: (conn.shorts ?? []).slice(0, 60).map((s) => ({
          nets: s.nets ?? [],
          size: s.size ?? 0,
          kinds: s.kinds ?? null,
          x: round(s.position?.x),
          y: round(s.position?.y),
          uids: (s.uids ?? []).slice(0, 60),
        })),
        shortTotal: (conn.shorts ?? []).length,
      }
      : null,
    warnings: [
      ...(Array.isArray(ir.exportMeta?.warnings) ? ir.exportMeta.warnings : []),
      ...(Array.isArray(verdict?.warnings) ? verdict.warnings : []),
    ],
    meta: {
      slug: meta.slug ?? '',
      name: meta.name ?? ir.project ?? '',
      title: meta.title ?? '',
      sourceLabel: meta.sourceLabel ?? '',
      checks: meta.checks ?? null,
      expected: meta.expected ?? null,
    },
  };
}
