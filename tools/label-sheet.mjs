#!/usr/bin/env node
/**
 * `tools/label-sheet.mjs` —— 把候选标注渲染成**一张能直接看的网页**（`bench/label-sheet.html`）。
 *
 * 为什么需要它：`bench/candidates.jsonl` 里只有坐标和数字，人要看懂"这条判词到底指哪两块铜"，
 * 得自己打开编辑器去对坐标。M3（噪声识别准确率）卡住的最后一步就是"两个人独立标注"——
 * 如果连看图都要手工找位置，这一步永远做不完。
 *
 * 这张表做什么：
 *   · 每条候选画一张 20×20 mm 的局部图（走线/焊盘/过孔/覆铜/板框，按网络着色）；
 *   · 标出判词位置、关联的 A/B 图元、实测值 vs 要求值、引擎原话；
 *   · 提供 6 类标签 + "看不清"的下拉框，选择存在 localStorage 里（刷新不丢）；
 *   · 一键导出 `labels.jsonl`（字段口径与 `tools/label-check.mjs` 一致，导完就能校验）。
 *
 * **它不参与判定**：这里只负责"把证据摆到人眼前"，标签只由人填。
 *
 * 用法：
 *   node tools/label-sheet.mjs                          # 写 bench/label-sheet.html
 *   node tools/label-sheet.mjs --half 14 --out x.html   # 改局部图半宽（mm）
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

/** 与 `tools/label-check.mjs` 的 LABELS 保持一致（多一个"看不清"是给人用的退路） */
export const LABEL_OPTIONS = [
  ['real-short', '真实短路（异网铜真的碰上）'],
  ['real-clearance', '间距不足（异网没碰上但不够）'],
  ['hole-spacing', '钻孔间距不足（含孔位重合）'],
  ['board-edge', '板边间距不足（离板框太近/在板框外）'],
  ['same-net-contact', '同网接触（工艺允许，可豁免）'],
  ['engine-noise', '引擎噪声（几何上不成立）'],
  ['unclear', '看不清 / 判断不了'],
];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
}[c]));

/** 网络名 → 稳定的颜色（同一个网络在同一条候选里永远同色） */
function netColor(net) {
  const s = String(net ?? '');
  if (!s) return '#9ca3af';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return `hsl(${h}, 62%, 52%)`;
}

/** 读某条候选对应的 IR（语料 vs 仓库案例） */
export function irPathOf(caseName) {
  const c = String(caseName ?? '');
  if (c.startsWith('corpus/')) return join(ROOT, 'datasets', 'engine-drc', `${c.slice('corpus/'.length)}.ir.json`);
  return join(ROOT, 'cases', c, 'ir.json');
}

/** 图元与裁剪框是否相交（只看 bbox 近似，够用且快） */
function bboxOf(prim) {
  if (prim.kind === 'pad' || prim.kind === 'via') {
    const r = Math.max(
      Number(prim.diameter ?? 0) / 2,
      Math.max(Number(prim.shapeMm?.[1] ?? 0), Number(prim.shapeMm?.[2] ?? 0)) / 2,
      0.3,
    );
    return { minX: prim.x - r, minY: prim.y - r, maxX: prim.x + r, maxY: prim.y + r };
  }
  if (Array.isArray(prim.points) && prim.points.length) {
    const xs = prim.points.map((p) => p.x); const ys = prim.points.map((p) => p.y);
    const w = Number(prim.width ?? 0) / 2;
    return {
      minX: Math.min(...xs) - w, minY: Math.min(...ys) - w,
      maxX: Math.max(...xs) + w, maxY: Math.max(...ys) + w,
    };
  }
  const rings = Array.isArray(prim.polys) ? prim.polys : (Array.isArray(prim.poly) ? [prim.poly] : []);
  const flat = rings.flat();
  if (!flat.length) return null;
  const xs = flat.map((p) => p.x); const ys = flat.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

const hit = (a, b) => !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);

/**
 * 把多边形裁剪到矩形（Sutherland–Hodgman）。
 *
 * 为什么必须裁：覆铜的环动辄几千个点（H610 有 425 块覆铜），一条候选的 20×20 mm 视窗里
 * 如果整环照抄，单张图就好几百 KB，40 条候选的表会到 6.8 MB——那种文件既进不了仓库，
 * 浏览器打开也卡。裁剪之后只画视窗里那段，字面意思上也是"你看到的正是要判的那块"。
 */
export function clipPolyToBox(ring, box) {
  const clip = (pts, inside, intersect) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i]; const prev = pts[(i + pts.length - 1) % pts.length];
      const curIn = inside(cur); const prevIn = inside(prev);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur));
      }
    }
    return out;
  };
  const ix = (p, q, x) => ({ x, y: p.y + ((q.y - p.y) * (x - p.x)) / ((q.x - p.x) || 1e-12) });
  const iy = (p, q, y) => ({ x: p.x + ((q.x - p.x) * (y - p.y)) / ((q.y - p.y) || 1e-12), y });
  let pts = ring;
  pts = clip(pts, (p) => p.x >= box.minX, (p, q) => ix(p, q, box.minX));
  if (!pts.length) return [];
  pts = clip(pts, (p) => p.x <= box.maxX, (p, q) => ix(p, q, box.maxX));
  if (!pts.length) return [];
  pts = clip(pts, (p) => p.y >= box.minY, (p, q) => iy(p, q, box.minY));
  if (!pts.length) return [];
  pts = clip(pts, (p) => p.y <= box.maxY, (p, q) => iy(p, q, box.maxY));
  return pts;
}

/** 点太多就等距抽稀（只在裁剪后仍 >120 点时用，图上表现为"边界略直"） */
function decimate(pts, max = 120) {
  if (pts.length <= max) return pts;
  const step = Math.ceil(pts.length / max);
  return pts.filter((_, i) => i % step === 0);
}

/**
 * 一条候选的局部图（SVG 字符串）。
 * @param {any} cand 候选行
 * @param {any} ir 该板 IR
 * @param {{half?:number, size?:number, maxPrims?:number}} opts
 */
export function candidateSvg(cand, ir, opts = {}) {
  const half = opts.half ?? 10;
  const size = opts.size ?? 300;
  const c = cand.positionMm ?? { x: 0, y: 0 };
  const box = { minX: c.x - half, minY: c.y - half, maxX: c.x + half, maxY: c.y + half };
  const scale = size / (half * 2);
  /** 数值属性一律取 2 位小数：浮点乘积（0.254 × 12.5 = 3.1750000000000003）会把每个元素撑大一倍 */
  const n = (v) => +Number(v).toFixed(2);
  const X = (x) => n((x - box.minX) * scale);
  const Y = (y) => n((box.maxY - y) * scale); // SVG y 向下

  const out = [];
  out.push(`<rect x="0" y="0" width="${size}" height="${size}" fill="#fff"/>`);

  const order = { pour: 0, track: 1, pad: 2, via: 3 };
  const centerOf = (p) => (Array.isArray(p.points) && p.points.length
    ? { x: (p.points[0].x + p.points[p.points.length - 1].x) / 2, y: (p.points[0].y + p.points[p.points.length - 1].y) / 2 }
    : { x: Number(p.x ?? 0), y: Number(p.y ?? 0) });
  const maxPrims = opts.maxPrims ?? 500;

  let list = (ir?.prims ?? [])
    .map((p) => ({ p, bb: bboxOf(p) }))
    .filter((x) => x.bb && hit(x.bb, box) && ['pour', 'track', 'pad', 'via'].includes(x.p.kind));

  // 视窗里图元太多时只画**离判词最近**的 maxPrims 个（A/B 永远保留）：
  // 一条 20 mm 候选里塞进 1000+ 图元，图上已经是糊，文件也到 170 KB/条。
  if (list.length > maxPrims) {
    const keep = new Set([cand.primA?.uid, cand.primB?.uid].filter((u) => u !== undefined && u !== null));
    list = list
      .map((x) => ({ ...x, d: Math.hypot(centerOf(x.p).x - c.x, centerOf(x.p).y - c.y) }))
      .sort((a, b) => (keep.has(b.p.uid) ? 1 : 0) - (keep.has(a.p.uid) ? 1 : 0) || a.d - b.d)
      .slice(0, maxPrims);
  }
  list = list.sort((a, b) => (order[a.p.kind] ?? 9) - (order[b.p.kind] ?? 9));

  for (const { p } of list) {
    const color = netColor(p.net);
    const isA = cand.primA?.uid === p.uid;
    const isB = cand.primB?.uid === p.uid;
    const emph = isA || isB;
    if (p.kind === 'pour') {
      const rings = Array.isArray(p.polys) ? p.polys : (Array.isArray(p.poly) ? [p.poly] : []);
      for (const ring of rings) {
        if (ring.length < 3) continue;
        const clipped = decimate(clipPolyToBox(ring, box));
        if (clipped.length < 3) continue;
        const d = clipped.map((q, i) => `${i ? 'L' : 'M'}${X(q.x)},${Y(q.y)}`).join(' ') + ' Z';
        out.push(`<path d="${d}" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-opacity="0.55" stroke-width="0.8"/>`);
      }
      continue;
    }
    if (p.kind === 'track') {
      const [a, b] = p.points ?? [];
      if (!a || !b) continue;
      out.push(`<line x1="${X(a.x)}" y1="${Y(a.y)}" x2="${X(b.x)}" y2="${Y(b.y)}" stroke="${color}" stroke-width="${n(Math.max(1.2, Number(p.width ?? 0.2) * scale))}" stroke-linecap="round" ${emph ? 'stroke-opacity="1"' : 'stroke-opacity="0.85"'}/>`);
      continue;
    }
    if (p.kind === 'via') {
      const r = n(Math.max(1.5, (Number(p.diameter ?? 0.6) / 2) * scale));
      out.push(`<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${r}" fill="${color}" fill-opacity="0.9"/>`);
      out.push(`<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${n(Math.max(0.8, (Number(p.hole ?? 0.3) / 2) * scale))}" fill="#fff"/>`);
      continue;
    }
    // pad：矩形/椭圆按 shapeMm 近似
    const w = n(Math.max(1.2, Number(p.shapeMm?.[1] ?? 1) * scale));
    const h = n(Math.max(1.2, Number(p.shapeMm?.[2] ?? 1) * scale));
    const kind = String(p.shapeMm?.[0] ?? 'RECT').toUpperCase();
    if (kind.includes('ELLIPSE') || kind.includes('CIRCLE')) {
      out.push(`<ellipse cx="${X(p.x)}" cy="${Y(p.y)}" rx="${n(w / 2)}" ry="${n(h / 2)}" fill="${color}" fill-opacity="0.9"/>`);
    } else {
      out.push(`<rect x="${n(X(p.x) - w / 2)}" y="${n(Y(p.y) - h / 2)}" width="${w}" height="${h}" fill="${color}" fill-opacity="0.9"/>`);
    }
  }

  // 板框（虚线）
  const polys = ir?.outline?.polys ?? (ir?.outline?.poly ? [ir.outline.poly] : []);
  for (const ring of polys) {
    if (ring.length < 2) continue;
    const d = ring.map((q, i) => `${i ? 'L' : 'M'}${X(q.x)},${Y(q.y)}`).join(' ') + ' Z';
    out.push(`<path d="${d}" fill="none" stroke="#111827" stroke-width="1.6" stroke-dasharray="6 4"/>`);
  }

  // 判词位置：十字 + 圈
  out.push(`<circle cx="${X(c.x)}" cy="${Y(c.y)}" r="9" fill="none" stroke="#dc2626" stroke-width="2"/>`);
  out.push(`<line x1="${X(c.x) - 14}" y1="${Y(c.y)}" x2="${X(c.x) + 14}" y2="${Y(c.y)}" stroke="#dc2626" stroke-width="2"/>`);
  out.push(`<line x1="${X(c.x)}" y1="${Y(c.y) - 14}" x2="${X(c.x)}" y2="${Y(c.y) + 14}" stroke="#dc2626" stroke-width="2"/>`);

  // 比例尺（5 mm）
  const barMm = 5;
  out.push(`<line x1="10" y1="${size - 12}" x2="${n(10 + barMm * scale)}" y2="${size - 12}" stroke="#111827" stroke-width="2"/>`);
  out.push(`<text x="${n(12 + barMm * scale)}" y="${size - 8}" font-size="11" fill="#111827">${barMm} mm</text>`);

  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="候选 ${esc(cand.id)} 的局部几何">${out.join('')}</svg>`;
}

const CSS = `
:root { color-scheme: light; --ink:#111827; --muted:#6b7280; --line:#e5e7eb; --bg:#f9fafb; }
* { box-sizing: border-box; }
body { margin:0; font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color:var(--ink); background:var(--bg); }
header { position:sticky; top:0; z-index:5; background:#fff; border-bottom:1px solid var(--line); padding:14px 22px; }
header h1 { font-size:17px; margin:0 0 6px; }
header .row { display:flex; gap:12px; flex-wrap:wrap; align-items:center; font-size:13px; color:var(--muted); }
header button { font:inherit; padding:5px 12px; border:1px solid var(--line); background:#111827; color:#fff; border-radius:6px; cursor:pointer; }
header button.ghost { background:#fff; color:var(--ink); }
main { padding:18px 22px 60px; display:grid; gap:16px; grid-template-columns:repeat(auto-fill,minmax(580px,1fr)); }
section.cand { background:#fff; border:1px solid var(--line); border-radius:10px; padding:12px; display:grid; grid-template-columns:300px 1fr; gap:14px; }
section.cand.done { border-color:#16a34a; }
figure { margin:0; }
figcaption { font-size:12px; color:var(--muted); margin-top:4px; }
.meta { font-size:13px; }
.meta .id { font-family:ui-monospace,Consolas,monospace; font-size:12px; color:var(--muted); word-break:break-all; }
.meta dl { display:grid; grid-template-columns:88px 1fr; gap:2px 8px; margin:6px 0; }
.meta dt { color:var(--muted); }
.meta dd { margin:0; }
.meta .ev { background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:6px 8px; font-size:12px; margin:6px 0; }
.meta label { display:block; margin-top:8px; font-size:12px; color:var(--muted); }
.meta select, .meta input { width:100%; font:inherit; padding:5px 7px; border:1px solid var(--line); border-radius:6px; }
.tag { display:inline-block; padding:1px 7px; border-radius:999px; font-size:11px; color:#fff; }
.meta { min-width:0; overflow-wrap:anywhere }
body[data-storage] .meta label:last-child { display:none }
#author {width:110px;padding:6px;border:1px solid #b9c4cf;border-radius:6px}
@media(max-width:650px){header{position:static}main{grid-template-columns:minmax(0,1fr);padding:10px}section.cand{grid-template-columns:minmax(0,1fr)}figure svg{max-width:100%;height:auto}}
`;

const JS = `
const KEY = document.body.dataset.storage || 'copperledger-labels-v1';
const state = JSON.parse(localStorage.getItem(KEY) || '{}');
const rows = JSON.parse(document.getElementById('cand-data').textContent);
const author = document.getElementById('author');
if (author) {
  author.value = state.author || '';
  author.addEventListener('input', () => {
    state.author = author.value;
    localStorage.setItem(KEY, JSON.stringify(state));
  });
}

function refreshCount() {
  const done = rows.filter(r => state[r.id] && state[r.id].label).length;
  document.getElementById('done').textContent = done;
  document.getElementById('total').textContent = rows.length;
}

for (const r of rows) {
  const id = r.id;
  const sel = document.querySelector('select[data-k="label"][data-id="' + CSS.escape(id) + '"]');
  const why = document.querySelector('input[data-k="why"][data-id="' + CSS.escape(id) + '"]');
  const rev = document.querySelector('input[data-k="reviewer"][data-id="' + CSS.escape(id) + '"]');
  if (!sel) continue;
  const s = state[id] || {};
  if (s.label) sel.value = s.label;
  if (s.why) why.value = s.why;
  if (s.reviewer) rev.value = s.reviewer;
  const mark = () => {
    state[id] = { label: sel.value || null, why: why.value || null, reviewer: rev.value || null };
    localStorage.setItem(KEY, JSON.stringify(state));
    sel.closest('section').classList.toggle('done', !!sel.value);
    refreshCount();
  };
  sel.addEventListener('change', mark);
  why.addEventListener('input', mark);
  rev.addEventListener('input', mark);
  if (sel.value) sel.closest('section').classList.add('done');
}

document.getElementById('export').addEventListener('click', () => {
  if (author) {
    if (!author.value.trim()) { author.focus(); alert('请先填写评审代号。'); return; }
    const missing = rows.findIndex(r => !state[r.id]?.label || !state[r.id]?.why?.trim());
    if (missing >= 0) {
      document.querySelectorAll('section.cand')[missing].scrollIntoView({block:'center'});
      alert('第 '+(missing+1)+' 项还缺判断或理由。证据不足可选“看不清”并说明原因。');
      return;
    }
  }
  const lines = rows.map(r => {
    const s = state[r.id] || {};
    const name = (author?.value || s.reviewer || '').trim();
    return JSON.stringify({
      ...r,
      label: s.label || null,
      why: s.why || null,
      reviewers: name && s.label ? [{name,label:s.label}] : [],
      split: 'dev'
    });
  });
  const blob = new Blob([lines.join('\\n') + '\\n'], { type: 'application/x-ndjson' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = document.body.dataset.download || 'labels.jsonl';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),1000);
});

document.getElementById('clear').addEventListener('click', () => {
  if (!confirm('清空本机保存的标签？')) return;
  localStorage.removeItem(KEY);
  location.reload();
});

refreshCount();
`;

export function sheetRecords(candidates) {
  return candidates.map(c => ({
    id: c.id, case: c.case, cls: c.cls, errorType: c.errorType, rule: c.rule,
    positionMm: c.positionMm, measuredMm: c.measuredMm, requiredMm: c.requiredMm, epsMm: c.epsMm,
    primA: c.primA, primB: c.primB, evidence: c.evidence, provenance: c.provenance,
  }));
}

/**
 * 生成整张网页。
 * @param {any[]} candidates
 * @param {{half?:number, size?:number, irCache?:Map<string,any>, maxPrims?:number}} [opts]
 */
export function buildLabelSheet(candidates, opts = {}) {
  const pilot = opts.pilot;
  const half = opts.half ?? 10;
  const size = opts.size ?? 300;
  const cache = opts.irCache ?? new Map();
  const sections = [];
  let missingIr = 0;

  for (const c of candidates) {
    const p = irPathOf(c.case);
    let ir = cache.get(p);
    if (ir === undefined) {
      ir = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
      cache.set(p, ir);
    }
    if (!ir) missingIr += 1;
    const svg = pilot ? pilot.draw(c,ir) : ir
      ? candidateSvg(c, ir, { half, size, maxPrims: opts.maxPrims })
      : '<div class="ev">这张候选的板级 IR 不在本机（语料未下载？），只能看数字。</div>';
    const pa = c.primA ? `${esc(c.primA.kind)}#${esc(c.primA.uid)}（${esc(c.primA.net || '无网')}）` : '—';
    const pb = c.primB ? `${esc(c.primB.kind)}#${esc(c.primB.uid)}（${esc(c.primB.net || '无网')}）` : '—';
    const opts2 = LABEL_OPTIONS.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
    sections.push(`<section class="cand" data-id="${esc(c.id)}">
  <figure>
    ${svg}
    <figcaption>${c.positionMm ? `中心 ${c.positionMm.x}, ${c.positionMm.y} mm（±${half} mm 视窗）` : '无位置'}</figcaption>
  </figure>
  <div class="meta">
    <div class="id">${esc(c.id)}</div>
    <div>${pilot ? '' : `<span class="tag" style="background:#111827">${esc(c.cls)}</span>`}
      <span class="muted">引擎：${esc(c.errorType ?? '')} / ${esc(c.rule ?? '')}</span></div>
    <dl>
      <dt>关联图元</dt><dd>${pa} × ${pb}</dd>
      <dt>${pilot ? '引擎报告' : '本地实测'}</dt><dd>${c.measuredMm === null || c.measuredMm === undefined ? '—（跨层/无线可量）' : `${c.measuredMm} mm`}</dd>
      <dt>规则要求</dt><dd>${Number.isFinite(c.requiredMm) ? c.requiredMm+' mm' : '引擎未给'}</dd>
      <dt>${pilot ? '图层' : '误差界 ε'}</dt><dd>${pilot ? esc(c.layers.join(', ')) : c.epsMm ?? '—'}</dd>
    </dl>
    <div class="ev">${pilot ? esc(c.context) : esc(c.evidence ?? '')}</div>
    <label>我的判断
      <select data-id="${esc(c.id)}" data-k="label">
        <option value="">（未标）</option>${opts2}
      </select>
    </label>
    <label>理由（一句话，写清你看到了什么）<input data-id="${esc(c.id)}" data-k="why" placeholder="例如：两块铜明显接触，实测 0 mm"></label>
    <label>标注人（代号即可）<input data-id="${esc(c.id)}" data-k="reviewer" placeholder="A / B"></label>
  </div>
</section>`);
  }

  const rows = sheetRecords(candidates);
  if (pilot) for (const row of rows) { delete row.cls; delete row.evidence; }
  const data = JSON.stringify(rows).replace(/</g, '\\u003c');

  const miss = missingIr ? `<div class="row"><b>有 ${missingIr} 条候选的板级 IR 不在本机</b>，那几条只能看数字（跑 tools/fetch-datasets.mjs 补齐语料）。</div>` : '';

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>CopperLedger · 标注表</title>
<style>${CSS}</style></head>
<body${pilot ? ` data-storage="cl-pilot-${esc(pilot.key)}" data-download="labels-${esc(pilot.slot)}.jsonl"` : ''}>
<header>
  <h1>${pilot ? '独立试标 '+esc(pilot.slot) : '标注表'} · ${candidates.length} 条候选，逐条看图定类</h1>
  <div class="row">
    <span>已标 <b id="done">0</b> / <span id="total">0</span></span>
    ${pilot ? '<label>评审代号 <input id="author" placeholder="仅填一次"></label>' : ''}
    <button id="export">导出 ${pilot ? 'labels-'+esc(pilot.slot)+'.jsonl' : 'labels.jsonl'}</button>
    <button id="clear" class="ghost">清空本机标签</button>
    <span>${pilot ? '进度保存在本机浏览器。完成后导出文件，交给复核负责人。' : '标完导出后，请用 label-check.mjs 校验。'}</span>
  </div>
  ${miss}
  <div class="row">
    <span>${pilot ? '橙色为对象 A，青色为对象 B。只显示本条涉及的对象与孔。请用同一代号独立填写判断和理由。' : ''}请判断引擎判词是否成立。证据不足时选“看不清”。</span>
  </div>
</header>
<main>
${sections.join('\n')}
</main>
<script id="cand-data" type="application/json">${data}</script>
<script>${JS}</script>
</body></html>`;
}

function main(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) continue;
    const k = t.slice(2); const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true; else { a[k] = next; i++; }
  }
  const candPath = resolve(ROOT, String(a.candidates ?? 'bench/candidates.jsonl'));
  if (!existsSync(candPath)) {
    console.error(`找不到候选文件：${candPath}（先跑 node tools/pick-labels.mjs --target 40）`);
    return 2;
  }
  const candidates = readFileSync(candPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const html = buildLabelSheet(candidates, {
    half: Number(a.half ?? 10),
    maxPrims: a.maxPrims ? Number(a.maxPrims) : undefined,
  });
  const outPath = resolve(ROOT, String(a.out ?? 'bench/label-sheet.html'));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html, 'utf8');
  const kb = +(Buffer.byteLength(html) / 1024).toFixed(1);
  console.log(`写出 ${outPath}（${candidates.length} 条候选，${kb} KB）`);
  console.log('用浏览器直接打开它就能标；标完点「导出 labels.jsonl」，再跑 label-check.mjs 校验。');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
