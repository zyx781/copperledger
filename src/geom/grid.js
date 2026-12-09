/**
 * 均匀网格空间索引。
 *
 * 为什么不用四叉树/R 树：PCB 图元数量级在 1e3–1e5，尺寸分布极不均匀但都落在板框内，
 * 均匀网格实现简单、无指针跳转、可复现（同一输入同一顺序），而且能直接回答
 * 「某点附近有哪些图元」——这正是连通性重建与 DRC 归因的唯一热点查询。
 */

/**
 * @typedef {{minX:number,minY:number,maxX:number,maxY:number}} BBox
 */

export class UniformGrid {
  /**
   * @param {number} cellSize 单元格边长（与坐标同单位）
   * @param {BBox} [bounds] 可选的整体范围，给定时会预分配
   */
  constructor(cellSize = 2, bounds = null) {
    if (!(cellSize > 0)) throw new Error('cellSize must be > 0');
    this.cell = cellSize;
    /** @type {Map<string, any[]>} */
    this.buckets = new Map();
    this.bounds = bounds;
    this._stamp = 0;
    /** @type {WeakMap<object, number> | null} */
    this._marks = new WeakMap();
    this.size = 0;
  }

  /** @param {number} v @returns {number} */
  _ix(v) {
    return Math.floor(v / this.cell);
  }

  /** @param {number} ix @param {number} iy @returns {string} */
  _key(ix, iy) {
    return ix + ',' + iy;
  }

  /**
   * 插入一个条目。
   * @param {any} item
   * @param {BBox} box
   * @returns {this}
   */
  insert(item, box) {
    const x0 = this._ix(box.minX);
    const x1 = this._ix(box.maxX);
    const y0 = this._ix(box.minY);
    const y1 = this._ix(box.maxY);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        const k = this._key(ix, iy);
        let b = this.buckets.get(k);
        if (!b) {
          b = [];
          this.buckets.set(k, b);
        }
        b.push(item);
      }
    }
    this.size++;
    return this;
  }

  /**
   * 查询与给定包围盒可能相交的条目（去重，按首次插入顺序无关的稳定顺序返回）。
   * @param {BBox} box
   * @returns {any[]}
   */
  query(box) {
    const out = [];
    const seen = new Set();
    const x0 = this._ix(box.minX);
    const x1 = this._ix(box.maxX);
    const y0 = this._ix(box.minY);
    const y1 = this._ix(box.maxY);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        const b = this.buckets.get(this._key(ix, iy));
        if (!b) continue;
        for (const it of b) {
          if (seen.has(it)) continue;
          seen.add(it);
          out.push(it);
        }
      }
    }
    return out;
  }

  /**
   * 查询与给定包围盒外扩 margin 后的候选集。用于「间距类」判定：
   * 只有包围盒扩展后仍相交的图元才可能违反 r 的间距要求。
   * @param {BBox} box
   * @param {number} margin
   * @returns {any[]}
   */
  queryExpand(box, margin) {
    return this.query({
      minX: box.minX - margin,
      minY: box.minY - margin,
      maxX: box.maxX + margin,
      maxY: box.maxY + margin,
    });
  }

  /** 统计占用情况，供调试与性能报告使用。 */
  stats() {
    let maxBucket = 0;
    for (const b of this.buckets.values()) if (b.length > maxBucket) maxBucket = b.length;
    return {
      cellSize: this.cell,
      items: this.size,
      buckets: this.buckets.size,
      maxBucket,
      avgBucket: this.buckets.size ? this.size / this.buckets.size : 0,
    };
  }
}

/**
 * 由一组点/包围盒推导合适单元格尺寸：取平均尺寸的 2 倍，做上下夹逼。
 * @param {BBox[]} boxes
 * @param {number} [fallback]
 * @returns {number}
 */
export function suggestCellSize(boxes, fallback = 2) {
  if (!boxes.length) return fallback;
  let sum = 0;
  let n = 0;
  for (const b of boxes) {
    // 防御：调用方可能传进 null（几何退化/NaN 坐标的图元），不能因此崩掉整块板的扫描
    if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const s = Math.max(w, h);
    if (s > 0 && Number.isFinite(s)) {
      sum += s;
      n++;
    }
  }
  if (!n) return fallback;
  const avg = sum / n;
  return Math.min(Math.max(avg * 2, 0.05), 50);
}