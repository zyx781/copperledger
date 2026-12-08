/**
 * HTML 报告：把判词画在板子上。
 *
 * 目标只有一个——**评委打开就能看懂哪里有问题**，不需要装任何东西。
 * 所以：单文件、零外部资源、内联 SVG、不需要 JS 也能看。
 *
 * 颜色约定（跟 CLI 输出一致，避免两套语言）：
 *   红   real-short / real-clearance   —— 真实违规，必须处理
 *   灰   same-net-contact / engine-noise —— 可豁免
 *   橙   电气硬伤（隔离不足 / 载流超限）
 *   蓝   连通性（未连接 / 短路连通体）
 *   黄   unexplained —— 未裁定
 */

const CLASS_COLOR = {
  'real-short': '#dc2626',
  'real-clearance': '#ea580c',
  'same-net-contact': '#9ca3af',
  'engine-noise': '#6b7280',
  unexplained: '#eab308',
  connectivity: '#2563eb',
  'netlist-mismatch': '#7c3aed',
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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

/**
 * @param {any} ir
 * @param {any} verdict  可选
 * @param {any} conn     可选
 * @param {{title?:string, width?:number, height?:number}} [opts]
 * @returns {string} 完整 HTML
 */
export function buildHtmlReport(ir, verdict, conn, opts = {}) {
  const W = opts.width ?? 1100;
  const H = opts.height ?? 760;

  const outlinePolys = (ir.outline?.polys?.length ? ir.outline.polys : (ir.outline?.poly ? [ir.outline.poly] : []));
  const outline = outlinePolys[0] ?? null;
  let bbox = null;
  if (outlinePolys.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const poly of outlinePolys) {
      for (const p of poly) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
    }
    bbox = { minX, minY, maxX, maxY };
  } else {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of ir.prims ?? []) {
      const pts = p.kind === 'track' ? p.points : p.kind === 'pad' || p.kind === 'via' ? [{ x: p.x, y: p.y }] : [];
      for (const q of pts) {
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
        minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
    }
    bbox = Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  }
  const P = makeProjector(bbox, W, H);

  const layers = [];
  const sw = Math.max(1, (W / (bbox.maxX - bbox.minX || 1)) * 0.08);

  // 走线（按层淡色）
  for (const p of ir.prims ?? []) {
    if (p.kind !== 'track' || !p.points || p.points.length < 2) continue;
    const a = P(p.points[0]);
    const b = P(p.points[p.points.length - 1]);
    const inner = (p.layerIds ?? [])[0] !== 1;
    layers.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${inner ? '#93c5fd' : '#1d4ed8'}" stroke-width="${sw.toFixed(2)}" opacity="0.35" />`);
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
  const itemCounts = {};
  for (const it of verdict?.items ?? []) {
    const p = it.positionMm;
    if (!p) continue;
    const c = P(p);
    const color = CLASS_COLOR[it.cls] ?? '#000';
    const r = it.cls === 'real-short' ? 6 : it.cls === 'real-clearance' ? 5 : 3.5;
    const op = it.cls === 'same-net-contact' || it.cls === 'engine-noise' ? 0.45 : 0.95;
    layers.push(`<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${color}" fill-opacity="${op}" stroke="#fff" stroke-width="0.8"><title>${esc(it.cls)} ${esc(it.errorType ?? '')} @${p.x},${p.y}\n${esc(it.evidence ?? '')}</title></circle>`);
    itemCounts[it.cls] = (itemCounts[it.cls] ?? 0) + 1;
  }

  // 连通性：未连接网络的位置
  for (const o of conn?.opens ?? []) {
    for (const c of o.components ?? []) {
      const q = P(c.position);
      layers.push(`<rect x="${(q.x - 4).toFixed(1)}" y="${(q.y - 4).toFixed(1)}" width="8" height="8" fill="none" stroke="${CLASS_COLOR.connectivity}" stroke-width="1.6"><title>未连接 ${esc(o.net)}（该网络被拆成 ${o.parts} 段）</title></rect>`);
    }
  }

  const stat = (label, value, color) => `<div class="stat"><span class="dot" style="background:${color}"></span><b>${value}</b> ${esc(label)}</div>`;

  const legend = `
    ${stat('真实短路', itemCounts['real-short'] ?? 0, CLASS_COLOR['real-short'])}
    ${stat('间距不足', itemCounts['real-clearance'] ?? 0, CLASS_COLOR['real-clearance'])}
    ${stat('同网接触（可豁免）', itemCounts['same-net-contact'] ?? 0, CLASS_COLOR['same-net-contact'])}
    ${stat('引擎噪声（可豁免）', itemCounts['engine-noise'] ?? 0, CLASS_COLOR['engine-noise'])}
    ${stat('未裁定', itemCounts.unexplained ?? 0, CLASS_COLOR.unexplained)}
    ${stat('未连接网络', conn?.summary?.openNets ?? 0, CLASS_COLOR.connectivity)}
  `;

  const title = opts.title ?? `${ir.project ?? 'PCB'} · 判词归因报告`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; font: 14px/1.6 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #111827; background: #f9fafb; }
  header { padding: 20px 28px 8px; }
  h1 { font-size: 19px; margin: 0 0 4px; }
  .sub { color: #6b7280; font-size: 13px; }
  .stats { display: flex; flex-wrap: wrap; gap: 18px; padding: 12px 28px 4px; }
  .stat { display: flex; align-items: center; gap: 7px; font-size: 13px; }
  .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
  .wrap { padding: 8px 20px 28px; }
  svg { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; width: 100%; height: auto; }
  footer { padding: 0 28px 28px; color: #6b7280; font-size: 12px; }
  code { background: #f3f4f6; padding: 1px 5px; border-radius: 4px; }
</style>
</head>
<body>
<header>
  <h1>${esc(title)}</h1>
  <div class="sub">
    工程 ${esc(ir.project ?? '')} ·
    图元 ${(ir.prims ?? []).length} ·
    网络 ${(ir.nets ?? []).length} ·
    判词 ${(verdict?.items ?? []).length}
    ${verdict ? ` · 真实违规 <b>${verdict.realCount}</b>` : ''}
    ${conn ? ` · 连通体 ${conn.summary.components} · 短路 ${conn.summary.shorts}` : ''}
  </div>
</header>
<div class="stats">${legend}</div>
<div class="wrap">
<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff" />
  ${layers.join('\n  ')}
</svg>
</div>
<footer>
  鼠标悬停标记可看逐条证据。本报告由 <code>copperledger report</code> 生成，单文件、零外部依赖。
  灰色为可豁免项（同网接触 / 引擎噪声），红色为真实违规。
</footer>
</body>
</html>`;
}