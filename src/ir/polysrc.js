/**
 * 多边形源码解析。
 *
 * EDA 里多边形（覆铜、板框、异形焊盘）以"源码数组"形式存：一串混合了数字与命令符的
 * 扁平数组。本文件把它统一成点集。**坐标单位由调用方给出**（覆铜与板框的源码同样是
 * 工程原生单位，见 findings F10）。
 *
 * 目前已知两种形态：
 *   1. 绝对点流：  [x0, y0, 'L', x1, y1, 'L', x2, y2, ...]
 *   2. 矩形简写：  ['R', x, y, w, h, rotation, radius]
 * 遇到不认识的前缀返回 null，由上层计入"未解析"并如实报告，绝不猜。
 */

/**
 * @typedef {{points: {x:number,y:number}[], closed: boolean, form: string}} PolyResult
 */

/**
 * @param {any} src
 * @param {{scale?: number}} [opts] scale：源码单位 → 目标单位（如 mil→mm 传 0.0254）
 * @returns {PolyResult|null}
 */
export function parsePolySrc(src, opts = {}) {
  const k = opts.scale ?? 1;
  if (!Array.isArray(src) || src.length === 0) return null;

  // 形态 2：矩形简写  ['R', x, y, w, h, rotation, radius]
  //
  // ⚠️ y 是矩形**上边沿**，高度沿 −y 方向延伸（实测：板框 ['R',2295,-185,3118.4,2984.3,0]
  // 对应 y ∈ [−3169, −185] mil，与焊盘坐标带（−3040…−330 mil）吻合）。
  // 若按 +y 展开，整块板框会翻到焊盘上方去——这正是本项目踩过的坑之一（findings F12）。
  if (src[0] === 'R') {
    const [, x, y, w, h, rot, r] = src;
    if (![x, y, w, h].every((v) => typeof v === 'number')) return null;
    const radius = typeof r === 'number' ? r : 0;
    const rr = Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2);
    const x0 = x;
    const y0 = y;
    const x1 = x + w;
    const y1 = y - h;
    /** @type {{x:number,y:number}[]} */
    const pts = [];
    const minXv = Math.min(x0, x1);
    const maxXv = Math.max(x0, x1);
    const minYv = Math.min(y0, y1);
    const maxYv = Math.max(y0, y1);
    if (rr <= 0) {
      pts.push({ x: minXv, y: minYv }, { x: maxXv, y: minYv }, { x: maxXv, y: maxYv }, { x: minXv, y: maxYv });
    } else {
      // 每角 12 段折线：r=5 mm 时弦高误差约 0.011 mm，小于 0.1 mm 级判定的 1/8
      const arc = 12;
      const corners = [
        { cx: maxXv - rr, cy: minYv + rr, a0: -Math.PI / 2 },
        { cx: maxXv - rr, cy: maxYv - rr, a0: 0 },
        { cx: minXv + rr, cy: maxYv - rr, a0: Math.PI / 2 },
        { cx: minXv + rr, cy: minYv + rr, a0: Math.PI },
      ];
      for (const c of corners) {
        for (let i = 0; i <= arc; i++) {
          const a = c.a0 + (Math.PI / 2) * (i / arc);
          pts.push({ x: c.cx + rr * Math.cos(a), y: c.cy + rr * Math.sin(a) });
        }
      }
    }
    const rotRad = typeof rot === 'number' ? (rot * Math.PI) / 180 : 0;
    const center = { x: (minXv + maxXv) / 2, y: (minYv + maxYv) / 2 };
    const outPts = rotRad === 0 ? pts : rotateAll(pts, center, rotRad);
    return { points: outPts.map((p) => ({ x: p.x * k, y: p.y * k })), closed: true, form: 'rect' };
  }

  // 形态 1：绝对点流
  const nums = src.filter((v) => typeof v === 'number');
  const hasCommands = src.some((v) => typeof v === 'string');
  if (!hasCommands && nums.length >= 6 && nums.length % 2 === 0) {
    /** @type {{x:number,y:number}[]} */
    const pts = [];
    for (let i = 0; i < nums.length; i += 2) pts.push({ x: nums[i] * k, y: nums[i + 1] * k });
    return { points: pts, closed: true, form: 'points' };
  }

  // 点流 + 命令符：只取数字成对，命令符用于判断是否闭合
  if (hasCommands && nums.length >= 6 && nums.length % 2 === 0) {
    /** @type {{x:number,y:number}[]} */
    const pts = [];
    for (let i = 0; i < nums.length; i += 2) pts.push({ x: nums[i] * k, y: nums[i + 1] * k });
    const closed = src.includes('C') || src.includes('Z') || src.includes('L') ||
      !(src[src.length - 1] === 'U' || src[src.length - 1] === 'O');
    return { points: pts, closed, form: 'stream' };
  }

  return null;
}

/**
 * 绕某点旋转一组点。
 * @param {{x:number,y:number}[]} pts
 * @param {{x:number,y:number}} c
 * @param {number} rad
 */
function rotateAll(pts, c, rad) {
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  return pts.map((p) => {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    return { x: c.x + dx * cs - dy * sn, y: c.y + dx * sn + dy * cs };
  });
}