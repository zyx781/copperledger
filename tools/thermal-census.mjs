#!/usr/bin/env node
/**
 * `tools/thermal-census.mjs` —— 热焊盘辐条普查（F113 的 IR 侧适配器 + 只读报告）。
 *
 * 为什么先做成工具、不接进 `buildConnectivity`：
 *   `buildConnectivity` 是 `conn` / `verdict` / 全部案例的共同入口，往里加一项几何普查会拖慢
 *   每一块板（F100 的教训：别再引入逐条扫全局）。这里先把它做成**只读报告**，
 *   不改变任何既有数字；等口径稳定了再决定要不要进判定层。
 *
 * 判据本体在 `src/geom/thermal.js`（环带采样数桥，跨 0° 不算两根，<3° 窄弧当噪声）。
 * 本文件只负责把 IR 翻译成那个判据需要的输入。口径三件套（F114 定下来的）：
 *   1) **候选 = 环状同网洞**：洞的包围盒 ≤ 4 mm、顶点到洞心的半径比 ≤ 1.6、洞里正好套着一个
 *      同网同层的焊盘或过孔。只有这种"贴着焊盘的一圈缝"才是热焊盘场景。
 *      （反例：h610 上按"洞包围盒含圆心"筛会命中 2817 个焊盘，其中绝大多数落在板级大块清空区，
 *      算出来 2552 个"0 辐条"，纯属假缺陷。）
 *   2) **环半径 = (焊盘外接半径 + 洞边界最近距离) / 2**：环必须落在真实缝隙里，
 *      不能用洞的包围盒半宽估（h610 最大的洞有 21090 个顶点、半宽 28.6 mm → 环半径 14 mm）。
 *   3) **"0 辐条"不等于缺陷**：还要看这个焊盘有没有在别处连上（同网走线经过 / 同网其它层覆铜
 *      覆盖 / 过孔跨层）。报告里把 `原地没辐条但别处连着` 和 `原地没辐条且哪儿都没连` 分开列，
 *      后者才是 `pour-unreached:pad` 那一类可疑。
 *
 * 用法：
 *   node tools/thermal-census.mjs cases/case5-mech/ir.json
 *   node tools/thermal-census.mjs datasets/engine-drc/jlc-h610.ir.json --top 20 --json
 *
 * 退出码：0 成功；2 输入问题。**它不做门禁**：这里没有"够不够"，只有数字。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { realizePrim } from '../src/verdict/shapes.js';
import { ringBridges, classifyThermal } from '../src/geom/thermal.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const USAGE = 'node tools/thermal-census.mjs <ir.json> [--top N] [--json] [--min-spokes 4] [--hole-max 4]';
const SCRIPT = 'tools/thermal-census.mjs';
const argv = process.argv.slice(2);
assertKnown(argv, { bool: ['--json'], value: ['--top', '--min-spokes', '--hole-max'], script: SCRIPT, usage: USAGE });

const file = argv.find((t) => !t.startsWith('-'));
if (!file) {
  console.error(`用法：${USAGE}`);
  process.exit(2);
}
const topN = Number(flagValue(argv, '--top', { script: SCRIPT, usage: USAGE }) ?? 20);
const minSpokes = Number(flagValue(argv, '--min-spokes', { script: SCRIPT, usage: USAGE }) ?? 4);
/** 环状洞的包围盒上限（mm）：热焊盘/反焊盘的洞是焊盘量级，板级清空区动辄十几毫米 */
const HOLE_MAX = Number(flagValue(argv, '--hole-max', { script: SCRIPT, usage: USAGE }) ?? 4);
const asJson = argv.includes('--json');

let ir;
try {
  ir = JSON.parse(readFileSync(resolve(file), 'utf8'));
} catch (e) {
  console.error(`读不到 IR：${file}（${e?.message ?? e}）`);
  process.exit(2);
}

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
if (!pours.length) {
  console.log(`${file}：一条覆铜几何都没有（不是"没有热焊盘问题"，是没东西可查）`);
  process.exit(0);
}

/**
 * 点是否在多边形里（奇偶规则）。
 *
 * 为什么不能朴素扫全部边：h610 最大的洞有 21090 个顶点、最大的覆铜外壳有 2380 个，
 * 而一个环带要采 360 个点、候选有几千个——朴素写法是 O(采样×顶点×候选)，实测 10 分钟都跑不完。
 * 这里给每个多边形建一次 y 向分片索引（边按 y 区间落片），查询只走落在该 y 上的那几十条边。
 * 索引按顶点数组身份缓存（WeakMap），只建一次。
 */
const SLABS = 64;
const POLY_INDEX = new WeakMap();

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

function inPoly(x, y, pts) {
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
function segDist(x, y, a, b) {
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
function nearestBoundary(pts, x, y, maxD) {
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
      const d = segDist(x, y, a, b);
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

// ---------- 焊盘/过孔按 0.1 mm 网格建索引（洞心 → 焊盘要 O(1) 查） ----------
const CELL = 0.1;
const padGrid = new Map();
const cellKey = (i, j) => `${i},${j}`;
const cellOf = (v) => Math.floor(v / CELL);
const padRof = (p) => {
  if (p.kind === 'via') return Number(p.shapeMm?.[1] ?? p.padDiameterMm ?? 0) / 2 || 0.2;
  const r = realizePrim(p, copper);
  if (!r.shapes.length) return 0;
  return Math.max(...r.shapes.map((s) => {
    const b = s.bbox;
    return b ? Math.max(b.maxX - b.minX, b.maxY - b.minY) / 2 : 0;
  }));
};
const pads = [];
for (const p of ir.prims ?? []) {
  if (p.kind !== 'pad' && p.kind !== 'via') continue;
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
  const padR = padRof(p);
  if (!(padR > 0)) continue;
  const rec = { prim: p, padR };
  pads.push(rec);
  const k = cellKey(cellOf(p.x), cellOf(p.y));
  if (!padGrid.has(k)) padGrid.set(k, []);
  padGrid.get(k).push(rec);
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
        for (let k = 0; k + 1 < pts.length; k++) if (segDist(x, y, pts[k], pts[k + 1]) <= tol) return t;
      }
    }
  }
  return null;
};

/** 同网、但不是这块覆铜的其它覆铜是否把 (x,y) 盖住了（跨层连接） */
const coveredByOtherPour = (pour, x, y) => pours.some((o) => o !== pour && o.net === pour.net
  && o.shells.some((sh) => inPoly(x, y, sh)) && !o.holes.some((h) => inPoly(x, y, h)));

const SAMPLES = 360; // 1°/点：判据最窄的弧是 3°，够分辨，又不至于每个环采样 720 次

const results = [];
const skipped = { bigHole: 0, notRing: 0, noPad: 0, crossNet: 0, crossLayer: 0, noGap: 0 };
for (const pour of pours) {
  for (const hole of pour.holes) {
    const bb = bboxOf(hole);
    const w = bb.maxX - bb.minX, hh = bb.maxY - bb.minY;
    if (w > HOLE_MAX || hh > HOLE_MAX) { skipped.bigHole++; continue; }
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
    const isSolid = (x, y) => pour.shells.some((sh) => inPoly(x, y, sh)) && !pour.holes.some((h) => inPoly(x, y, h));
    const stats = ringBridges({ cx: pad.x, cy: pad.y, radius, isSolid, samples: SAMPLES });
    const verdict = classifyThermal(stats, { minSpokes });
    // 原地没辐条时，这个焊盘/过孔在别处连上没有？
    let elsewhere = null;
    if (verdict !== 'ok') {
      const t = trackNear(pad.x, pad.y, pad.net, pad.layerIds ?? [], rec.padR + 0.3);
      if (t) elsewhere = `同网走线 ${t.id}`;
      else if (pad.kind === 'via') elsewhere = '过孔跨层（别的层可能连上）';
      else if (coveredByOtherPour(pour, pad.x, pad.y)) elsewhere = '同网另一块覆铜覆盖';
    }
    results.push({
      id: pad.id, kind: pad.kind, net: pad.net, layerIds: pour.layerIds,
      pourId: pour.net, at: { x: +pad.x.toFixed(3), y: +pad.y.toFixed(3) },
      padR: +rec.padR.toFixed(3), gapR: +gap.toFixed(3), ringR: +radius.toFixed(3),
      spokes: stats.count, coverageDeg: stats.coverageDeg, verdict, elsewhere,
    });
  }
}

results.sort((a, b) => a.spokes - b.spokes || a.coverageDeg - b.coverageDeg);
const byVerdict = results.reduce((m, r) => { m[r.verdict] = (m[r.verdict] ?? 0) + 1; return m; }, {});
const noSpoke = results.filter((r) => r.verdict !== 'ok');
const noSpokeElsewhere = noSpoke.filter((r) => r.elsewhere);
const noSpokeAlone = noSpoke.filter((r) => !r.elsewhere);

if (asJson) {
  console.log(JSON.stringify({
    file, pours: pours.length, rings: results.length, skipped, byVerdict,
    noSpokeElsewhere: noSpokeElsewhere.length, noSpokeAlone: noSpokeAlone.length,
    top: results.slice(0, topN),
  }, null, 2));
} else {
  console.log(`热焊盘辐条普查：${file}`);
  console.log(`  覆铜 ${pours.length} 块（填充方式 ${[...fillStyles].map(([k, v]) => `${k} ${v}`).join(' / ')}）`);
  console.log(`  环状同网洞 ${results.length} 个 = 判据的候选；跳过：板级大洞 ${skipped.bigHole} / 非环状 ${skipped.notRing} / 洞里没焊盘 ${skipped.noPad} / 异网 ${skipped.crossNet} / 异层 ${skipped.crossLayer} / 缝宽不够 ${skipped.noGap}`);
  console.log(`  结论分布：${Object.entries(byVerdict).map(([k, v]) => `${k} ${v}`).join('　') || '（无）'}`);
  console.log(`  辐条不足的 ${noSpoke.length} 个里：别处连着 ${noSpokeElsewhere.length} 个（不算缺陷）；哪儿都没连 ${noSpokeAlone.length} 个（可疑，对应 pour-unreached:pad）`);
  for (const r of results.slice(0, topN)) {
    console.log(`  ${String(r.verdict).padEnd(12)} 辐条 ${String(r.spokes).padStart(2)} 覆盖 ${String(r.coverageDeg).padStart(6)}°  `
      + `${r.kind}#${r.id}(${r.net}) L${r.layerIds.join('/')} @${r.at.x},${r.at.y} 焊盘半径 ${r.padR} 缝半径 ${r.gapR}`
      + (r.elsewhere ? `　[${r.elsewhere}]` : ''));
  }
  console.log(`  注意：这里只报数字，不做门禁——"够不够"是工艺约定（当前按 ${minSpokes} 根）`);
}
