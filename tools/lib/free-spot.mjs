/**
 * 在**板框内**找一块空白矩形（给"在真实板上植入已知几何"用）。
 *
 * 为什么单独成文件：`tools/seed-real.mjs` 是个带顶层 await 的脚本，`import` 它会直接开跑；
 * 而"按板框找空位"这件事有两个调用点（会话植入 / 纯离线植入），所以要抽成纯函数模块。
 *
 * 判据是硬的，不靠 bbox 猜：候选框的 4 角与中心都必须在某个板框轮廓内，
 * 且 2 mm 网格上与既有图元无重叠。L 形板的 bbox 凹口里一块铜都没有，
 * 用 bbox 猜会把走线放到板外 70 mm（F89 实测踩了三次）。
 */

/** 点在多边形内（射线法） */
export function inPoly(x, y, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x; const yi = poly[i].y;
    const xj = poly[j].x; const yj = poly[j].y;
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) c = !c;
  }
  return c;
}

/**
 * @param {any} ir 离线 IR
 * @param {number} w 宽 mm
 * @param {number} h 高 mm
 * @param {{cell?:number}} [opts]
 * @returns {{x:number,y:number}|null} 左上角 mm
 */
export function findFreeSpot(ir, w, h, opts = {}) {
  const cell = opts.cell ?? 2;
  const polys = ir?.outline?.polys ?? (ir?.outline?.poly ? [ir.outline.poly] : []);
  if (!polys.length) return null;
  const occupied = new Set();
  const mark = (x, y) => occupied.add(`${Math.floor(x / cell)},${Math.floor(y / cell)}`);
  /** 沿线段采样（只标端点会漏掉"从盒子里横穿过去"的走线，F89 实测踩过） */
  const markSeg = (x1, y1, x2, y2) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (cell / 2)));
    for (let i = 0; i <= steps; i++) {
      mark(x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps);
    }
  };
  for (const p of ir.prims ?? []) {
    if (p.kind === 'pad' || p.kind === 'via') { mark(p.x, p.y); continue; }
    if (Array.isArray(p.points)) {
      for (let i = 1; i < p.points.length; i++) {
        markSeg(p.points[i - 1].x, p.points[i - 1].y, p.points[i].x, p.points[i].y);
      }
      mark(p.points[0].x, p.points[0].y);
      continue;
    }
    const rings = Array.isArray(p.polys) ? p.polys : (Array.isArray(p.poly) ? [p.poly] : []);
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const q = ring[i]; const r = ring[(i + 1) % ring.length];
        markSeg(q.x, q.y, r.x, r.y);
      }
    }
    // 覆铜的**内部**也是铜（只标边会漏掉整块：实测注入的走线落进 GND 覆铜里，
    // 直接被并进一个十几网络的短路体）。注入只放顶层，所以只把顶层覆铜判为占用。
    if (p.kind === 'pour' && (p.layerIds ?? []).includes(opts.layerId ?? 1)) {
      const xs2 = rings.flat().map((q) => q.x);
      const ys2 = rings.flat().map((q) => q.y);
      if (xs2.length) {
        for (let x = Math.min(...xs2); x <= Math.max(...xs2); x += cell) {
          for (let y = Math.min(...ys2); y <= Math.max(...ys2); y += cell) mark(x, y);
        }
      }
    }
  }
  const xs = polys.flat().map((q) => q.x);
  const ys = polys.flat().map((q) => q.y);
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minY = Math.min(...ys); const maxY = Math.max(...ys);

  let best = null;
  for (let gy = Math.floor(minY / cell); gy + h / cell <= Math.ceil(maxY / cell); gy++) {
    for (let gx = Math.floor(minX / cell); gx + w / cell <= Math.ceil(maxX / cell); gx++) {
      const x0 = gx * cell; const y0 = gy * cell;
      const corners = [
        [x0 + 0.5, y0 + 0.5], [x0 + w - 0.5, y0 + 0.5],
        [x0 + 0.5, y0 + h - 0.5], [x0 + w - 0.5, y0 + h - 0.5],
        [x0 + w / 2, y0 + h / 2],
      ];
      if (!corners.every(([x, y]) => polys.some((p) => inPoly(x, y, p)))) continue;
      let free = true;
      for (let i = 0; i < w / cell && free; i++) {
        for (let j = 0; j < h / cell && free; j++) {
          if (occupied.has(`${gx + i},${gy + j}`)) free = false;
        }
      }
      if (!free) continue;
      // 取最靠左下（确定性），不靠"最近质心"这类会飘的判据
      if (!best || y0 < best.y || (y0 === best.y && x0 < best.x)) best = { x: +x0.toFixed(3), y: +y0.toFixed(3) };
    }
  }
  return best;
}

/** 该点是否落在任一板框轮廓内 */
export function insideAnyContour(ir, x, y) {
  const polys = ir?.outline?.polys ?? (ir?.outline?.poly ? [ir.outline.poly] : []);
  return polys.some((p) => inPoly(x, y, p));
}