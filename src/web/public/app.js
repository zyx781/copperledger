/**
 * 判词工作台前端。
 *
 * 数据只有一个来源：`/api/analyze` 返回的视图模型（服务端用 classifyViolations +
 * buildConnectivity 现算）。这里**不做任何判定计算**，只负责画、筛、选中、导出——
 * 界面上任何一个数字都必须能在返回的 JSON 里找到同一份。
 */

import { drawReview, mountReview } from './power-panel.js';
let pickPower;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 与 CLI / 报告 / 站点同一套类别与配色（src/report/style.js） */
const REAL = ['real-short', 'real-clearance', 'hole-spacing', 'board-edge'];
const PENDING = ['spacing-review', 'unexplained'];
const WAIVABLE = ['same-net-contact', 'engine-noise'];
const GEOMETRIC = [...REAL, ...PENDING, ...WAIVABLE];
const CLASSES = [...GEOMETRIC, 'connectivity', 'netlist-mismatch', 'constraint-review'];
const COLORS = {
  'real-short': '#dc2626',
  'real-clearance': '#ea580c',
  'hole-spacing': '#a21caf',
  'board-edge': '#be185d',
  'same-net-contact': '#9ca3af',
  'engine-noise': '#6b7280',
  'unexplained': '#eab308',
  'spacing-review': '#b45309',
  'connectivity': '#2563eb',
  'netlist-mismatch': '#7c3aed',
  'constraint-review': '#854d0e',
};
const LABELS = {
  'real-short': '真实短路',
  'real-clearance': '间距不足',
  'hole-spacing': '孔间距不足',
  'board-edge': '板边间距',
  'same-net-contact': '同网接触',
  'engine-noise': '引擎噪声',
  unexplained: '未裁定',
  'spacing-review': '间距已复算，待复核',
  connectivity: '连通性',
  'netlist-mismatch': '网表不一致',
  'constraint-review': '差分对或长度待核对',
};
const DECISION_TEXT = {
  contact: '实测接触（d̂ ≤ 容差）',
  violation: '已证明低于要求（d̂+ε < C）',
  safe: '已证明满足要求（d̂−ε ≥ C）',
  unresolved: '区间跨阈 / 证据不足',
};
const MECH_LABEL = {
  'track-endpoint': '走线端点差一步',
  'track-interior': '走线从焊盘旁路过',
  'via-standoff': '同网过孔没接触',
  'pad-to-pad': '同网焊盘之间没铜',
  'split-pad': '自定义焊盘内有分离铜块',
  'no-wire-on-net': '整组只有焊盘（真没布）',
  'track-via-gap': '走线没够到过孔',
  'route-break': '走线中间断了一处',
  'via-via-gap': '同网过孔互不相连',
  'pour-split': '同网铜皮被切成两岛',
  'pour-unreached': '铜皮没覆盖到',
  'pour-antipad': '铜皮把焊盘圈在洞里',
};

const state = {
  library: null,
  model: null,
  id: null,
  visibleLayers: new Set(),
  visibleClasses: new Set(GEOMETRIC),
  showOpens: true,
  showShorts: true,
  powerActive: false,
  powerIndex: -1,
  heat: true,
  selected: -1,
  selectedOpen: -1,
  hover: -1,
  query: '',
  sort: 'sev',
  timingText: '',
  regress: null,
  regressMode: 'case',
  uploadSides: { before: null, after: null },
  busy: false,
};

const el = {
  shell: $('#shell'),
  subjectName: $('.subject-name'),
  subjectMeta: $('.subject-meta'),
  caseList: $('#case-list'),
  caseCount: $('#case-count'),
  kpis: $('#kpis'),
  layerChips: $('#layer-chips'),
  classChips: $('#class-chips'),
  overlayChips: $('#overlay-chips'),
  canvas: $('#board'),
  wrap: $('#canvas-wrap'),
  tip: $('#tip'),
  empty: $('#canvas-empty'),
  zoomLevel: $('#zoom-level'),
  statusCoord: $('#status-coord'),
  statusView: $('#status-view'),
  statusVisible: $('#status-visible'),
  rows: $('#rows'),
  tableSub: $('#table-sub'),
  tableEmpty: $('#table-empty'),
  panelSel: $('#panel-sel'),
  panelOpens: $('#panel-opens'),
  panelChecks: $('#panel-checks'),
  panelRegress: $('#panel-regress'),
  panelNotes: $('#panel-notes'),
  uploadNote: $('#upload-note'),
  tabOpens: $('#tab-opens-count'),
  tabChecks: $('#tab-checks-count'),
  search: $('#search'),
  toast: $('#toast'),
};

/* ── 小工具 ───────────────────────────────────────────── */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 4) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');
const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const show = (v) => (v === null || v === undefined || v === '' ? '—' : esc(v));

function toast(msg, bad = false) {
  el.toast.textContent = msg;
  el.toast.classList.toggle('bad', bad);
  el.toast.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.toast.hidden = true; }, 2600);
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ── 画布 ─────────────────────────────────────────────── */

class BoardCanvas {
  constructor(canvas, tip) {
    this.canvas = canvas;
    this.tip = tip;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.view = { k: 1, tx: 0, ty: 0 };
    this.model = null;
    this.primByUid = new Map();
    this.layerColor = new Map();
    this.drag = null;
    this.pointer = { x: 0, y: 0 };
    this.onPick = () => {};
    this.onHover = () => {};
    this.raf = 0;

    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.pointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.pointerUp(e));
    canvas.addEventListener('pointerleave', () => { this.drag = null; this.hover = -1; this.onHover(-1); this.schedule(); });
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('dblclick', () => this.fit());
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, Math.floor(rect.width));
    this.h = Math.max(1, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    if (this.model && !this._fitted) this.fit();
    this.schedule();
  }

  setModel(model) {
    this.model = model;
    this.primByUid.clear();
    this.layerColor.clear();
    for (const l of model.layers) if (l.color) this.layerColor.set(l.id, l.color);
    for (const p of model.prims) this.primByUid.set(p.u, p);
    this._fitted = false;
    this.resize();
    this.fit();
  }

  toScreen(x, y) {
    return [x * this.view.k + this.view.tx, -y * this.view.k + this.view.ty];
  }

  toWorld(sx, sy) {
    return { x: (sx - this.view.tx) / this.view.k, y: -(sy - this.view.ty) / this.view.k };
  }

  fit() {
    const m = this.model;
    if (!m) return;
    const bb = m.bbox;
    const bw = Math.max(bb.maxX - bb.minX, 1e-6);
    const bh = Math.max(bb.maxY - bb.minY, 1e-6);
    const k = Math.min((this.w - 40) / bw, (this.h - 32) / bh);
    this.view.k = Math.max(k, 1e-4);
    const cx = (bb.minX + bb.maxX) / 2;
    const cy = (bb.minY + bb.maxY) / 2;
    this.view.tx = this.w / 2 - cx * this.view.k;
    this.view.ty = this.h / 2 + cy * this.view.k;
    this._fitted = true;
    this.schedule();
    syncZoom();
  }

  focusPoint(x, y, targetMm = 36) {
    if (!this.model) return;
    this.view.k = Math.max(0.02, this.w / Math.max(targetMm, 1));
    this.view.tx = this.w / 2 - x * this.view.k;
    this.view.ty = this.h / 2 + y * this.view.k;
    this.schedule();
    syncZoom();
  }

  zoomAt(factor, sx, sy) {
    const before = this.toWorld(sx, sy);
    this.view.k = Math.min(60, Math.max(0.01, this.view.k * factor));
    this.view.tx = sx - before.x * this.view.k;
    this.view.ty = sy + before.y * this.view.k;
    this.schedule();
    syncZoom();
  }

  wheel(e) {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const f = Math.exp(-e.deltaY * 0.0015);
    this.zoomAt(f, e.clientX - rect.left, e.clientY - rect.top);
  }

  screenOf(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  pointerDown(e) {
    const [sx, sy] = this.screenOf(e);
    this.drag = { sx, sy, tx: this.view.tx, ty: this.view.ty, moved: false };
    this.canvas.setPointerCapture?.(e.pointerId);
  }

  pointerMove(e) {
    const [sx, sy] = this.screenOf(e);
    this.pointer = { x: sx, y: sy };
    if (this.drag) {
      const dx = sx - this.drag.sx;
      const dy = sy - this.drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.drag.moved = true;
      this.view.tx = this.drag.tx + dx;
      this.view.ty = this.drag.ty + dy;
      el.wrap.classList.toggle('dragging', this.drag.moved);
      this.schedule();
    }
    const w = this.toWorld(sx, sy);
    el.statusCoord.textContent = `x ${w.x.toFixed(2)} , y ${w.y.toFixed(2)}`;
    const hit = this.pick(sx, sy);
    if (hit?.kind === 'item') {
      this.hover = hit.index;
      this.onHover(hit.index, sx, sy);
    } else {
      this.hover = -1;
      this.onHover(-1);
    }
    this.schedule();
  }

  pointerUp(e) {
    const drag = this.drag;
    this.drag = null;
    el.wrap.classList.remove('dragging');
    if (!drag || drag.moved) return;
    const [sx, sy] = this.screenOf(e);
    const hit = this.pick(sx, sy);
    if (state.powerActive && state.heat) {
      const i = this.model.power.rows.findIndex(r => {
        const [x,y] = this.toScreen(r.x,r.y);
        return Math.hypot(x-sx,y-sy) <= 10;
      });
      if (i >= 0) return pickPower(i);
    }
    if (hit?.kind === 'item') this.onPick(hit.index);
    else if (hit?.kind === 'open') this.onPick(-1, hit.index);
    else this.onPick(-2);
  }

  /** 命中检测：先判词标记，再断口方块 */
  pick(sx, sy) {
    const m = this.model;
    if (!m) return null;
    let best = null;
    for (const it of m.verdict?.items ?? []) {
      if (!itemVisible(it)) continue;
      const [x, y] = this.toScreen(it.x, it.y);
      const d = Math.hypot(x - sx, y - sy);
      if (d <= 9 && (!best || d < best.d)) best = { kind: 'item', index: it.i, d };
    }
    if (best) return best;
    if (state.showOpens && m.conn) {
      for (const o of m.conn.opens) {
        for (const s of o.segments) {
          const [x, y] = this.toScreen(s.x, s.y);
          const d = Math.hypot(x - sx, y - sy);
          if (d <= 7 && (!best || d < best.d)) best = { kind: 'open', index: o.id, d };
        }
      }
    }
    return best;
  }

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  primVisible(p) {
    if (p.l.includes(12)) return state.visibleLayers.size > 0;
    return p.l.some((l) => state.visibleLayers.has(l));
  }

  colorOf(p) {
    for (const l of p.l) {
      if (l === 12) continue;
      const c = this.layerColor.get(l);
      if (c && state.visibleLayers.has(l)) return c;
    }
    for (const l of p.l) {
      const c = this.layerColor.get(l);
      if (c) return c;
    }
    return '#64748b';
  }

  drawGrid() {
    const { ctx, w, h } = this;
    const k = this.view.k;
    const raw = 60 / k;
    const steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200];
    const step = steps.find((s) => s >= raw) ?? 500;
    const tl = this.toWorld(0, 0);
    const br = this.toWorld(w, h);
    ctx.save();
    ctx.strokeStyle = 'rgba(148,163,184,.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x0 = Math.ceil(br.x / step) * step;
    const x1 = tl.x;
    // 世界 y 向下，屏幕 y 向上：从 toWorld(0,h) 走到 toWorld(0,0)
    const yTop = this.toWorld(0, 0).y;
    const yBot = this.toWorld(0, h).y;
    for (let x = Math.ceil(x1 / step) * step; x <= x0; x += step) {
      const [sx] = this.toScreen(x, 0);
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
    }
    for (let y = Math.ceil(yBot / step) * step; y <= yTop; y += step) {
      const [, sy] = this.toScreen(0, y);
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * 画一个焊盘的路径。
   *
   * 这里有一个**必须分清**的区别（曾经写错，导致自定义焊盘跟着缩放漂移）：
   *   · RECT / OVAL / 圆角矩形：坐标是**相对焊盘中心**的，要先 translate 到 (x,y) 再转；
   *   · POLYGON 焊盘：`polyAbsoluteMm` 是**绝对坐标且已含旋转**，画的时候直接投到屏幕，
   *     既不能再 translate，也不能再 rotate——否则会被平移/旋转两遍，缩放时越飘越远。
   *
   * 冒烟里有一条像素级断言守这个约定（`test` 不跑，见 docs/ui.md 的"踩过的坑"）。
   */
  padPath(p) {
    const ctx = this.ctx;
    const g = p.g;
    ctx.beginPath();
    if (g.s === 'poly' && g.ring) {
      g.ring.forEach(([x, y], i) => {
        const [px, py] = this.toScreen(x, y);
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      });
      ctx.closePath();
      return;
    }
    const [sx, sy] = this.toScreen(p.x, p.y);
    const k = this.view.k;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-(g.rot || 0) * Math.PI / 180);
    const pw = Math.max(g.w * k, 0.7);
    const ph = Math.max(g.h * k, 0.7);
    if (g.s === 'oval') {
      if (Math.abs(g.w - g.h) < 1e-6) ctx.arc(0, 0, pw / 2, 0, Math.PI * 2);
      else if (ctx.roundRect) ctx.roundRect(-pw / 2, -ph / 2, pw, ph, Math.min(pw, ph) / 2);
      else ctx.rect(-pw / 2, -ph / 2, pw, ph);
    } else if (g.s === 'roundrect' && ctx.roundRect) {
      ctx.roundRect(-pw / 2, -ph / 2, pw, ph, Math.min(Math.max(g.r * k, 0), Math.min(pw, ph) / 2));
    } else {
      ctx.rect(-pw / 2, -ph / 2, pw, ph);
    }
    // 路径在构建时已经按当时的 CTM 落到设备坐标，restore 之后再 fill/stroke 不会变形
    ctx.restore();
  }

  draw() {
    const { ctx, w, h, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const m = this.model;
    if (!m) return;
    this.drawGrid();

    const k = this.view.k;

    // 覆铜：先画（在最底层），洞用 evenodd 留空
    for (const p of m.prims) {
      if (p.t !== 'pour' || !p.rings || !this.primVisible(p)) continue;
      const color = this.colorOf(p);
      ctx.beginPath();
      for (const ring of p.rings) {
        ring.forEach(([x, y], i) => {
          const [sx, sy] = this.toScreen(x, y);
          if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
        });
        ctx.closePath();
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.13;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = p.edgeWidth ? Math.max(0.8, p.edgeWidth * k) : 0.8;
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Canvas 一次 stroke 只能有一种线宽，按颜色和实际宽度分桶。
    const byColor = new Map();
    for (const p of m.prims) {
      if (!p.pts || !this.primVisible(p)) continue;
      const c = this.colorOf(p);
      const key = c + ':' + p.w;
      if (!byColor.has(key)) byColor.set(key, []);
      byColor.get(key).push(p);
    }
    for (const list of byColor.values()) {
      const color = this.colorOf(list[0]);
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.62;
      ctx.beginPath();
      for (const p of list) {
        ctx.lineWidth = Math.max(0.9, p.w * k);
        const pts = p.pts;
        for (let i = 1; i < pts.length; i++) {
          const [ax, ay] = this.toScreen(pts[i - 1][0], pts[i - 1][1]);
          const [bx, by] = this.toScreen(pts[i][0], pts[i][1]);
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
        }
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 焊盘
    for (const p of m.prims) {
      if (p.t !== 'pad' || !this.primVisible(p) || !p.g) continue;
      const color = this.colorOf(p);
      this.padPath(p);
      if (p.mt) {
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.5;
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      } else {
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 0.9;
        ctx.setLineDash([2, 2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.globalAlpha = 1;
    }

    // 过孔
    for (const p of m.prims) {
      if (p.t !== 'via' || !this.primVisible(p)) continue;
      const [sx, sy] = this.toScreen(p.x, p.y);
      const r = Math.max((p.d * k) / 2, 1.2);
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = this.colorOf(p);
      ctx.globalAlpha = 0.72;
      ctx.fill();
      ctx.globalAlpha = 1;
      const hr = Math.max((p.h * k) / 2, 0.5);
      if (hr > 0.8) {
        ctx.beginPath();
        ctx.arc(sx, sy, hr, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
      }
    }

    // 板框
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = 0.9;
    for (const poly of m.outline) {
      ctx.beginPath();
      poly.forEach(([x, y], i) => {
        const [sx, sy] = this.toScreen(x, y);
        if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
      });
      ctx.closePath();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 选中图元高亮
    this.drawSelectionPrims();

    // 未连接网络的分段位置
    if (state.showOpens && m.conn) {
      for (const o of m.conn.opens) {
        const hot = state.selectedOpen === o.id;
        for (const s of o.segments) {
          const [sx, sy] = this.toScreen(s.x, s.y);
          if (hot) {
            ctx.strokeStyle = '#2563eb';
            ctx.lineWidth = 2;
            ctx.strokeRect(sx - 5, sy - 5, 10, 10);
          } else {
            ctx.fillStyle = 'rgba(37,99,235,.55)';
            ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
          }
        }
      }
    }

    // 短路连通体
    if (state.showShorts && m.conn) {
      for (const s of m.conn.shorts) {
        if (typeof s.x !== 'number') continue;
        const [sx, sy] = this.toScreen(s.x, s.y);
        ctx.beginPath();
        ctx.arc(sx, sy, 9, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(220,38,38,.8)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 判词标记
    for (const it of m.verdict?.items ?? []) {
      if (!itemVisible(it)) continue;
      const [sx, sy] = this.toScreen(it.x, it.y);
      if (sx < -20 || sy < -20 || sx > w + 20 || sy > h + 20) continue;
      const base = it.cls === 'real-short' ? 7 : it.cls === 'real-clearance' ? 6 : it.cls === 'unexplained' ? 5.5 : 4.2;
      const r = state.selected === it.i ? base + 2.5 : base;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = COLORS[it.cls];
      ctx.globalAlpha = it.cls === 'same-net-contact' || it.cls === 'engine-noise' ? 0.5 : 0.95;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = state.selected === it.i ? 2.4 : 1.1;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      if (state.selected === it.i) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 5, 0, Math.PI * 2);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (state.powerActive) drawReview(this, state);
    this.drawCursorCross();
  }

  drawSelectionPrims() {
    const m = this.model;
    const it = m?.verdict?.items.find((x) => x.i === state.selected);
    if (!it) return;
    const { ctx } = this;
    const k = this.view.k;
    for (const ref of [it.primA, it.primB]) {
      if (!ref) continue;
      const p = this.primByUid.get(ref.uid);
      if (!p) continue;
      ctx.save();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.95;
      if (p.pts) {
        ctx.beginPath();
        p.pts.forEach(([x, y], i) => {
          const [sx, sy] = this.toScreen(x, y);
          if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
        });
        ctx.lineWidth = Math.max(2.2, p.w * k + 1.5);
        ctx.stroke();
      } else if (p.t === 'via') {
        const [sx, sy] = this.toScreen(p.x, p.y);
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max((p.d * k) / 2 + 2, 5), 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.t === 'pad' && p.g) {
        this.padPath(p);
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (p.t === 'pour') {
        ctx.beginPath();
        for (const ring of p.rings) {
          ring.forEach(([x, y], i) => {
            const [sx, sy] = this.toScreen(x, y);
            if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
          });
          ctx.closePath();
        }
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  drawCursorCross() {
    const it = this.model?.verdict?.items.find((x) => x.i === state.selected);
    if (!it) return;
    const { ctx, w, h } = this;
    const [sx, sy] = this.toScreen(it.x, it.y);
    ctx.save();
    ctx.strokeStyle = 'rgba(15,23,42,.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(sx, 0); ctx.lineTo(sx, h);
    ctx.moveTo(0, sy); ctx.lineTo(w, sy);
    ctx.stroke();
    ctx.restore();
  }

  /* 选中项的包围盒 → 让视口对准那两个图元 */
  focusItem(it) {
    if (!it) return;
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const add = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x);
      box.minY = Math.min(box.minY, y); box.maxY = Math.max(box.maxY, y);
    };
    for (const ref of [it.primA, it.primB]) {
      const p = ref && this.primByUid.get(ref.uid);
      if (!p) continue;
      if (p.pts) p.pts.forEach(([x, y]) => add(x, y));
      else if (p.t === 'pad' && p.g) {
        if (p.g.s === 'poly' && p.g.ring) p.g.ring.forEach(([x, y]) => add(x, y));
        else {
          const w = p.g.w ?? 1;
          const h = p.g.h ?? 1;
          add(p.x - w / 2, p.y - h / 2);
          add(p.x + w / 2, p.y + h / 2);
        }
      } else if (p.t === 'via') {
        const d = p.d ?? 1;
        add(p.x - d / 2, p.y - d / 2);
        add(p.x + d / 2, p.y + d / 2);
      } else if (p.rings) p.rings[0].forEach(([x, y]) => add(x, y));
    }
    add(it.x, it.y);
    const span = Math.max(box.maxX - box.minX, box.maxY - box.minY, 0.5);
    const targetMm = Math.min(Math.max(span * 6, 6), 120);
    this.focusPoint((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, targetMm);
  }
}

/** 判词标记是否画出来：类别开 + 它所在的铜层至少有一层可见 */
function itemVisible(it) {
  if (!GEOMETRIC.includes(it.cls) || !state.visibleClasses.has(it.cls)) return false;
  if (!it.layers?.length) return true;
  return it.layers.some((l) => (l === 12 ? state.visibleLayers.size > 0 : state.visibleLayers.has(l)));
}

const board = new BoardCanvas(el.canvas, el.tip);

function syncZoom() {
  el.zoomLevel.textContent = `${board.view.k.toFixed(1)}×`;
  el.statusView.textContent = `${(1 / board.view.k).toFixed(3)} mm/px`;
}

/* ── 案例库 ───────────────────────────────────────────── */

async function loadLibrary(autoSelect = true) {
  try {
    const lib = await api('/api/library');
    state.library = lib;
    const samples = $('#power-samples');
    samples.hidden = !lib.powerSamples?.length;
    samples.innerHTML = '<strong>电源工程 · 本机样本</strong>' + (lib.powerSamples ?? []).map(s =>
      `<button data-power-sample="power-${esc(s.id)}">${esc(s.name)}<span>↗</span></button>`).join('');
    $$('[data-power-sample]').forEach(b => b.onclick = () => selectCase(b.dataset.powerSample));
    renderCases();
    el.caseCount.textContent = `${lib.cases.length} 例 · 断言 ${lib.assertions.passed}/${lib.assertions.total}`;
    if (lib.assertions.error) toast(`案例断言没跑通：${lib.assertions.error}`, true);
    if (!autoSelect) return;
    const want = new URLSearchParams(location.search).get('case');
    if (lib.powerSamples?.some(s => 'power-' + s.id === want)) return selectCase(want);
    const first = lib.cases.find((c) => c.slug === want)
      ?? lib.cases.find((c) => c.slug === 'case3-seeded')
      ?? lib.cases[0];
    if (first) selectCase(first.slug);
  } catch (e) {
    toast(`案例库读不到：${e.message}`, true);
  }
}

$('#refresh').addEventListener('click', async () => {
  const current = state.model?.meta?.slug;
  await loadLibrary(false);
  if (current?.startsWith('power-')) return selectCase(current);
  const target = state.library?.cases.find((c) => c.slug === current) ?? state.library?.cases[0];
  if (target) await selectCase(target.slug);
  toast('案例库已重新读取');
});

function renderCases() {
  const lib = state.library;
  if (!lib) return;
  el.caseList.innerHTML = lib.cases.map((c) => {
    const exp = c.expected ?? {};
    const real = c.hasDrc ? (exp.realCount ?? '—') : '—';
    const eng = c.hasDrc ? (exp.engineViolations ?? '—') : '—';
    const pill = c.ok === null ? '<span class="pill none">未核</span>'
      : c.ok ? '<span class="pill ok">断言通过</span>' : '<span class="pill bad">断言未过</span>';
    return `<button class="case" data-slug="${esc(c.slug)}" role="option" aria-selected="false">
      <div class="case-top"><span class="case-name">${esc(c.name)}</span>${pill}</div>
      <div class="case-title">${esc(c.title || c.note || '')}</div>
      <div class="case-meta">
        <span>判词 <b>${eng}</b></span>
        <span class="${typeof real === 'number' && real > 0 ? 'hot' : ''}">真实 <b>${real}</b></span>
        <span>${c.hasDrc ? 'DRC ✓' : '无 DRC'}</span>
      </div>
    </button>`;
  }).join('');
  $$('.case').forEach((btn) => btn.addEventListener('click', () => selectCase(btn.dataset.slug)));
}

async function selectCase(slug) {
  if (!slug || state.busy) return;
  el.uploadNote.hidden = true;
  $$('.case').forEach((b) => {
    const on = b.dataset.slug === slug;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  await runAnalyze({ slug }, slug);
}

/* ── 分析 ─────────────────────────────────────────────── */

async function runAnalyze(payload, id) {
  state.busy = true;
  el.empty.hidden = false;
  el.empty.innerHTML = `<b>正在判定…</b><span>读 IR → 判词归因 → 连通重建</span>`;
  el.shell.classList.add('busy');
  let out = null;
  try {
    out = await api('/api/analyze', payload);
    const { model } = out;
    state.id = id ?? model.meta.slug;
    state.timingText = model.timing ? `判定 ${model.timing.verdictMs} ms · 连通 ${model.timing.connMs} ms · 共 ${model.timing.totalMs} ms` : '';
    setModel(model);
  } catch (e) {
    toast(`判定失败：${e.message}`, true);
    el.empty.innerHTML = `<b>判定失败</b><span>${esc(e.message)}</span>`;
    el.empty.hidden = false;
  } finally {
    state.busy = false;
    el.shell.classList.remove('busy');
  }
  return out;
}

function setModel(model) {
  state.model = model;
  state.powerIndex = -1;
  state.powerStage = -1;
  $$('[data-power-sample]').forEach(b => b.classList.toggle('on', b.dataset.powerSample === model.meta.slug));
  state.selected = -1;
  state.selectedOpen = -1;
  state.visibleLayers = new Set(model.layers.filter((l) => l.kind === 'copper').map((l) => l.id));
  state.visibleClasses = new Set(CLASSES);
  state.query = '';
  el.search.value = '';

  el.subjectName.textContent = model.meta.name || model.project;
  document.title = `${model.meta.name || model.project} · CopperLedger 判词工作台`;
  el.subjectMeta.textContent = [
    model.meta.title,
    model.project && model.project !== model.meta.name ? `工程 ${model.project}` : '',
    `${model.stats.prims} 图元`,
    `${model.stats.netsWithPrims} 个有铜网络`,
    `${model.stats.copperLayers} 铜层`,
    model.source,
  ].filter(Boolean).join(' · ');

  el.empty.hidden = true;
  board.setModel(model);
  renderKpis();
  renderChips();
  renderTable();
  renderSelection();
  renderOpens();
  renderChecks();
  renderRegress();
  renderNotes();
  pickPower = mountReview({ state, board, esc, api, download, renderChips });
  setTab(model.meta.slug.startsWith('power-') ? 'power' : 'sel');
  for (const b of ['btn-report', 'btn-conn', 'btn-opens', 'btn-copy']) $('#' + b).disabled = false;
  for (const b of ['btn-verdict', 'btn-evidence']) $('#' + b).disabled = !model.verdict;
  updateStatusVisible();
  applyDeepLink(model);
}

/** 深链：`?sel=<判词序号>` / `?open=<断口序号>`，方便把某一条判词发给同事 */
function applyDeepLink(model) {
  const q = new URLSearchParams(location.search);
  const sel = Number(q.get('sel'));
  if (q.has('sel') && Number.isInteger(sel) && (model.verdict?.items ?? []).some((it) => it.i === sel)) {
    selectItem(sel);
    return;
  }
  const op = Number(q.get('open'));
  if (q.has('open') && Number.isInteger(op) && (model.conn?.opens ?? []).some((o) => o.id === op)) { selectOpen(op); return; }

  // `?compare=修前,修后`：直接跑一次对照并把结果摆出来（便于把一次对照发给别人）
  const cmp = q.get('compare');
  if (cmp) {
    const [before, after] = cmp.split(',').map((s) => s.trim());
    if (before && after && before !== after) {
      api('/api/regress', { before, after })
        .then((r) => { state.regress = r; renderRegress(); setTab('regress'); })
        .catch((e) => toast(`对照失败：${e.message}`, true));
    }
  }

  if (q.has('tab')) {
    const tab = q.get('tab');
    if (['sel', 'power', 'opens', 'checks', 'regress', 'notes'].includes(tab)) setTab(tab);
  }
}

/* ── KPI / 筛选 ───────────────────────────────────────── */

function counts() {
  const v = state.model?.verdict;
  return v?.counts ?? {};
}

function renderKpis() {
  const m = state.model;
  const v = m.verdict;
  const c = counts();
  const geo = GEOMETRIC.reduce((n, k) => n + (c[k] ?? 0), 0);
  const checks = m.meta.checks ?? [];
  const passed = checks.filter((x) => x.ok).length;
  const kpi = (label, value, opts = {}) => `<button class="kpi ${opts.on ? 'on' : ''} ${opts.muted ? 'muted' : ''}" data-kpi="${opts.kpi ?? ''}" ${opts.disabled ? 'disabled' : ''}>
    <div class="v ${opts.tone ?? ''}">${value}${opts.unit ? `<small>${opts.unit}</small>` : ''}</div>
    <div class="l">${opts.color ? `<span class="dot" style="background:${opts.color}"></span>` : ''}${label}</div>
  </button>`;
  const risks=m.conn?.summary;
  el.kpis.innerHTML = [
    ...(risks?.pendingPourContacts ? [kpi('待核覆铜接触',risks.pendingPourContacts,{tone:'danger',kpi:'opens',unit:'对'})] : []),
    ...(risks?.multiNetGraphics ? [kpi('跨网封装铜待核',risks.multiNetGraphics,{tone:'danger',kpi:'opens',unit:'个'})] : []),
    ...(risks?.splitPads ? [kpi('焊盘内铜块分离',risks.splitPads,{tone:'danger',kpi:'opens',unit:'个'})] : []),
    ...(risks?.unnamedPadContacts ? [kpi('无网名焊盘接触',risks.unnamedPadContacts,{tone:'danger',kpi:'opens',unit:'对'})] : []),
    ...(m.conn?.outsideGraphic ? [kpi('桥接图形外重叠',m.conn.outsideGraphic,{tone:'danger',kpi:'opens',unit:'对'})] : []),
    kpi('引擎判词', v ? v.engine?.violations ?? '—' : '—', { muted: true, kpi: 'all' }),
    kpi('几何判词', v ? geo : '—', { kpi: 'geo' }),
    kpi('真实违规', v ? v.realCount : '—', { tone: v && v.realCount ? 'danger' : 'ok', color: '#dc2626', kpi: 'real' }),
    kpi('待复核', v ? (c.unexplained ?? 0)+(c['spacing-review']??0) : '—', { color: '#eab308', kpi: 'unexplained' }),
    kpi('可豁免', v ? v.waivableCount : '—', { color: '#9ca3af', kpi: 'waive' }),
    kpi('未连接网络', m.conn ? m.conn.summary?.openNets ?? '—' : '—', { color: '#2563eb', kpi: 'opens' }),
    kpi('断言', checks.length ? `${passed}/${checks.length}` : '—', { tone: checks.length && passed === checks.length ? 'ok' : '', kpi: 'checks' }),
  ].join('');
  $$('.kpi').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.kpi;
    if (k === 'opens') { setTab('opens'); return; }
    if (k === 'checks') { setTab('checks'); return; }
    if (k === 'real') toggleClassSet(REAL);
    else if (k === 'unexplained') toggleClassSet(PENDING);
    else if (k === 'waive') toggleClassSet(WAIVABLE);
    else if (k === 'geo') toggleClassSet(GEOMETRIC);
    else if (k === 'all') toggleClassSet(CLASSES);
    renderChips();
    renderTable();
  }));
}

function toggleClassSet(list) {
  const on = list.every((c) => state.visibleClasses.has(c)) && state.visibleClasses.size === list.length;
  state.visibleClasses = on ? new Set() : new Set(list);
  board.schedule();
}

function renderChips() {
  const m = state.model;
  if (!m) return;
  const c = counts();
  el.layerChips.innerHTML = m.layers.filter((l) => l.kind === 'copper').map((l) => `
    <button class="chip ${state.visibleLayers.has(l.id) ? '' : 'off'}" data-layer="${l.id}" aria-pressed="${state.visibleLayers.has(l.id)}" title="${esc(l.name)}">
      <span class="dot" style="--c:${l.color}"></span>${esc(shortLayer(l))}
    </button>`).join('');
  el.classChips.innerHTML = CLASSES.map((cls) => `
    <button class="chip ${state.visibleClasses.has(cls) ? '' : 'off'}" data-cls="${cls}" aria-pressed="${state.visibleClasses.has(cls)}" title="${esc(LABELS[cls])}">
      <span class="dot" style="--c:${COLORS[cls]}"></span>${esc(LABELS[cls])} <b>${c[cls] ?? 0}</b>
    </button>`).join('');
  el.overlayChips.innerHTML = `
    <button class="chip ${state.showOpens ? '' : 'off'}" data-overlay="opens" aria-pressed="${state.showOpens}"><span class="dot" style="--c:#2563eb"></span>断口</button>
    <button class="chip ${state.showShorts ? '' : 'off'}" data-overlay="shorts" aria-pressed="${state.showShorts}"><span class="dot" style="--c:#dc2626"></span>短路体</button>`;

  $$('[data-layer]', el.layerChips).forEach((b) => b.addEventListener('click', () => {
    const id = Number(b.dataset.layer);
    if (state.visibleLayers.has(id)) state.visibleLayers.delete(id);
    else state.visibleLayers.add(id);
    renderChips();
    board.schedule();
    updateStatusVisible();
  }));
  $$('[data-cls]', el.classChips).forEach((b) => b.addEventListener('click', () => {
    const cls = b.dataset.cls;
    if (state.visibleClasses.has(cls)) state.visibleClasses.delete(cls);
    else state.visibleClasses.add(cls);
    renderChips();
    renderTable();
    board.schedule();
  }));
  $$('[data-overlay]', el.overlayChips).forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.overlay === 'opens') state.showOpens = !state.showOpens;
    else state.showShorts = !state.showShorts;
    renderChips();
    board.schedule();
  }));
}

function shortLayer(l) {
  if (l.id === 1) return 'Top';
  if (l.id === 2) return 'Bottom';
  return l.name.replace(/\s*Layer\s*/i, '').replace(/^Inner\s*/i, 'L') || `L${l.id}`;
}

function updateStatusVisible() {
  const m = state.model;
  if (!m) return;
  const markers = (m.verdict?.items ?? []).filter(itemVisible).length;
  el.statusVisible.textContent = `可见 ${state.visibleLayers.size} 层 · 标记 ${markers} · 断口 ${state.showOpens && m.conn ? m.conn.openTotal ?? m.conn.opens.length : 0}`;
}

/* ── 明细表 ───────────────────────────────────────────── */

function visibleItems() {
  const m = state.model;
  if (!m?.verdict) return [];
  const q = state.query.trim().toLowerCase();
  let list = m.verdict.items.filter((it) => state.visibleClasses.has(it.cls));
  if (q) {
    list = list.filter((it) => {
      const hay = [it.cls, it.errorType, it.rule, it.evidence, it.primA?.net, it.primB?.net, it.primA?.uid, it.primB?.uid, it.primA?.id, it.primB?.id, it.primA?.padNumber, it.primB?.padNumber, it.x, it.y]
        .join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  if (state.sort === 'pos') list = [...list].sort((a, b) => a.y - b.y || a.x - b.x);
  else if (state.sort === 'gap') {
    list = [...list].sort((a, b) => {
      const av = a.measuredMm ?? Infinity;
      const bv = b.measuredMm ?? Infinity;
      return av - bv;
    });
  }
  return list;
}

function renderTable() {
  const m = state.model;
  if (!m) return;
  const list = visibleItems();
  const shown = list.slice(0, 1200);
  const pair = (it) => it.primA && it.primB
    ? `${esc(it.primA.kind)}#${esc(it.primA.uid??it.primA.id)}<span class="muted">(${esc(it.primA.net || '-')})</span> × ${esc(it.primB?.kind)}#${esc(it.primB?.uid??it.primB?.id)}<span class="muted">(${esc(it.primB?.net || '-')})</span>`
    : '<span class="muted">—</span>';
  el.rows.innerHTML = shown.map((it) => `
    <tr data-i="${it.i}" class="${state.selected === it.i ? 'sel' : ''}" tabindex="0">
      <td><span class="cls-cell" style="--c:${COLORS[it.cls]}"><span class="dot"></span>${esc(LABELS[it.cls] ?? it.cls)}</span></td>
      <td class="pos">${num(it.x, 3)}, ${num(it.y, 3)}</td>
      <td class="pair">${pair(it)}</td>
      <td class="num">${num(it.measuredMm, 4)}</td>
      <td class="num">${num(it.requiredMm, 4)}</td>
      <td class="evi">${esc(it.evidence)}</td>
    </tr>`).join('');
  el.tableEmpty.hidden = list.length > 0;
  if (!m.verdict) {
    el.tableEmpty.innerHTML = '这次分析没有 DRC 判词通道（只做了连通重建）。看「断口」标签页，或把 drc.json 一起拖进来重跑。';
  } else {
    el.tableEmpty.innerHTML = '没有匹配的判词。清掉搜索条件或切换类别筛选。';
  }
  const total = m.verdict?.items.length ?? 0;
  el.tableSub.textContent = m.verdict
    ? `显示 ${shown.length} / ${list.length}（全部 ${total}）${state.timingText ? ` · ${state.timingText}` : ''}`
    : `无 DRC 判词${state.timingText ? ` · ${state.timingText}` : ''}`;
  $$('tr[data-i]', el.rows).forEach((tr) => {
    tr.addEventListener('click', () => selectItem(Number(tr.dataset.i), { focus: false }));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectItem(Number(tr.dataset.i), { focus: true });
      }
    });
  });
  updateStatusVisible();
}

/* ── 选中 ─────────────────────────────────────────────── */

function selectItem(i, { focus = true } = {}) {
  const it = state.model?.verdict?.items.find((x) => x.i === i);
  state.selected = it ? i : -1;
  state.selectedOpen = -1;
  renderSelection();
  renderTable();
  board.schedule();
  if (it && focus) board.focusItem(it);
  if (it) setTab('sel');
  if (it) $(`tr[data-i="${i}"]`, el.rows)?.scrollIntoView({ block: 'nearest' });
  if (it && state.model?.meta?.slug) history.replaceState(null, '', `?case=${encodeURIComponent(state.model.meta.slug)}&sel=${i}`);
}

board.onPick = (i, openIndex) => {
  if (i === -2) {
    state.selected = -1;
    state.selectedOpen = -1;
    renderSelection();
    renderTable();
    board.schedule();
    return;
  }
  if (typeof openIndex === 'number' && openIndex >= 0) selectOpen(openIndex, { pan: false });
  else selectItem(i);
};

board.onHover = (i, sx, sy) => {
  if (i < 0) { el.tip.hidden = true; return; }
  const it = state.model.verdict.items.find((x) => x.i === i);
  if (!it) return;
  el.tip.innerHTML = `<b>${esc(LABELS[it.cls] ?? it.cls)}</b> · <span class="m">${esc(it.errorType)}</span><br>
    <span class="m">实测 ${num(it.measuredMm, 4)} mm / 要求 ${num(it.requiredMm, 4)} mm</span><br>
    ${esc((it.evidence || '').slice(0, 120))}`;
  el.tip.style.left = `${sx + 12}px`;
  el.tip.style.top = `${sy + 12}px`;
  el.tip.hidden = false;
};

function renderSelection() {
  const m = state.model;
  const it = m?.verdict?.items.find((x) => x.i === state.selected);
  if (!m) {
    el.panelSel.innerHTML = `<div class="empty"><b>还没有载入板</b><span>选左侧案例，或拖入 ir.json + drc.json</span></div>`;
    return;
  }
  if (!it) {
    if (!m.verdict) {
      el.panelSel.innerHTML = `<div class="empty">
        <b>这次分析没有 DRC 判词通道</b>
        <span>板子和连通性已经读出来了（${m.stats.prims} 图元 / ${m.stats.netsWithPrims} 个有铜网络），
        但没有 DRC 判词可归因。把 drc.json 一起拖进来，或看「断口」标签页。</span>
      </div>`;
      return;
    }
    const real = m.verdict?.realCount ?? 0;
    el.panelSel.innerHTML = `<div class="empty">
      <b>点板图上的标记，或下面表格里的任意一行</b>
      <span>已归因的真实几何违规 ${real} 条，间距待复核 ${m.verdict.counts?.['spacing-review']??0} 条，未裁定 ${m.verdict.counts?.unexplained ?? 0} 条。
      ${m.verdict.bridges?.length ? `优先核查 ${m.verdict.bridges.length} 个接触多网的空网名焊盘。` : ''}选中后这里会给出实测间距、要求值、误差区间和两个图元。</span>
    </div>`;
    return;
  }
  const dec = it.dec;
  const alt = (it.alternatives ?? []).map((a) => `<li>${esc(a)}</li>`).join('');
  const assoc = it.association;
  el.panelSel.innerHTML = `
    <div class="sel-head">
      <span class="cls-chip" style="--c:${COLORS[it.cls]}"><span class="dot"></span>${esc(LABELS[it.cls] ?? it.cls)}</span>
      <span class="sel-err">${esc(it.errorType)}${it.rule ? ' · ' + esc(it.rule) : ''}</span>
    </div>
    <dl class="kv">
      <dt>位置</dt><dd class="big">${num(it.x, 3)}, ${num(it.y, 3)} <span class="u">mm</span></dd>
      <dt>实测净间距</dt><dd class="big">${num(it.measuredMm, 4)} <span class="u">mm</span></dd>
      <dt>要求值</dt><dd>${num(it.requiredMm, 4)} <span class="u">mm</span></dd>
      <dt>引擎报的</dt><dd>${num(it.engineActualMm, 4)} <span class="u">mm</span></dd>
      ${dec ? `<dt>误差区间</dt><dd>[${num(dec.lower, 4)}, ${num(dec.upper, 4)}] <span class="u">ε=${esc(it.epsMm?.toExponential?.(2) ?? '—')} mm</span></dd>` : ''}
      ${dec ? `<dt>判定</dt><dd>${esc(DECISION_TEXT[dec.state] ?? dec.state)}${dec.reason ? ` <span class="u">(${esc(dec.reason)})</span>` : ''}</dd>` : ''}
      <dt>层</dt><dd>${it.layers.length ? esc(it.layers.join(' / ')) : '—'}</dd>
      <dt>图元 A</dt><dd>${it.primA ? `${esc(it.primA.kind)}#${esc(it.primA.uid??it.primA.id)} · ${esc(it.primA.net || '无网')}` : '—'}</dd>
      <dt>图元 B</dt><dd>${it.primB ? `${esc(it.primB.kind)}#${esc(it.primB.uid??it.primB.id)} · ${esc(it.primB.net || '无网')}` : '—'}</dd>
      ${assoc ? `<dt>对象关联</dt><dd>候选 ${assoc.pairs} 对 · 采用 ${assoc.accepted} 对 · ${assoc.agree ? '分类一致' : '分类冲突'}${assoc.identityAmbiguous ? ' · 身份不唯一' : ''}</dd>` : ''}
    </dl>
    <div class="evidence">${esc(it.evidence)}</div>
    ${alt ? `<div class="subhead">其他能解释这条判词的对象对</div><ul class="notes" style="padding-left:16px">${alt}</ul>` : ''}
    <div class="row-actions">
      <button class="btn" data-act="focus">定位到局部</button>
      <button class="btn ghost" data-act="copy">复制这条证据</button>
    </div>`;
  $('[data-act="focus"]', el.panelSel)?.addEventListener('click', () => board.focusItem(it));
  $('[data-act="copy"]', el.panelSel)?.addEventListener('click', async () => {
    const text = JSON.stringify(it, null, 2);
    try { await navigator.clipboard.writeText(text); toast('已复制这条判词的 JSON'); }
    catch { toast('剪贴板不可用（需要 https 或 localhost）', true); }
  });
}

/* ── 断口 ─────────────────────────────────────────────── */

function renderOpens() {
  const m = state.model;
  const conn = m?.conn;
  if (!conn) {
    el.tabOpens.textContent = '';
    el.panelOpens.innerHTML = `<div class="empty"><b>没有连通重建结果</b><span>这份分析只读了 IR，没有重建连通。</span></div>`;
    return;
  }
  const opens = conn.opens;
  const copperNotes=(conn.contactWarnings??[]).map(t=>`<div class="alert bad">${esc(t)}</div>`).join('');
  el.tabOpens.textContent = String(conn.openTotal ?? opens.length);
  if (!opens.length) {
    el.panelOpens.innerHTML = copperNotes+`<div class="empty"><b>没有未连接网络</b><span>${copperNotes?'仍有需要复核的铜层接触。':'本次重建未发现声明网络断开。'}</span></div>`;
    return;
  }
  const s = conn.summary ?? {};
  el.panelOpens.innerHTML = copperNotes+`
    <div class="alert info">
      ${s.components ?? '—'} 个连通体 · 短路 ${s.shorts ?? 0} 处 · 未连接网络 ${s.openNets ?? 0} 个。
      下面按"被切成几段"排序——段数越多，越可能是整块网络没布通。
    </div>
    ${opens.map((o) => {
    const g = o.gap ?? {};
    const mech = g.mechanism ? (MECH_LABEL[g.mechanism.split(':')[0]] ?? g.mechanism) : '未分类';
    const fix = g.fix
      ? `修复方向 ${num(g.fix.mm, 3)} mm${g.fix.actionable ? '' : ' · 微缝'}`
      : Number.isFinite(g.mm) ? '没有自动修复方向' : '同层无可比形状对';
    return `<button class="row-btn ${state.selectedOpen === o.id ? 'sel' : ''}" data-open="${o.id}">
        <div class="r1"><span class="net">${esc(o.net || '(无网)')}</span><span class="pill">${o.parts} 段</span><span class="mech">${esc(mech)}</span></div>
        <div class="r2">净间距 ${g.mm === null || g.mm === undefined ? '—' : num(g.mm, 3) + ' mm'} · ${esc(fix)}</div>
        ${o.islandNote ? `<div class="r2">${esc(o.islandNote)}</div>` : ''}
      </button>`;
  }).join('')}
    ${conn.openTotal > opens.length ? `<p class="rail-note">列出规模最大的 ${opens.length} 条；另有 ${conn.openTotal - opens.length} 个未连接网络未在此列出（共 ${conn.openTotal} 个）。完整清单导出断口 CSV。</p>` : ''}`;
  $$('[data-open]', el.panelOpens).forEach((b) => b.addEventListener('click', () => selectOpen(Number(b.dataset.open))));
}

function selectOpen(id, { pan = true } = {}) {
  const o = state.model?.conn?.opens.find((x) => x.id === id);
  state.selectedOpen = o ? id : -1;
  state.selected = -1;
  state.showOpens = true;
  renderOpens();
  renderSelection();
  renderTable();
  setTab('opens');
  if (o && pan) {
    const p = o.gap?.where ?? o.segments[0];
    if (p) board.focusPoint(p.x, p.y, 30);
  }
  board.schedule();
  if (o && state.model?.meta?.slug) history.replaceState(null, '', `?case=${encodeURIComponent(state.model.meta.slug)}&open=${id}`);
}

/* ── 断言 / 说明 ──────────────────────────────────────── */

function renderChecks() {
  const m = state.model;
  const checks = m?.meta?.checks;
  if (!checks || !checks.length) {
    el.tabChecks.textContent = '';
    el.panelChecks.innerHTML = `<div class="empty"><b>没有期望值断言</b><span>上传的板没有 case.json，因此只报结论、不报"是否符合期望"。</span></div>`;
    return;
  }
  const passed = checks.filter((c) => c.ok).length;
  el.tabChecks.textContent = `${passed}/${checks.length}`;
  el.panelChecks.innerHTML = `
    <div class="alert ${passed === checks.length ? 'info' : 'bad'}">
      ${passed}/${checks.length} 条期望值断言通过。断言是"判定结果的回归门禁"，
      与界面上的数字同源（同一份 verdict）。
    </div>
    <table class="checks"><tbody>
      ${checks.map((c) => `<tr>
        <td class="st ${c.ok ? 'ok' : 'bad'}">${c.ok ? '✓' : '✕'}</td>
        <td>${esc(c.name)}<span class="detail">${esc(c.detail ?? '')}</span></td>
      </tr>`).join('')}
    </tbody></table>`;
}

/* ─ 对照（regress） ─────────────────────────────────── */

function regressPairs() {
  const cases = (state.library?.cases ?? []).filter((c) => c.hasDrc);
  const current = state.model?.meta?.slug;
  // 默认成对：当前板若是某个案例声明的"修前"，就用那对（仓库里 case3 → case1）
  let after = cases.find((c) => c.slug === current)?.slug ?? cases[0]?.slug;
  let entry = cases.find((c) => c.slug === after);
  if (entry && !entry.regressBefore) {
    const declared = cases.find((c) => c.regressBefore === entry.slug);
    if (declared) { after = declared.slug; entry = declared; }
  }
  const before = entry?.regressBefore ?? cases.find((c) => c.slug !== after)?.slug ?? after;
  return { cases, before, after };
}

function renderRegress() {
  const { cases, before, after } = regressPairs();
  const mode = state.regressMode;
  const opts = (sel) => cases.map((c) => `<option value="${esc(c.slug)}" ${c.slug === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const sideUI = (side, label) => {
    const st = state.uploadSides[side];
    return `<div class="drop-mini" data-side="${side}" tabindex="0" role="button" aria-label="${label}">
      <b>${label}</b>
      <span>${st?.files?.length ? esc(st.files.join(' + ')) : '拖入 ir.json + drc.json，或点选'}</span>
      <input type="file" multiple hidden data-side="${side}">
    </div>`;
  };
  const prevBefore = state.regress?.before?.id && state.regress.before.kind === 'case' ? state.regress.before.id : before;
  const prevAfter = state.regress?.after?.id && state.regress.after.kind === 'case' ? state.regress.after.id : after;
  el.panelRegress.innerHTML = `
    <div class="subhead" style="margin-top:0">两版判词对照</div>
    <div class="seg rg-mode" role="group" aria-label="对照输入">
      <button class="seg-btn ${mode === 'case' ? 'active' : ''}" data-mode="case">案例库</button>
      <button class="seg-btn ${mode === 'upload' ? 'active' : ''}" data-mode="upload">上传两版</button>
    </div>
    ${mode === 'case' ? `<div class="rg-form">
      <label>修前 <select id="rg-before">${opts(prevBefore)}</select></label>
      <label>修后 <select id="rg-after">${opts(prevAfter)}</select></label>
      <button class="btn" id="rg-run">运行对照</button>
    </div>` : `<div class="rg-form">
      ${sideUI('before', '修前')}
      ${sideUI('after', '修后')}
      <button class="btn" id="rg-run-upload">运行对照</button>
    </div>`}
    <p class="rail-note">比的是判词同一性（错误类型 + 规则 + 层号 + 0.01 mm 坐标 + 图元类型对），
    不依赖引擎对象 id；连通通道同时比短路 / 断网 / 悬空。</p>
    <div id="rg-result">${state.regress ? regressResultHtml(state.regress) : ''}</div>`;

  $$('#panel-regress .rg-mode .seg-btn').forEach((b) => b.addEventListener('click', () => {
    state.regressMode = b.dataset.mode;
    renderRegress();
  }));
  if (mode === 'case') {
    $('#rg-run').addEventListener('click', runRegress);
  } else {
    $('#rg-run-upload').addEventListener('click', runRegressUploads);
    $$('#panel-regress .drop-mini').forEach((box) => {
      const input = box.querySelector('input[type=file]');
      box.addEventListener('click', () => input.click());
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
      input.addEventListener('change', () => uploadSide(box.dataset.side, [...input.files]));
      box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
      box.addEventListener('dragleave', () => box.classList.remove('over'));
      box.addEventListener('drop', (e) => {
        e.preventDefault();
        box.classList.remove('over');
        uploadSide(box.dataset.side, [...e.dataTransfer.files]);
      });
    });
  }
  bindRegressRows();
}

/** 上传一侧的板（修前或修后），落在独立会话里 */
async function uploadSide(side, files) {
  if (!files?.length) return;
  const session = (crypto.randomUUID?.() ?? String(Date.now())).replace(/-/g, '').slice(0, 12);
  try {
    for (const f of files) {
      const r = await fetch(`/api/upload?name=${encodeURIComponent(f.name)}&session=${session}`, { method: 'POST', body: f });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `上传失败：${f.name}`);
    }
    state.uploadSides[side] = { session, files: [...files].map((f) => f.name) };
    renderRegress();
    setTab('regress');
    toast(`${side === 'before' ? '修前' : '修后'}已就绪：${files.map((f) => f.name).join(' + ')}`);
  } catch (e) {
    toast(e.message, true);
  }
}

async function runRegressUploads() {
  const b = state.uploadSides.before;
  const a = state.uploadSides.after;
  if (!b || !a) { toast('修前与修后都要先拖入 ir.json + drc.json', true); return; }
  const btn = $('#rg-run-upload');
  btn.disabled = true;
  btn.textContent = '对照中…';
  try {
    state.regress = await api('/api/regress', { beforeUpload: b.session, afterUpload: a.session });
    renderRegress();
    setTab('regress');
  } catch (e) {
    toast(`对照失败：${e.message}`, true);
    btn.disabled = false;
    btn.textContent = '运行对照';
  }
}

function regressResultHtml(r) {
  const d = r.diff ?? {};
  const conn = r.connDiff ?? {};
  const cell = (v, label, bad) => `<div class="diff-cell ${bad && v ? 'bad' : ''}"><b>${v ?? 0}</b><span>${label}</span></div>`;
  const rows = (title, list, ref, tone) => {
    if (!list?.length) return '';
    return `<div class="subhead">${title}（${list.length}）</div>
      ${list.slice(0, 12).map((it) => `
        <button class="row-btn" data-ref-kind="${esc(ref.kind)}" data-ref-id="${esc(ref.id)}" data-x="${it.x}" data-y="${it.y}">
          <div class="r1"><span class="cls-chip" style="--c:${COLORS[it.cls] ?? '#94a3b8'}"><span class="dot"></span>${esc(LABELS[it.cls] ?? it.cls)}</span>
            <span class="pill">${num(it.measuredMm, 3)} mm</span></div>
          <div class="r2 ${tone}">${num(it.x, 2)}, ${num(it.y, 2)} · ${esc((it.evidence ?? '').slice(0, 64))}</div>
        </button>`).join('')}
      ${list.length > 12 ? `<p class="rail-note">仅列出前 12 条（共 ${list.length} 条）。</p>` : ''}`;
  };
  return `
    <p class="rail-note" style="margin-top:10px">修前 <b>${esc(r.before?.name ?? '—')}</b> → 修后 <b>${esc(r.after?.name ?? '—')}</b></p>
    <div class="alert ${r.verdict === 'pass' ? 'info' : 'bad'}">
      <b>${r.verdict === 'pass' ? 'PASS：没改坏' : r.verdict === 'incomplete' ? 'INCOMPLETE：通道不全' : 'FAIL：修复引入了新问题'}</b><br>
      ${(r.failures ?? []).length ? esc(r.failures.join('；')) : '没有新增真实违规，也没有连通退化。'}
    </div>
    <div class="diff-grid">
      ${cell(d.fixed, '修好')}
      ${cell(d.introduced, '新增', true)}
      ${cell(d.unchanged, '未变')}
      ${cell(d.reclassified, '类别变化')}
      ${cell(d.unresolved, '未裁定')}
      ${cell(d.connRegressions, '连通退化', true)}
    </div>
    <p class="rail-note">连通：短路 ${conn.shorts?.before ?? '—'} → ${conn.shorts?.after ?? '—'}，
    断网 ${conn.openNets?.before ?? '—'} → ${conn.openNets?.after ?? '—'}，
    悬空 ${conn.floating?.before ?? '—'} → ${conn.floating?.after ?? '—'}。</p>
    ${[['pendingPourContacts','待核覆铜接触'],['multiNetGraphics','跨网封装铜待核'],['unnamedPadContacts','无网名焊盘接触'],['splitPads','焊盘内铜块分离']].map(([k,label])=>
      conn[k]?`<p class="rail-note">${label} ${conn[k].before??'未检查'} → ${conn[k].after??'未检查'}</p>`:'').join('')}
    ${rows('新增判词（修后才有）', r.introduced, r.after, '')}
    ${rows('变成真实违规', r.becameReal, r.after, '')}
    ${rows('修好了（修后消失）', r.fixed, r.before, '')}`;
}

function bindRegressRows() {
  $$('#panel-regress [data-ref-id]').forEach((b) => b.addEventListener('click', () => {
    jumpToVerdict({ kind: b.dataset.refKind, id: b.dataset.refId }, Number(b.dataset.x), Number(b.dataset.y));
  }));
}

async function runRegress() {
  const before = $('#rg-before').value;
  const after = $('#rg-after').value;
  if (before === after) { toast('修前与修后不能是同一块板', true); return; }
  const btn = $('#rg-run');
  btn.disabled = true;
  btn.textContent = '对照中…';
  try {
    state.regress = await api('/api/regress', { before, after });
    renderRegress();
    setTab('regress');
  } catch (e) {
    toast(`对照失败：${e.message}`, true);
    btn.disabled = false;
    btn.textContent = '运行对照';
  }
}

/** 打开一侧的板（案例或上传会话），再在目标板里找同位置的判词并选中 */
async function jumpToVerdict(ref, x, y) {
  if (!ref?.id) return;
  if (ref.kind === 'case') {
    if (!state.model || state.model.meta.slug !== ref.id) await selectCase(ref.id);
  } else {
    try {
      const res = await api('/api/analyze', { upload: ref.id });
      state.id = ref.id;
      state.timingText = res.model.timing ? `判定 ${res.model.timing.verdictMs} ms · 连通 ${res.model.timing.connMs} ms` : '';
      setModel(res.model);
      $$('.case').forEach((b) => b.classList.remove('active'));
      el.uploadNote.hidden = true;
    } catch (e) {
      toast(`打不开这一版：${e.message}`, true);
      return;
    }
  }
  const items = state.model?.verdict?.items ?? [];
  let best = null;
  for (const it of items) {
    const d = Math.hypot(it.x - x, it.y - y);
    if (!best || d < best.d) best = { d, it };
  }
  if (best && best.d <= 0.5) {
    selectItem(best.it.i);
    setTab('sel');
    toast('已定位到同位置的判词');
  } else {
    toast('目标板里没找到同一位置的判词', true);
  }
}

function cliCommand() {
  const m = state.model;
  const slug = m?.meta?.slug;
  if (slug?.startsWith('power-')) return 'node tools/power-review.mjs --sample ' + slug.slice(6);
  if (slug && /^case/.test(slug)) {
    return `node bin/copperledger.js verdict cases/${slug}/ir.json --drc cases/${slug}/drc.json`;
  }
  return 'node bin/copperledger.js verdict ir.json --drc drc.json';
}

function renderNotes() {
  const m = state.model;
  if (!m) return;
  const v = m.verdict;
  const c = m.conn;
  el.panelNotes.innerHTML = `
    <div class="notes">
      <h3>这份结果怎么来的</h3>
      <ul>
        <li>判词归因：${v ? `${v.engine?.violations ?? 0} 条引擎判词，对象关联容差 ${v.association?.assocTolMm ?? '—'} mm` : '这块板没有 DRC 通道，未做判词归因'}</li>
        <li>连通重建：${c ? `${c.summary?.components ?? '—'} 个连通体、短路 ${c.summary?.shorts ?? 0} 处、未连接网络 ${c.summary?.openNets ?? 0} 个` : '未运行'}</li>
        <li>判定口径：三段决策（下界 ≥ 要求 → 满足；上界 &lt; 要求 → 违规；跨阈 → 未裁定）</li>
        <li>图元：${m.stats.prims} 条，其中可画 ${m.stats.drawable} 条${m.stats.skippedPrims ? `，无几何 ${m.stats.skippedPrims} 条（未进画布，不是"没有"）` : ''}</li>
      </ul>
      ${(m.warnings ?? []).length ? `<h3>解析警告（${m.warnings.length}）</h3><ul>${m.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <h3>判定的前提（原文）</h3>
      <ul>${(v?.assumptions ?? []).map((a) => `<li>${esc(a)}</li>`).join('') || '<li>—</li>'}</ul>
      ${(c?.assumptions ?? []).length ? `<h3>连通重建的前提</h3><ul>${c.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
      <h3>等价的命令行</h3>
      <code class="cmd">${esc(cliCommand())}</code>
      <p class="rail-note">界面上的每个数字都来自这次返回的 view model；关掉网页用上面这条命令能复现同一份判定。</p>
    </div>`;
}

/* ── 标签页 ───────────────────────────────────────────── */

function setTab(name) {
  $$('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  state.powerActive = name === 'power';
  board.schedule();
  const map = { sel: el.panelSel, power: $('#panel-power'), opens: el.panelOpens, checks: el.panelChecks, regress: el.panelRegress, notes: el.panelNotes };
  for (const [k, node] of Object.entries(map)) node.hidden = k !== name;
}
$$('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));

/* ── 上传 ─────────────────────────────────────────────── */

async function uploadFiles(files) {
  if (!files.length || state.busy) return;
  $$('.case').forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
  state.busy = true;
  el.empty.hidden = false;
  el.empty.innerHTML = `<b>正在读你的板…</b><span>${esc(files.map((f) => f.name).join(' · '))}</span>`;
  try {
    const session = (crypto.randomUUID?.() ?? String(Date.now())).replace(/-/g, '').slice(0, 12);
    for (const f of files) {
      const res = await fetch(`/api/upload?name=${encodeURIComponent(f.name)}&session=${session}`, { method: 'POST', body: f });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `上传失败：${f.name}`);
    }
    const res = await runAnalyze({ upload: session }, session);
    if (!res) return;
    if (res?.upload) {
      el.uploadNote.hidden = false;
      el.uploadNote.innerHTML = `本次上传 ${res.upload.files} 个文件 · ${bytes(res.upload.bytes)}；`
        + '<code>copperledger ui --clean</code> 可清理。';
    }
    toast(`已载入 ${files.map((f) => f.name).join(' + ')}`);
  } catch (e) {
    toast(e.message, true);
    el.empty.hidden = false;
    el.empty.innerHTML = `<b>载入失败</b><span>${esc(e.message)}</span>`;
  } finally {
    state.busy = false;
  }
}

const drop = $('#drop');
const fileInput = $('#file');
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
fileInput.addEventListener('change', () => uploadFiles([...fileInput.files]));

for (const target of [drop, el.wrap]) {
  target.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); el.wrap.classList.add('dropping'); });
  target.addEventListener('dragleave', () => { drop.classList.remove('over'); el.wrap.classList.remove('dropping'); });
  target.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    el.wrap.classList.remove('dropping');
    uploadFiles([...e.dataTransfer.files]);
  });
}

/* ── 顶栏动作 ─────────────────────────────────────────── */

const download = (kind, fallbackName) => {
  if (!state.id) return;
  const a = document.createElement('a');
  a.href = `/api/export/${encodeURIComponent(state.id)}/${kind}`;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
};

$('#btn-report').addEventListener('click', () => download('report.html', 'report.html'));
$('#btn-verdict').addEventListener('click', () => download('verdict.json', 'verdict.json'));
$('#btn-conn').addEventListener('click', () => download('conn.json', 'conn.json'));
$('#btn-opens').addEventListener('click', () => download('opens.csv', 'opens.csv'));
$('#btn-evidence').addEventListener('click', () => {
  if (!state.model?.verdict) { toast('没有 DRC 判词，证据包无从生成', true); return; }
  download('evidence.json', 'evidence.json');
});
$('#btn-copy').addEventListener('click', async () => {
  const cmd = cliCommand();
  try { await navigator.clipboard.writeText(cmd); toast('已复制：' + cmd); }
  catch { toast('剪贴板不可用', true); }
});

/* ── 缩放 / 排序 / 搜索 ───────────────────────────────── */

$('#zoom-in').addEventListener('click', () => board.zoomAt(1.3, board.w / 2, board.h / 2));
$('#zoom-out').addEventListener('click', () => board.zoomAt(1 / 1.3, board.w / 2, board.h / 2));
$('#fit').addEventListener('click', () => board.fit());

$$('.seg-btn').forEach((b) => b.addEventListener('click', () => {
  $$('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
  state.sort = b.dataset.sort;
  renderTable();
}));

el.search.addEventListener('input', () => {
  state.query = el.search.value;
  renderTable();
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target instanceof Element && (e.target.closest('input, select, textarea, button') || e.target.isContentEditable)) return;
  if (e.key === 'f' || e.key === 'F') { board.fit(); return; }
  if (e.key === '+' || e.key === '=') { board.zoomAt(1.25, board.w / 2, board.h / 2); return; }
  if (e.key === '-') { board.zoomAt(0.8, board.w / 2, board.h / 2); return; }
  if (e.key === 'Escape') { selectItem(-1); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const list = visibleItems();
    if (!list.length) return;
    const at = list.findIndex((x) => x.i === state.selected);
    const next = e.key === 'ArrowDown'
      ? list[Math.min(list.length - 1, at + 1)]
      : list[Math.max(0, at - 1)];
    if (next) {
      e.preventDefault();
      selectItem(next.i);
      const row = $(`tr[data-i="${next.i}"]`, el.rows);
      row?.scrollIntoView({ block: 'nearest' });
    }
  }
});

/* ── 启动 ─────────────────────────────────────────────── */

// 给自动化冒烟用的最小接口（本机工具，不做鉴权；只读同一个 state，不额外开计算路径）
window.__cl = { board, state, selectItem, renderRegress, setTab };

syncZoom();
loadLibrary();
