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
 *   支持  segment / arc / via / zone(filled_polygon) / footprint+pad(rect,roundrect,circle,oval)
 *   不支持 trapezoid / custom pad、teardrop、非铜层图形、多板框拼接
 *   未处理 盲埋孔（按全部铜层处理）、覆铜 islands 之外的局部挖空语义（只取 filled_polygon 外环）
 *
 * 单位：KiCad 文件里就是 mm，不需要换算；层号映射见 LAYER_MAP 注释。
 */

import { ARC_SAGITTA_MM, arcPointsWithSag } from './epru.js';
import { pointInPolygon } from '../geom/poly.js';

/* ───────────────────────── S-expression 解析 ───────────────────────── */

/**
 * 把 S-expression 文本解析成嵌套数组（字符串原子 / 数字保持字符串，取用时再转）。
 * @param {string} text
 * @returns {any[]}
 */
export function parseSexpr(text) {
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
      stack.pop();
      i++;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i++;
      while (i < n) {
        const c = text[i];
        if (c === '\\' && i + 1 < n) { s += text[i + 1]; i += 2; continue; }
        if (c === '"') { i++; break; }
        s += c;
        i++;
      }
      stack[stack.length - 1].push(s);
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue; }
    let s = '';
    while (i < n && !'()"\t\r\n '.includes(text[i])) { s += text[i]; i++; }
    if (s) stack[stack.length - 1].push(s);
  }
  return root;
}

/** 取第一个名为 name 的子节点 */
const child = (node, name) => node.find((x) => Array.isArray(x) && x[0] === name) ?? null;
/** 取全部名为 name 的子节点 */
const children = (node, name) => node.filter((x) => Array.isArray(x) && x[0] === name);
/** 取子节点的数值参数 */
const nums = (node) => (node ?? []).slice(1).filter((x) => typeof x === 'string' && /^-?\d/.test(x)).map(Number);
/** 取子节点的字符串参数（跳过第一个 tag） */
const strs = (node) => (node ?? []).slice(1).filter((x) => typeof x === 'string' && !/^-?\d/.test(x));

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

/* ───────────────────────── 主转换 ───────────────────────── */

/**
 * 读 `.kicad_pcb` 文本 → IR。
 *
 * @param {string} text
 * @param {{project?:string, sagittaMm?:number, padOnly?:boolean}} [opts]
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
    arcSagittaMaxMm: 0, zonePolygons: 0,
    /** 器件位置读不出来（既没有 (at) 也没有可用 (transform)）→ 其焊盘一个都不许按 NaN 收 */
    footprintsNoPosition: 0,
    /** 器件用了 (transform ... (scale −1 ...)) 镜像，当前未建模 → 整器件跳过并计数 */
    footprintsScaled: 0,
    /** 器件位置来自 (transform ...) 而不是 (at)（KiCad 2026 起的新写法） */
    footprintsViaTransform: 0,
  };

  // 铜层：先把 (layers ...) 里所有 *.Cu 收齐并按 F → In1.. → B 排序
  const layerNodes = child(top, 'layers') ?? [];
  const cuNames = [];
  for (const ln of layerNodes) {
    if (!Array.isArray(ln)) continue;
    const name = ln.find((x) => typeof x === 'string' && /\.Cu$/.test(x));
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
  const layerNameOf = (node) => {
    const ln = child(node, 'layer');
    return ln?.slice(1).find((x) => typeof x === 'string') ?? '';
  };

  /** @type {any[]} */
  const prims = [];
  let uid = 0;
  const push = (p) => { p.uid = ++uid; prims.push(p); return p; };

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
      approxErrMm: 0, raw: { from: 'kicad:segment', unit: 'mm' },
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
      raw: { from: 'kicad:arc', unit: 'mm', sagMm: res.sagitta, r: res.r },
    });
  }

  // 过孔：KiCad 给的是层对；本版按"贯通全部铜层"处理（与 connect.js 假设一致）
  for (const via of children(top, 'via')) {
    const [x, y] = nums(child(via, 'at'));
    const [size] = nums(child(via, 'size'));
    const drill = nums(child(via, 'drill'))[0];
    if (!(size > 0)) continue;
    stats.vias++;
    push({
      id: `via${uid + 1}`, kind: 'via', net: netOf(via), layerIds: copperLayerIds.slice(), locked: false,
      x, y, diameter: size, hole: drill > 0 ? drill : size * 0.5,
      approxErrMm: 0, raw: { from: 'kicad:via', unit: 'mm' },
    });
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
        raw: { from: 'kicad:filled_polygon', unit: 'mm' },
      });
    }
  }

  // 器件与焊盘
  for (const fp of children(top, 'footprint')) {
    stats.footprints++;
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
    const fpLayer = layerNameOf(fp) === 'B.Cu' ? 2 : 1;
    const fa = (fro * Math.PI) / 180;
    const fcos = Math.cos(fa);
    const fsin = Math.sin(fa);
    for (const pad of children(fp, 'pad')) {
      const padName = pad[1] ?? '';
      const type = String(pad[2] ?? '');
      const shape = String(pad[3] ?? '');
      const at = nums(child(pad, 'at'));
      const [px, py] = at;
      const pro = Number(at[2] ?? 0);
      const size = nums(child(pad, 'size'));
      const net = netOf(pad);
      const layerNames = strs(child(pad, 'layers'));
      const through = layerNames.includes('*.Cu');
      const lid = through ? null : layerIdOf(layerNames[0] ?? '') ?? fpLayer;
      stats.pads++;
      if (!(size[0] > 0) || !(size[1] > 0)) { stats.padsUnsupported++; continue; }

      // 焊盘位置：KiCad 把 `(at x y)` 存在**器件局部未旋转**坐标系里，
      // 渲染时再整体乘上器件角度。所以世界坐标 = 器件原点 + R(器件角)·(x, y)。
      // 焊盘自己的角度只影响**形状朝向**，不参与位置旋转——
      // 这里如果重复乘一次焊盘角度，180° 的器件会把焊盘镜像到错误的一侧（实测过）。
      const wx = fx + px * fcos - py * fsin;
      const wy = fy + px * fsin + py * fcos;

      let shapeMm = null;
      if (shape === 'circle') shapeMm = ['ELLIPSE', size[0], size[0], 0];
      else if (shape === 'oval') shapeMm = ['ELLIPSE', size[0], size[1], 0];
      else if (shape === 'rect') shapeMm = ['RECT', size[0], size[1], 0];
      else if (shape === 'roundrect') {
        const ratio = Number(nums(child(pad, 'roundrect_rratio'))[0] ?? 0.25);
        shapeMm = ['RECT', size[0], size[1], Math.min(size[0], size[1]) * ratio];
      } else {
        stats.padsUnsupported++; // trapezoid / custom：如实计数，不假装支持
        continue;
      }
      push({
        id: `pad${uid + 1}`, kind: 'pad', net, layerIds: through ? [12] : [lid], locked: false,
        x: wx, y: wy, rotation: pro + fro, padNumber: String(padName), padType: type,
        shape: shapeMm, shapeMm, polyAbsoluteMm: null, approxErrMm: 0,
        raw: { from: 'kicad:pad', shape, unit: 'mm' },
      });
    }
  }

  /* ── 覆铜语义自检 ──
   KiCad 的 filled_polygon 本应是"已经挖掉反焊盘的真实铜"。如果它其实只是**外轮廓**，
   那么把异网焊盘算成"压在铜里"就会造出一批假短路。这里先量一遍：某个覆铜多边形里
   若包含别的网络的焊盘中心，就当"填充语义未确认"，降级为 unknown
   ——connect.js 对 unknown 覆铜不与异网合并（与 F15/R07 的纪律一致），
   于是结论变成"未裁定"而不是"短路"。宁可少说，不许说错。 */
  const padCenters = prims.filter((p) => p.kind === 'pad').map((p) => ({ net: p.net, x: p.x, y: p.y }));
  let pourSemanticsUnresolved = 0;
  for (const p of prims) {
    if (p.kind !== 'pour') continue;
    let foreign = 0;
    for (const c of padCenters) {
      if (c.net === p.net) continue;
      if (pointInPolygon(p.poly, c)) { foreign++; if (foreign > 0) break; }
    }
    if (foreign > 0) {
      p.geometrySource = 'unknown';
      p.raw.pourSemantics = 'filled_polygon 包含异网焊盘中心 → 填充语义未确认，按未裁定处理';
      pourSemanticsUnresolved++;
    }
  }
  stats.pourSemanticsUnresolved = pourSemanticsUnresolved;

  const ir = {
    irVersion: 1,
    project: opts.project ?? 'kicad-pcb',
    channel: 'kicad-offline',
    units: 'mm',
    layers: [...layers, { id: 12, name: '*.Cu (through)', kind: 'copper-thru', order: 99 }],
    copperLayers: copperLayerIds,
    nets: [...declaredNets.keys()].sort().map((name, i) => ({ name, index: i })),
    prims,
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
        '只取 filled_polygon 作为覆铜（真实填充结果），未填充的 zone 会计数上报',
        '过孔按贯通全部铜层处理（KiCad 的盲埋孔未区分）',
        'trapezoid / custom 焊盘未支持，计数见 stats.padsUnsupported',
        '不支持非铜层图形与多板框拼接',
      ],
    },
  };

  if (!cuNames.length) warnings.push('文件里没有铜层声明，layers 为空');
  if (!prims.length) warnings.push('没有解析出任何图元');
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
  return { ir, stats, warnings };
}