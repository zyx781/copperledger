/**
 * 静态站点：把全部案例渲染成"能直接双击打开"的网页。
 *
 * 为什么要有它：`verdict` / `conn` / `cases` 的输出都是终端文本，
 * 评审、同事、未来的自己都不该靠滚终端来"看数据"。这里把同一批数字
 * 画成板图缩略图、分类堆叠条、案例×类别矩阵和逐条明细表。
 *
 * 约束（跟报告页一致）：纯静态、单页自包含、零外部资源、
 * 不需要 JS 才能看；不引入图表库，SVG 由本文件手写生成。
 */

import { CLASS_ORDER, CLASS_LABEL, CLASS_COLOR, boardSvg, itemsTable, htmlShell, esc } from './html.js';

/** 非几何类单独放一行，避免和几何判词混着比大小 */
export const GEOMETRIC = ['real-short', 'real-clearance', 'board-edge', 'same-net-contact', 'engine-noise', 'unexplained'];
export const NON_GEOMETRIC = ['connectivity', 'netlist-mismatch'];

/** @param {Record<string,number>} counts */
function totalOf(counts) {
  return Object.values(counts ?? {}).reduce((n, v) => n + (Number(v) || 0), 0);
}

/**
 * 横向堆叠条：每行一个对象（案例），每段一个类别。
 *
 * @param {{label:string, counts:Record<string,number>, href?:string, note?:string}[]} rows
 * @param {{labelW?:number, barW?:number, barH?:number, gap?:number, classes?:string[]}} [opts]
 */
export function stackedBars(rows, opts = {}) {
  const labelW = opts.labelW ?? 168;
  const barW = opts.barW ?? 520;
  const barH = opts.barH ?? 16;
  const gap = opts.gap ?? 14;
  // 默认只画几何五类：把 400 多条"未连接"混进同一条里，真实违规那几段
  // 会被压成 1 像素——图就白画了。非几何判词单独用文字交代。
  const classes = opts.classes ?? GEOMETRIC;
  const H = rows.length * (barH + gap) + 8;
  const W = labelW + barW + 92;
  const out = [];

  rows.forEach((row, i) => {
    const y = i * (barH + gap) + 4;
    const total = classes.reduce((n, c) => n + (row.counts[c] ?? 0), 0);
    const nonGeo = NON_GEOMETRIC.reduce((n, c) => n + (row.counts[c] ?? 0), 0);
    const label = row.href
      ? `<a href="${esc(row.href)}"><text x="0" y="${y + barH - 3}" font-size="12.5" fill="#1d4ed8">${esc(row.label)}</text></a>`
      : `<text x="0" y="${y + barH - 3}" font-size="12.5" fill="#111827">${esc(row.label)}</text>`;
    out.push(label);
    let x = labelW;
    if (!total) {
      out.push(`<rect x="${labelW}" y="${y}" width="${barW}" height="${barH}" fill="#f3f4f6" rx="3" />`);
      out.push(`<text x="${labelW + 8}" y="${y + barH - 3.5}" font-size="11.5" fill="#9ca3af">没有几何判词${nonGeo ? `（另有 ${nonGeo} 条非几何）` : ''}</text>`);
    } else {
      for (const cls of classes) {
        const n = row.counts[cls] ?? 0;
        if (!n) continue;
        const w = (n / total) * barW;
        out.push(`<rect x="${x.toFixed(1)}" y="${y}" width="${Math.max(w, 1.2).toFixed(1)}" height="${barH}" fill="${CLASS_COLOR[cls] ?? '#000'}" fill-opacity="0.9" rx="2"><title>${esc(row.label)} · ${esc(CLASS_LABEL[cls] ?? cls)}：${n} 条（占 ${(n / total * 100).toFixed(1)}%）</title></rect>`);
        if (w > 26) {
          out.push(`<text x="${(x + w / 2).toFixed(1)}" y="${y + barH - 3.5}" font-size="10.5" fill="#fff" text-anchor="middle">${n}</text>`);
        }
        x += w;
      }
    }
    out.push(`<text x="${(labelW + barW + 8).toFixed(1)}" y="${y + barH - 3}" font-size="11.5" fill="#6b7280">${total ? total + ' 条' : ''}</text>`);
    if (nonGeo && total) {
      out.push(`<text x="${labelW}" y="${y + barH + 10}" font-size="10.5" fill="#9ca3af">另有 ${nonGeo} 条非几何判词（连通性 / 网表不一致），本工具只统计不裁定</text>`);
    }
  });

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="几何判词分类堆叠条">
  ${out.join('\n  ')}
</svg>`;
}

/** 图例 */
export function legend(classes = CLASS_ORDER) {
  return `<div class="legend">${classes.map((c) => `<span class="item"><span class="dot" style="background:${CLASS_COLOR[c] ?? '#000'}"></span>${esc(CLASS_LABEL[c] ?? c)}</span>`).join('')}</div>`;
}

/** KPI 卡 */
function kpi(list) {
  return `<div class="grid kpi">${list.map((it) => `<div class="card">
  <div class="n">${it.value}${it.unit ? `<small>${esc(it.unit)}</small>` : ''}</div>
  <div class="l">${esc(it.label)}</div>
</div>`).join('\n')}</div>`;
}

/**
 * 案例 × 类别 矩阵：数字 + 热力底色，一眼看出哪个案例的哪一类最多。
 * @param {{name:string, slug:string, counts:Record<string,number>}[]} rows
 */
export function caseMatrix(rows) {
  const max = Math.max(1, ...rows.flatMap((r) => CLASS_ORDER.map((c) => r.counts[c] ?? 0)));
  const head = `<tr><th>案例</th>${GEOMETRIC.map((c) => `<th title="${esc(CLASS_LABEL[c])}">${esc(CLASS_LABEL[c])}</th>`).join('')}<th>非几何</th><th class="num">合计</th></tr>`;
  const body = rows.map((r) => {
    const nonGeo = NON_GEOMETRIC.reduce((n, c) => n + (r.counts[c] ?? 0), 0);
    const cells = GEOMETRIC.map((c) => {
      const n = r.counts[c] ?? 0;
      const alpha = n ? 0.12 + 0.6 * (n / max) : 0;
      const style = n ? `background:${CLASS_COLOR[c]}${Math.round(alpha * 255).toString(16).padStart(2, '0')}` : '';
      return `<td class="num" style="${style}">${n || '<span class="muted">0</span>'}</td>`;
    }).join('');
    return `<tr>
      <td><a href="${esc(r.slug)}.html">${esc(r.name)}</a></td>
      ${cells}
      <td class="num muted">${nonGeo}</td>
      <td class="num"><b>${totalOf(r.counts)}</b></td>
    </tr>`;
  }).join('\n');
  return `<table>
  <thead>${head}</thead>
  <tbody>${body}</tbody>
</table>`;
}

/**
 * 首页：总览 KPI + 每案例卡片（含板图缩略图）+ 矩阵 + 图例。
 *
 * @param {{title:string, generatedAt:string, items:any[], assertions:{passed:number,total:number}, notes?:string[]}} p
 */
export function buildIndex(p) {
  const { items } = p;
  const sum = (key) => items.reduce((n, it) => n + (it.counts[key] ?? 0), 0);
  const realTotal = sum('real-short') + sum('real-clearance');
  const geoTotal = GEOMETRIC.reduce((n, c) => n + sum(c), 0);
  const nonGeoTotal = NON_GEOMETRIC.reduce((n, c) => n + sum(c), 0);

  const kpis = kpi([
    { value: items.length, label: '案例（全部离线可跑）' },
    { value: `${p.assertions.passed}/${p.assertions.total}`, label: '期望值断言通过' },
    { value: geoTotal, label: '几何判词（本工具裁定的）' },
    { value: realTotal, label: '真实违规（必须处理）' },
    { value: sum('unexplained'), label: '未裁定（不豁免、不放行）' },
    { value: nonGeoTotal, label: '非几何判词（另行裁决）' },
  ]);

  const cards = items.map((it) => {
    const real = (it.counts['real-short'] ?? 0) + (it.counts['real-clearance'] ?? 0);
    const geo = GEOMETRIC.reduce((n, c) => n + (it.counts[c] ?? 0), 0);
    const nonGeo = NON_GEOMETRIC.reduce((n, c) => n + (it.counts[c] ?? 0), 0);
    const passed = (it.checks ?? []).filter((c) => c.ok).length;
    const thumb = it.ir ? boardSvg(it.ir, it.verdict, null, { width: 420, height: 260, mode: 'thumb' }) : '';
    return `<div class="card casecard">
  <h3><a href="${esc(it.slug)}.html">${esc(it.name)}</a></h3>
  <div class="meta">${esc(it.title ?? '')}</div>
  ${thumb ? `<div class="svgbox" style="padding:4px;margin-bottom:10px">${thumb}</div>` : ''}
  <div class="rows">
    <span>几何判词</span><b>${geo}</b>
    <span>真实违规</span><b style="color:${real ? '#dc2626' : '#16a34a'}">${real}</b>
    <span>未裁定</span><b>${it.counts.unexplained ?? 0}</b>
    <span>非几何判词</span><b class="muted">${nonGeo}</b>
    <span>短路 / 未连接网络</span><b>${it.conn?.summary?.shorts ?? '—'} / ${it.conn?.summary?.openNets ?? '—'}</b>
    <span>断言</span><b>${passed}/${(it.checks ?? []).length}</b>
  </div>
  <span class="pill ${it.ok ? 'ok' : 'bad'}">${it.ok ? '期望值全部满足' : '有断言未满足'}</span>
</div>`;
  }).join('\n');

  const body = `<main>
  <section>${kpis}</section>
  <section>
    <h2>全部案例的判词构成<span class="hint">每一段是一个类别，长度 = 该案例的判词条数</span></h2>
    <div class="card" style="padding:12px 14px">
      ${stackedBars(items.map((it) => ({ label: it.name, counts: it.counts, href: `${it.slug}.html` })))}
      <div style="margin-top:12px">${legend()}</div>
      <p class="note">"连通性"与"网表不一致"是引擎给出的非几何判词：本工具只统计、不裁定，见每个案例详情页的分类说明。</p>
    </div>
  </section>
  <section>
    <h2>案例 × 类别<span class="hint">底色越深 = 条数越多</span></h2>
    <div class="card">${caseMatrix(items)}</div>
  </section>
  <section>
    <h2>案例</h2>
    <div class="grid cards">${cards}</div>
  </section>
  ${(p.notes ?? []).length ? `<section><h2>读这张网页要知道的三件事</h2><div class="card"><ul style="margin:0;padding-left:20px">${p.notes.map((n) => `<li>${n}</li>`).join('')}</ul></div></section>` : ''}
</main>
<footer>生成于 ${esc(p.generatedAt)} · 由 <code>copperledger site</code> 从仓库里的案例数据生成 ·
数字与 <code>copperledger cases</code> 同源，不手写</footer>`;

  return htmlShell({ title: p.title, body, subtitle: '把 DRC 判词分成"该改的 / 不用管的 / 看不懂的"三类，并证明修复没有引入回归。下表全部由案例数据现算。' });
}

/**
 * 单个案例详情页。
 *
 * @param {any} it
 */
export function buildCasePage(it) {
  const rows = [];
  if (it.ir) rows.push(`<span class="tag">图元 ${(it.ir.prims ?? []).length}</span><span class="tag">网络 ${(it.ir.nets ?? []).length}</span>`);

  const checks = (it.checks ?? []).map((c) => `<tr>
    <td>${c.ok ? '<span class="pill ok">ok</span>' : '<span class="pill bad">FAIL</span>'}</td>
    <td>${esc(c.name)}</td>
    <td class="mono">${esc(c.detail ?? '')}</td>
  </tr>`).join('\n');

  const extra = [];
  if (it.elec) {
    extra.push(`<section>
    <h2>电气：电源域隔离<span class="hint">域与要求距离由配置声明，工具不推断</span></h2>
    <div class="card"><table><thead><tr><th>域对</th><th class="num">最近距离</th><th class="num">要求</th><th>结论</th></tr></thead><tbody>
    ${(it.elec.isolation ?? []).map((r) => `<tr><td>${esc(r.domains.join(' ↔ '))}</td><td class="num">${r.minDistanceMm ?? '—'} mm</td><td class="num">${r.requiredMm ?? '—'} mm</td><td>${r.verdict === 'ok' ? '<span class="pill ok">ok</span>' : `<span class="pill bad">${esc(r.verdict)}</span>`}</td></tr>`).join('\n')}
    </tbody></table>
    ${(it.elec.breaches ?? []).length ? `<p class="note">跨域直连 ${it.elec.breaches.length} 处（含经第三方铜的传递短接）。</p>` : ''}
    </div>
  </section>`);
  }
  if (it.current) {
    extra.push(`<section>
    <h2>载流（IPC-2221 温升估算）</h2>
    <div class="card"><table><thead><tr><th>网络</th><th class="num">电流</th><th class="num">温升</th><th class="num">允许</th><th>结论</th></tr></thead><tbody>
    ${(it.current.results ?? []).map((r) => `<tr><td>${esc(r.net)}</td><td class="num">${r.currentA ?? '—'} A</td><td class="num">${r.riseC ?? 'n/a'} ℃</td><td class="num">${r.allowRiseC ?? '—'} ℃</td><td>${r.verdict === 'ok' ? '<span class="pill ok">ok</span>' : `<span class="pill bad">${esc(r.verdict)}</span>`}</td></tr>`).join('\n')}
    </tbody></table></div>
  </section>`);
  }
  if (it.reconcile) {
    const cov = it.reconcile.crossCheck?.coverage;
    extra.push(`<section>
    <h2>制造对账（版图 ↔ Gerber）<span class="hint">你在版图里判成两个网络的铜，厂里会不会连成一体</span></h2>
    <div class="card">
      <p><span class="pill ${it.reconcile.verdict === 'pass' ? 'ok' : 'bad'}">${esc(it.reconcile.verdict)}</span>
      ${cov ? ` · 覆盖率 <b>${(cov.coverage * 100).toFixed(3)}%</b>（${cov.irPrimsChecked} 图元 / ${cov.samples} 采样点）` : ''}</p>
      <table><thead><tr><th>结果</th><th>检查项</th><th>说明</th></tr></thead><tbody>
      ${(it.reconcile.checks ?? []).map((c) => `<tr><td>${c.ok ? '<span class="pill ok">ok</span>' : '<span class="pill bad">FAIL</span>'}</td><td>${esc(c.name)}</td><td class="mono">${esc(c.detail ?? '')}</td></tr>`).join('\n')}
      </tbody></table>
    </div>
  </section>`);
  }

  const body = `<main>
  <p><a href="index.html">← 返回总览</a></p>
  <section>${kpi([
      { value: totalOf(it.counts), label: '判词条数' },
      { value: (it.counts['real-short'] ?? 0) + (it.counts['real-clearance'] ?? 0), label: '真实违规' },
      { value: it.counts.unexplained ?? 0, label: '未裁定' },
      { value: it.conn?.summary?.shorts ?? '—', label: '连通短路' },
      { value: it.conn?.summary?.openNets ?? '—', label: '未连接网络' },
      { value: `${(it.checks ?? []).filter((c) => c.ok).length}/${(it.checks ?? []).length}`, label: '本案例断言' },
    ])}</section>
  <section>
    <h2>判词构成</h2>
    <div class="card" style="padding:12px 14px">
      ${stackedBars([{ label: it.name, counts: it.counts }], { labelW: 130, barW: 640 })}
      <div style="margin-top:10px">${legend()}</div>
    </div>
  </section>
  ${it.ir ? `<section>
    <h2>板图与判词分布<span class="hint">悬停标记看坐标与证据；蓝框是未连接网络的分段位置</span></h2>
    <div class="svgbox">${boardSvg(it.ir, it.verdict, it.conn, { width: 1000, height: 700 })}</div>
    <p class="note">图上只标几何判词（${GEOMETRIC.reduce((n, c) => n + (it.counts[c] ?? 0), 0)} 条）。
    ${NON_GEOMETRIC.reduce((n, c) => n + (it.counts[c] ?? 0), 0)} 条连通性 / 网表判词不画点——
    它们是"某个焊盘没连上"这类逐点条目，画出来会把真正的几何问题盖掉，逐条见下方明细表。</p>
  </section>` : ''}
  <section>
    <details>
      <summary>逐条判词明细（${(it.verdict?.items ?? []).length} 条，按严重度排序）</summary>
      ${itemsTable(it.verdict?.items ?? [])}
    </details>
  </section>
  ${extra.join('\n')}
  <section>
    <details ${it.ok ? '' : 'open'}>
      <summary>期望值断言（${(it.checks ?? []).filter((c) => c.ok).length}/${(it.checks ?? []).length}）</summary>
      <table><thead><tr><th>结果</th><th>断言</th><th>详情</th></tr></thead><tbody>${checks}</tbody></table>
    </details>
  </section>
</main>
<footer>${rows.join(' ')} · 由 <code>copperledger site</code> 生成</footer>`;

  return htmlShell({
    title: `${it.name} · ${it.title ?? '案例'}`,
    body,
    subtitle: `${esc(it.title ?? '')} · ${it.ok ? '期望值全部满足' : '有断言未满足'}`,
  });
}

/**
 * 生成整站：返回 [{path, html}]，由 CLI 落盘。
 *
 * @param {{title:string, generatedAt:string, items:any[], assertions:{passed:number,total:number}, notes?:string[]}} p
 * @returns {{path:string, html:string}[]}
 */
export function buildSite(p) {
  const files = [{ path: 'index.html', html: buildIndex(p) }];
  for (const it of p.items) files.push({ path: `${it.slug}.html`, html: buildCasePage(it) });
  return files;
}