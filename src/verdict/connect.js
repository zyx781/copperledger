/**
 * 独立连通重建：不信任工程里声明的网表，从铜几何重新算"谁和谁真的连着"。
 *
 * 做法：
 *   1. 每个图元实化成形状，并算出它占用的铜层集合
 *   2. 用均匀网格做包围盒候选筛选（接触的必要条件是包围盒相交）
 *   3. 候选对里，只要层级相交且净间距 ≤ CONTACT_TOL，就并查集合并
 *   4. 对合并结果做三类比对：
 *        short      —— 同一个连通体里出现 ≥2 个不同的**具名**网络
 *        open       —— 同一个网络被拆成 ≥2 个互不连通的连通体（等价于"未连接"）
 *        floating   —— 孤立单图元（走线/过孔/覆铜），即死端
 *
 * 已知假设（同时写进报告，不藏在代码里）：
 *   - 覆铜按实心多边形参与连通，**不扣除反焊盘**。因此"焊盘位于覆铜多边形内"
 *     会被判为连通。真实反焊盘是否正确，需要 W2 后续从覆铜填充结果反推。
 *   - 过孔视为贯通全部铜层（不区分盲埋孔）。
 *   - 丝印 / 阻焊 / 钢网不参与连通。
 */

import { UniformGrid, suggestCellSize } from '../geom/grid.js';
import { realizePrim, shapeDist, CONTACT_TOL } from './shapes.js';

/** @typedef {ReturnType<typeof realizePrim>} Realized */

class UnionFind {
  /** @param {number} n */
  constructor(n) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
    this.rank = new Uint8Array(n);
  }
  /** @param {number} x */
  find(x) {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[x] !== r) { const n = this.parent[x]; this.parent[x] = r; x = n; }
    return r;
  }
  /** @param {number} a @param {number} b */
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    if (this.rank[ra] < this.rank[rb]) this.parent[ra] = rb;
    else if (this.rank[ra] > this.rank[rb]) this.parent[rb] = ra;
    else { this.parent[rb] = ra; this.rank[ra]++; }
    return true;
  }
}

/** 形状集合的总包围盒 */
function unionBBox(shapes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    if (s.bbox.minX < minX) minX = s.bbox.minX;
    if (s.bbox.minY < minY) minY = s.bbox.minY;
    if (s.bbox.maxX > maxX) maxX = s.bbox.maxX;
    if (s.bbox.maxY > maxY) maxY = s.bbox.maxY;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

/** 两个包围盒是否相交（含边界） */
function bboxHit(a, b) {
  return !(a.maxX < b.minX - CONTACT_TOL || a.minX > b.maxX + CONTACT_TOL ||
           a.maxY < b.minY - CONTACT_TOL || a.minY > b.maxY + CONTACT_TOL);
}

/** 层集合是否相交 */
function layerHit(a, b) {
  const s = new Set(a);
  for (const l of b) if (s.has(l)) return true;
  return false;
}

const centerOf = (bb) => ({ x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 });

/**
 * @typedef {Object} ConnOptions
 * @property {number} [topN] 报告中每类最多列多少条（默认 40）
 * @property {boolean} [full] 是否输出完整连通体清单
 * @property {boolean} [keepUnrealized] 是否保留无法实化的图元（默认保留但不参与连通）
 */

/**
 * @param {any} ir
 * @param {ConnOptions} [opts]
 */
export function buildConnectivity(ir, opts = {}) {
  const topN = opts.topN ?? 40;
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const prims = ir.prims ?? [];

  /** @type {{uid:number, id:string, kind:string, net:string, layers:number[], shapes:any[], bbox:any}[]} */
  const entries = [];
  /** @type {{uid:number, kind:string, net:string, reason:string}[]} */
  const unrealized = [];

  for (const p of prims) {
    const r = realizePrim(p, copperLayers);
    if (r.unrealized || !r.shapes.length) {
      unrealized.push({ uid: p.uid, kind: p.kind, net: p.net ?? '', reason: r.unrealized ?? '无形状' });
      continue;
    }
    entries.push({
      uid: p.uid, id: p.id, kind: p.kind, net: p.net ?? '',
      layers: r.layers, shapes: r.shapes, bbox: unionBBox(r.shapes),
    });
  }

  // --- 候选筛选 ---
  const boxes = entries.map((e) => e.bbox);
  const grid = new UniformGrid(suggestCellSize(boxes, 2));
  entries.forEach((e, i) => grid.insert(i, e.bbox));

  const uf = new UnionFind(entries.length);
  const contacts = [];
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    for (const j of grid.query(a.bbox)) {
      if (!(j > i)) continue;
      const b = entries[j];
      if (!bboxHit(a.bbox, b.bbox)) continue;
      if (!layerHit(a.layers, b.layers)) continue;
      let d = Infinity;
      for (const s1 of a.shapes) {
        for (const s2 of b.shapes) {
          if (!bboxHit(s1.bbox, s2.bbox)) continue;
          const dd = shapeDist(s1, s2);
          if (dd < d) d = dd;
          if (d <= CONTACT_TOL) break;
        }
        if (d <= CONTACT_TOL) break;
      }
      if (d <= CONTACT_TOL) {
        uf.union(i, j);
        contacts.push({ i, j, dist: d });
      }
    }
  }

  // --- 归并连通体 ---
  /** @type {Map<number, number[]>} */
  const groups = new Map();
  for (let i = 0; i < entries.length; i++) {
    const r = uf.find(i);
    const g = groups.get(r);
    if (g) g.push(i); else groups.set(r, [i]);
  }

  let cid = 0;
  const components = [];
  for (const [, idxs] of groups) {
    const nets = new Set();
    const kinds = {};
    let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const i of idxs) {
      const e = entries[i];
      if (e.net) nets.add(e.net);
      kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
      bb.minX = Math.min(bb.minX, e.bbox.minX);
      bb.minY = Math.min(bb.minY, e.bbox.minY);
      bb.maxX = Math.max(bb.maxX, e.bbox.maxX);
      bb.maxY = Math.max(bb.maxY, e.bbox.maxY);
    }
    components.push({
      id: cid++,
      size: idxs.length,
      nets: [...nets],
      kinds,
      bbox: bb,
      center: centerOf(bb),
      uids: idxs.map((i) => entries[i].uid),
    });
  }

  // --- 三类比对 ---
  const shorts = [];
  for (const c of components) {
    if (c.nets.length >= 2) {
      shorts.push({
        component: c.id,
        nets: c.nets.slice().sort(),
        size: c.size,
        kinds: c.kinds,
        position: { x: +c.center.x.toFixed(4), y: +c.center.y.toFixed(4) },
        uids: c.uids.slice(0, 30),
      });
    }
  }

  /** @type {Map<string, typeof components>} */
  const byNet = new Map();
  for (const c of components) {
    for (const n of c.nets) {
      const arr = byNet.get(n);
      if (arr) arr.push(c); else byNet.set(n, [c]);
    }
  }

  const opens = [];
  for (const [net, comps] of byNet) {
    if (comps.length < 2) continue;
    opens.push({
      net,
      parts: comps.length,
      prims: comps.reduce((a, c) => a + c.size, 0),
      components: comps
        .slice()
        .sort((a, b) => b.size - a.size)
        .slice(0, 6)
        .map((c) => ({ id: c.id, size: c.size, position: { x: +c.center.x.toFixed(4), y: +c.center.y.toFixed(4) } })),
    });
  }
  opens.sort((a, b) => b.prims - a.prims);

  const floating = components
    .filter((c) => c.size === 1 && c.nets.length === 1)
    .map((c) => {
      const e = entries[findIdx(entries, c.uids[0])];
      return {
        uid: c.uids[0], kind: e.kind, net: e.net,
        position: { x: +c.center.x.toFixed(4), y: +c.center.y.toFixed(4) },
      };
    })
    .filter((f) => f.kind !== 'pad'); // 单焊盘是正常端子，不算死端

  const unnamed = components.filter((c) => c.nets.length === 0 && c.size > 1);

  const report = {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    summary: {
      prims: prims.length,
      realized: entries.length,
      unrealized: unrealized.length,
      components: components.length,
      copperLayers,
      nets: byNet.size,
      shorts: shorts.length,
      openNets: opens.length,
      floating: floating.length,
      unnamedGroups: unnamed.length,
      contactPairs: contacts.length,
    },
    assumptions: [
      '覆铜按实心多边形参与连通，未扣除反焊盘（焊盘在覆铜内即判为连通）',
      '过孔视为贯通全部铜层，未区分盲孔/埋孔',
      '丝印 / 阻焊 / 钢网不参与连通',
      '焊盘 RECT 的第三参数按圆角半径处理；椭圆按 24 边形近似',
    ],
    shorts: shorts.slice(0, topN),
    opens: opens.slice(0, topN),
    floating: floating.slice(0, topN),
    unrealized: unrealized.slice(0, topN),
  };
  if (opts.full) report.components = components;

  return report;
}

/** 在 entries 里按 uid 找下标（连通体只有单图元时才用，代价可忽略） */
function findIdx(entries, uid) {
  for (let i = 0; i < entries.length; i++) if (entries[i].uid === uid) return i;
  return -1;
}