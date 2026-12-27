/**
 * KiCad 板文件（`.kicad_pcb`，S-expression）→ IR。
 *
 * 为什么需要这条通道：现有两条输入通道都锁在嘉立创 EDA 上（编辑器会话 / `.epro2`），
 * 于是"这套判定在别的板子上成不成立"根本无法验证——手里只有四块板。
 * KiCad 的板文件是**纯文本**、公开工程遍地都是、而且每段铜都自带网络名，
 * 正好可以用来做一件我们自己做不到的事：**用设计者的网表当独立真值**，
 * 检查"几何连通重建"的结果是否与"设计意图"一致（见 tools/dataset-scan.mjs）。
 *
 * 支持范围（写进 IR 的 `import.notes`，不支持的会**计数上报**，不静默丢）：
 *   支持  gr_rect（明确网络、填充及实线宽度） / segment / arc / via / zone(filled_polygon) / footprint+pad(rect,roundrect,circle,oval,custom)
 *   不支持 trapezoid、teardrop、其他非铜层图形、多板框拼接
 *   未处理 孔壁间距、覆铜 islands 之外的局部挖空语义（只取 filled_polygon 外环）
 *
 * 单位：KiCad 文件里就是 mm，不需要换算；层号映射见 LAYER_MAP 注释。
 */

import { profileBounds } from './profile.js';
import { boardCopperRect, footprintCopper } from './kicadGraphics.js';
import { ARC_SAGITTA_MM } from './epru.js';
import { pointInPolygon } from '../geom/poly.js';
import { applyRingLayers, chamferOutline, ringDrill } from './kicadCopper.js';

/* ───────────────────────── S-expression 解析 ───────────────────────── */

/**
 * 把 S-expression 文本解析成嵌套数组（字符串原子 / 数字保持字符串，取用时再转）。
 * @param {string} text
 * @param {{strict?: boolean}} [options] 原理图和网表取证时拒绝被截断的文档。
 * @returns {any[]}
 */
export function parseSexpr(text, { strict = false } = {}) {
  const root = [];
  const stack = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '(') {
      const node = [];
      stack[stack.length - 1].push(node);
      stack.push(node);
      i++;
      continue;
    }
    if (ch === ')') {
      if (strict && stack.length === 1) throw new Error('多余的右括号。没进 IR，不是没有。');
      stack.pop();
      i++;
      continue;
    }
    if (ch === '"') {
      let s = '', closed = false;
      i++;
      while (i < n) {
        const c = text[i];
        if (c === '\\' && i + 1 < n) { s += text[i + 1]; i += 2; continue; }
        if (c === '"') { closed = true; i++; break; }
        s += c;
        i++;
      }
      if (strict && !closed) throw new Error('字符串未闭合。没进 IR，不是没有。');
      stack[stack.length - 1].push(s);
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue; }
    let s = '';
    while (i < n && !'()"\t\r\n '.includes(text[i])) { s += text[i]; i++; }
    if (s) stack[stack.length - 1].push(s);
  }
  if (strict && stack.length !== 1) throw new Error('文档括号未闭合。没进 IR，不是没有。');
  return root;
}

/** 取第一个名为 name 的子节点 */
const child = (node, name) => node.find((x) => Array.isArray(x) && x[0] === name) ?? null;
/** 取全部名为 name 的子节点 */
const children = (node, name) => node.filter((x) => Array.isArray(x) && x[0] === name);
/** 取子节点的数值参数 */
const nums = (node) => (node ?? []).slice(1).filter((x) => typeof x === 'string' && /^-?\d/.test(x)).map(Number);

// Edge.Cuts 只提供对账用的外接框，单独保留，避免把近似路径用作板边安全判定。
function boardProfile(top, layerNameOf) {
  const onEdge=n=>Array.isArray(n) && layerNameOf(n)==='Edge.Cuts';
  const cuts=top.filter(onEdge);
  const unsupported=reason=>({reason,bbox:null});
  if (top.some(n=>Array.isArray(n) && (n[0]==='footprint' || n[0]==='module') && n.some(onEdge))) {
    return unsupported('含封装内的板边图形');
  }
  if (!cuts.length) return null;
  let sagittaMm=0;
  const segs=[];
  for (const n of cuts) {
    const point=name=>{
      const c=child(n,name);
      if (c?.length!==3 || c.slice(1).some(t=>typeof t!=='string' || !t.trim() || !Number.isFinite(Number(t)))) return null;
      return {x:Number(c[1]),y:Number(c[2])};
    };
    const a=point('start'),b=point('end');
    if (!a || !b) return unsupported('端点不全或含未支持的板边对象');
    if (n[0]==='gr_line') segs.push([a,b]);
    else if (n[0]==='gr_rect') segs.push([a,{x:b.x,y:a.y},b,{x:a.x,y:b.y},a]);
    else if (n[0]==='gr_arc') {
      const mid=point('mid');
      const arc=mid && arcThrough3Points(a,mid,b,0.001);
      if (!arc || !(arc.sagitta<=0.00100001)) return unsupported('圆弧退化或无法保证离散误差');
      sagittaMm=Math.max(sagittaMm,arc.sagitta);
      segs.push([a,...arc.pts]);
    } else return unsupported('含未支持的板边对象 '+n[0]);
  }
  const result=profileBounds(segs);
  return result ? {...result,sagittaMm} : unsupported('未确认唯一闭环，可能存在断口、分支、多轮廓、交叉或超限');
}

// F199 圆、长圆都是轴对齐的胶囊，钻孔与焊盘共用旋转角。只有轮廓被钻孔
// 完整包住，且没有额外铜形或偏移，才能断言该 NPTH 不提供焊盘铜。
function simpleNpth(pad, shape, size, drill) {
  if (!drill || !['circle','oval'].includes(shape) || size.length!==2 ||
      size.some(n=>!(n>0) || !Number.isFinite(n)) || (shape==='circle' && size[0]!==size[1])) return null;
  if (child(pad,'padstack') || child(pad,'primitives') || child(pad,'offset') ||
      children(pad,'drill').length!==1 || children(pad,'size').length!==1 || child(pad,'size').length!==3) return null;
  const oval=drill[1]==='oval', dims=oval ? 4 : 2;
  if (drill.length!==dims || drill.slice(1).some(Array.isArray)) return null;
  const width=Number(drill[oval ? 2 : 1]), height=oval ? Number(drill[3]) : width;
  if (![width,height].every(n=>Number.isFinite(n) && n>0)) return null;
  if (size[0]<=width && size[1]<=height) return 'none';
  return shape==='circle' && width===height && width<size[0] ? 'ring' : null;
}

/**
 * 读图元的 `(uuid …)`。
 *
 * 为什么要留它：KiCad 自己的 DRC 报告（`kicad-cli pcb drc --format json`）用 uuid 指认
 * "这条违规是哪两个对象"，而我们只能用位置去猜。留着 uuid 就能做**逐对象对账**
 * （见 src/evidence/drcCompare.js）：同一个对象对在两边都能对上，才谈得上"交叉验证"。
 * 文件里没有 uuid 的板（很老的格式）留空字符串，对账时退化为按位置匹配。
 */
const uuidOf = (node) => {
  const u = child(node, 'uuid');
  if (u) return typeof u[1] === 'string' ? u[1] : '';
  // KiCad 6/7 可把完整 UUID 写在 tstamp。更老的短时间戳不能当跨报告身份。
  const stamp = child(node, 'tstamp')?.[1];
  return typeof stamp === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(stamp)
    && !/^0+(?:-0+)*$/.test(stamp) ? stamp.toLowerCase() : '';
};

/* ───────────────────────── 层映射 ───────────────────────── */

/**
 * KiCad 层名 → IR 层号。
 *
 * 规则：F.Cu = 1、B.Cu = 2、内层 `In<k>.Cu` = 100 + k。
 * 内层用 100+ 是为了避开 IR 里 `layerId === 12` 的"多层/贯通"特殊语义（见 shapes.primLayers）。
 * @param {string} name
 * @returns {number|null}
 */
export function layerIdOf(name) {
  const s = String(name ?? '');
  if (s === 'F.Cu') return 1;
  if (s === 'B.Cu') return 2;
  const m = /^In(\d+)\.Cu$/.exec(s);
  if (m) return 100 + Number(m[1]);
  return null;
}

/* ───────────────────────── 三点定弧 ───────────────────────── */

/**
 * 由起点 / 中点 / 终点求圆，并按弦高容差离散成折线。
 * @param {{x:number,y:number}} p0
 * @param {{x:number,y:number}} pm
 * @param {{x:number,y:number}} p1
 * @param {number} [sagittaMm]
 * @returns {{pts:{x:number,y:number}[], sagitta:number, r:number}|null}
 */
export function arcThrough3Points(p0, pm, p1, sagittaMm = ARC_SAGITTA_MM) {
  const ax = p0.x; const ay = p0.y;
  const bx = pm.x; const by = pm.y;
  const cx = p1.x; const cy = p1.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null; // 三点共线：退化
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  const a0 = Math.atan2(ay - uy, ax - ux);
  const am = Math.atan2(by - uy, bx - ux);
  const a1 = Math.atan2(cy - uy, cx - ux);
  // 判断走哪一边：从 a0 到 a1 的两条弧，看中点落在哪条上
  const norm = (t) => {
    let v = t % (Math.PI * 2);
    if (v < 0) v += Math.PI * 2;
    return v;
  };
  const ccwSweep = norm(a1 - a0);
  const ccwHasMid = norm(am - a0) <= ccwSweep;
  const sweep = ccwHasMid ? ccwSweep : -(Math.PI * 2 - ccwSweep);
  const dir = sweep >= 0 ? 1 : -1;
  const total = Math.abs(sweep);
  const ratio = 1 - Math.min(sagittaMm, r) / r;
  const step = Math.max(1e-3, 2 * Math.acos(Math.max(-1, Math.min(1, ratio))));
  const steps = Math.max(2, Math.min(2048, Math.ceil(total / step)));
  const pts = [];
  for (let k = 1; k <= steps; k++) {
    const ang = a0 + dir * total * (k / steps);
    pts.push({ x: ux + r * Math.cos(ang), y: uy + r * Math.sin(ang) });
  }
  pts[pts.length - 1] = { x: p1.x, y: p1.y }; // 终点精确落位
  const actualSag = r * (1 - Math.cos(total / steps / 2));
  return { pts, sagitta: actualSag, r };
}

/* ───────────────────────── custom 焊盘 ───────────────────────── */

/**
 * 一个 custom 焊盘 = **锚点形状 ∪ 各图元**，不是"图元取代锚点"（F64）。
 *
 * 这一点不是猜的，来自两处独立证据：
 *   1. KiCad 官方 s-expression 格式文档：`(primitives …)` 里的图形项"**定义** custom 焊盘形状"，
 *      `(width)` 是图形项的**线宽**，`(fill yes)` 表示该图形项要填充；
 *      图形项里还包括 "annotation bounding box"（标注包围盒）。
 *      https://dev-docs.kicad.org/en/file-formats/sexpr-intro/
 *   2. KiCad 源码 `PAD::MergePrimitivesAsPolygon`（pcbnew/pad.cpp）先把**锚点**种进合并多边形
 *      （矩形锚点取 `SHAPE_RECT(GetSize())`，其它锚点取半径 `size.x/2` 的圆），
 *      再把每个图元转成多边形合并进去；而 `gr_bbox` / `gr_vector` 解析时被 `SetIsProxyItem()` 标记，
 *      两个形状构建路径都会跳过 proxy 项 —— 也就是说**标注包围盒不出铜**。
 *
 * 于是 F63 的两个做法都得改：
 *   · 旧版只取图元、丢掉锚点 → 焊盘少一块铜（全部 77 个 custom 焊盘都受影响）；
 *   · 旧版把 `(width w)` 当噪声忽略，而 w>0 的多边形/圆实际是"填充 + 线宽外扩 w/2" → 少最多 0.127 mm 铜
 *     （语料里 25 个焊盘 w>0，最大 0.25318 mm）。
 * 少铜是**危险方向**：间距被系统性高估 → 真违规可能被判成"安全"。
 *
 * 建模方式：把焊盘表达成**部件的并集**（每个部件都是凸的：多边形/圆/线段胶囊），
 * 判定器对两个图元取"部件对距离的最小值"，正好就是并集的距离语义，无需做多边形布尔运算。
 *
 * 每个部件的坐标系：**焊盘自身坐标系**（相对锚点、未旋转、未套器件变换）。
 * 调用方负责先乘焊盘角、再乘器件变换。
 *
 * @typedef {{t:'poly', pts:{x:number,y:number}[]}
 *         | {t:'circle', c:{x:number,y:number}, r:number}
 *         | {t:'seg', a:{x:number,y:number}, b:{x:number,y:number}, r:number}} PadPart
 */

/** 解析时被 KiCad 标记为 proxy、且两条形状构建路径都会跳过的图元：不出铜 */
const PROXY_PRIMS = new Set(['gr_bbox', 'gr_vector']);

/** 点集包围盒 */
const bboxOfPts = (pts) => {
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  return { x0, x1, y0, y1 };
};

/** 读 `(pts (xy …) …)`；嵌 arc 的多边形不建模，如实拒绝 */
const readPtsOf = (node) => {
  const ptsNode = child(node, 'pts');
  if (!ptsNode) return { reject: 'no-pts' };
  const out = [];
  for (const item of ptsNode.slice(1)) {
    if (!Array.isArray(item)) continue;
    if (item[0] === 'xy') {
      const [x, y] = nums(item);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { reject: 'xy-unparsed' };
      out.push({ x, y });
    } else if (item[0] === 'arc') {
      // KiCad 7 起允许多边形顶点里嵌 arc：未建模，如实拒绝（语料里 0 例）
      return { reject: 'pts-arc' };
    }
  }
  if (out.length < 3) return { reject: 'pts-too-few' };
  return { pts: out };
};

/** 线宽 w 的描边：闭合多边形 → 每条边一个半径 w/2 的胶囊（并集 == 多边形与圆盘的 Minkowski 和，精确） */
const strokeClosed = (pts, r) => {
  const out = [];
  for (let i = 0, n = pts.length; i < n; i++) out.push({ t: 'seg', a: pts[i], b: pts[(i + 1) % n], r });
  return out;
};

/**
 * 读 custom 焊盘的铜：锚点 ∪ 图元。
 *
 * 已建模（精确）：
 *   · 锚点 `(options (anchor rect|circle))` + `(size)`：rect → 矩形，其余 → 半径 size.x/2 的圆
 *   · `gr_poly` / `gr_rect`，`(fill yes)` → 多边形；线宽 w>0 时再加 w/2 的描边胶囊
 *   · `gr_circle`，`(fill yes)` → 圆盘；线宽 w>0 时并集正好是半径 r+w/2 的圆盘
 *   · `gr_line`、`gr_arc`（未填充）→ 半径 w/2 的胶囊链；arc 折线化，弦高记入 approxErrMm
 *   · `gr_bbox` / `gr_vector` → 不出铜（见上），只计数
 *
 * 未建模（拒绝并记原因，绝不猜）：
 *   · `(fill no)` 的闭合图形（是**环**，需要挖洞，并集表达不了）
 *   · `gr_curve`（贝塞尔）、多边形顶点里嵌 `arc`、填充的 `gr_arc`（扇形）
 *
 * @param {any[]} pad `(pad ...)` 节点
 * @param {{sagittaMm?:number}} [opts]
 * @returns {{parts:PadPart[], approxErrMm:number, proxies:number, rejected:string[], assumedAnchor:boolean}}
 */
export function customPadParts(pad, opts = {}) {
  const sagittaMm = opts.sagittaMm ?? ARC_SAGITTA_MM;
  /** @type {PadPart[]} */
  const parts = [];
  const rejected = [];
  let proxies = 0;
  let maxSag = 0;

  // ── 锚点 ──
  const size = nums(child(pad, 'size'));
  const optionsNode = child(pad, 'options');
  const anchorNode = optionsNode ? child(optionsNode, 'anchor') : null;
  const assumedAnchor = !anchorNode;
  // pad.cpp: `PAD_SHAPE::RECTANGLE` 取 SHAPE_RECT(GetSize())，其余取半径 size.x/2 的圆
  const anchorKind = String(anchorNode?.[1] ?? 'circle');
  if (anchorKind === 'rect') {
    const w = size[0] ?? 0;
    const h = size[1] ?? 0;
    if (w > 0 && h > 0) {
      parts.push({
        t: 'poly',
        pts: [
          { x: -w / 2, y: -h / 2 }, { x: w / 2, y: -h / 2 },
          { x: w / 2, y: h / 2 }, { x: -w / 2, y: h / 2 },
        ],
      });
    }
  } else {
    const r = (size[0] ?? 0) / 2;
    if (r > 0) parts.push({ t: 'circle', c: { x: 0, y: 0 }, r });
  }

  // ── 图元 ──
  const primsNode = child(pad, 'primitives');
  const items = primsNode
    ? primsNode.filter((x) => Array.isArray(x) && /^gr_/.test(String(x[0] ?? '')))
    : [];

  /** 闭合图形（多边形/矩形/圆）共用：填充 + 描边 */
  const addClosed = (kind, pts, fill, width) => {
    const r = width / 2;
    if (fill) {
      parts.push({ t: 'poly', pts });
      if (r > 0) parts.push(...strokeClosed(pts, r));
    } else if (r > 0) {
      rejected.push(`unfilled-${kind}`); // 环：并集表达不了，不猜
    }
  };

  for (const it of items) {
    const tag = String(it[0]);
    if (PROXY_PRIMS.has(tag)) { proxies++; continue; }
    const width = Number(nums(child(it, 'width'))[0] ?? 0);
    const fillNode = child(it, 'fill');
    const fill = fillNode ? String(fillNode[1]) === 'yes' : false;
    const w = Number.isFinite(width) && width > 0 ? width : 0;

    if (tag === 'gr_poly' || tag === 'gr_rect') {
      let pts;
      if (tag === 'gr_rect') {
        const s = nums(child(it, 'start'));
        const e = nums(child(it, 'end'));
        if (s.length < 2 || e.length < 2) { rejected.push('gr_rect-unparsed'); continue; }
        pts = [
          { x: s[0], y: s[1] }, { x: e[0], y: s[1] },
          { x: e[0], y: e[1] }, { x: s[0], y: e[1] },
        ];
      } else {
        const r = readPtsOf(it);
        if (r.reject) { rejected.push(`gr_poly-${r.reject}`); continue; }
        pts = r.pts;
      }
      addClosed(tag === 'gr_rect' ? 'rect' : 'poly', pts, fill, w);
      continue;
    }

    if (tag === 'gr_circle') {
      const c = nums(child(it, 'center'));
      const e = nums(child(it, 'end'));
      if (c.length < 2 || e.length < 2) { rejected.push('gr_circle-unparsed'); continue; }
      const r0 = Math.hypot(e[0] - c[0], e[1] - c[1]);
      if (!(r0 > 0)) { rejected.push('gr_circle-zero'); continue; }
      if (fill) {
        // 填充圆盘 ∪ 半径 r0 处线宽 w 的描边环 = 半径 r0 + w/2 的圆盘（精确）
        parts.push({ t: 'circle', c: { x: c[0], y: c[1] }, r: r0 + w / 2 });
      } else if (w > 0) {
        rejected.push('unfilled-circle');
      }
      continue;
    }

    if (tag === 'gr_line') {
      const s = nums(child(it, 'start'));
      const e = nums(child(it, 'end'));
      if (s.length < 2 || e.length < 2) { rejected.push('gr_line-unparsed'); continue; }
      if (w > 0) parts.push({ t: 'seg', a: { x: s[0], y: s[1] }, b: { x: e[0], y: e[1] }, r: w / 2 });
      continue;
    }

    if (tag === 'gr_arc') {
      if (fill) { rejected.push('filled-arc'); continue; }
      const s = nums(child(it, 'start'));
      const m = child(it, 'mid');
      const e = nums(child(it, 'end'));
      if (!m || s.length < 2 || e.length < 2) { rejected.push('gr_arc-unparsed'); continue; }
      const [mx, my] = nums(m);
      const arc = arcThrough3Points({ x: s[0], y: s[1] }, { x: mx, y: my }, { x: e[0], y: e[1] }, sagittaMm);
      if (!arc) { rejected.push('gr_arc-collinear'); continue; }
      maxSag = Math.max(maxSag, arc.sagitta);
      if (w <= 0) continue; // 零线宽圆弧：画得出、没有铜
      const chain = [{ x: s[0], y: s[1] }, ...arc.pts];
      for (let i = 0; i < chain.length - 1; i++) {
        parts.push({ t: 'seg', a: chain[i], b: chain[i + 1], r: w / 2 });
      }
      continue;
    }

    if (tag === 'gr_curve') { rejected.push('gr_curve'); continue; }
    rejected.push(`unknown:${tag}`);
  }

  return { parts, approxErrMm: maxSag, proxies, rejected, assumedAnchor };
}

/* ───────────────────────── 主转换 ───────────────────────── */

/**
 * 读 `.kicad_pcb` 文本 → IR。
 *
 * @param {string} text
 * @param {{project?:string, sagittaMm?:number, padOnly?:boolean, withReferences?:boolean,reviewCopper?:boolean,reviewLines?:boolean}} [opts]
 * @returns {{ir:any, stats:any, warnings:string[]}}
 */
export function kicadPcbToIr(text, opts = {}) {
  const sagittaMm = opts.sagittaMm ?? ARC_SAGITTA_MM;
  const doc = parseSexpr(text);
  const top = doc.find((x) => Array.isArray(x) && x[0] === 'kicad_pcb');
  if (!top) throw new Error('不是 .kicad_pcb 文件：顶层不是 (kicad_pcb ...)');

  const warnings = [];
  const stats = {
    segments: 0, arcs: 0, vias: 0, zones: 0, zonesWithoutFill: 0,
    footprints: 0, pads: 0, padsUnsupported: 0, netsDeclared: 0,
    npthDrillOnly: 0, npthWithNet: 0, npthUnknown: 0, npthCopperReview: 0, npthRings: 0,
    nonCopperPads: 0, chamferedPads: 0, offsetPads: 0, partialVias: 0,
    invalidLayers: 0, ringLayersRemoved: 0, ringSettingsUnknown: 0,
    arcSagittaMaxMm: 0, zonePolygons: 0,
    /** 实际进了 IR 的焊盘（与 `pads` 之差就是没读进来的） */
    padsModeled: 0,
    /** 焊盘覆盖率的两个口径（F63）：声明（(pad ...) 条数）与建模 */
    padCoverage: null,
    /** custom 焊盘里哪些组合被建模 / 被拒绝（原因 → 个数） */
    customPads: 0,
    customModeled: 0,
    customRejected: {},
    /** 进了 IR 的 custom 焊盘一共有多少铜部件（F64：锚点 + 图元 + 描边） */
    customParts: 0,
    /** 有的部件读不懂 → 焊盘进了 IR 但少一块铜（覆盖率会因此偏高，必须单独说） */
    customPartial: 0,
    customPartRejected: {},
    /** `gr_bbox` / `gr_vector`：KiCad 标记为 proxy，不出铜，跳过是对的 */
    customProxies: 0,
    /** `(options (anchor …))` 缺失，按"非矩形锚点 = 半径 size.x/2 的圆"兜底 */
    customAnchorAssumed: 0,
    /** 器件位置读不出来（既没有 (at) 也没有可用 (transform)）→ 其焊盘一个都不许按 NaN 收 */
    footprintsNoPosition: 0,
    /** 器件用了 (transform ... (scale −1 ...)) 镜像，当前未建模 → 整器件跳过并计数 */
    footprintsScaled: 0,
    /** 器件位置来自 (transform ...) 而不是 (at)（KiCad 2026 起的新写法） */
    footprintsViaTransform: 0,
    copperRects: 0,
    /**
     * 落在铜层、未能建模的板级图形（F122）。已确认带网矩形铜另计。
     * 这类图形在 KiCad 里就是铜：`kicad-qa-sliver` 板上那 3 个 `gr_poly (fill solid) (layer "F.Cu")` 就是铜。
     * 只计数、不猜几何：**"0 图元"不等于"没有铜"**，调用方必须把这个数带进结论。
     */
    copperGraphics: { total: 0, byTag: {}, byLayer: {}, filled: 0 },
    /** 落在铜层的**位图**（`(image …)`）：不是矢量铜，本工具不建模，但"没建模"要说出来（F122） */
    copperImages: 0,
  };

  // 铜层：先把 (layers ...) 里所有 *.Cu 收齐并按 F → In1.. → B 排序
  const layerNodes = child(top, 'layers') ?? [];
  // KiCad 5 允许把铜层本名改成 Top、GND、3V3、Bottom。只在旧格式的层表中
  // 按铜层编号解析，不改网络名，也不套用到新版编号或同名的非铜层。
  const version = Number(child(top, 'version')?.[1]);
  const aliases = new Map();
  if (version > 0 && version <= 20171130) {
    for (const ln of layerNodes) {
      if (!Array.isArray(ln) || !['signal','power','mixed','jumper'].includes(ln[2])) continue;
      const index = Number(ln[0]);
      if (!Number.isInteger(index) || index < 0 || index > 31 || !ln[1]) continue;
      const canonical = index === 0 ? 'F.Cu' : index === 31 ? 'B.Cu' : 'In' + index + '.Cu';
      if (aliases.has(ln[1]) || (layerIdOf(ln[1]) !== null && ln[1] !== canonical))
        throw new Error('旧版 KiCad 铜层映射冲突：' + ln[1] + '。该板没进 IR，不是没有铜。');
      aliases.set(ln[1], canonical);
    }
  }
  const canonicalLayer = name => aliases.get(name) ?? name;
  const cuNames = [];
  for (const ln of layerNodes) {
    if (!Array.isArray(ln)) continue;
    const name = aliases.get(ln[1]) ?? ln.find((x) => typeof x === 'string' && /\.Cu$/.test(x));
    if (name) cuNames.push(name);
  }
  const order = (nm) => (nm === 'F.Cu' ? -1 : nm === 'B.Cu' ? 1e6 : Number(/^In(\d+)\.Cu$/.exec(nm)?.[1] ?? 0));
  cuNames.sort((a, b) => order(a) - order(b));
  const layers = cuNames.map((nm, i) => ({
    id: layerIdOf(nm),
    name: nm,
    kind: 'copper',
    order: i,
  }));
  const copperLayerIds = layers.map((l) => l.id);

  // 网络表：文件头部的 (net 0 "") / (net 1 "GND")
  //
  // 关键细节：不同 KiCad 版本写法不一样——焊盘可能写 `(net 3 "GND")`，
  // 而同一份文件里的走线/过孔可能只写 `(net 3)`。只认字符串名会让**走线全部变成无网络**，
  // 于是"异网短路""网表一致率"全部失真（实测把一致率从 65% 打到 100% 孤儿焊盘）。
  // 所以这里先建 编号 → 名字 的表，解析对象时两种写法都能落到同一个网络名上。
  const netNames = new Map();
  for (const nn of children(top, 'net')) {
    const code = nn[1];
    const nm = nn[2];
    if (typeof code === 'string' && /^\d+$/.test(code) && typeof nm === 'string') netNames.set(code, nm);
  }
  const declaredNets = new Map();
  for (const nm of netNames.values()) if (nm) declaredNets.set(nm, true);
  stats.netsDeclared = declaredNets.size;

  /** 对象上的网络名：KiCad 9 用 (net "NAME")，旧版/同一文件里的走线用 (net 3)；两种都要认得 */
  const netOf = (node) => {
    const nn = child(node, 'net');
    if (!nn) return '';
    const args = nn.slice(1);
    const name = args.find((x) => typeof x === 'string' && !/^-?\d+$/.test(x));
    if (name) return name;
    const code = args.find((x) => typeof x === 'string' && /^\d+$/.test(x));
    return code !== undefined ? (netNames.get(code) ?? '') : '';
  };
  const boardRects=[];
  // ── 板级图形按显式网络建模，未支持的铜仍计数（F122、F201）──
  //
  // 为什么非要数：`kicad-qa-sliver` 板上一个走线/焊盘/覆铜都没有，只有 3 个
  // `(gr_poly (fill solid) (layer "F.Cu"))`——那就是铜。不数的话，报告写"解析结果 0 图元"，
  // 读者会以为这块板没有铜，而真相是**我们没读**（"没读到 ≠ 没有"的第六次复发）。
  {
    const PROXY = new Set(['gr_bbox', 'gr_vector']); // KiCad 自己标成 proxy，不出铜
    const CLOSED = new Set(['gr_poly', 'gr_rect', 'gr_circle']);
    for (const node of top) {
      if (!Array.isArray(node)) continue;
      const tag = String(node[0] ?? '');
      // 位图落在铜层：不是矢量铜，单独计数（不给它编几何，也不假装它不存在）
      if (tag === 'image') {
        const ln = node.find((x) => Array.isArray(x) && x[0] === 'layer');
        if (/\.Cu$/.test(canonicalLayer(ln?.[1] ?? ''))) stats.copperImages++;
        continue;
      }
      if (!tag.startsWith('gr_') || PROXY.has(tag)) continue;      const layerNode = node.find((x) => Array.isArray(x) && x[0] === 'layer');
      const layerName = canonicalLayer(layerNode?.[1] ?? '');
      if (!/\.Cu$/.test(layerName)) continue;
      const stroke = child(node, 'stroke');
      // 注意 `child()` 内部就是 `node.find(...)`：node 为 null 会直接抛，所以这里必须逐个判空
      const width = stroke ? Number(nums(child(stroke, 'width'))[0] ?? 0) : 0;
      const fillNode = node.find((x) => Array.isArray(x) && x[0] === 'fill');
      const fillVal = fillNode ? String(fillNode[1] ?? 'no') : 'no';
      // 语料里 `fill` 有四种写法：`no` 1275 / `yes` 818 / `none` 134 / `solid` 7（KiCad 6→7 改过词）。
      // 只有 yes/solid 是"填了"；用白名单而不是 `!== 'no'`，否则 `none` 会被当成填充。
      const filled = fillVal === 'yes' || fillVal === 'solid';
      // 只有"填了的闭合图形"或"有宽度的线/弧"才真的是铜；`gr_text` 之类落在铜层也只是字
      if (tag==='gr_rect') {
        const layer=layerIdOf(layerName);
        const rect=copperLayerIds.includes(layer) && boardCopperRect(node,layer,netOf(node),uuidOf(node));
        if (rect) { boardRects.push(rect); continue; }
      }
      const isCopper = (CLOSED.has(tag) && filled) || (!CLOSED.has(tag) && width > 0);
      if (!isCopper && !(tag==='gr_rect' && (width>0 || Number(child(node,'width')?.[1])>0))) continue;
      stats.copperGraphics.total++;
      if (filled) stats.copperGraphics.filled++;
      stats.copperGraphics.byTag[tag] = (stats.copperGraphics.byTag[tag] ?? 0) + 1;
      stats.copperGraphics.byLayer[layerName] = (stats.copperGraphics.byLayer[layerName] ?? 0) + 1;
    }
    if (stats.copperGraphics.total) {
      const detail = Object.entries(stats.copperGraphics.byTag).map(([t, n]) => `${t} ${n}`).join(' / ');
      warnings.push(`有 ${stats.copperGraphics.total} 个铜层图形（${detail}）未建模，相关铜形没进 IR，不是没有。`
        + '**没读不等于没有铜**——这类板的"0 图元"不能读成"这块板没有铜"（F122）');
    }
  }

  const layerNameOf = (node) => {
    const ln = child(node, 'layer');
    return canonicalLayer(ln?.slice(1).find((x) => typeof x === 'string') ?? '');
  };

  /** @type {any[]} */
  const prims = [];
  let uid = 0;
  const push = (p) => { p.uid = ++uid; prims.push(p); return p; };
  const rings = [];
  const npth = [];
  const ringSettings = (node, prim, radians=0) => {
    if (child(node, 'remove_unused_layers')?.[1] !== 'yes') return;
    const ends = child(node, 'keep_end_layers')?.[1];
    const conn = child(node, 'zone_layer_connections');
    const zones = conn?.slice(1).map(name => layerIdOf(canonicalLayer(name)));
    const center = prim.raw.drillCenter ?? {x:prim.x,y:prim.y};
    const hole = ringDrill(center, child(node,'drill'), radians);
    if (!hole || !zones || !['yes','no'].includes(ends) || zones.some(id => !copperLayerIds.includes(id))) {
      stats.ringSettingsUnknown++;
      return;
    }
    rings.push({prim, keepEnds:ends === 'yes', zones, hole});
  };

  // 走线
  for (const seg of children(top, 'segment')) {
    const [x0, y0] = nums(child(seg, 'start'));
    const [x1, y1] = nums(child(seg, 'end'));
    const [w] = nums(child(seg, 'width'));
    const lid = layerIdOf(layerNameOf(seg));
    if (!Number.isFinite(x0) || !Number.isFinite(x1) || !(w > 0) || lid === null) continue;
    stats.segments++;
    push({
      id: `seg${uid + 1}`, kind: 'track', net: netOf(seg), layerIds: [lid], locked: false,
      width: w, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }],
      approxErrMm: 0, raw: { from: 'kicad:segment', unit: 'mm', uuid: uuidOf(seg) },
    });
  }

  // 圆弧走线：离散成多点折线胶囊，并把实际弦高写进 approxErrMm
  for (const arcNode of children(top, 'arc')) {
    const [x0, y0] = nums(child(arcNode, 'start'));
    const midNode = child(arcNode, 'mid');
    const [x1, y1] = nums(child(arcNode, 'end'));
    const [w] = nums(child(arcNode, 'width'));
    const lid = layerIdOf(layerNameOf(arcNode));
    if (!midNode || lid === null || !(w > 0)) continue;
    const [mx, my] = nums(midNode);
    const res = arcThrough3Points({ x: x0, y: y0 }, { x: mx, y: my }, { x: x1, y: y1 }, sagittaMm);
    if (!res) { warnings.push('arc 三点共线，按直线段处理'); continue; }
    stats.arcs++;
    stats.arcSagittaMaxMm = Math.max(stats.arcSagittaMaxMm, res.sagitta);
    push({
      id: `arc${uid + 1}`, kind: 'track', net: netOf(arcNode), layerIds: [lid], locked: false,
      width: w,
      points: [{ x: x0, y: y0 }, ...res.pts],
      approxErrMm: res.sagitta,
      raw: { from: 'kicad:arc', unit: 'mm', sagMm: res.sagitta, r: res.r, uuid: uuidOf(arcNode) },
    });
  }

  // 过孔：KiCad 给的是层对；本版按"贯通全部铜层"处理（与 connect.js 假设一致）
  for (const via of children(top, 'via')) {
    const [x, y] = nums(child(via, 'at'));
    const [size] = nums(child(via, 'size'));
    const drill = nums(child(via, 'drill'))[0];
    if (!(size > 0)) continue;
    const ends = child(via,'layers')?.slice(1);
    let span = copperLayerIds.slice();
    if (ends || ['blind','micro','buried'].includes(via[1])) {
      const indices = (ends ?? []).map(n => copperLayerIds.indexOf(layerIdOf(canonicalLayer(n))));
      if (indices.length !== 2 || indices.includes(-1) || indices[0] === indices[1]) {
        stats.invalidLayers++;
        continue;
      }
      span = copperLayerIds.slice(Math.min(...indices), Math.max(...indices)+1);
      if (span.length < copperLayerIds.length) stats.partialVias++;
    }
    stats.vias++;
    const prim = push({
      id: `via${uid + 1}`, kind: 'via', net: netOf(via), layerIds: span, locked: false,
      x, y, diameter: size, hole: drill > 0 ? drill : size * 0.5,
      approxErrMm: 0, raw: { from: 'kicad:via', unit: 'mm', uuid: uuidOf(via) },
    });
    ringSettings(via, prim);
  }

  // 覆铜：只取 filled_polygon（真实填充结果，与 R07 一致）
  for (const zone of children(top, 'zone')) {
    stats.zones++;
    const net = netOf(zone);
    const zoneLayer = layerIdOf(layerNameOf(zone));
    const fills = children(zone, 'filled_polygon');
    if (!fills.length) { stats.zonesWithoutFill++; continue; }
    for (const f of fills) {
      const fLayer = layerIdOf(layerNameOf(f)) ?? zoneLayer;
      if (fLayer === null) continue;
      const pts = children(child(f, 'pts') ?? [], 'xy').map((xy) => {
        const [px, py] = nums(xy);
        return { x: px, y: py };
      });
      if (pts.length < 3) continue;
      stats.zonePolygons++;
      push({
        id: `zone${uid + 1}`, kind: 'pour', net, layerIds: [fLayer], locked: false,
        name: '', priority: 0, poly: pts, holes: [],
        geometrySource: 'filled', approxErrMm: 0,
        raw: { from: 'kicad:filled_polygon', unit: 'mm', uuid: uuidOf(zone) },
      });
    }
  }

  // 复测时单独提供无网铜线的形状，不让它们自动继承焊盘网名。
  const reviewCopper = opts.reviewCopper || opts.reviewLines;
  const reviewLines=[], reviewPolygons=[];
  let skippedGraphics=0;
  // 器件与焊盘
  for (const fp of top.filter(n => Array.isArray(n) && (n[0] === 'footprint' || n[0] === 'module'))) {
    stats.footprints++;
    const ref=children(fp,'property').find(p=>p[1]==='Reference')?.[2] ??
      children(fp,'fp_text').find(t=>t[1]==='reference')?.[2];
    const value=children(fp,'property').find(p=>p[1]==='Value')?.[2] ??
      children(fp,'fp_text').find(t=>t[1]==='value')?.[2];
    const part=reviewCopper || (opts.withReferences && ref) ? {designator:ref,component:'fp'+stats.footprints,value} : {};
    // 器件位置有两种写法，必须都认（2026-12-09 由 KiCad QA 语料打出）：
    //   旧：`(at x y [rot])`
    //   新：`(transform (translate x y) (rotate deg) (scale 1 1))`   ← version 20260623+ 起
    // 只认旧写法会让**新格式板上的每一个焊盘**拿到 NaN 坐标，连通重建因此全盘失真
    // （实测 10 块板命中，其中 odbpp 532 个焊盘、issue24835 484 个焊盘）。
    const fpAt = nums(child(fp, 'at'));
    let fx = NaN;
    let fy = NaN;
    let fro = 0;
    if (fpAt.length >= 2) {
      [fx, fy] = fpAt;
      fro = Number(fpAt[2] ?? 0);
    } else {
      const tr = child(fp, 'transform');
      if (tr) {
        const tn = nums(child(tr, 'translate'));
        const rt = nums(child(tr, 'rotate'));
        const sc = nums(child(tr, 'scale'));
        if (sc.length >= 2 && (Math.abs(sc[0] - 1) > 1e-9 || Math.abs(sc[1] - 1) > 1e-9)) {
          stats.footprintsScaled++;
          continue; // 镜像/缩放未建模：整器件跳过，不许把焊盘摆到"差不多"的位置
        }
        if (tn.length >= 2) {
          fx = tn[0];
          fy = tn[1];
          fro = rt.length ? Number(rt[0]) : 0;
          stats.footprintsViaTransform++;
        }
      }
    }
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) {
      stats.footprintsNoPosition++;
      continue;
    }
    const fa = (fro * Math.PI) / 180;
    const fcos = Math.cos(fa);
    const fsin = Math.sin(fa);
    /**
     * 绕原点旋转 `deg` 度，**KiCad 约定**（F65）。
     *
     * KiCad 的板坐标是 y 向下，而它的 `RotatePoint()` 用的是
     * `rx = x·cos + y·sin, ry = −x·sin + y·cos`——正是"屏幕上逆时针"。
     * 之前这里写的是数学课本里的 `(x·cos − y·sin, x·sin + y·cos)`，
     * 等于把**所有转过角度的器件**沿 y 镜像了一遍：
     * 90° 的器件里，(1,0) 的焊盘会落到 (0,+1) 而不是 (0,−1)。
     *
     * 这不是靠读源码定的，是拿语料当标尺量出来的：同网走线端点常被画在焊盘中心，
     * 用四种候选公式去命中"端点 ⇄ 焊盘中心"（1 µm 内），
     * 现有公式唯一命中 **0** 次、本公式唯一命中 **24** 次（另 115 次两式重合，多为 180°）。
     */
    const rot = (x, y) => ({ x: x * fcos + y * fsin, y: -x * fsin + y * fcos });
    if (reviewCopper) {
      const tie = child(fp,'net_tie_pad_groups');
      if (tie) part.netTieGroups=tie.slice(1);
      const toBoard = (x,y) => {
        const p=rot(x,y);
        return {x:fx+p.x,y:fy+p.y};
      };
      for (const node of fp) {
        if (!Array.isArray(node) || !['fp_line','fp_poly','fp_rect','fp_arc','fp_circle','fp_curve'].includes(node[0])) continue;
        const name=layerNameOf(node);
        if (!name.endsWith('.Cu')) continue;
        const layer=layerIdOf(name);
        const raw={...part,from:'kicad:'+node[0],uuid:uuidOf(node)};
        const g=layer !== null && copperLayerIds.includes(layer) && !netOf(node) && footprintCopper(node,toBoard,layer,raw);
        if (!g) { skippedGraphics++; continue; }
        g.uid='graphic'+(reviewLines.length+reviewPolygons.length+1);
        (node[0]==='fp_line'?reviewLines:reviewPolygons).push(g);
      }
    }
    for (const pad of children(fp, 'pad')) {
      const padName = pad[1] ?? '';
      const type = String(pad[2] ?? '');
      const shape = String(pad[3] ?? '');
      const at = nums(child(pad, 'at'));
      const [px, py] = at;
      // KiCad 写入封装相对位置和板上绝对朝向。角度省略表示板上 0°。
      const angle = Number(at[2] ?? 0);
      const size = nums(child(pad, 'size'));
      const net = netOf(pad);
      const layerNames = (child(pad, 'layers') ?? []).slice(1).filter(x => typeof x === 'string').map(canonicalLayer);
      const through = layerNames.includes('*.Cu');
      const padLayers = layerNames.flatMap(n => n === 'F&B.Cu' ? [1,2] : [layerIdOf(n)]).filter(l => l !== null);
      // 开钢网和阻焊开窗也使用 pad 记录。只有声明铜层的对象才能参与铜的连通性。
      const noCopper=!through && !padLayers.length && layerNames.length &&
          layerNames.every(n => /^(?:F|B|\*)\.(?:Mask|Paste|SilkS|Adhes)$/.test(n));
      let npthRadius;
      if (type==='np_thru_hole') {
        const drill=child(pad,'drill'), point=rot(px,py);
        const center={x:fx+point.x,y:fy+point.y};
        const valid=[px,py,center.x,center.y,angle].every(Number.isFinite);
        const hole=valid ? ringDrill(center,drill,-angle*Math.PI/180) : null;
        const copper=hole && (through || (padLayers.length && padLayers.every(id=>copperLayerIds.includes(id))))
          ? simpleNpth(pad,shape,size,drill) : null;
        // 保留机械孔，包括仅声明阻焊层者。纯钻孔占用原编号，后续铜对象的 uid 不漂移。
        const record={...part,uuid:uuidOf(pad),padNumber:String(padName),net,center:valid ? center : null,
          hole,sourceLayers:layerNames,outline:shape,sizeMm:size,copper:noCopper ? 'mask-only' : copper ?? 'unresolved'};
        npth.push(record);
        if (!hole) stats.npthUnknown++;
        if (noCopper || copper==='none') {
          if (net) stats.npthWithNet++;
          if (noCopper) stats.nonCopperPads++;
          else { stats.npthDrillOnly++; record.uid=++uid; }
          continue;
        }
        stats.npthCopperReview++;
        if (copper==='ring') {
          npthRadius=hole.r;
          stats.npthRings++;
        }
      }
      if (noCopper) {
        stats.nonCopperPads++;
        continue;
      }
      stats.pads++;
      if (!through && (!padLayers.length || padLayers.some(l => !copperLayerIds.includes(l)))) {
        stats.padsUnsupported++;
        stats.invalidLayers++;
        continue;
      }
      // custom 焊盘的真实几何在 `(primitives ...)` 里，(size) 只是锚点尺寸（常常是 0），
      // 所以"尺寸必须 > 0"这条门槛不能套在 custom 上（F63）。
      if (shape !== 'custom' && (!(size[0] > 0) || !(size[1] > 0))) { stats.padsUnsupported++; continue; }

      // 焊盘位置：KiCad 把 `(at x y)` 存在**器件局部未旋转**坐标系里，
      // 渲染时再整体乘上器件角度。所以世界坐标 = 器件原点 + R(器件角)·(x, y)（R 见上面的 rot）。
      // 焊盘自己的角度只影响**形状朝向**，不参与位置旋转——
      // 这里如果重复乘一次焊盘角度，180° 的器件会把焊盘镜像到错误的一侧（实测过）。
      const w = rot(px, py);
      const anchor = {x:fx+w.x, y:fy+w.y};
      // 焊盘局部轮廓只绕板上中心旋转一次。shapes.js 用数学正方向，与 KiCad 相反。
      const pr = (-angle * Math.PI) / 180;
      const cs = Math.cos(pr), sn = Math.sin(pr);
      // drill/offset 表示相对于钻孔中心的铜形偏移，方向随焊盘绝对角。
      const offset = nums(child(child(pad,'drill') ?? [],'offset'));
      const [dx=0,dy=0] = offset;
      const wx = anchor.x + dx*cs - dy*sn;
      const wy = anchor.y + dx*sn + dy*cs;
      if (dx || dy) stats.offsetPads++;
      const padToAbs = ({x,y}) => ({x: wx + x*cs - y*sn, y: wy + x*sn + y*cs});

      let shapeMm = null;
      /** @type {{x:number,y:number}[]|null} custom 焊盘的绝对多边形（单部件时的兼容字段） */
      let polyAbs = null;
      /** @type {any[]|null} custom 焊盘的绝对部件并集（F64） */
      let partsAbs = null;
      let padErr = 0;
      if (shape === 'circle') shapeMm = ['ELLIPSE', size[0], size[0], 0];
      else if (shape === 'oval') {
        // KiCad oval 是直边加两段半圆。显式给出胶囊，避免椭圆近似漏算两肩的铜。
        const [width,height] = size;
        const x = Math.max(0,width-height)/2, y = Math.max(0,height-width)/2;
        shapeMm = ['OVAL',width,height,0];
        partsAbs = [{type:'capsule',a:padToAbs({x:-x,y:-y}),b:padToAbs({x,y}),r:Math.min(width,height)/2}];
      }
      else if (shape === 'rect') shapeMm = ['RECT', size[0], size[1], 0];
      else if (shape === 'roundrect') {
        const ratio = Number(nums(child(pad, 'roundrect_rratio'))[0] ?? 0.25);
        shapeMm = ['RECT', size[0], size[1], Math.min(size[0], size[1]) * ratio];
        const corners = child(pad,'chamfer')?.slice(1);
        if (corners?.length) {
          const cut = Number(child(pad,'chamfer_ratio')?.[1]);
          const points = chamferOutline(size[0], size[1], cut, corners, shapeMm[3]);
          if (!points) {
            stats.customRejected.chamfer = (stats.customRejected.chamfer ?? 0)+1;
            stats.padsUnsupported++;
            continue;
          }
          polyAbs = points.map(padToAbs);
          if (new Set(corners).size === 4) shapeMm[3] = 0;
          stats.chamferedPads++;
        }
      } else if (shape === 'trapezoid') {
        // 梯形焊盘：`(rect_delta dx dy)` 让**一端缩 dx、另一端胀 dx**（PADSTACK::SHAPE_PROPS
        // 原文"half the delta squeezes one end and half expands the other"，且只有一根轴非零）。
        // 四个角点的公式来自 KiCad 自己的 `specctra_export.cpp`（它注明了与
        // class_pad_draw_functions.cpp 一致），不是猜的：
        //   LL(-dx - ddy, -dy - ddx) UL(-dx + ddy, +dy + ddx)
        //   UR(+dx - ddy, +dy - ddx) LR(+dx + ddy, -dy + ddx)   其中 ddx=delta.x/2, ddy=delta.y/2
        const [dw, dh] = size;
        const delta = nums(child(pad, 'rect_delta'));
        const ddx = (delta[0] ?? 0) / 2;
        const ddy = (delta[1] ?? 0) / 2;
        if (delta[0] && delta[1]) {
          // "只有一根轴非零"是文档写死的约束；两根都非零时我们自己也不知道该按哪个公式
          stats.customRejected['trapezoid-both-axis'] = (stats.customRejected['trapezoid-both-axis'] ?? 0) + 1;
          stats.padsUnsupported++;
          continue;
        }
        const hx = dw / 2;
        const hy = dh / 2;
        const local = [
          { x: -hx - ddy, y: -hy - ddx }, { x: -hx + ddy, y: hy + ddx },
          { x: hx - ddy, y: hy - ddx }, { x: hx + ddy, y: -hy + ddx },
        ];
        polyAbs = local.map(padToAbs);
        shapeMm = ['TRAPEZOID', dw + 2 * Math.abs(ddy), dh + 2 * Math.abs(ddx), 0];
      } else if (shape === 'custom') {
        stats.customPads++;
        const g = customPadParts(pad, { sagittaMm });
        if (!g.parts.length) {
          // 一个部件都建不出来：整个焊盘不进 IR，并说清原因（不是"这个焊盘不存在"）
          const why = g.rejected.length ? g.rejected.join('+') : 'no-parts';
          stats.customRejected[why] = (stats.customRejected[why] ?? 0) + 1;
          stats.padsUnsupported++;
          continue;
        }
        stats.customModeled++;
        stats.customParts += g.parts.length;
        stats.customProxies += g.proxies;
        if (g.assumedAnchor) stats.customAnchorAssumed++;
        if (g.rejected.length) {
          // 部分建模：有的部件读不懂 → 焊盘进 IR 但**少一块铜**，必须单独记账，
          // 否则"覆盖率 100%"会把"几何不完整"伪装成"完全读懂了"（F64）。
          stats.customPartial++;
          for (const why of g.rejected) stats.customPartRejected[why] = (stats.customPartRejected[why] ?? 0) + 1;
        }
        padErr = g.approxErrMm;
        // 圆心、线段端点与多边形顶点走同一套变换。
        partsAbs = g.parts.map((part) => {
          if (part.t === 'circle') return { type: 'circle', c: padToAbs(part.c), r: part.r };
          if (part.t === 'seg') return { type: 'capsule', a: padToAbs(part.a), b: padToAbs(part.b), r: part.r };
          return { type: 'poly', pts: part.pts.map(padToAbs) };
        });
        // 单部件多边形时仍写 polyAbsoluteMm：老 IR 消费方（报告、离线工具）只认这个字段
        if (partsAbs.length === 1 && partsAbs[0].type === 'poly') polyAbs = partsAbs[0].pts;
        // shapeMm 保留"外接尺寸"语义（intent.js 的保守半边长为 max(w,h)/2），
        // 取**并集**的包围盒，而不是各部件尺寸的最大值——后者会把分开摆放的部件算小
        let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
        const grow = (px0, py0, px1, py1) => {
          x0 = Math.min(x0, px0); y0 = Math.min(y0, py0);
          x1 = Math.max(x1, px1); y1 = Math.max(y1, py1);
        };
        for (const q of partsAbs) {
          if (q.type === 'circle') grow(q.c.x - q.r, q.c.y - q.r, q.c.x + q.r, q.c.y + q.r);
          else if (q.type === 'capsule') {
            grow(Math.min(q.a.x, q.b.x) - q.r, Math.min(q.a.y, q.b.y) - q.r,
              Math.max(q.a.x, q.b.x) + q.r, Math.max(q.a.y, q.b.y) + q.r);
          } else {
            const b = bboxOfPts(q.pts);
            grow(b.x0, b.y0, b.x1, b.y1);
          }
        }
        shapeMm = ['CUSTOM', x1 - x0, y1 - y0, 0];
      } else {
        stats.padsUnsupported++; // trapezoid：语料里只有 2 个，如实计数，不猜几何
        continue;
      }
      stats.padsModeled++;
      const prim = push({
        id: `pad${uid + 1}`, kind: 'pad', net, layerIds: through ? [12] : [...new Set(padLayers)], locked: false,
        x: wx, y: wy, rotation: (180 - angle % 180) % 180, padNumber: String(padName), padType: type,
        shape: shapeMm, shapeMm, polyAbsoluteMm: polyAbs, partsAbsMm: partsAbs,
        approxErrMm: padErr,
        raw: { from: 'kicad:pad', shape, unit: 'mm', uuid: uuidOf(pad), ...part,
          ...(dx || dy ? {drillCenter:anchor} : {}),
          ...(npthRadius ? {npthRadiusMm:npthRadius} : {}),
          ...(opts.withReferences || reviewCopper ? {
            pinFunction:child(pad,'pinfunction')?.[1], pinType:child(pad,'pintype')?.[1],
          } : {}) },
      });
      if (type==='np_thru_hole') npth.at(-1).uid=prim.uid;
      ringSettings(pad, prim, pr);
    }
  }

  // 放在原有图元之后，保留原对象编号。图形未经过自动避让，异网重叠仍按实铜。
  stats.copperRects=boardRects.length;
  for (const rect of boardRects) push({id:'rect'+(uid+1),...rect});

  /* ── 覆铜语义自检 ──
   KiCad 的 filled_polygon 本应是"已经挖掉反焊盘的真实铜"。如果它其实只是**外轮廓**，
   那么把异网焊盘算成"压在铜里"就会造出一批假短路。这里先量一遍：某个覆铜多边形里
   若包含别的网络的焊盘中心，就当"填充语义未确认"，降级为 unknown
   ——connect.js 对 unknown 覆铜不与异网合并（与 F15/R07 的纪律一致），
   于是结论变成"未裁定"而不是"短路"。宁可少说，不许说错。 */
  stats.ringLayersRemoved = applyRingLayers(prims, copperLayerIds, rings);
  const padCenters = prims.filter(p => p.kind === 'pad');
  let pourSemanticsUnresolved = 0;
  for (const p of prims) {
    if (p.kind !== 'pour') continue;
    let foreign = 0;
    for (const c of padCenters) {
      if (c.net === p.net || (!c.layerIds.includes(12) && !c.layerIds.includes(p.layerIds[0]))) continue;
      if (pointInPolygon(p.poly, c)) { foreign++; if (foreign > 0) break; }
    }
    if (foreign > 0) {
      p.geometrySource = 'unknown';
      p.raw.pourSemantics = 'filled_polygon 包含异网焊盘中心 → 填充语义未确认，按未裁定处理';
      pourSemanticsUnresolved++;
    }
  }
  stats.pourSemanticsUnresolved = pourSemanticsUnresolved;

  // 铜焊盘覆盖率：声明不含明确的纯开窗等非铜记录，未能解析的记录仍保留在分母。
  // 建模 = 真进了 IR 的焊盘数。差值不是"这块板就这么多焊盘"，是我们没读进来。
  stats.padCoverage = stats.pads ? +(stats.padsModeled / stats.pads).toFixed(4) : null;
  if (stats.invalidLayers) warnings.push(`${stats.invalidLayers} 个过孔或焊盘铜层范围无效，没进 IR，不是没有。`);
  if (stats.nonCopperPads) warnings.push(`${stats.nonCopperPads} 条 pad 记录仅用于锡膏、阻焊等非铜层，已从铜焊盘统计中分列。`);
  if (stats.npthDrillOnly) warnings.push(`${stats.npthDrillOnly} 个非金属化孔完整覆盖了焊盘轮廓，已保留钻孔记录，不作为铜焊盘或跨层连接。未核对孔壁间距。`);
  if (stats.npthWithNet) warnings.push(`${stats.npthWithNet} 个没有焊盘铜的非金属化孔带有网络声明，已分列，需核对设计意图。`);
  if (stats.npthUnknown) warnings.push(`${stats.npthUnknown} 个非金属化孔的钻孔几何没进 IR，不是没有。`);
  if (stats.npthRings) warnings.push(`${stats.npthRings} 个非金属化孔已按同心圆环逐层计算。需另查孔径公差、孔壁间距和钻孔输出。`);
  if (stats.npthCopperReview>stats.npthRings) warnings.push(`${stats.npthCopperReview-stats.npthRings} 个非金属化孔的余铜形状未确认，沿用焊盘外形逐层近似，须另查孔内铜。`);
  if (stats.ringSettingsUnknown) warnings.push(`${stats.ringSettingsUnknown} 个对象的去环设置不全，去环信息没进 IR，不是没有，暂按保留铜环处理。`);
  if (stats.ringLayersRemoved) warnings.push(`按端层、填充连接和同网走线去除 ${stats.ringLayersRemoved} 个未用层铜环。孔壁间距仍需独立复核。`);
  if (stats.padsUnsupported > 0) {
    const why = Object.entries(stats.customRejected ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}×${v}`)
      .join(' ');
    warnings.push(
      `${stats.padsUnsupported} 个焊盘没有进 IR（声明 ${stats.pads} 个，建模 ${stats.padsModeled} 个`
      + `，覆盖率 ${stats.padCoverage === null ? 'n/a' : (stats.padCoverage * 100).toFixed(1) + '%'}）`
      + (why ? `：${why}` : '：尺寸为 0 或 trapezoid')
      + '——不是"这些焊盘不存在"，缺的焊盘不会以"未连接"的形式报出来',
    );
  }
  if (stats.customPartial > 0) {
    const why = Object.entries(stats.customPartRejected ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}×${v}`)
      .join(' ');
    warnings.push(
      `${stats.customPartial} 个 custom 焊盘只建了**一部分**几何（${why}）：焊盘进了 IR，`
      + '但少掉的那些部件没有铜——覆盖率把这类算成"已建模"，所以覆盖率 100% 不等于几何完整',
    );
  }

  const profile=boardProfile(top,layerNameOf);
  if (profile?.reason) warnings.push(`Edge.Cuts ${profile.reason}，可核对的板框尺寸没进 IR，不是没有。`);
  const ir = {
    irVersion: 1,
    ...(profile ? {kicadProfile:profile} : {}),
    project: opts.project ?? 'kicad-pcb',
    channel: 'kicad-offline',
    units: 'mm',
    layers: [...layers, { id: 12, name: '*.Cu (through)', kind: 'copper-thru', order: 99 }],
    copperLayers: copperLayerIds,
    nets: [...declaredNets.keys()].sort().map((name, i) => ({ name, index: i })),
    prims,
    ...(npth.length ? {npth} : {}),
    rules: [],
    approx: {
      source: 'kicad-filled-polygons',
      sagittaMm,
      errMm: Math.max(stats.arcSagittaMaxMm, 0),
      note: '覆铜与走线是文件里的精确几何；只有 file(in arc) 被折线化，误差写在逐图元 approxErrMm',
    },
    import: {
      from: 'kicad_pcb',
      stats,
      notes: [
        '带明确网名、填充状态和实线宽度的板级铜矩形，按填充和居中描边的并集建模。',
        '只取 filled_polygon 作为覆铜（真实填充结果），未填充的 zone 会计数上报',
        '过孔按起止层及其间铜层建模，去环时另存钻孔跨度，未检查孔壁到铜间距',
        'custom 焊盘 = 锚点形状 ∪ 各图元（KiCad pad.cpp 的 MergePrimitivesAsPolygon；F64）：'
        + '锚点(rect/circle)、gr_poly、gr_rect、gr_circle、gr_line、gr_arc 已建模，'
        + '线宽 w>0 的描边也建了（并集，精确）；gr_bbox/gr_vector 是 proxy 不出铜；'
        + 'trapezoid、贝塞尔 gr_curve、(fill no) 的闭合环未支持，计数见 stats.padsUnsupported / stats.customRejected',
        'Edge.Cuts 仅提取单闭环直线、三点圆弧及矩形的外接框供制造对账，未按此推断板边安全或孔洞',
      ],
    },
  };

  if (!cuNames.length) warnings.push('文件里没有铜层声明，layers 为空');
  if (!prims.length) warnings.push(npth.length ? '没有解析出铜图元，机械孔单列。' : '没有解析出任何图元');
  if (stats.footprintsNoPosition) {
    warnings.push(
      `${stats.footprintsNoPosition} 个器件既没有 (at) 也没有可用的 (transform (translate …))，位置无法确定 → 这些器件的焊盘一个都没收（不是"没有焊盘"）`,
    );
  }
  if (stats.footprintsScaled) {
    warnings.push(
      `${stats.footprintsScaled} 个器件用了 (transform … (scale)) 镜像/缩放，未建模 → 整器件跳过（镜像轴语义未验证，不许猜）`,
    );
  }
  if (stats.footprintsViaTransform) {
    warnings.push(
      `${stats.footprintsViaTransform} 个器件的位置来自 (transform …) 新写法（KiCad version 20260623 起），已按 translate/rotate 换算`,
    );
  }
  if (reviewCopper) {
    ir.reviewLines=reviewLines;
    ir.reviewPolygons=reviewPolygons;
    stats.footprintCopper={lines:reviewLines.length,polygons:reviewPolygons.length,skipped:skippedGraphics};
    if (skippedGraphics) warnings.push(`${skippedGraphics} 个封装铜图形的类型、层或几何未支持，没进 IR，不是没有。`);
  }
  return { ir, stats, warnings };
}
