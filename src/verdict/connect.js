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
 *   - 覆铜区分几何来源，处理规则不同（findings F15 / F22 / R07）：
 *       filled  （POURED/FILL 的实际填充结果）→ **就是厂里会做出来的铜**，
 *               与异网铜接触即真短路，按真实几何合并；
 *       outline （只是覆铜范围轮廓）→ 实际填铜会留反焊盘，轮廓无法区分
 *               "异网铜落在反焊盘里"和"铜皮桥接"，因此保守地不合并、不给结论。
 *       unknown（几何来源未确认）不判反焊盘，也不与异网合并。
 *   - 过孔按 IR 声明的参与铜层处理。
 *   - 丝印 / 阻焊 / 钢网不参与连通。
 */

import { footprintContacts, footprintSummary, unnamedPadContact } from './kicadContacts.js';
import { connectedPairReview, ncTerminalGroups } from './kicadIntent.js';
import { UniformGrid, suggestCellSize } from '../geom/grid.js';
import { circle, primApproxErrMm, realizePrim, regionContainsPoint, shapeDist, pourGeometrySource, boardPourSource, CONTACT_TOL, MICROGAP_MM, NEAR_MISS_MM, MISSING_VIA_TOL_MM } from './shapes.js';
import { pointInPolygon } from '../geom/poly.js';
import { withPolygonQueries } from '../geom/polyindex.js';
import { gapMechanism, mechanismNote, gapFix } from './gapmech.js';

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

/** 形状集合的总包围盒；任何一个 bbox 非有限（NaN/Infinity）都返回 null */
function unionBBox(shapes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    const b = s.bbox;
    if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

/** 两个包围盒是否相交（含边界） */
function bboxHit(a, b) {
  return !(a.maxX < b.minX - CONTACT_TOL || a.minX > b.maxX + CONTACT_TOL ||
           a.maxY < b.minY - CONTACT_TOL || a.minY > b.maxY + CONTACT_TOL);
}

/** 两个包围盒的间隔是否不超过 pad（用于"几乎接触"的候选筛选，F52） */
function bboxNear(a, b, pad) {
  return !(a.maxX < b.minX - pad || a.minX > b.maxX + pad ||
           a.maxY < b.minY - pad || a.minY > b.maxY + pad);
}

// KiCad 自定义焊盘的锚点也会曝光。封装内不相交的铜不能只因共用一个 uid 就导通。
// 在连通图上按块放置，再由走线、过孔等实际铜形决定它们是否相连。
export function padPartition(p,shapes) {
  if (p.kind!=='pad' || p.raw?.from!=='kicad:pad' || p.raw?.shape!=='custom' ||
      !Array.isArray(p.partsAbsMm) || shapes.length<2) return null;
  const uf=new UnionFind(shapes.length);
  let count=shapes.length;
  for (let i=1;i<shapes.length;i++) {
    for (let j=0;j<i;j++) {
      if (!bboxHit(shapes[i].bbox,shapes[j].bbox) || uf.find(i)===uf.find(j)) continue;
      if (shapeDist(shapes[i],shapes[j])<=CONTACT_TOL && uf.union(i,j)) count--;
    }
  }
  if (count===1) return null;
  const groups=new Map();
  for (let i=0;i<shapes.length;i++) {
    const root=uf.find(i);
    if (!groups.has(root)) groups.set(root,[]);
    groups.get(root).push(i);
  }
  let gap=Infinity;
  for (let i=1;i<shapes.length;i++) {
    for (let j=0;j<i;j++) {
      if (uf.find(i)!==uf.find(j) && bboxNear(shapes[i].bbox,shapes[j].bbox,gap)) {
        gap=Math.min(gap,shapeDist(shapes[i],shapes[j]));
      }
    }
  }
  return {gapMm:+gap.toFixed(9), pieces:[...groups.values()]};
}

function distinctContacts(entries,contacts) {
  const seen=new Set();
  return contacts.filter(({i,j})=>{
    const a=entries[i],b=entries[j];
    if (!a.split && !b.split) return true;
    const key=JSON.stringify([a.uid,b.uid]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 展开包围盒（按 pad 外扩），用于网格查询 */
function expandBox(b, pad) {
  return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

/** 两个图元之间的真实最小距离（不提前剪枝，pad 用于形状包围盒预筛） */
function pairDistance(a, b, pad) {
  let best = Infinity;
  for (const s1 of a.shapes) {
    for (const s2 of b.shapes) {
      if (!bboxNear(s1.bbox, s2.bbox, pad)) continue;
      const d = shapeDist(s1, s2);
      if (d < best) best = d;
    }
  }
  return best;
}

/** 层集合是否相交 */
function layerHit(a, b) {
  const s = new Set(a);
  for (const l of b) if (s.has(l)) return true;
  return false;
}

// F219 隐藏焊环不改变钻孔。铜形须到达孔壁，且钻孔后仍有一部分留在孔外。
// 不恢复整块焊环，也不把完全落入钻孔的短线、铜点或孤岛当成接触。
function reachesWall(s, hole) {
  if (!bboxHit(s.bbox, hole.bbox) || shapeDist(s, hole) > CONTACT_TOL) return false;
  const outside = (p, r = 0) => Math.hypot(p.x - hole.c.x, p.y - hole.c.y) + r > hole.r + CONTACT_TOL;
  if (s.type === 'circle') return outside(s.c, s.r);
  if (s.type === 'capsule') return outside(s.a, s.r) || outside(s.b, s.r);
  if (s.type === 'poly') return s.pts.some(p => outside(p));
  if (s.type !== 'region') return false;
  return s.shells.some(pts => pts.some(p => outside(p, s.edgeRadius ?? 0)) &&
    (s.shells.length === 1 || shapeDist({ ...s, shells: [pts] }, hole) <= CONTACT_TOL));
}

/** 包围盒之间的间隙（相交为 0）：只用来给"精确量距"挑候选，避免对毫米级断口做全组合 */
function bboxGap(a, b) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

const MAX_GROUP_MEMBERS = 150;
const MAX_GROUPS = 12;
const MAX_DIST_CANDIDATES = 80;

/** 最近的那一侧是不是"孤立焊盘"（它自己就是一个完整连通体） */
function isLonePad(e, sizeOfEntry) {
  return !!e && e.kind === 'pad' && sizeOfEntry.get(e) === 1;
}

/**
 * 断口诊断（F57）：一个被拆开的网络，**差多少、属于哪一类、现场在哪**。
 *
 * 语料归因工具（`tools/attribute-splits.mjs`）早就按这套分类在跑，但那只在扫语料时用；
 * 日常判一块板的人看到的仍然只有"断网 32 个"。这里把同一套判据搬进连通重建本身。
 *
 * 分类与判据（常量统一在 `shapes.js`，与归因工具同源）：
 *
 * | 类别 | 判据 | 含义 |
 * |---|---|---|
 * | `contact-separated` | 同层最近距离 ≤ CONTACT_TOL | **引擎缺陷**：几何已接触却被拆成两组 |
 * | `microgap` | 同层最近距离 ≤ MICROGAP_MM | 网表说连通、铜只差几微米 → 打样就是开路 |
 * | `missing-via` | 同层量不出断口，但两条走线**端点坐标重合**（≤1µm）且分属不同层 | 少放了一个过孔 |
 * | `pad-unreached` | ≤ NEAR_MISS_MM，且最近一侧是孤立焊盘 | 走线没走到焊盘（未布通的子类） |
 * | `near-miss` | ≤ NEAR_MISS_MM | 可疑带：可能我们算错，也可能设计者故意留空隙 |
 * | `not-routed` | 其余 | 版图上这两处之间没有可连的铜（未布线 / 靠覆铜 / 待飞线） |
 *
 * `gapMm` 对毫米级断口也是**精确**量出来的（先按包围盒间隙挑 80 对候选再实算形状距离），
 * 不是包围盒近似；`null` 只出现在"同层没有任何可比形状对"的时候（纯跨层断口）。
 *
 * @returns {{verdict:string, gapMm:number|null, crossLayerEndpointMm:number|null,
 *            where:{x:number,y:number}|null, pair:{a:string,b:string}|null,
 *            layers:[number[],number[]]|null}}
 */
function diagnoseOpenGap(comps, membersByComp, entries, netHasWire = true) {
  const groups = comps
    .slice()
    .sort((a, b) => b.size - a.size)
    .slice(0, MAX_GROUPS);
  // 单个 KiCad 焊盘可以出现在多个连通体。按连通体取实体块，不能用 uid 覆盖上一块。
  const members = groups.map(c => membersByComp[c.id].slice(0,MAX_GROUP_MEMBERS).map(i=>entries[i]));
  const sizeOfEntry = new Map();
  for (const c of groups) for (const i of membersByComp[c.id]) sizeOfEntry.set(entries[i],c.size);

  let best = { d: Infinity, a: null, b: null };
  let cross = { d: Infinity, a: null, b: null, at: null };

  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const cand = [];
      for (const ea of members[i]) {
        for (const eb of members[j]) {
          if (layerHit(ea.layers, eb.layers)) cand.push({ k: bboxGap(ea.bbox, eb.bbox), ea, eb });
          // 跨层端点（缺过孔）：只比 track 折点与 via 中心，不比铜块投影——
          // 不同层的铜在同一区块投影重叠是常态，比投影会造出一大批假 missing-via（F55 坑二）
          else if (!ea.wall && !eb.wall) {
            for (const pt of ea.ends ?? []) {
              for (const qt of eb.ends ?? []) {
                const d = Math.hypot(pt.x - qt.x, pt.y - qt.y);
                if (d < cross.d) cross = { d, a: ea, b: eb, at: pt };
              }
            }
          }
        }
      }
      cand.sort((x, y) => x.k - y.k);
      for (const c of cand.slice(0, MAX_DIST_CANDIDATES)) {
        // 这里**不能**用带包围盒剪枝的 pairDistance：断口大于 0 时两块铜的包围盒本就不相交，
        // 剪枝会把"差 5 µm"这类最要紧的候选整对丢掉（microgaps 当年就踩过一次，见 F52）。
        let d = Infinity;
        for (const s1 of c.ea.shapes) {
          for (const s2 of c.eb.shapes) {
            const dd = shapeDist(s1, s2);
            if (dd < d) d = dd;
          }
        }
        if (d < best.d) best = { d, a: c.ea, b: c.eb };
      }
    }
  }

  let verdict;
  if (best.d <= CONTACT_TOL) verdict = 'contact-separated';
  else if (best.d <= MICROGAP_MM) verdict = 'microgap';
  else if (cross.d <= MISSING_VIA_TOL_MM && !(best.d <= NEAR_MISS_MM)) verdict = 'missing-via';
  else if (best.d <= NEAR_MISS_MM && (isLonePad(best.a, sizeOfEntry) || isLonePad(best.b, sizeOfEntry))) verdict = 'pad-unreached';
  else if (best.d <= NEAR_MISS_MM) verdict = 'near-miss';
  else verdict = 'not-routed';

  const at = verdict === 'missing-via' ? (cross.at ?? null) : (best.a ? centerOf(best.a.bbox) : null);
  // 机制（F69/F73）：只对"两端都是具体图元"的断口有意义；传的是 entry（entries[] 里带 prim 的那个）
  // 同网反焊盘（F73）：铜皮在自己的焊盘周围挖了一圈洞 → 这不是"铜皮没盖到"，
  // 是热焊盘辐条没连上/灌铜设置的问题，修法完全不同，必须单独成一类。
  const antipad = pourAntipadAround(best.a, best.b) || pourAntipadAround(best.b, best.a);
  const mech = gapMechanism(best.a, best.b, netHasWire, { inPourHole: antipad, missingVia: verdict === 'missing-via' });
  // 修复方向（F71）：挪多少、从哪挪到哪。只有"两端都是具体图元且真的有间隙"时才给
  const onPiece=best.a?.split || best.b?.split;
  const fix = !onPiece && Number.isFinite(best.d) ? gapFix(best.a, best.b, best.d) : null;
  return {
    verdict,
    mechanism: mech,
    mechanismNote: mechanismNote(mech),
    fix,
    gapMm: Number.isFinite(best.d) ? +best.d.toFixed(6) : null,
    crossLayerEndpointMm: Number.isFinite(cross.d) ? +cross.d.toFixed(6) : null,
    where: at ? { x: +at.x.toFixed(4), y: +at.y.toFixed(4) } : null,
    pair: best.a ? { a: `${best.a.kind}#${best.a.id}`, b: `${best.b.kind}#${best.b.id}` } : null,
    layers: best.a ? [best.a.layers, best.b.layers] : null,
  };
}

const centerOf = (bb) => ({ x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 });

/** 形状的采样点：用于判断"是否整个落在多边形内部" */
function samplePoints(shape) {
  if (shape.type === 'capsule') return [shape.a, shape.b];
  if (shape.type === 'circle') return [shape.c];
  return shape.pts;
}

/**
 * 同网反焊盘（F73）：铜皮在自己的**焊盘/过孔**周围挖了一圈洞。
 *
 * 和"铜皮边界没盖到焊盘"是两件事：
 *   · 没盖到 → 差多少，把铜皮边界/走线挪过去就是了
 *   · 挖了洞 → 洞里就是那块同网焊盘，热焊盘辐条一根都没连上（或灌铜把同网焊盘当异网处理），
 *              改的是灌铜/热焊盘设置，挪图元没用
 *
 * 判据只用**量到的几何**：焊盘（或过孔）中心落在铜皮某个洞的环内。
 * 走线不算——一条走线穿过洞是正常的（洞里没有铜，走线从旁边过）。
 *
 * @param {any} pourSide 断口一侧的 entry
 * @param {any} other 另一侧
 * @returns {boolean}
 */
function pourAntipadAround(pourSide, other) {
  if (!pourSide || pourSide.kind !== 'pour' || !other) return false;
  if (other.kind !== 'pad' && other.kind !== 'via') return false;
  if (typeof other.x !== 'number' || typeof other.y !== 'number') return false;
  const p = { x: other.x, y: other.y };
  for (const s of pourSide.shapes ?? []) {
    if (s.type !== 'region') continue;
    for (const h of s.holes ?? []) if (pointInPolygon(h, p)) return true;
  }
  return false;
}

/**
 * 判断"图元 X 是否只是被覆铜 P 包住"，而不是与 P 桥接。
 *
 * 这是本模块最关键的一个物理假设（见 findings F15）：
 *   覆铜与异网铜之间有反焊盘（antipad），所以"异网焊盘落在覆铜区内"是**正常工艺**，
 *   不是短路。只有当一个对象的几何**跨越了覆铜边界**（一部分在里、一部分在外），
 *   才说明铜皮真的把两边连起来了。
 *
 * 覆铜是 region（外壳 + 洞）时，"在里面"指**落在铜上**——落在洞里不算（findings F22）。
 *
 * @param {{type:string, pts?:{x:number,y:number}[], shells?:any, holes?:any}} pourShape
 * @param {any} other
 * @returns {'outside'|'inside'|'crossing'}
 */
function classifyAgainstPour(pourShape, other) {
  const pts = samplePoints(other);
  const isRegion = pourShape.type === 'region';
  const test = isRegion
    ? (p) => regionContainsPoint(pourShape, p)
    : (p) => pointInPolygon(pourShape.pts, p);
  let inside = 0;
  for (const p of pts) if (test(p)) inside++;
  if (inside === 0) return 'outside';
  if (inside === pts.length) return 'inside';
  return 'crossing';
}

// 连通体未截断前取证。按填充几何识别单块孤铜，不把只有轮廓的区域、
// 未确认填充或与走线相接的一群铜猜成孤岛。断网和悬空的原计数均保留。
function standaloneFills(net, comps, entryByUid, entries, pourSrcByUid, unrealizedNets) {
  const isolatedFills = [];
  for (const c of comps) {
    if (c.size !== 1 || c.kinds.pour !== 1) continue;
    const [uid] = c.uids;
    if (pourSrcByUid.get(uid) !== 'filled') continue;
    const e = entries[entryByUid.get(uid)];
    isolatedFills.push({ uid, component: c.id, layers: [...e.layers] });
  }
  if (!isolatedFills.length) return {};
  const evidence = { isolatedFills };
  if (isolatedFills.length !== comps.length - 1 || unrealizedNets.has(net)) return evidence;
  // 若另有分离焊盘或异网混入，就不能把整张网的断开都归到覆铜上。
  const main = comps.find(c => c.kinds.pad && c.nets.length === 1);
  if (main && main.uids.every(uid => !pourSrcByUid.has(uid) || pourSrcByUid.get(uid) === 'filled')) {
    evidence.islandNote = `已建模的焊盘在同一连通体，另有 ${isolatedFills.length} 块孤立覆铜。请核对重填和保留孤岛的设置。`;
  }
  return evidence;
}

/**
 * @typedef {Object} ConnOptions
 * @property {number} [topN] 报告中每类最多列多少条（默认 40）
 * @property {boolean} [collectPadBridges] 列出直接碰到多个网络的无网焊盘
 * @property {boolean} [full] 是否输出完整连通体清单
 * @property {boolean} [keepUnrealized] 是否保留无法实化的图元（默认保留但不参与连通）
 */

/**
 * @param {any} ir
 * @param {ConnOptions} [opts]
 */
export function buildConnectivity(ir, opts = {}) {
  return withPolygonQueries(()=>connectBoard(ir,opts));
}

function connectBoard(ir,opts) {
  const topN = opts.topN ?? 40;
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const prims = ir.prims ?? [];

  /** @type {{uid:number, id:string, kind:string, net:string, layers:number[], shapes:any[], bbox:any}[]} */
  const entries = [];
  const splitPads = [], npthPads = [];
  /** @type {{uid:number, kind:string, net:string, reason:string}[]} */
  const unrealized = [];
  /** @type {Record<string, number>} 覆铜几何来源统计 */
  const pourSources = { filled: 0, outline: 0, unknown: 0 };
  /** 板级兜底（离线通道的覆铜都是填充结果） */
  const pourFallback = boardPourSource(ir);
  /** @type {Map<number, string>} uid → 覆铜几何来源 */
  const pourSrcByUid = new Map();
  const confidence = {unknown: 0, outline: 1, filled: 2};
  const rank = p => confidence[pourSrcByUid.get(p.uid) ?? pourFallback];

  for (const p of prims) {
    const r = realizePrim(p, copperLayers);
    if (r.unrealized || !r.shapes.length) {
      unrealized.push({ uid: p.uid, kind: p.kind, net: p.net ?? '', reason: r.unrealized ?? '无形状' });
      continue;
    }
    if (p.kind === 'pour') {
      const src = pourGeometrySource(p, pourFallback);
      pourSources[src] = (pourSources[src] ?? 0) + 1;
      pourSrcByUid.set(p.uid, src);
    }
    // 几何退化（含 NaN/非有限坐标）不能把整块板的连通重建带崩：
    // 该图元记为不可实化，其余照常判。2026-12-09 由 KiCad QA 语料打出（suggestCellSize 读到 null bbox）。
    const bbox = unionBBox(r.shapes);
    if (!bbox) {
      unrealized.push({ uid: p.uid, kind: p.kind, net: p.net ?? '', reason: '坐标非有限（NaN/Infinity），无法实化' });
      continue;
    }
    const split=padPartition(p,r.shapes);
    const npth=p.kind==='pad' && p.padType==='np_thru_hole' && r.layers.length>1;
    if (split || npth) {
      // F204 非金属化孔的正反面铜没有镀层连接。若铜形本身分片，还须逐层展开分片。
      const parts=split?.pieces ?? [r.shapes.map((_,i)=>i)];
      const planes=npth ? r.layers.map(layer=>[layer]) : [r.layers];
      const pieces=planes.flatMap((layers,n)=>parts.map((indices,i)=>{
        const shapes=indices.map(k=>r.shapes[k]);
        const box=unionBBox(shapes);
        const k=entries.length;
        entries.push({uid:p.uid,id:`${p.id}/${n*parts.length+i+1}`,kind:p.kind,net:p.net??'',
          layers,shapes,bbox:box,ends:[],split:true});
        return {indices,entry:k,bbox:box,...(npth?{layer:layers[0]}:{})};
      }));
      const record={uid:p.uid,uuid:p.raw?.uuid,ref:p.raw?.designator,pin:p.padNumber,net:p.net,
        x:p.x,y:p.y,layers:r.layers,approxErrMm:npth ? primApproxErrMm(p) : p.approxErrMm??null,pieces};
      if (split) splitPads.push({...record,gapMm:split.gapMm});
      if (npth) npthPads.push(split ? {...record,pieces:pieces.map(t=>({...t}))} : record);
      continue;
    }
    entries.push({
      uid: p.uid, id: p.id, kind: p.kind, net: p.net ?? '',
      layers: r.layers, shapes: r.shapes, bbox,
      ...(p.kind === 'via' && p.raw?.viaType === 'NORMAL' &&
        Array.isArray(p.raw.unusedInnerLayers) && p.raw.unusedInnerLayers.length &&
        p.hole > 0 && p.hole < p.diameter && !p.raw.holeInferred ? {
          wall: circle({ x: p.x, y: p.y }, p.hole / 2),
          hidden: p.raw.unusedInnerLayers.filter(id => id >= 15 && id <= 44 &&
            copperLayers.includes(id) && !r.layers.includes(id)),
        } : {}),
      // 端点/中心：缺过孔判据只看这些（F57）
      ends: p.kind === 'track' ? (p.points ?? []) : (p.kind === 'via' ? [{ x: p.x, y: p.y }] : []),
      // 断口机制分类要用（F69）：走线的折线 + 焊盘/过孔的中心
      points: p.kind === 'track' ? (p.points ?? []) : undefined,
      x: p.x, y: p.y,
    });
  }

  // --- 候选筛选 ---
  const boxes = entries.map((e) => e.bbox);
  const grid = new UniformGrid(suggestCellSize(boxes, 2));
  entries.forEach((e, i) => grid.insert(i, e.bbox));

  const uf = new UnionFind(entries.length);
  const pendingFills = Array.isArray(ir.reviewLines) || Array.isArray(ir.reviewPolygons) ? [] : null;
  // 无需列出逐对证据或按原始焊盘去重时，只累加接触数，避免为大 Gerber 保留所有接触对象。
  const contacts = pendingFills || splitPads.length || npthPads.length ? [] : null;
  let contactCount=0;
  /**
   * 同网微米级缝隙候选（F52）：网表说连通、铜其实差几微米。
   * 先攒候选，等连通体算完再过滤——**只报"确实没连上"的那些**：
   * 同一网络里本来就连通的相邻段（例如一段圆弧离散出来的连续 capsule）间距也是微米级，
   * 但它们并不构成断网，报出来只是噪声。
   * @type {{i:number,j:number,net:string,gapMm:number,a:any,b:any,at:{x:number,y:number}}[]}
   */
  const microCandidates = [];
  /** 覆铜与异网铜的关系统计 */
  const pourStats = { insideAntipad: 0, crossing: 0, uncertain: 0, bridged: 0, byPair: {} };
  const intrusions = [];
  const countedPourPairs=new Set();
  const padTouches = opts.collectPadBridges ? new Map() : null;
  const viaWallContacts = [];

  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    // 查询盒按 MICROGAP 外扩：同网微缝隙（5.6µm 级）的包围盒互不相交，
    // 用原包围盒查询会整对漏掉（F52 的实测就是这么被漏掉的）
    for (const j of grid.query(expandBox(a.bbox, MICROGAP_MM))) {
      if (!(j > i)) continue;
      const b = entries[j];
      const shared = layerHit(a.layers, b.layers);
      if (!shared) {
        if (!a.wall && !b.wall) continue;
        const [via, other] = a.wall ? [a, b] : [b, a];
        if (other.kind === 'via' || (other.kind === 'pour' && pourSrcByUid.get(other.uid) !== 'filled')) continue;
        const layers = other.layers.filter(l => via.hidden.includes(l));
        if (!layers.length || !other.shapes.some(s => reachesWall(s, via.wall))) continue;
        viaWallContacts.push({ via: via.uid, other: other.uid, layers, x: via.x, y: via.y, hole: via.wall.r * 2 });
      }
      const sameNet = !!a.net && a.net === b.net;
      if (!bboxHit(a.bbox, b.bbox)) {
        // 包围盒不相交：只可能是"同网但差一点"的缝隙，异网交给间距扫描去判
        if (!sameNet || !bboxNear(a.bbox, b.bbox, MICROGAP_MM)) continue;
        const g = pairDistance(a, b, MICROGAP_MM);
        if (g > CONTACT_TOL && g <= MICROGAP_MM) {
          microCandidates.push({
            i, j,
            net: a.net,
            gapMm: +g.toFixed(6),
            a: { uid: a.uid, kind: a.kind, id: a.id },
            b: { uid: b.uid, kind: b.kind, id: b.id },
            at: { x: +centerOf(a.bbox).x.toFixed(3), y: +centerOf(a.bbox).y.toFixed(3) },
          });
        }
        continue;
      }
      let d = shared ? Infinity : 0;
      if (shared) for (const s1 of a.shapes) {
        for (const s2 of b.shapes) {
          if (!bboxHit(s1.bbox, s2.bbox)) continue;
          const dd = shapeDist(s1, s2);
          if (dd < d) d = dd;
          if (d <= CONTACT_TOL) break;
        }
        if (d <= CONTACT_TOL) break;
      }
      // 同网但只差微米级缝隙：**网表说连通、铜其实没连上**（F52 的实证：0.85µm / 5.6µm）。
      // 这类缝隙在任何 DRC 规则下都不违规（同网不查间距），编辑器里"连通"来自网表声明，
      // 所以必须在这里单独报出来，否则它会一路绿灯走到打样、变成开路。
      if (d > CONTACT_TOL) {
        if (sameNet && d <= MICROGAP_MM) {
          microCandidates.push({
            i, j,
            net: a.net,
            gapMm: +d.toFixed(6),
            a: { uid: a.uid, kind: a.kind, id: a.id },
            b: { uid: b.uid, kind: b.kind, id: b.id },
            at: { x: +centerOf(a.bbox).x.toFixed(3), y: +centerOf(a.bbox).y.toFixed(3) },
          });
        }
        continue;
      }

      // 以实化后的单个焊盘分片为键。分片或未镀通孔两面不能合并成假桥。
      if (padTouches && shared && !!a.net!==!!b.net) {
        const [pad,other]=a.net ? [b,a] : [a,b];
        if (pad.kind==='pad' && (other.kind!=='pour' || pourSrcByUid.get(other.uid)==='filled')) {
          if (!padTouches.has(pad)) padTouches.set(pad,[]);
          padTouches.get(pad).push({uid:other.uid,id:other.id,net:other.net,kind:other.kind,
            layers:pad.layers.filter(l=>other.layers.includes(l))});
        }
      }

      // 覆铜 × 异网：只有"填充结果"才按真实铜合并（R07）
      const aIsPour = a.kind === 'pour';
      const bIsPour = b.kind === 'pour';
      if ((aIsPour || bIsPour) && a.net && b.net && a.net !== b.net) {
        // 两片覆铜相交时应同时核对两者的来源。先取证据较弱的一方作为报告主体，
        // 避免 filled 在文件里排第一就把 unknown / outline 当成实铜合并。
        const first = !bIsPour || (aIsPour &&
          (rank(a) < rank(b) || (rank(a) === rank(b) && a.uid < b.uid)));
        const [pourEntry, otherEntry] = first ? [a,b] : [b,a];
        const src = pourSrcByUid.get(pourEntry.uid) ?? pourFallback;
        if (otherEntry.split) {
          const pair=JSON.stringify([pourEntry.uid,otherEntry.uid]);
          if (countedPourPairs.has(pair)) {
            if (src==='filled') uf.union(i,j);
            continue;
          }
          countedPourPairs.add(pair);
        }
        const key = `${pourEntry.net} → ${otherEntry.net}`;
        pourStats.byPair[key] = (pourStats.byPair[key] ?? 0) + 1;

        if (src === 'filled') {
          // 实际填充铜：几何就是制造结果，接触即真短路
          uf.union(i, j);
          contactCount++;
          contacts?.push({ i, j, dist: d, via: 'pour-filled' });
          pourStats.bridged++;
          if (intrusions.length < 40) {
            intrusions.push({
              pourNet: pourEntry.net, otherNet: otherEntry.net,
              otherKind: otherEntry.kind, otherUid: otherEntry.uid,
              mode: 'bridged', geometrySource: src,
              position: { x: +centerOf(otherEntry.bbox).x.toFixed(4), y: +centerOf(otherEntry.bbox).y.toFixed(4) },
              note: '填充覆铜与异网铜接触 → 按真实铜合并，判为短路',
            });
          }
          continue;
        }

        if (src === 'unknown') {
          pourStats.uncertain++;
          pendingFills?.push({aUid:pourEntry.uid,bUid:otherEntry.uid,
            layers:pourEntry.layers.filter(l=>otherEntry.layers.includes(l))});
          if (intrusions.length < 40) intrusions.push({
            pourNet: pourEntry.net, pourUid: pourEntry.uid, otherNet: otherEntry.net,
            otherKind: otherEntry.kind, otherUid: otherEntry.uid,
            mode: 'unresolved', geometrySource: src,
            position: { x: +centerOf(otherEntry.bbox).x.toFixed(4), y: +centerOf(otherEntry.bbox).y.toFixed(4) },
            note: '填充状态未确认，保留几何接触。请在副本上重填或复核制造铜层。',
          });
          continue;
        }
        // 轮廓：无法区分反焊盘与桥接，只记信息、不合并、不给结论
        const pourShape = pourEntry.shapes.find((s) => s.type === 'poly' || s.type === 'region');
        let mode = 'crossing';
        if (pourShape) {
          let bestShape = otherEntry.shapes[0];
          let bestD = Infinity;
          for (const s of otherEntry.shapes) {
            const dd = shapeDist(pourShape, s);
            if (dd < bestD) { bestD = dd; bestShape = s; }
          }
          mode = classifyAgainstPour(pourShape, bestShape);
        }
        if (mode === 'inside') pourStats.insideAntipad++;
        else pourStats.crossing++;
        if (intrusions.length < 40) {
          intrusions.push({
            pourNet: pourEntry.net, otherNet: otherEntry.net,
            otherKind: otherEntry.kind, otherUid: otherEntry.uid,
            mode, geometrySource: src,
            position: { x: +centerOf(otherEntry.bbox).x.toFixed(4), y: +centerOf(otherEntry.bbox).y.toFixed(4) },
            note: mode === 'inside'
              ? '异网对象整体落在覆铜轮廓内，可能为反焊盘，需核对填充结果'
              : '异网对象跨越覆铜轮廓 → 轮廓无法代表填充结果，需用 Gerber 复核',
          });
        }
        continue; // 轮廓不与异网合并
      }

      uf.union(i, j);
      contactCount++;
      contacts?.push({ i, j, dist: d });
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

  const expanded=[...splitPads,...npthPads];
  let cid = 0;
  const components = [];
  const membersByComp=[], componentByRoot=new Map();
  for (const [root, idxs] of groups) {
    if (expanded.length) componentByRoot.set(root,cid);
    membersByComp.push(idxs);
    const uids=idxs.map(i=>entries[i].uid);
    const unique=expanded.length ? [...new Set(uids)] : uids;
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
    if (unique.length!==uids.length) kinds.pad -= uids.length-unique.length;
    components.push({
      id: cid++,
      size: unique.length,
      nets: [...nets],
      kinds,
      bbox: bb,
      center: centerOf(bb),
      uids: unique,
    });
  }

  for (const split of expanded) {
    for (const piece of split.pieces) {
      piece.component=componentByRoot.get(uf.find(piece.entry));
      delete piece.entry;
    }
    split.boardComponents=[...new Set(split.pieces.map(p=>p.component))];
  }
  // 铜块可以各自碰到同一走线。对外按原始图元对计数，一对只列一次。
  const physicalContacts=expanded.length ? distinctContacts(entries,contacts) : contacts;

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
  const unrealizedNets = new Set(unrealized.map(e => e.net));
  const entryByUid = new Map();
  entries.forEach((e, i) => entryByUid.set(e.uid, i));
  const gapClasses = {};
  /** 断口机制计数（F69）：同样一句"断开"，修法完全不同 */
  const gapMechanisms = {};
  for (const [net, comps] of byNet) {
    if (comps.length < 2) continue;
    // 机制分类要看"这个网络里到底有没有走线/过孔"（F69）
    const gap = diagnoseOpenGap(comps, membersByComp, entries,
      comps.some((c) => (c.kinds?.track ?? 0) > 0 || (c.kinds?.via ?? 0) > 0));
    gapClasses[gap.verdict] = (gapClasses[gap.verdict] ?? 0) + 1;
    if (gap.mechanism) gapMechanisms[gap.mechanism] = (gapMechanisms[gap.mechanism] ?? 0) + 1;
    opens.push({
      net,
      parts: comps.length,
      ...standaloneFills(net, comps, entryByUid, entries, pourSrcByUid, unrealizedNets),
      prims: expanded.length ? new Set(comps.flatMap(c=>c.uids)).size : comps.reduce((a, c) => a + c.size, 0),
      /** 断口诊断（F57）：差多少、属于哪一类、现场在哪 */
      gap,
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
      // 用 uid→下标的 Map（上面已有 `entryByUid`）。原来这里调 `findIdx(entries, uid)` 线性扫，
      // 于是"悬空图元数 × 图元数"是乘法：10 万图元实测 5.2 s，其中 38.9% 的采样点落在这一行（F100）。
      const e = entries[entryByUid.get(c.uids[0])];
      if (!e) return null;
      return {
        uid: c.uids[0], kind: e.kind, net: e.net,
        position: { x: +c.center.x.toFixed(4), y: +c.center.y.toFixed(4) },
      };
    })
    .filter((f) => f && f.kind !== 'pad'); // 单焊盘是正常端子，不算死端

  const unnamed = components.filter((c) => c.nets.length === 0 && c.size > 1);

  // 同网微缝隙：只保留"确实没连上"的那些（同一连通体内的相邻段不算断网，见 microCandidates 注释）
  const microgaps = microCandidates
    .filter((m) => uf.find(m.i) !== uf.find(m.j))
    .map(({ net, gapMm, a, b, at }) => ({ net, gapMm, a, b, at }));

  const report = {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    summary: {
      prims: prims.length,
      realized: prims.length-unrealized.length,
      unrealized: unrealized.length,
      components: components.length,
      copperLayers,
      nets: byNet.size,
      shorts: shorts.length,
      openNets: opens.length,
      /** 断网按断口类别计数（F57）：microgap / missing-via / pad-unreached / near-miss / not-routed */
      openGaps: gapClasses,
      openMechanisms: gapMechanisms,
      floating: floating.length,
      unnamedGroups: unnamed.length,
      contactPairs: physicalContacts?.length??contactCount,
      /** 同网铜之间 ≤ MICROGAP_MM 的缝隙对数（F52）：这些网络在版图上其实没连上 */
      microgaps: microgaps.length,
    },
    assumptions: [
      '覆铜分几何来源：filled（POURED/FILL 填充结果）按真实铜合并，与异网接触即短路（R07）',
      'outline（只有范围轮廓）不与异网铜合并：填铜会留反焊盘，轮廓无法区分"反焊盘"与"桥接"（F15）',
      'unknown（填充状态未确认）涉及异网时仅保留几何线索。覆铜之间必须双方都为 filled 才按实铜合并。',
      '每条覆铜填充记录按嵌套深度交替区分外壳和避空，洞中的铜岛独立计算（F22/F207）',
      '反焊盘按完整边界判定。两片带洞的铜也检查相互避空，结果依赖有效的内外环。洞形取自填充路径。',
      '过孔按 IR 声明的铜层参与连通，孔壁间距需另查',
      '多点走线按每对相邻点实化为胶囊，不再用首尾弦线代替（R08）',
      '丝印 / 阻焊 / 钢网不参与连通',
      '焊盘 RECT 的第三参数按圆角半径处理；椭圆按 24 边形近似',
      `同网铜之间 ≤${MICROGAP_MM * 1000}µm 的缝隙单独报为 microgaps（F52）：网表说连通，但铜没连上；这类缝隙不违反任何间距规则`,
      '每个断网都带断口诊断（F57）：microgap ≤10µm / missing-via（跨层端点重合、缺过孔）/ pad-unreached（孤立焊盘）/ near-miss ≤0.2mm / not-routed；gapMm 是精确形状距离，null 表示同层没有可比形状对',
    ],
    pourInteraction: {
      insideAntipad: pourStats.insideAntipad,
      crossing: pourStats.crossing,
      uncertain: pourStats.uncertain,
      bridged: pourStats.bridged,
      geometrySources: pourSources,
      topPairs: Object.entries(pourStats.byPair).sort((x, y) => y[1] - x[1]).slice(0, 12)
        .map(([k, n]) => ({ pair: k, count: n })),
      samples: intrusions.slice(0, 10),
    },
    shorts: shorts.slice(0, topN),
    opens: opens.slice(0, topN),
    floating: floating.slice(0, topN),
    unrealized: unrealized.slice(0, topN),
    microgaps: microgaps
      .slice()
      .sort((x, y) => x.gapMm - y.gapMm)
      .slice(0, topN),
  };
  if (padTouches?.size) {
    const byUid=new Map(prims.map(p=>[p.uid,p]));
    report.padBridges=[];
    for (const [pad,neighbors] of padTouches) {
      const nets=[...new Set(neighbors.map(n=>n.net))].sort();
      if (nets.length<2) continue;
      const p=byUid.get(pad.uid);
      report.padBridges.push({uid:pad.uid,id:pad.id,ref:p?.raw?.designator,pin:p?.padNumber,
        x:p?.x,y:p?.y,nets,neighbors});
    }
  }
  if (viaWallContacts.length) {
    report.viaWallContacts = viaWallContacts;
    report.assumptions.push('显式隐去焊环的普通通孔按金属化孔壁复算。只连接孔外仍有铜且到达孔壁的图元，制板成孔和电镀质量需另核。');
  }
  if (pendingFills) {
    report.pourInteraction.pendingPairs=pendingFills;
    const {graphics}=footprintSummary(footprintContacts(ir),ir);
    report.contactReview=connectedPairReview(ir,entries,physicalContacts,graphics);
    if (report.contactReview.counts.ncPad) {
      report.contactReview.terminals=ncTerminalGroups(ir,report,components,graphics,splitPads);
    }
    report.multiNetGraphics=graphics.filter(g=>g.multiNetRisk).map(g=>({
      uid:g.uid,ref:g.ref,value:g.value,layer:g.layer,nets:g.nets,contactUids:g.contacts.map(c=>c.uid),
    }));
    report.summary.multiNetGraphics=report.multiNetGraphics.length;
    report.unnamedPadContacts=graphics.flatMap(g=>g.contacts.filter(unnamedPadContact).map(c=>({
      graphicUid:g.uid, ref:g.ref, value:g.value, layer:g.layer, padUid:c.uid, padRef:c.ref, pad:c.pad,
    })));
    report.summary.unnamedPadContacts=report.unnamedPadContacts.length;
  }
  if (splitPads.length || ir.channel==='kicad-offline' || ir.exportMeta?.channel==='kicad-offline') {
    report.splitPads=splitPads;
    report.summary.splitPads=splitPads.length;
    if (splitPads.length) report.assumptions.push('分离的自定义焊盘按铜块计算连通。一个原始 uid 可以出现在多个连通体，见 splitPads[].pieces。器件内部是否相通需另查。');
  }
  if (npthPads.length) {
    report.npthPads=npthPads;
    report.summary.npthPads=npthPads.length;
    report.assumptions.push('非金属化孔保留的铜逐层计算，只通过外部铜回接，见 npthPads[].pieces。孔壁间距需另查。');
  }
  // F207 描边缺失是建模范围问题，和未定的接触对分开计数。旧 IR 不补零。
  const strokes=ir.exportMeta?.pours?.pendingStrokes;
  if (strokes!==undefined) {
    if (!Number.isSafeInteger(strokes) || strokes<0) throw new Error('POURED 待核描边数量无效，请从原始工程重新导入。');
    report.summary.pendingPourStrokes=strokes;
  }
  if (ir.exportMeta?.planes) report.summary.pendingPlaneLayers=ir.exportMeta.planes.pendingLayers.length;
  report.summary.pendingPourContacts=pourStats.uncertain;
  if (opts.full) report.components = components;

  return report;
}
