/**
 * `.epro2` 工程导出包 / `.epru` 记录流读取器（零依赖、不需要装 EDA、不需要开会话）。
 *
 * ## 为什么要有这一层
 *
 * 本项目的判定层只吃 IR。之前 IR 只能靠"驱动编辑器跑导出器"产生，代价是：
 * 必须装客户端、必须能连上 GUI、CI 跑不了、复现要人工。而嘉立创 EDA 的
 * **工程导出包 `.epro2` 本身就是明文记录流**（zip 里一个 `.epru`），
 * 于是可以直接从磁盘读——判定因此变成一个纯离线、可复现的纯函数。
 *
 * ## 记录流的物理形态（实测，并已被客户端自带校验器 `format validate` 确认）
 *
 * 整个文件是逐行记录流，一行一条图元：
 *
 *     {"type":"ATTR","ticket":2,"id":"e2"}||{"key":"Footprint","value":"..."}|
 *
 *  - 行尾是 `|` + `\n`（LF，不是 CRLF）；
 *  - 中间的 `||` 是"通用外壳 / 载荷"的分界；
 *  - 外壳固定键序 type → ticket → id；
 *  - `id` 有四种形态：随机 16 位 hex、固定单例名（`CANVAS`/`META`…）、
 *    键式（数组串 `["LAYER",1]`）、复合（父 id + 局部 id 直接拼接，无分隔符）；
 *  - 一条 `{"type":"DOCHEAD"}` 开启一份文档，随后直到下一条 DOCHEAD 的记录都属于它。
 *
 * 这些不是猜的：`lceda-pro format validate` 能把这个文件整份读通并逐文档列出
 * records / atoms / startLine，与本解析器的计数逐条一致（见 docs/findings.md F17）。
 *
 * ## 单位（全部实测，不是文档推演）
 *
 *  - PCB / 封装域坐标、线宽、尺寸：**mil**（1 mil = 0.0254 mm）；
 *  - 覆铜结果 `POURED` 的路径：**10 mil = 0.254 mm**（本仓库用两式联立解出，
 *    与设计规则上下文 `TRuleContext` 的"内部单位"完全一致，见 F18）；
 *  - `POUR.width`：**mm**（与 `POLY.width` 的 mil 不同口径，见 F18）。
 *
 * PCB 域**不做 Y 翻转**：官方格式说明写明 eprj3 只有原理图族参与 `up`（Y 向上）
 * 的坐标翻转，`PCB` / `FOOTPRINT` 整段原样透传。所以这里读到什么就信什么。
 */

/**
 * @typedef {{type:string, ticket:number, id:any}} RecHeader
 * @typedef {{hdr:RecHeader, body:any, line:number}} Record
 * @typedef {{docType:string, uuid:string, meta:any, records:Record[], startLine:number}} Doc
 * @typedef {{title:string, source:string, docs:Doc[], badLines:number[]}} Project
 */

/** 圆弧离散化的默认弦高容差（mm）。与路径自身单位无关，按 scale 折算。 */
export const ARC_TOL_MM = 0.01;

/**
 * 折线化圆弧的默认弦高容差（mm）。
 *
 * 历史：这里曾经是 **0.4 mm**（`arcPoints` 的第 5 个参数默认值），而常见间距规则是
 * 0.102 mm（10 mil）——也就是说圆弧段的几何误差比要求间距还大 4 倍，圆弧附近的
 * 间距判定完全不可信，而且没有任何一处把这件事说出来。见 findings F41。
 *
 * 现在取 0.002 mm：误差界 ε = 两侧弦高之和 + 计算噪声 ≈ 0.005 mm，占 0.102 mm 的 5%，
 * 并且**这个数会被写进 IR 的 `approxErrMm` 一路带到判定与证据包里**，而不是藏在默认参数里。
 */
export const ARC_SAGITTA_MM = 0.002;

/**
 * 切一条记录行。
 *
 * @param {string} line 不含行尾 `|` 与换行的一行
 * @returns {Record|null} 不是合法记录时返回 null（计入 badLines，不静默丢弃）
 */
export function parseRecordLine(line) {
  // 容忍没被剥掉的行尾 `|`：调用方可能直接喂整行
  const clean = typeof line === 'string' && line.endsWith('|') ? line.slice(0, -1) : line;
  const sep = clean.indexOf('||');
  if (sep < 0) return null;
  let hdr;
  let body;
  try {
    hdr = JSON.parse(clean.slice(0, sep));
    body = JSON.parse(clean.slice(sep + 2));
  } catch {
    return null;
  }
  if (!hdr || typeof hdr.type !== 'string') return null;
  return { hdr, body, line: 0 };
}

/**
 * 解析完整记录流文本。
 *
 * @param {string} text
 * @returns {{records:Record[], badLines:number[]}}
 */
export function parseRecordStream(text) {
  /** @type {Record[]} */
  const records = [];
  /** @type {number[]} */
  const badLines = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw) continue;
    const trimmed = raw.endsWith('|') ? raw.slice(0, -1) : raw;
    if (!trimmed.trim()) continue;
    const rec = parseRecordLine(trimmed);
    if (!rec) {
      badLines.push(i + 1);
      continue;
    }
    rec.line = i + 1;
    records.push(rec);
  }
  return { records, badLines };
}

/**
 * 按 DOCHEAD 切成文档。
 *
 * @param {Record[]} records
 * @returns {Doc[]}
 */
export function splitDocuments(records) {
  /** @type {Doc[]} */
  const docs = [];
  /** @type {Doc|null} */
  let cur = null;
  for (const r of records) {
    if (r.hdr.type === 'DOCHEAD') {
      const meta = r.body ?? {};
      cur = {
        docType: String(meta.docType ?? 'UNKNOWN'),
        uuid: String(meta.uuid ?? ''),
        meta,
        records: [],
        startLine: r.line,
      };
      docs.push(cur);
      continue;
    }
    if (cur) cur.records.push(r);
    else {
      // DOCHEAD 之前的记录（正常工程不会出现）：单独收成一份无主文档，明确暴露而不是丢弃
      cur = { docType: 'ORPHAN', uuid: '', meta: {}, records: [r], startLine: r.line };
      docs.push(cur);
    }
  }
  return docs;
}

/**
 * 取某文档里某类型的所有记录。
 * @param {Doc} doc
 * @param {string} type
 */
export function picks(doc, type) {
  return doc.records.filter((r) => r.hdr.type === type);
}

/**
 * 键式 id 解析：`["LAYER",1]` / `["NET","GND"]` / `["PAD_NET","e1","1","e13"]`。
 * 非数组串返回 null。
 * @param {any} id
 * @returns {any[]|null}
 */
export function keyedId(id) {
  if (typeof id !== 'string') return Array.isArray(id) ? id : null;
  const s = id.trim();
  if (!s.startsWith('[')) return null;
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * 解析一条几何路径。
 *
 * 已知形态（实测）：
 *  - 单环扁平：`['R',x,y,w,h,rot,radius]`（矩形简写，h 沿 **−y** 展开，见 F12）
 *  - 单环扁平点流：`[x,y,'L',x,y,…]`
 *  - 多环：`[[环1],[环2],…]`，各环**彼此独立**，不是"外轮廓 + 内洞"
 *
 * 环内记号：`'L'` 直线到；`'ARC'` 后跟 **角度, x, y** —— 从当前点画一段圆弧到 (x,y)，
 * 跨角 |angle| 度（**逆时针为正**，本域统一口径）。圆弧按实际曲率离散化：这里
 * 不做"取弦"的偷懒近似，因为实测一段 116° 的避让弧弦高可达 1.7 mm，取弦会把
 * 覆铜挖空区域算错。
 *
 * 记号不止 `L`/`R`/`ARC` 三种，这一点是 2026-12-10 才被真实用户工程逼出来的（F60）：
 *
 *  - `'CARC'`：**与 `ARC` 完全同一个参数布局**（角度, x, y），只是另一种写法。
 *    全语料 58 次，跨角有正有负（+54 / −4），说明记号本身不携带旋向。
 *    判据不是"看着像"：`moji2` 的板框全靠 4 段 `CARC`，按同号解析得到 81 点、
 *    面积 623.4 mm²、**自交 0** 的简单多边形；把角度取反则自交 1 处、面积掉到
 *    499.6 mm²（板框凹进去一块）。所以同号。
 *  - `'CIRCLE'`：**整条路径就是一个圆**，形如 `['CIRCLE', cx, cy, r]`，
 *    既可以当扁平路径的头，也可以当一个子环。第三个标量是**半径不是直径**：
 *    esp32s31 有 31 个、tspi3m 有 127 个圆形禁铜区恰好套在 `viaDiameter=14 mil` 的过孔上，
 *    半径读数 8.04–21.97 mil（必须 > 铜环半径 7 mil 才可能是挖空区）；若当成直径则半径
 *    4.02–11 mil，最小的那个落在过孔铜环**自身里面**，物理上不成立。
 *    htx-bench 的丝印圆同一结论（157.48 mil 焊盘配 93.82 mil 半径丝印环，环在焊盘外 15 mil；
 *    当直径则半径 46.9 mil < 焊盘半宽 78.7 mil，丝印会画进焊盘里）。
 *
 * 这两个记号以前落到"未知记号"分支：`CIRCLE` 后面的三个数被当成一个点再落单 →
 * `dangling-number` → **整条路径没有环**，圆形铜、圆形禁布区、圆形槽孔全部静默消失。
 * 这正是 F25/F32/F49/F59 同一个错误（把"没读到"当成"没有"）的第四次复发。
 *
 * @param {any} path
 * @param {{scale?:number, arcSense?:1|-1, tolMm?:number, openPaths?:'never'|'endpoint'}} [opts]
 *   scale：路径单位 → mm；arcSense：圆弧旋向；tolMm：弦高容差（mm）；
 *   openPaths：`'endpoint'` 时按首尾是否重合区分闭合环与开口段（板框/折线用），
 *   默认 `'never'`（覆铜/填充：每个子路径就是闭合区域）
 * @returns {{rings:{x:number,y:number}[][], open:{x:number,y:number}[][], form:string, unparsed:string[]}}
 */
export function parsePath(path, opts = {}) {
  const k = opts.scale ?? 1;
  const sense = opts.arcSense ?? -1;
  const sag = (opts.tolMm ?? ARC_SAGITTA_MM) / (k || 1);
  /** 本路径用到的最大实际弦高（路径单位），换算成 mm 后作为该图元的近似误差上界 */
  const track = { maxSag: 0 };
  /** @type {string[]} */
  const unparsed = [];

  if (!Array.isArray(path) || path.length === 0) {
    return { rings: [], open: [], form: 'empty', unparsed: ['empty'], approxErrMm: 0 };
  }

  /** 判定"首尾重合"的容差（mm）。真实数据里闭合环会把终点重复写成起点。 */
const CLOSE_TOL = 1e-4;

  /** 把一组点分成"闭合环 / 开口段"。
   *
   * 两种口径，由 `opts.openPaths` 决定，因为同一份文件里两种约定并存：
   *
   *  - `'never'`（默认，覆铜/填充用）：数据里每个子路径就是一条闭合区域，
   *    哪怕终点没有重复写成起点。按 ≥3 点收成环。
   *  - `'endpoint'`（板框/折线用）：一段圆弧离散后有十几个点，只看点数会把它当成
   *    闭合环 —— "15 段弧拼成的板框"就会被读成十几个极小的环，面积最大的那个
   *    当成板框，整块板的焊盘全变成"在板框外"（findings F23）。这里按首尾是否重合判。
   */
  const split = (pts) => {
    if (pts.length < 2) return null;
    if (opts.openPaths !== 'endpoint') return pts.length >= 3 ? { ring: pts } : { open: pts };
    const a = pts[0];
    const b = pts[pts.length - 1];
    const closed = Math.hypot(a.x - b.x, a.y - b.y) <= CLOSE_TOL;
    if (closed) return pts.length >= 4 ? { ring: pts.slice(0, -1) } : null;
    return { open: pts };
  };

  // 多环
  if (Array.isArray(path[0])) {
    /** @type {{x:number,y:number}[][]} */
    const rings = [];
    /** @type {{x:number,y:number}[][]} */
    const open = [];
    for (const sub of path) {
      const r = sub[0] === 'R'
        ? rectRing(sub, unparsed, track, sag)
        : sub[0] === 'CIRCLE'
          ? circleRing(sub, unparsed, track, sag)
          : parseRing(sub, sense, sag, unparsed, track);
      // 单位换算集中在这里做一次：rectRing / parseRing 一律返回**未换算**的点集
      const s = split(r.map((p) => ({ x: p.x * k, y: p.y * k })));
      if (!s) continue;
      if (s.ring) rings.push(s.ring); else if (s.open) open.push(s.open);
    }
    return { rings, open, form: 'rings', unparsed, approxErrMm: track.maxSag * Math.abs(k) };
  }

  // 矩形简写（本身就是闭合的）
  if (path[0] === 'R') {
    const r = rectRing(path, unparsed, track, sag).map((p) => ({ x: p.x * k, y: p.y * k }));
    return { rings: r.length >= 3 ? [r] : [], open: [], form: 'rect', unparsed, approxErrMm: track.maxSag * Math.abs(k) };
  }

  // 圆简写 `['CIRCLE', cx, cy, r]`（半径）——同样是闭合的（F60）
  if (path[0] === 'CIRCLE') {
    const r = circleRing(path, unparsed, track, sag).map((p) => ({ x: p.x * k, y: p.y * k }));
    return { rings: r.length >= 3 ? [r] : [], open: [], form: 'circle', unparsed, approxErrMm: track.maxSag * Math.abs(k) };
  }

  // 单环扁平点流
  const ringPts = parseRing(path, sense, sag, unparsed, track).map((p) => ({ x: p.x * k, y: p.y * k }));
  const s = split(ringPts);
  return {
    rings: s?.ring ? [s.ring] : [],
    open: s?.open ? [s.open] : [],
    form: 'stream',
    unparsed,
    approxErrMm: track.maxSag * Math.abs(k),
  };
}

/**
 * 矩形简写 `['R', x, y, w, h, rot, radius]` → 点集（**未做单位换算**）。
 *
 * 高度沿 −y 展开（F12），随后以记录的 (x,y) 为锚点逆时针旋转（F218）。
 * @param {any[]} src
 * @param {string[]} unparsed
 * @param {{maxSag:number}} track
 * @param {number} sag 路径单位的目标弦高
 * @returns {{x:number,y:number}[]}
 */
function rectRing(src, unparsed, track, sag) {
  const [, x, y, w, h, rot, radius] = src;
  if (![x, y, w, h].every((v) => typeof v === 'number')) {
    unparsed.push('rect-args');
    return [];
  }
  const rr = typeof radius === 'number' ? Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2) : 0;
  const x1 = x + w;
  const y1 = y - h;
  const minX = Math.min(x, x1);
  const maxX = Math.max(x, x1);
  const minY = Math.min(y, y1);
  const maxY = Math.max(y, y1);
  /** @type {{x:number,y:number}[]} */
  const pts = [];
  if (rr <= 0) {
    pts.push({ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY });
  } else {
    // 大圆角也必须满足调用方的弦高容差。保留原来每个直角至少 12 段的精度。
    const arcSteps=Math.max(12,Math.ceil(Math.PI/2/stepAngleForSag(rr,sag)));
    track.maxSag = Math.max(track.maxSag, sagittaOf(rr, Math.PI / 2, arcSteps));
    const corners = [
      { cx: maxX - rr, cy: minY + rr, a0: -Math.PI / 2 },
      { cx: maxX - rr, cy: maxY - rr, a0: 0 },
      { cx: minX + rr, cy: maxY - rr, a0: Math.PI / 2 },
      { cx: minX + rr, cy: minY + rr, a0: Math.PI },
    ];
    for (const c of corners) {
      for (let i = 0; i <= arcSteps; i++) {
        const a = c.a0 + (Math.PI / 2) * (i / arcSteps);
        pts.push({ x: c.cx + rr * Math.cos(a), y: c.cy + rr * Math.sin(a) });
      }
    }
  }
  const rotRad = typeof rot === 'number' ? ((rot % 360) * Math.PI) / 180 : 0;
  return rotRad ? rotatePts(pts, { x, y }, rotRad) : pts;
}

/**
 * 弦高容差 → 每步圆心角（弧度）。
 *
 * `sag = R·(1 − cos(Δ/2))` 反解，Δ 是每步扫过的角度。圆弧离散与圆的离散共用这一条，
 * 以前两处各写一遍，改一处忘一处的风险是真的。
 *
 * @param {number} radius 半径（已取绝对值前也可以传，内部取绝对值）
 * @param {number} sag 请求的弦高上限（单位与半径相同）
 * @returns {number} 每步圆心角（≥1e-3，避免除零）
 */
function stepAngleForSag(radius, sag) {
  const ratio = Math.max(-1, Math.min(1, 1 - sag / Math.max(Math.abs(radius), 1e-9)));
  return Math.max(1e-3, 2 * Math.acos(ratio));
}

/**
 * 已知半径、总扫角、段数，反算**实际**弦高（段数取整后通常小于请求值）。
 * 这个数是 IR 的 `approxErrMm` 来源，必须如实上报，不能报"请求值"。
 *
 * @param {number} radius
 * @param {number} sweep 总扫角（弧度，符号无关）
 * @param {number} steps
 */
function sagittaOf(radius, sweep, steps) {
  return Math.abs(radius) * (1 - Math.cos(Math.abs(sweep) / steps / 2));
}

/**
 * 圆简写 `['CIRCLE', cx, cy, r]` → 点集（**未做单位换算**）。第三参数是半径（见 F60）。
 *
 * 离散段数由弦高容差决定，不是固定 32 段：一块 r=141.6 mil 的圆铜在 0.002 mm 容差下
 * 要 130 段左右，固定 32 段会把弦高做到 0.01 mm 量级——和间距规则同量级，判定就不可信了。
 *
 * @param {any[]} src
 * @param {string[]} unparsed
 * @param {{maxSag:number}} track
 * @param {number} sag 弦高容差（路径自身单位）
 * @returns {{x:number,y:number}[]}
 */
function circleRing(src, unparsed, track = { maxSag: 0 }, sag = 0) {
  const [, cx, cy, r] = src;
  if (![cx, cy, r].every((v) => typeof v === 'number')) {
    unparsed.push('circle-args');
    return [];
  }
  if (!(r > 0)) {
    unparsed.push('circle-radius');
    return [];
  }
  const TAU = 2 * Math.PI;
  const steps = Math.max(8, Math.min(512, Math.ceil(TAU / stepAngleForSag(r, Math.abs(sag)))));
  /** @type {{x:number,y:number}[]} */
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const a = (TAU * i) / steps;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  // 实际弦高（段数取整后通常小于请求值）：这个数会一路带到 IR 的 approxErrMm
  track.maxSag = Math.max(track.maxSag, sagittaOf(r, TAU, steps));
  return pts;
}

/**
 * 解析一个环。
 * @param {any[]} src
 * @param {1|-1} sense 圆弧旋向（视觉逆时针为正 → 数学角取 −）
 * @param {number} sag 圆弧弦高容差（路径自身单位）
 * @param {string[]} unparsed 收集不认识的记号
 * @returns {{x:number,y:number}[]}
 */
function parseRing(src, sense, sag, unparsed, track = { maxSag: 0 }) {
  /** @type {{x:number,y:number}[]} */
  const pts = [];
  let i = 0;
  /** @type {{x:number,y:number}|null} */
  let cur = null;
  const push = (p) => {
    pts.push(p);
    cur = p;
  };
  while (i < src.length) {
    const t = src[i];
    if (typeof t === 'number') {
      const nx = src[i + 1];
      if (typeof nx !== 'number') {
        unparsed.push('dangling-number');
        break;
      }
      push({ x: t, y: nx });
      i += 2;
      continue;
    }
    const tok = String(t).toUpperCase();
    if (tok === 'L' || tok === 'M' || tok === 'Z' || tok === 'C_END') {
      i += 1;
      continue;
    }
    // CARC 与 ARC 同参数布局、同旋向口径（F60 的判据见文件头注释）
    if (tok === 'ARC' || tok === 'A' || tok === 'CARC') {
      const ang = src[i + 1];
      const x = src[i + 2];
      const y = src[i + 3];
      if (![ang, x, y].every((v) => typeof v === 'number')) {
        unparsed.push('arc-args');
        i += 1;
        continue;
      }
      const end = { x, y };
      if (!cur) push(end);
      else {
        const ap = arcPointsWithSag(cur, end, ang, sense, sag);
        track.maxSag = Math.max(track.maxSag, ap.sagitta);
        for (const p of ap.pts) pts.push(p);
        cur = end;
      }
      i += 4;
      continue;
    }
    // 未知记号：记录并跳过，绝不把它当数字用（否则后续数字配对全部错位）
    unparsed.push(`tok:${String(t)}`);
    i += 1;
  }
  return pts;
}

/**
 * 把一段圆弧离散成点（不含起点，含终点）。
 *
 * 由"起点 + 终点 + 跨角"定弧：弦长 c 与跨角 θ 给出半径 R = c / (2 sin(θ/2))，
 * 圆心落在弦的垂直平分线上、距弦中点 h = R·cos(θ/2)，在弦的哪一侧由旋向决定。
 *
 * @param {{x:number,y:number}} p0
 * @param {{x:number,y:number}} p1
 * @param {number} angleDeg 跨角（度，逆时针为正）
 * @param {1|-1} sense 视觉逆时针 → 数学角的符号（屏幕坐标 y 向下时取 −1）
 * @returns {{x:number,y:number}[]}
 */
export function arcPoints(p0, p1, angleDeg, sense, sagitta = ARC_SAGITTA_MM) {
  return arcPointsWithSag(p0, p1, angleDeg, sense, sagitta).pts;
}

/**
 * 同 `arcPoints`，但同时回报**实际**弦高（不是因为段数取整就算 0）。
 * 这个返回值就是折线近似的误差上界来源，必须往上传到 IR 的 `approxErrMm`。
 *
 * @param {{x:number,y:number}} p0
 * @param {{x:number,y:number}} p1
 * @param {number} angleDeg
 * @param {1|-1} sense
 * @param {number} [sagitta]
 * @returns {{pts:{x:number,y:number}[], sagitta:number, radius:number|null, steps:number}}
 */
export function arcPointsWithSag(p0, p1, angleDeg, sense, sagitta = ARC_SAGITTA_MM) {
  const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const theta = (Math.abs(angleDeg) * Math.PI) / 180;
  if (chord < 1e-12 || theta < 1e-9 || theta > Math.PI * 1.999) {
    return { pts: [p1], sagitta: 0, radius: null, steps: 0 };
  }

  const R = chord / (2 * Math.sin(theta / 2));
  const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  const h = R * Math.cos(theta / 2);
  // 弦方向的左法线
  const ux = (p1.x - p0.x) / chord;
  const uy = (p1.y - p0.y) / chord;
  const nx = -uy;
  const ny = ux;
  const dir = Math.sign(angleDeg) * sense;
  // 逆时针（数学正向）时圆心在弦的左侧；顺时针在右侧
  const cx = mid.x + (dir > 0 ? h : -h) * nx;
  const cy = mid.y + (dir > 0 ? h : -h) * ny;

  // 圆心已按旋向选好侧，因此沿行进方向扫过的角就是 ±θ
  const a0 = Math.atan2(p0.y - cy, p0.x - cx);
  const sweep = dir * theta;
  // 每步的圆心角，使弦高 ≤ sagitta
  const stepAngle = stepAngleForSag(R, sagitta);
  const steps = Math.max(2, Math.min(256, Math.ceil(Math.abs(sweep) / stepAngle)));
  /** @type {{x:number,y:number}[]} */
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const a = a0 + (sweep * i) / steps;
    out.push({ x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) });
  }
  // 终点精确落位，避免累积误差（圆弧离散的意义在于形状，端点必须严丝合缝）
  out[out.length - 1] = { x: p1.x, y: p1.y };
  // 实际弦高：按**实际**每步圆心角算，取整后通常小于请求值（报告里要用这个数）
  return { pts: out, sagitta: sagittaOf(R, sweep, steps), radius: Math.abs(R), steps };
}

/**
 * 绕点旋转点集。
 * @param {{x:number,y:number}[]} pts
 * @param {{x:number,y:number}} c
 * @param {number} rad
 */
export function rotatePts(pts, c, rad) {
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  return pts.map((p) => {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    return { x: c.x + dx * cs - dy * sn, y: c.y + dx * sn + dy * cs };
  });
}