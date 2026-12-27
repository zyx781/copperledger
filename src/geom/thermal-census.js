/**
 * 热焊盘辐条普查的**内核**（IR → 候选 → 环带采样），以及"第二把尺子"交叉核对。
 *
 * 为什么从 `tools/thermal-census.mjs` 里搬出来（F119）：
 *   工具原先是一段自上而下的脚本，只有 CLI 能用；要给它写单测就必须能从测试里 import。
 *   现在纯计算在这里、IO 与打印在工具里，测试用 `cases/case5-mech/ir.json` 和合成 IR 均可不碰语料。
 *
 * 口径三件套（F114 定下来的，不许在别处另解释一遍）：
 *   1) **候选 = 环状同网洞**：洞的包围盒 ≤ `holeMax`（默认 4 mm）、顶点到洞心的半径比 ≤ 1.6、
 *      洞里正好套着一个同网同层的焊盘或过孔。只有这种"贴着焊盘的一圈缝"才是热焊盘场景。
 *      （反例：h610 上按"洞包围盒含圆心"筛会命中 2817 个焊盘，绝大多数落在板级清空区，
 *      算出来 2552 个 0 辐条，纯属假缺陷。）
 *   2) **环半径 = (焊盘外接半径 + 洞边界最近距离) / 2**：环必须落在真实缝隙里，
 *      不能用洞的包围盒半宽估（h610 最大的洞有 21090 个顶点、半宽 28.6 mm → 环半径 14 mm）。
 *   3) **"0 辐条"不等于缺陷**：还要看这个焊盘有没有在别处连上（同网走线经过 / 同网过孔压在焊盘上 /
 *      同网其它覆铜覆盖）。报告把"原地没辐条但别处连着"和"原地没辐条且哪儿都没连"分开列。
 *
 * 边界（不许含糊）：
 *   · 这里只出"候选数 / 辐条数 / 覆盖角 / 别处连没连"这些数，**不做门禁**——够不够是工艺约定；
 *   · 环带采样只能说"这个半径上有铜"，**不能证明这根铜从焊盘一路连到覆铜**；
 *     所以"哪儿都没连"的候选必须再过一次连通重建（`crossCheckConnectivity`），
 *     两边都说孤立才写"孤立"（F119：b1 有 3 个 2 辐条候选，连通重建里全是孤岛）。
 */

import { realizePrim } from '../verdict/shapes.js';
import { ringBridges, classifyThermal } from './thermal.js';
import { buildConnectivity } from '../verdict/connect.js';

/**
 * 点是否在多边形里（奇偶规则）。
 *
 * 为什么不能朴素扫全部边：h610 最大的洞有 21090 个顶点、最大的覆铜外壳有 2380 个，
 * 而一个环带要采 360 个点、候选有几千个——朴素写法是 O(采样×顶点×候选)，实测 10 分钟都跑不完。
 * 这里给每个多边形建一次 y 向分片索引（边按 y 区间落片），查询只走落在该 y 上的那几十条边。
 * 索引按顶点数组身份缓存（WeakMap），只建一次。
 */
const SLABS = 64;
/** @type {WeakMap<object, object>} */
const POLY_INDEX = new WeakMap();

/** @param {{x:number,y:number}[]} pts */
function polyIndex(pts) {
  const cached = POLY_INDEX.get(pts);
  if (cached) return cached;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const h = Math.max((maxY - minY) / SLABS, 1e-9);
  const slabs = Array.from({ length: SLABS }, () => []);
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j], b = pts[i];
    if (a.y === b.y) continue; // 水平边不产生奇偶交叉，直接不入索引
    const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
    const s0 = Math.max(0, Math.min(SLABS - 1, Math.floor((lo - minY) / h)));
    const s1 = Math.max(0, Math.min(SLABS - 1, Math.floor((hi - minY) / h)));
    for (let s = s0; s <= s1; s++) slabs[s].push(j, i);
  }
  const idx = { pts, bb: { minX, maxX, minY, maxY }, minY, h, slabs };
  POLY_INDEX.set(pts, idx);
  return idx;
}

export function pointInPolygon(x, y, pts) {
  const idx = polyIndex(pts);
  const { bb } = idx;
  if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY) return false;
  const edges = idx.slabs[Math.max(0, Math.min(SLABS - 1, Math.floor((y - idx.minY) / idx.h)))];
  let inside = false;
  for (let k = 0; k < edges.length; k += 2) {
    const pj = idx.pts[edges[k]], pi = idx.pts[edges[k + 1]];
    if ((pi.y > y) !== (pj.y > y) && x < ((pj.x - pi.x) * (y - pi.y)) / (pj.y - pi.y) + pi.x) inside = !inside;
  }
  return inside;
}

/** 点到线段的距离 */
export function segmentDistance(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  let t = L2 === 0 ? 0 : ((x - a.x) * dx + (y - a.y) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

/**
 * 洞边界离 (x,y) 最近有多远（超过 maxD 返回 Infinity）。
 * 环半径必须由**真实边界距离**定：环落在焊盘边缘与洞边界之间的缝隙里，
 * 用包围盒/质心估半径会把板级大洞当成焊盘周围的抗焊环。
 */
export function nearestBoundary(pts, x, y, maxD) {
  const idx = polyIndex(pts);
  const { bb } = idx;
  if (x < bb.minX - maxD || x > bb.maxX + maxD || y < bb.minY - maxD || y > bb.maxY + maxD) return Infinity;
  const s0 = Math.max(0, Math.min(SLABS - 1, Math.floor((y - maxD - idx.minY) / idx.h)));
  const s1 = Math.max(0, Math.min(SLABS - 1, Math.floor((y + maxD - idx.minY) / idx.h)));
  let best = Infinity;
  for (let s = s0; s <= s1; s++) {
    const edges = idx.slabs[s];
    for (let k = 0; k < edges.length; k += 2) {
      const a = idx.pts[edges[k]], b = idx.pts[edges[k + 1]];
      if (Math.min(a.x, b.x) > x + maxD || Math.max(a.x, b.x) < x - maxD) continue;
      const d = segmentDistance(x, y, a, b);
      if (d < best) best = d;
      if (best === 0) return 0;
    }
  }
  return best;
}

const bboxOf = (pts) => pts.reduce((b, p) => ({
  minX: Math.min(b.minX, p.x), maxX: Math.max(b.maxX, p.x),
  minY: Math.min(b.minY, p.y), maxY: Math.max(b.maxY, p.y),
}), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });

const CELL = 0.1;
const cellKey = (i, j) => `${i},${j}`;
const cellOf = (v) => Math.floor(v / CELL);
/** 1°/点：判据最窄的弧是 3°，够分辨，又不至于每个环采样 720 次 */
const SAMPLES = 360;
/** 径向连续性复核的采样步数（焊盘边缘 → 洞边界之间走多少步） */
const RADIAL_STEPS = 16;

/**
 * 一段角弧是不是**真的从焊盘连到覆铜**：沿这个角度从焊盘边缘走到洞边界，每一步都得是铜。
 *
 * 为什么必须复核（F119 实测）：单半径采样只能说"这个半径上有铜"。真实板上出现过
 * "环半径上有铜、但铜整圈都没贴到焊盘"的情况（b1 三个焊盘在环上数出 2 根辐条，
 * 连通重建却判它们各自孤立）——那段铜是覆铜自己的边界凸起，不是辐条。
 */
function radiallyContinuous(isSolid, cx, cy, r0, r1, deg) {
  const a = (deg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  for (let i = 0; i <= RADIAL_STEPS; i++) {
    const r = r0 + ((r1 - r0) * i) / RADIAL_STEPS;
    if (!isSolid(cx + r * ca, cy + r * sa)) return false;
  }
  return true;
}

/**
 * 单板普查。
 *
 * @param {object} ir IR（`{layers, prims}`）
 * @param {{minSpokes?:number, holeMax?:number, samples?:number}} [opts]
 * @returns {{pours:number, fillStyles:Map<string,number>, results:object[], skipped:object}}
 */
export function censusThermal(ir, opts = {}) {
  const minSpokes = opts.minSpokes ?? 4;
  const holeMax = opts.holeMax ?? 4;
  const samples = opts.samples ?? SAMPLES;
  const copper = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  /** 覆铜：每块填充留下网名、层、外壳与洞 */
  const pours = [];
  const fillStyles = new Map();
  for (const p of ir.prims ?? []) {
    if (p.kind !== 'pour') continue;
    const style = p.raw?.fillStyle ?? p.raw?.from ?? '-';
    fillStyles.set(style, (fillStyles.get(style) ?? 0) + 1);
    const r = realizePrim(p, copper);
    for (const s of r.shapes) {
      if (s.type !== 'region') continue;
      pours.push({ net: p.net ?? null, layerIds: p.layerIds ?? r.layers ?? [], shells: s.shells, holes: s.holes ?? [] });
    }
  }

  // ---------- 焊盘/过孔按 0.1 mm 网格建索引（洞心 → 焊盘要 O(1) 查） ----------
  const padGrid = new Map();
  const padRof = (p) => {
    if (p.kind === 'via') return Number(p.shapeMm?.[1] ?? p.padDiameterMm ?? p.diameter ?? 0) / 2 || 0.2;
    const r = realizePrim(p, copper);
    if (!r.shapes.length) return 0;
    return Math.max(...r.shapes.map((s) => {
      const b = s.bbox;
      return b ? Math.max(b.maxX - b.minX, b.maxY - b.minY) / 2 : 0;
    }));
  };
  for (const p of ir.prims ?? []) {
    if (p.kind !== 'pad' && p.kind !== 'via') continue;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const padR = padRof(p);
    if (!(padR > 0)) continue;
    const k = cellKey(cellOf(p.x), cellOf(p.y));
    if (!padGrid.has(k)) padGrid.set(k, []);
    padGrid.get(k).push({ prim: p, padR });
  }
  const padAt = (x, y, tol) => {
    let best = null;
    for (let i = cellOf(x - tol); i <= cellOf(x + tol); i++) {
      for (let j = cellOf(y - tol); j <= cellOf(y + tol); j++) {
        for (const rec of padGrid.get(cellKey(i, j)) ?? []) {
          const d = Math.hypot(rec.prim.x - x, rec.prim.y - y);
          if (d <= tol && (!best || d < best.d)) best = { rec, d };
        }
      }
    }
    return best?.rec ?? null;
  };

  // ---------- 同网走线的 1 mm 端点网格（"别处连没连上"要靠它） ----------
  const TG = 1;
  const trackGrid = new Map();
  for (const p of ir.prims ?? []) {
    if (p.kind !== 'track') continue;
    for (const q of p.points ?? []) {
      const k = cellKey(Math.floor(q.x / TG), Math.floor(q.y / TG));
      if (!trackGrid.has(k)) trackGrid.set(k, []);
      trackGrid.get(k).push(p);
    }
  }
  /** 同网走线是否经过 (x,y) 附近（端点或线段本身），且在指定层上 */
  const trackNear = (x, y, net, layerIds, tol) => {
    for (let i = Math.floor((x - tol) / TG); i <= Math.floor((x + tol) / TG); i++) {
      for (let j = Math.floor((y - tol) / TG); j <= Math.floor((y + tol) / TG); j++) {
        for (const t of trackGrid.get(cellKey(i, j)) ?? []) {
          if (t.net !== net) continue;
          if (!(t.layerIds ?? []).some((l) => layerIds.includes(l))) continue;
          const pts = t.points ?? [];
          for (let k = 0; k + 1 < pts.length; k++) if (segmentDistance(x, y, pts[k], pts[k + 1]) <= tol) return t;
        }
      }
    }
    return null;
  };

  /** 同网、但不是这块覆铜的其它覆铜是否把 (x,y) 盖住了（跨层连接） */
  const coveredByOtherPour = (pour, x, y) => pours.some((o) => o !== pour && o.net === pour.net
    && o.shells.some((sh) => pointInPolygon(x, y, sh)) && !o.holes.some((h) => pointInPolygon(x, y, h)));

  const results = [];
  const skipped = { bigHole: 0, notRing: 0, noPad: 0, crossNet: 0, crossLayer: 0, noGap: 0 };
  for (const pour of pours) {
    for (const hole of pour.holes) {
      const bb = bboxOf(hole);
      const w = bb.maxX - bb.minX, hh = bb.maxY - bb.minY;
      if (w > holeMax || hh > holeMax) { skipped.bigHole++; continue; }
      if (w < 0.15 || hh < 0.15) { skipped.notRing++; continue; }
      const cx = (bb.minX + bb.maxX) / 2, cy = (bb.minY + bb.maxY) / 2;
      // 环状判定：顶点到心的半径不能差太多（细长缝、异形清空区都不算抗焊环）
      let rmin = Infinity, rmax = 0;
      for (const q of hole) {
        const d = Math.hypot(q.x - cx, q.y - cy);
        if (d < rmin) rmin = d;
        if (d > rmax) rmax = d;
      }
      if (rmax > Math.max(rmin, 1e-6) * 1.6) { skipped.notRing++; continue; }
      const rec = padAt(cx, cy, 0.05);
      if (!rec) { skipped.noPad++; continue; }
      const pad = rec.prim;
      if (!pour.net || pad.net !== pour.net) { skipped.crossNet++; continue; }
      if (!(pour.layerIds ?? []).some((l) => (pad.layerIds ?? []).includes(l))) { skipped.crossLayer++; continue; }
      const gap = nearestBoundary(hole, pad.x, pad.y, Math.max(rec.padR * 8, 3));
      if (!(gap > rec.padR * 1.02)) { skipped.noGap++; continue; }
      const radius = (rec.padR + gap) / 2;
      const isSolid = (x, y) => pour.shells.some((sh) => pointInPolygon(x, y, sh))
        && !pour.holes.some((h) => pointInPolygon(x, y, h));
      const stats = ringBridges({ cx: pad.x, cy: pad.y, radius, isSolid, samples });
      const verdict = classifyThermal(stats, { minSpokes });
      // 径向复核：只有"从焊盘边缘一路有铜走到覆铜"的角弧才算真辐条（F119）
      const radialArcs = stats.arcs.filter((arc) => radiallyContinuous(
        isSolid, pad.x, pad.y, rec.padR * 1.02, Math.max(gap * 0.98, rec.padR * 1.03),
        arc.startDeg + arc.arcDeg / 2,
      ));
      const spokesRadial = radialArcs.length;
      // 原地没辐条时，这个焊盘/过孔在别处连上没有？
      let elsewhere = null;
      if (!spokesRadial) {
        const t = trackNear(pad.x, pad.y, pad.net, pad.layerIds ?? [], rec.padR + 0.3);
        // 同网过孔压在焊盘上（过孔在焊盘里，环带采样只看到缝，看不到它其实跨层连上了）
        let viaOnPad = null;
        if (pad.kind === 'pad') {
          const tol = rec.padR * 0.9;
          for (let i = cellOf(pad.x - tol); i <= cellOf(pad.x + tol) && !viaOnPad; i++) {
            for (let j = cellOf(pad.y - tol); j <= cellOf(pad.y + tol) && !viaOnPad; j++) {
              for (const o of padGrid.get(cellKey(i, j)) ?? []) {
                if (o.prim === pad || o.prim.kind !== 'via') continue;
                if (o.prim.net !== pad.net) continue;
                if (Math.hypot(o.prim.x - pad.x, o.prim.y - pad.y) <= tol) { viaOnPad = o.prim; break; }
              }
            }
          }
        }
        if (t) elsewhere = `同网走线 ${t.id}`;
        else if (viaOnPad) elsewhere = `同网过孔压在焊盘上 ${viaOnPad.id}`;
        else if (pad.kind === 'via') elsewhere = '过孔跨层（别的层可能连上）';
        else if (coveredByOtherPour(pour, pad.x, pad.y)) elsewhere = '同网另一块覆铜覆盖';
      }
      results.push({
        id: pad.id, uid: pad.uid, kind: pad.kind, net: pad.net, layerIds: pour.layerIds,
        pourId: pour.net, at: { x: +pad.x.toFixed(3), y: +pad.y.toFixed(3) },
        padR: +rec.padR.toFixed(3), gapR: +gap.toFixed(3), ringR: +radius.toFixed(3),
        spokes: stats.count, coverageDeg: stats.coverageDeg, verdict,
        spokesRadial, coverageRadialDeg: +radialArcs.reduce((n, a) => n + a.arcDeg, 0).toFixed(1),
        elsewhere,
      });
    }
  }
  results.sort((a, b) => a.spokesRadial - b.spokesRadial || a.spokes - b.spokes || a.coverageDeg - b.coverageDeg);
  return { pours: pours.length, fillStyles, results, skipped };
}

/**
 * 第二把尺子：把"原地没辐条且哪儿都没连"的候选送去连通重建，看它是不是真的孤立。
 *
 * 为什么必须做这一步：环带采样和连通重建是两套完全独立的几何代码（采样点 vs 并查集并合），
 * 若两边都说"这个焊盘不在网络上"，那才叫一条可以写进结论的证据；
 * 若连通重建说它其实连着，说明环带判据（半径/缝宽）这一侧有问题——先修口径，别急着报缺陷。
 *
 * 就地给 `results` 里那些候选补 `conn` 字段，返回汇总（没候选时 `checked` 为 0，不跑连通重建）。
 *
 * @param {object} ir
 * @param {{results:object[]}} censusOut
 * @returns {{checked:number, isolated:number, inLargest:number, notLargest:number}}
 */
export function crossCheckConnectivity(ir, censusOut) {
  const alone = (censusOut.results ?? []).filter((r) => !r.spokesRadial && !r.elsewhere);
  const summary = { checked: alone.length, isolated: 0, inLargest: 0, notLargest: 0 };
  if (!alone.length) return summary;
  const conn = buildConnectivity(ir, { full: true, topN: 1e9 });
  const compOf = new Map();
  const netComps = new Map();
  for (const c of conn.components ?? []) {
    for (const u of c.uids) compOf.set(u, c);
    for (const n of c.nets) {
      if (!netComps.has(n)) netComps.set(n, []);
      netComps.get(n).push(c);
    }
  }
  const split=new Map((conn.splitPads??[]).filter(p=>p.boardComponents.length>1).map(p=>[p.uid,p.boardComponents]));
  for (const r of alone) {
    // 注意：IR 里 `id` 是给人看的（`e167/e50` 这种"实例/元素"），连通体里索引的是 `uid`
    const c = split.has(r.uid) ? null : compOf.get(r.uid);
    const comps = (netComps.get(r.net) ?? []).sort((a, b) => b.size - a.size);
    const largest = comps[0] ?? null;
    r.conn = {
      ...(split.has(r.uid) ? {splitComponents:split.get(r.uid)} : {}),
      compSize: c?.size ?? null,
      netComponents: comps.length,
      inLargest: !!(c && largest && c.id === largest.id),
      netPrims: comps.reduce((n, x) => n + x.size, 0),
      // 判词：孤立 = 这个焊盘自己一个连通体（说明它确实没接到任何铜上）
      isolated: !!c && c.size === 1,
    };
    if (r.conn.isolated) summary.isolated++;
    else if (r.conn.inLargest) summary.inLargest++;
    else summary.notLargest++;
  }
  return summary;
}
