/**
 * HTML 报告：把判词画在板子上，并列出每一条的地坐标与证据。
 *
 * 目标只有一个——**评委打开就能看懂哪里有问题**，不需要装任何东西。
 * 所以：单文件、零外部资源、内联 SVG、不需要 JS 也能看。
 *
 * 颜色约定（跟 CLI 输出一致，避免两套语言）：
 *   红   real-short / real-clearance   —— 真实违规，必须处理
 *   品红 board-edge —— 离板框太近/越出板框（要求值是板边安全间距，另属一条规则）
 *   灰   same-net-contact / engine-noise —— 可豁免
 *   黄   unexplained —— 未裁定
 *   蓝   连通性（未连接 / 短路连通体）
 *   紫   网表不一致
 */

import { CSS, PALETTE as CLASS_COLOR } from './style.js';

export { CLASS_COLOR };

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
}[c]));

/** 六类几何判词 + 两个非几何类，顺序固定，图例与站点共用 */
export const CLASS_ORDER = [
  'real-short',
  'real-clearance',
  'board-edge',
  'same-net-contact',
  'engine-noise',
  'unexplained',
  'connectivity',
  'netlist-mismatch',
];

export const CLASS_LABEL = {
  'real-short': '真实短路',
  'real-clearance': '间距不足',
  'board-edge': '板边间距不足',
  'same-net-contact': '同网接触（可豁免）',
  'engine-noise': '引擎噪声（可豁免）',
  unexplained: '未裁定',
  connectivity: '连通性（非几何）',
  'netlist-mismatch': '网表不一致（非几何）',
};

/** 会在板图上标出位置的类别（非几何类不标点，见 boardSvg 里的理由） */
const GEOMETRIC_ON_BOARD = new Set([
  'real-short',
  'real-clearance',
  'board-edge',
  'same-net-contact',
  'engine-noise',
  'unexplained',
]);

/**
 * 把点集映射到 SVG 视口。
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} bbox
 * @param {number} w
 * @param {number} h
 * @param {number} pad
 */
function makeProjector(bbox, w, h, pad = 24) {
  const bw = bbox.maxX - bbox.minX || 1;
  const bh = bbox.maxY - bbox.minY || 1;
  const s = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  const ox = pad + (w - pad * 2 - bw * s) / 2;
  const oy = pad + (h - pad * 2 - bh * s) / 2;
  // SVG 的 y 向下，板子的 y 向上 → 翻转
  return (p) => ({ x: ox + (p.x - bbox.minX) * s, y: oy + (bbox.maxY - p.y) * s });
}

/** 板框包围盒（没有板框就退化到图元范围） */
function boardBBox(ir) {
  const outlinePolys = ir.outline?.polys?.length
    ? ir.outline.polys
    : (ir.outline?.poly ? [ir.outline.poly] : []);
  if (outlinePolys.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const poly of outlinePolys) {
      for (const p of poly) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
    }
    return { bbox: { minX, minY, maxX, maxY }, outlinePolys };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ir.prims ?? []) {
    const pts = p.kind === 'track' ? p.points : p.kind === 'pad' || p.kind === 'via' ? [{ x: p.x, y: p.y }] : [];
    for (const q of pts) {
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
  }
  return {
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    outlinePolys: [],
  };
}

/**
 * 只输出板图 SVG（供报告页、站点页、README 截图复用）。
 *
 * @param {any} ir
 * @param {any} [verdict]
 * @param {any} [conn]
 * @param {{width?:number,height?:number,showOutline?:boolean}} [opts]
 * @returns {string}
 */
export function boardSvg(ir, verdict, conn, opts = {}) {
  const W = opts.width ?? 1100;
  const H = opts.height ?? 760;
  // thumb：缩略图只画板框与覆铜，跳过走线——总览页一屏放四块板，
  // 走线在这个尺寸下只会糊成一片，反而看不出板形。
  const thumb = opts.mode === 'thumb';
  const { bbox, outlinePolys } = boardBBox(ir);
  const P = makeProjector(bbox, W, H);

  const layers = [];
  const sw = Math.max(1, (W / (bbox.maxX - bbox.minX || 1)) * 0.08);

  // 走线（外层深、内层浅）
  if (!thumb) {
    for (const p of ir.prims ?? []) {
      if (p.kind !== 'track' || !p.points || p.points.length < 2) continue;
      const a = P(p.points[0]);
      const b = P(p.points[p.points.length - 1]);
      const inner = (p.layerIds ?? [])[0] !== 1;
      layers.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${inner ? '#93c5fd' : '#1d4ed8'}" stroke-width="${sw.toFixed(2)}" opacity="0.35" />`);
    }
  } else {
    // 缩略图：走线太细看不出来，改用焊盘/过孔的小点给出"丝印密度"，
    // 让人一眼认出是哪块板，而不是一个空框。
    for (const p of ir.prims ?? []) {
      if (p.kind !== 'pad' && p.kind !== 'via') continue;
      const c = P({ x: p.x, y: p.y });
      layers.push(`<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${p.kind === 'via' ? 1.6 : 1.2}" fill="#94a3b8" fill-opacity="0.55" />`);
    }
  }

  // 覆铜：外壳 + 洞用 evenodd 一起画，洞里不能填色（洞是反焊盘，那里没有铜）
  for (const p of ir.prims ?? []) {
    if (p.kind !== 'pour' || !p.poly || p.poly.length < 3) continue;
    const rings = [p.poly, ...(Array.isArray(p.holes) ? p.holes : [])];
    const d = rings
      .map((ring) => ring.map((q, i) => `${i ? 'L' : 'M'}${P(q).x.toFixed(1)},${P(q).y.toFixed(1)}`).join(' ') + ' Z')
      .join(' ');
    layers.push(`<path d="${d}" fill="#86efac" fill-opacity="0.12" fill-rule="evenodd" stroke="#16a34a" stroke-width="0.8" stroke-opacity="0.5" />`);
  }

  // 板框（可能是多个互不相连的轮廓）
  for (const poly of outlinePolys) {
    const d = poly.map((q, i) => `${i ? 'L' : 'M'}${P(q).x.toFixed(1)},${P(q).y.toFixed(1)}`).join(' ') + ' Z';
    layers.push(`<path d="${d}" fill="none" stroke="#111827" stroke-width="1.6" />`);
  }

  // 判词标记
  for (const it of verdict?.items ?? []) {
    const p = it.positionMm;
    if (!p) continue;
    // 非几何类（连通性 / 网表不一致）不画点：它们是一条条"某个焊盘没连上"，
    // 400 多条蓝点会把板上真实的 4 个问题盖掉。这些条目在明细表里逐条列。
    if (!GEOMETRIC_ON_BOARD.has(it.cls)) continue;
    // 缩略图只标"要处理的"：可豁免项在几百条的规模下同样会把板子糊成噪点。
    if (thumb && it.cls !== 'real-short' && it.cls !== 'real-clearance' && it.cls !== 'board-edge' && it.cls !== 'unexplained') continue;
    const c = P(p);
    const color = CLASS_COLOR[it.cls] ?? '#000';
    const r = it.cls === 'real-short' ? 6 : (it.cls === 'real-clearance' || it.cls === 'board-edge') ? 5 : 3.5;
    const op = it.cls === 'same-net-contact' || it.cls === 'engine-noise' ? 0.45 : 0.95;
    layers.push(`<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${color}" fill-opacity="${op}" stroke="#fff" stroke-width="0.8"><title>${esc(it.cls)} ${esc(it.errorType ?? '')} @${p.x},${p.y}\n${esc(it.evidence ?? '')}</title></circle>`);
  }

  // 连通性：未连接网络的各段位置
  for (const o of conn?.opens ?? []) {
    for (const c of o.components ?? []) {
      const q = P(c.position);
      layers.push(`<rect x="${(q.x - 4).toFixed(1)}" y="${(q.y - 4).toFixed(1)}" width="8" height="8" fill="none" stroke="${CLASS_COLOR.connectivity}" stroke-width="1.6"><title>未连接 ${esc(o.net)}（该网络被拆成 ${o.parts} 段）</title></rect>`);
    }
  }

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="板图与判词分布">
  <rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff" />
  ${layers.join('\n  ')}
</svg>`;
}

/** 分类计数（含非几何类） */
export function classCounts(verdict) {
  const counts = {};
  for (const c of CLASS_ORDER) counts[c] = 0;
  for (const it of verdict?.items ?? []) {
    if (it.cls in counts) counts[it.cls] += 1;
    else counts[it.cls] = (counts[it.cls] ?? 0) + 1;
  }
  return counts;
}

/** 统计条（CLI 与网页共用同一句话术） */
export function statsRow(verdict, conn) {
  const n = classCounts(verdict);
  const stat = (label, value, color) => `<div class="stat"><span class="dot" style="background:${color}"></span><b>${value}</b> ${esc(label)}</div>`;
  return [
    stat('真实短路', n['real-short'], CLASS_COLOR['real-short']),
    stat('间距不足', n['real-clearance'], CLASS_COLOR['real-clearance']),
    stat('板边间距不足', n['board-edge'], CLASS_COLOR['board-edge']),
    stat('同网接触（可豁免）', n['same-net-contact'], CLASS_COLOR['same-net-contact']),
    stat('引擎噪声（可豁免）', n['engine-noise'], CLASS_COLOR['engine-noise']),
    stat('未裁定', n.unexplained, CLASS_COLOR.unexplained),
    stat('未连接网络', conn?.summary?.openNets ?? 0, CLASS_COLOR.connectivity),
  ].join('\n    ');
}

/**
 * 未连接网络的断口表（F69/F71）：光说"断了"没用，要说清**是哪一种断法、差多少、往哪挪**。
 *
 * 三列信息缺一不可：
 *   · 机制 —— 差一步 / 路线断了 / 铜皮没盖到 / 根本没布，修法完全不同
 *   · 净间距 + 方向 —— 几何下界，不是"改完就合规"
 *   · 微缝标记 —— 净间距 < 0.05 mm 时提示"更像数据自身的缝隙"，别让人去改一个改不动的东西
 */
export function opensTable(opens, { limit = 40 } = {}) {
  if (!opens?.length) return '<p class="muted">没有未连接网络。</p>';
  const sorted = [...opens].sort((a, b) => (b.prims ?? 0) - (a.prims ?? 0));
  const rows = sorted.slice(0, limit).map((o) => {
    const g = o.gap ?? {};
    const gap = g.gapMm === null || g.gapMm === undefined ? '同层无可比形状对' : `${g.gapMm} mm`;
    const fx = g.fix
      ? `${g.fix.mm} mm　<span class="muted">(${g.fix.from.x}, ${g.fix.from.y}) → (${g.fix.toward.x}, ${g.fix.toward.y})</span>`
        + (g.fix.actionable ? '' : ' <b>·微缝</b>')
      : '<span class="muted">—</span>';
    return `<tr>
      <td class="mono">${esc(o.net)}</td>
      <td>${esc(o.parts)} 段 / ${esc(o.prims)} 图元</td>
      <td>${esc(g.verdict ?? '')}</td>
      <td>${g.mechanism ? `<span class="mono">${esc(g.mechanism)}</span><br><span class="muted">${esc(g.mechanismNote ?? '')}</span>` : '<span class="muted">—</span>'}</td>
      <td class="mono">${gap}</td>
      <td class="mono">${fx}</td>
      <td class="mono">${g.where ? `${g.where.x}, ${g.where.y}` : ''}</td>
    </tr>`;
  }).join('\n');
  const more = sorted.length > limit ? `<p class="note">仅列出前 ${limit} 条（共 ${sorted.length} 条）。</p>` : '';
  return `<table>
  <thead><tr><th>网络</th><th>规模</th><th>类别</th><th>断口机制</th><th>净间距</th><th>修复方向（几何下界）</th><th>位置 (mm)</th></tr></thead>
  <tbody>${rows}</tbody>
</table>${more}`;
}

/** 断口机制分布 + 修复建议里有多少是可执行的（F71） */
export function mechanismSummary(conn) {
  const m = conn?.summary?.openMechanisms ?? {};
  const list = Object.entries(m).sort((a, b) => b[1] - a[1]);
  if (!list.length) return '';
  const fixable = (conn?.opens ?? []).filter((o) => o.gap?.fix);
  const micro = fixable.filter((o) => !o.gap.fix.actionable).length;
  const legend = {
    'track-endpoint': '走线端点差一步没够到',
    'track-interior': '走线从焊盘旁边路过',
    'via-standoff': '同网过孔没接触',
    'pad-to-pad': '同网焊盘之间没铜',
    'no-wire-on-net': '整组只有焊盘（真没布）',
    'track-via-gap': '走线没够到过孔',
    'route-break': '走线中间断了一处',
    'via-via-gap': '同网过孔互不相连',
    'pour-split': '同网铜皮被切成两岛',
    'pour-unreached': '铜皮没覆盖到（辐条/边界）',
    'pour-antipad': '铜皮把焊盘圈在洞里（辐条没连）',
  };
  const chips = list.map(([k, v]) => {
    const base = k.split(':')[0];
    const tip = legend[base] ?? '未分类';
    return `<span class="chip mono" title="${esc(tip)}">${esc(k)} <b>${v}</b></span>`;
  }).join(' ');
  return `<p class="note">断口机制：${chips}</p>
  <p class="note">${micro
    ? `能给修复方向 ${fixable.length} 条，其中 ${micro} 条净间距 &lt; 0.05 mm（标 ·微缝：低于工艺可执行尺度，更像数据自身的缝隙）`
    : `能给修复方向 ${fixable.length} 条，净间距都不低于 0.05 mm`}</p>`;
}

/** 违规明细表（真实违规优先，可折叠） */
export function itemsTable(items, { limit = 200 } = {}) {
  if (!items?.length) return '<p class="muted">没有判词条目。</p>';
  const weight = { 'real-short': 0, 'real-clearance': 1, 'board-edge': 2, unexplained: 3, 'same-net-contact': 4, 'engine-noise': 5 };
  const sorted = [...items].sort((a, b) => (weight[a.cls] ?? 9) - (weight[b.cls] ?? 9));
  const rows = sorted.slice(0, limit).map((it) => {
    const p = it.positionMm ?? {};
    const pair = it.primA
      ? `${esc(it.primA.kind)}#${esc(it.primA.uid)}<span class="muted">(${esc(it.primA.net || '-')})</span> × ${esc(it.primB.kind)}#${esc(it.primB.uid)}<span class="muted">(${esc(it.primB.net || '-')})</span>`
      : '<span class="muted">—</span>';
    return `<tr>
      <td><span class="dot" style="background:${CLASS_COLOR[it.cls] ?? '#000'}"></span> ${esc(it.cls)}</td>
      <td class="mono">${esc(p.x ?? '')}, ${esc(p.y ?? '')}</td>
      <td class="mono">${pair}</td>
      <td>${esc(it.evidence ?? '')}</td>
    </tr>`;
  }).join('\n');
  const more = sorted.length > limit ? `<p class="note">仅列出前 ${limit} 条（共 ${sorted.length} 条）。完整数据在 <code>verdict.json</code>。</p>` : '';
  return `<table>
  <thead><tr><th>类别</th><th>坐标 (mm)</th><th>图元对</th><th>证据</th></tr></thead>
  <tbody>${rows}</tbody>
</table>${more}`;
}

/** 页面外壳 */
export function htmlShell({ title, body, subtitle = '' }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header class="top">
  <h1>${esc(title)}</h1>
  ${subtitle ? `<div class="sub">${subtitle}</div>` : ''}
</header>
${body}
</body>
</html>`;
}

/**
 * @param {any} ir
 * @param {any} verdict  可选
 * @param {any} conn     可选
 * @param {{title?:string, width?:number, height?:number}} [opts]
 * @returns {string} 完整 HTML
 */
export function buildHtmlReport(ir, verdict, conn, opts = {}) {
  const title = opts.title ?? `${ir.project ?? 'PCB'} · 判词归因报告`;
  const subtitle = [
    `工程 ${esc(ir.project ?? '')}`,
    `图元 ${(ir.prims ?? []).length}`,
    `网络 ${(ir.nets ?? []).length}`,
    `判词 ${(verdict?.items ?? []).length}`,
    verdict ? `真实违规 <b>${verdict.realCount}</b>` : '',
    conn ? `连通体 ${conn.summary.components} · 短路 ${conn.summary.shorts}` : '',
  ].filter(Boolean).join(' · ');

  const body = `<div class="stats" style="display:flex;flex-wrap:wrap;gap:18px;padding:12px 32px 4px">
    ${statsRow(verdict, conn)}
  </div>
<main>
  <section>
    <h2>板图与判词分布<span class="hint">悬停标记看坐标与证据</span></h2>
    <div class="svgbox">${boardSvg(ir, verdict, conn, opts)}</div>
  </section>
  <section>
    <details${(conn?.opens?.length ?? 0) ? ' open' : ''}>
      <summary>未连接网络与断口机制（${(conn?.opens ?? []).length} 条）</summary>
      ${mechanismSummary(conn)}
      ${opensTable(conn?.opens ?? [])}
    </details>
  </section>
  <section>
    <details>
      <summary>逐条明细（${(verdict?.items ?? []).length} 条，按严重度排序）</summary>
      ${itemsTable(verdict?.items ?? [])}
    </details>
  </section>
  <section>
    <p class="note">本报告由 <code>copperledger report</code> 生成，单文件、零外部依赖。
    灰点为可豁免项（同网接触 / 引擎噪声），红点为真实违规，黄点为未裁定。</p>
  </section>
</main>
<footer>copperledger · 判词归因与对账</footer>`;

  return htmlShell({ title, body, subtitle });
}