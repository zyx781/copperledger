/**
 * PCB 文档 → IR（离线，直接读工程导出包，不经编辑器）。
 *
 * ## 这一层要解决的真问题
 *
 * PCB 文档里**没有焊盘**：焊盘只存在于封装文档（`FOOTPRINT`）里，用的是封装局部坐标；
 * PCB 文档里只有器件实例（`COMPONENT`，给位置与角度）、指向封装的属性（`ATTR key="Footprint"`）
 * 和焊盘→网络的映射表（`PAD_NET`，id 形如 `["PAD_NET", 器件id, 焊盘编号, 封装内焊盘id]`）。
 *
 * 也就是说，"板上有哪些焊盘、在什么位置"这件事必须**自己把封装实例化**。
 * 而实例化要用到三个不敢猜的量：
 *   1. 旋转角的正负号（度，本域"逆时针为正"，但坐标是 y 向下的屏幕系）；
 *   2. 底层器件（`layerId=2`）沿哪根轴镜像；
 *   3. 镜像与旋转的先后顺序。
 *
 * 本模块**不猜**：把这些组合成有限个假设，用与判定无关的独立测量打分——
 * "每个有网络的焊盘，到同网络铜（走线/过孔/填充/覆铜结果）的距离"。
 * 变换正确时焊盘就落在自己那条线的端点上（距离≈0）；变换错了焊盘会飘到无关的地方。
 * 分数写进 IR 元数据，取不到明显优势时如实报 `unknown` 而不是硬选一个。
 *
 * ## 单位（全部实测，见 findings F18）
 *
 *  - 坐标 / 线宽 / 焊盘尺寸：**mil**
 *  - `POURED` 覆铜结果路径：**10 mil = 0.254 mm**
 *  - `POUR.width`：**mm**。`FILL.width`：**mil**，不能直接充当圆形闪绘的外径增量（F220）。
 */

import { ARC_SAGITTA_MM, arcPointsWithSag, keyedId, parsePath, picks } from './epru.js';
import { assembleOutline, stitchLoops, outlineArea, outlineBBox, outlinePolys, pointInOutline } from './outline.js';
import { area, pointInPolygon, polyBBox, ptPolySignedDist } from '../geom/poly.js';
import { ptSegDist } from '../geom/dist.js';
import { createBoard } from './schema.js';
import { savedPlanes } from './planes.js';

/** mil → mm */
export const MIL = 0.0254;
/** 覆铜结果路径单位 10 mil → mm（F18 用两式联立解出，非推演） */
export const POURED_UNIT = 10 * MIL;

/** 层类型 → IR 语义 kind */
const LAYER_KIND = {
  TOP: 'copper',
  BOTTOM: 'copper',
  SIGNAL: 'copper',
  PLANE: 'copper',
  TOP_SILK: 'silk',
  BOT_SILK: 'silk',
  TOP_SOLDER_MASK: 'mask',
  BOT_SOLDER_MASK: 'mask',
  TOP_PASTE_MASK: 'paste',
  BOT_PASTE_MASK: 'paste',
  TOP_ASSEMBLY: 'assembly',
  BOT_ASSEMBLY: 'assembly',
  OUTLINE: 'board',
  MULTI: 'copper',
};

// F211 嘉立创原生 Gerber 的圆形光圈直径与 POURED 坐标共用单位。
// 每条子路径独立，只有显式回到起点的描边才闭合。不能补弦、填实或连接不同路径。
function pouredStrokes(part, arcSense) {
  const width = part.strokeWidth * POURED_UNIT;
  if (!Number.isFinite(part.strokeWidth) || !(width > 0) ||
      !Array.isArray(part.path) || !part.path.length) return null;
  const paths = [];
  for (const src of part.path) {
    if (!Array.isArray(src) || !Number.isFinite(src[0]) || !Number.isFinite(src[1]) ||
        (src[2] !== 'L' && src[2] !== 'ARC')) return null;
    const point = i => ({ x: src[i] * POURED_UNIT, y: src[i + 1] * POURED_UNIT });
    const points = [point(0)];
    let approxErrMm = 0;
    for (let i = 2; i < src.length;) {
      const arc = src[i] === 'ARC';
      if (arc || src[i] === 'L') i++;
      const angle = arc ? src[i++] : 0;
      if (!Number.isFinite(src[i]) || !Number.isFinite(src[i + 1])) return null;
      const a = points.at(-1), b = point(i);
      if (a.x === b.x && a.y === b.y) return null;
      if (arc) {
        if (!Number.isFinite(angle)) return null;
        const result = arcPointsWithSag(a, b, angle, arcSense);
        if (!result.steps || !Number.isFinite(result.sagitta)) return null;
        approxErrMm = Math.max(approxErrMm, result.sagitta);
        points.push(...result.pts);
      } else points.push(b);
      i += 2;
    }
    paths.push({ points, width, approxErrMm });
  }
  return paths;
}

/** F209 旧工程保留已删除板上的图元。以该文档最后一条显式删除状态为准。 */
export function isDeletedBoard(doc) {
  return doc.docType === 'PCB' &&
    doc.records.findLast(r => r.hdr.type === 'DELETE_DOC')?.body?.isDelete === true;
}

/**
 * 批量盘点：把工程里**每一块** PCB 都读一遍，给一张能一眼挑板子的表。
 *
 * 真实工程经常有很多块 PCB（本样本 8 块：有的一块线都没布、有的只是面板），
 * 逐个 `--doc` 去试是浪费。这里只做几何事实的汇总，**不做连通判定**——
 * 连通要跑 `buildConnectivity`，那是判定层的事，由调用方接上。
 *
 * @param {import('./epru.js').Doc[]} docs
 * @param {Map<string,import('./epru.js').Doc>} docsByUuid
 * @param {{project?:string}} [opts]
 */
export function inventoryBoards(docs, docsByUuid, opts = {}) {
  const out = [];
  for (const d of docs) {
    if (d.docType !== 'PCB' || isDeletedBoard(d)) continue;
    let built;
    try {
      built = docToBoard(d, docsByUuid, { project: opts.project });
    } catch (e) {
      out.push({ uuid: d.uuid, error: String(e?.message ?? e) });
      continue;
    }
    const { board, meta } = built;
    const byKind = {};
    for (const p of board.prims) byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
    const bb = outlineBBox(board.outline);
    const polys = outlinePolys(board.outline);
    const largest = polys.length ? polys.map((g) => polyBBox(g)).sort((x, y) => (y.maxX - y.minX) * (y.maxY - y.minY) - (x.maxX - x.minX) * (x.maxY - x.minY))[0] : null;
    out.push({
      uuid: d.uuid,
      prims: board.prims.length,
      byKind,
      nets: board.nets.length,
      copperLayers: meta.copperLayers,
      components: meta.instance.components,
      padInstances: meta.instance.padInstances,
      pours: meta.pours.pours,
      holes: meta.pours.holes,
      offBoardPads: board.outline ? (meta.offBoard?.pads ?? 0) : null,
      outlineComplete: board.outline ? !!board.outline.raw.complete : false,
      teardrops: meta.teardropsModeled + meta.teardropsSkipped,
      arcSegments: meta.arcTrackSegments,
      sizeMm: largest ? { w: +(largest.maxX - largest.minX).toFixed(1), h: +(largest.maxY - largest.minY).toFixed(1) } : null,
      outlines: board.outline ? outlinePolys(board.outline).length : 0,
      areaMm2: bb ? +outlineArea(board.outline).toFixed(1) : 0,
      transformConfident: meta.transformSearch ? meta.transformSearch.confident : null,
      warnings: meta.warnings.length,
      routable: (byKind.track ?? 0) > 0 && (byKind.pad ?? 0) > 0,
    });
  }
  // 大板在前，方便一眼找到"要判定的那块"
  out.sort((a, b) => (b.prims ?? 0) - (a.prims ?? 0));
  return out;
}



/**
 * 把一块覆铜的填充环分成"外壳 + 洞"。
 *
 * 依据（findings F22）：实测 5 块多环覆铜里，4 块的小环**全部落在大环内部**——
 * 同一 TPourFill 内的这些小环是反焊盘或挖空。把洞当铜填上，一个 200V 焊盘
 * 会落入 PGND 覆铜 8 mm。不同 TPourFill 则各自独立（F207）。
 *
 * 规则：按面积从大到小，一个环被 k 个更大的环包含 → k 为偶数是外壳、奇数是洞；
 * 洞归属于"包含它的最小外壳"。这样同时支持"多个独立铜岛，每个各自带洞"。
 *
 * @param {{x:number,y:number}[][]} rings
 * @returns {{shell:{x:number,y:number}[], holes:{x:number,y:number}[][]}[]}
 */
export function classifyRings(rings) {
  // F207 输入是同一填充记录的闭环。按从小到大的候选找最近父环。
  // 只有偶数层是铜，位于洞中的岛要重新成为外壳。无需假定输入顺序或绕向。
  const items = rings.map(r=>({r,a:area(r),box:polyBBox(r)})).sort((x,y)=>y.a-x.a);
  const shells = [];
  for (const [i,it] of items.entries()) {
    const b=it.box;
    let parent;
    for (let j=i-1;j>=0;j--) {
      const q=items[j], box=q.box;
      if (q.a<=it.a || box.minX>b.minX || box.maxX<b.maxX || box.minY>b.minY || box.maxY<b.maxY) continue;
      if (pointInPolygon(q.r,it.r[0])) {parent=q;break;}
    }
    if (parent?.island) parent.island.holes.push(it.r);
    else {
      it.island={shell:it.r,holes:[]};
      shells.push(it.island);
    }
  }
  return shells;
}

/**
 * 板级文档清单（给 `--list` 用）。
 * @param {import('./epru.js').Doc[]} docs
 */
export function listBoards(docs) {
  const out = [];
  for (const d of docs) {
    if (d.docType !== 'PCB') continue;
    const c = (t) => picks(d, t).length;
    const meta = picks(d, 'META')[0]?.body ?? {};
    out.push({
      uuid: d.uuid,
      ...(isDeletedBoard(d) ? { deleted: true } : {}),
      records: d.records.length,
      components: c('COMPONENT'),
      tracks: c('LINE'),
      arcs: c('ARC'),
      vias: c('VIA'),
      pads: c('PAD'),
      padNets: c('PAD_NET'),
      pours: c('POUR'),
      poureds: c('POURED'),
      fills: c('FILL'),
      nets: c('NET'),
      title: meta.title ?? '',
      board: meta.board ?? '',
    });
  }
  return out;
}

/**
 * 定位 PCB 文档；未指定时取"最像一块真板"的那份（器件/走线/过孔/覆铜齐备且规模最大）。
 * @param {import('./epru.js').Doc[]} docs
 * @param {string} [uuid]
 */
export function pickBoardDoc(docs, uuid) {
  const boards = docs.filter((d) => d.docType === 'PCB' && !isDeletedBoard(d));
  if (!boards.length) return null;
  const score = (d) => picks(d, 'COMPONENT').length * 4 + picks(d, 'LINE').length + picks(d, 'VIA').length * 2 + picks(d, 'POUR').length * 3;
  if (uuid) {
    // 导出包里同一个 uuid 可能有多份文档（同一块板的多个迭代/备份被一起打包，F89 实测：
    // b1 的每个 PCB uuid 都出现 3 次，其中只有一份带图元）。`find` 取第一个会**取到空壳**，
    // 于是 `--doc <uuid>` 导出一块 0 图元的"板"——比报错更糟，因为它看起来成功了。
    const hits = boards.filter((d) => d.uuid === uuid);
    if (!hits.length) return null;
    if (hits.length === 1) return hits[0];
    return hits.slice().sort((a, b) => score(b) - score(a))[0];
  }
  return boards.slice().sort((a, b) => score(b) - score(a))[0];
}

/**
 * 同一个 uuid 出现了几份 PCB 文档（>1 表示导出包里有重复/备份，选板时必须消歧）。
 * @param {import('./epru.js').Doc[]} docs
 * @returns {{uuid:string, count:number}[]}
 */
export function duplicatePcbUuids(docs) {
  const counts = new Map();
  for (const d of docs.filter((x) => x.docType === 'PCB')) {
    counts.set(d.uuid, (counts.get(d.uuid) ?? 0) + 1);
  }
  return [...counts].filter(([, n]) => n > 1).map(([uuid, count]) => ({ uuid, count }));
}

/**
 * 只扫一块 PCB 文档的**位号集合**，不做几何实例化。
 *
 * 用途：一个工程有多块 PCB 时，先拿位号集合与原理图算命中率，选出"原理图对应的那块板"。
 * 完整 `docToBoard` 要解析封装/焊盘/覆铜，27 块板时太贵；这里只走一遍记录，
 * 代价与文件大小线性相关，用来排序足够了（排序用的集合与 `docToBoard` 的 `components` 同源：
 * 都是 `COMPONENT` 记录 + 其 `ATTR key=Designator`）。
 *
 * @param {{records?:any[]}} doc
 * @returns {string[]} 位号（保留原始写法，可能有空串之外的重复）
 */
export function scanDesignators(doc) {
  const recs = doc?.records ?? [];
  /** @type {Map<string,string>} */
  const byParent = new Map();
  for (const r of recs) {
    if (r?.hdr?.type !== 'ATTR' || !r.body?.parentId) continue;
    if (r.body.key !== 'Designator') continue;
    byParent.set(String(r.body.parentId), String(r.body.value ?? '').trim());
  }
  const out = [];
  for (const r of recs) {
    if (r?.hdr?.type !== 'COMPONENT') continue;
    const d = byParent.get(String(r.hdr.id));
    if (d) out.push(d);
  }
  return out;
}

/**
 * 焊盘定义 → IR 形状字段。
 * @param {any} pad 封装的 PAD 记录载荷
 * @param {{x:number,y:number,rotation:number}} at 板级绝对位置与角度（度）
 */
function padShape(pad, at) {
  const def = pad.defaultPad ?? {};
  const type = String(def.padType ?? 'UNKNOWN').toUpperCase();
  const w = typeof def.width === 'number' ? def.width * MIL : null;
  const h = typeof def.height === 'number' ? def.height * MIL : null;
  const radius = typeof def.radius === 'number' ? def.radius * MIL : 0;
  return {
    shape: [type, w, h, radius],
    shapeMm: [type, w, h, radius],
    polyAbsoluteMm: null,
    rotation: at.rotation,
  };
}

/**
 * POLYGON 焊盘的绝对几何（板坐标、mm）。读不懂就返回 null，由上层计数上报。
 *
 * 为什么单独一支：这类焊盘没有 width/height，只有一串 `defaultPad.path`，
 * 而 F63/F64 那两轮只看 RECT/ELLIPSE/POLYGON 的 size 字段，于是**整类焊盘一个都没实化**——
 * 语料里 198 个（jlc-x86 81、h610 44、sample9 33…），它们不会以"未连接"的形式报出来。
 *
 * 坐标系：`path` 与 `centerX/centerY` 同一个frame（**封装局部**，单位 mil），
 * 所以直接整串送进 `place()`，不再加 pad 中心偏移（加了会位移一整块）。
 *
 * @param {any} def PAD 记录载荷
 * @param {any} comp COMPONENT
 * @param {{rotSign:1|-1, mirror:'none'|'x'|'y'}} h
 * @param {{arcSense?:1|-1, notePath?:(p:any,tag:string)=>void}} [opts]
 * @returns {{x:number,y:number}[]|null}
 */
export function polygonPadAbs(def, comp, h, opts = {}) {
  // 形状类型在 `defaultPad.padType` 里；记录顶层的 `padType` 是另一回事（NORMAL/SPECIAL…）
  const shapeType = String(def.defaultPad?.padType ?? def.padType ?? '').toUpperCase();
  if (shapeType !== 'POLYGON') return null;
  const path = def.defaultPad?.path;
  if (!Array.isArray(path) || !path.length) return null;
  // F215 与 Gerber Pad 区域共用 0.0001 mm 弓高预算，避免大半径分瓣焊盘的两条弦误差叠加。
  const parsed = parsePath(path, { scale: MIL, arcSense: opts.arcSense ?? -1, tolMm:0.0001 });
  if (opts.notePath) opts.notePath(parsed, 'PAD');
  if (opts.info) opts.info.approxErrMm = parsed.approxErrMm;
  // 取最大的那个闭合环：多边形焊盘有洞的情形语料里没有，出现了也按外环处理（写进注释，不静默）
  const ring = (parsed.rings ?? []).slice().sort((a, b) => b.length - a.length)[0];
  if (!ring || ring.length < 3) return null;
  return ring.map((q) => {
    const r = place({ x: q.x / MIL, y: q.y / MIL }, comp, h);
    return { x: r.x * MIL, y: r.y * MIL };
  });
}

/**
 * 把封装局部坐标搬到板级坐标。
 *
 * @param {{x:number,y:number}} p 局部坐标（mil）
 * @param {any} comp COMPONENT 载荷
 * @param {{rotSign:1|-1, mirror:'none'|'x'|'y'}} h 变换假设
 */
// CANVAS 原点属于封装局部坐标系，先扣除，再做底面镜像和板上旋转。
export function footprintFrame(comp, fp) {
  const canvas = fp && picks(fp,'CANVAS')[0]?.body;
  const x = canvas?.originX ?? 0, y = canvas?.originY ?? 0;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('封装原点无效，坐标没进 IR，不是没有');
  return { ...comp, originMil: {x,y} };
}

export function place(p, comp, h) {
  const bottom = comp.layerId === 2;
  let x = p.x - (comp.originMil?.x ?? 0);
  let y = p.y - (comp.originMil?.y ?? 0);
  if (bottom) {
    if (h.mirror === 'x') x = -x;
    else if (h.mirror === 'y') y = -y;
  }
  const rad = ((comp.angle ?? 0) * h.rotSign * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  return { x: (comp.x ?? 0) + x * cs - y * sn, y: (comp.y ?? 0) + x * sn + y * cs };
}

/**
 * 从一份 PCB 文档构建 IR。
 *
 * @param {import('./epru.js').Doc} doc
 * @param {Map<string,import('./epru.js').Doc>} docsByUuid
 * @param {{project?:string, arcSense?:1|-1, transform?:{rotSign:1|-1, mirror:'none'|'x'|'y'}|null, searchTransform?:boolean}} [opts]
 * @returns {{board:any, meta:any}}
 */
export function docToBoard(doc, docsByUuid, opts = {}) {
  // 圆弧旋向不是猜的：本仓库拿"覆铜结果绝不跨越异网铜"这条物理不变量做了 A/B
  // （见 findings F20）——旋向取 +1 时跨越数 0，取 −1 时 63。默认取 +1。
  const arcSense = opts.arcSense ?? 1;
  const warnings = [];

  // ---- 层 ----
  /** @type {{id:number,name:string,kind:string,type:string}[]} */
  const layers = [];
  for (const r of picks(doc, 'LAYER')) {
    const k = keyedId(r.hdr.id);
    const id = k ? Number(k[1]) : NaN;
    if (!Number.isFinite(id)) continue;
    const lt = String(r.body.layerType ?? '');
    if (!r.body.use) continue;
    // MULTI 是"多层"这个伪层（焊盘层号 12），不是真实叠层，不进 layers
    if (lt === 'MULTI') continue;
    layers.push({ id, name: String(r.body.layerName ?? ''), kind: LAYER_KIND[lt] ?? 'other', type: lt });
  }
  const copperLayers = layers.filter((l) => l.kind === 'copper').map((l) => l.id).sort((a, b) => a - b);
  if (!copperLayers.length) warnings.push('没有识别到任何铜层，判定层无法工作');

  // ---- 网络 ----
  /** @type {string[]} */
  const netNames = [];
  for (const r of picks(doc, 'NET')) {
    const k = keyedId(r.hdr.id);
    if (k && typeof k[1] === 'string') netNames.push(k[1]);
  }

  // ---- 板框（可能是很多段拼出来的，见 F23/F27）----
  const outlineAsm = assembleOutline(doc, arcSense);
  let outline = null;
  if (outlineAsm.polys.length) {
    outline = {
      uid: 0,
      id: 'BOARD_OUTLINE',
      kind: 'outline',
      net: '',
      layerIds: [11],
      locked: false,
      // poly 保留"面积最大的那个"以兼容旧消费者；polys 是全部轮廓（板可能是多个互不相连的轮廓）
      poly: outlineAsm.polys.slice().sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))[0],
      polys: outlineAsm.polys,
      raw: {
        unit: 'mil',
        pieces: outlineAsm.pieces,
        rings: outlineAsm.rings,
        openSegments: outlineAsm.openSegments,
        stitchedLoops: outlineAsm.stitchedLoops,
        stitchedSegments: outlineAsm.stitchedSegments,
        tolMm: outlineAsm.tolMm,
        complete: outlineAsm.complete,
        multiContour: !!outlineAsm.multiContour,
      },
    };
    if (!outlineAsm.complete) {
      const why = [];
      if (outlineAsm.stitchedLoops) why.push(`已把 ${outlineAsm.stitchedSegments} 段接续成 ${outlineAsm.stitchedLoops} 个闭合环`);
      if (outlineAsm.openChains.length) {
        why.push('未闭合的链 ' + outlineAsm.openChains.map((c) => `缝隙 ${c.gapMm}mm @${c.at.x},${c.at.y}`).join('、'));
      }
      if (outlineAsm.degenerate) why.push(`退化回路 ${outlineAsm.degenerate} 个（面积近 0，已丢弃）`);
      if (outlineAsm.ambiguous.length) {
        why.push('端点歧义 ' + outlineAsm.ambiguous.map((a) => `@${a.at.x.toFixed(2)},${a.at.y.toFixed(2)} 接了 ${a.degree} 段`).join('、'));
      }
      if (outlineAsm.unparsed.length) {
        // 只说"不完整"没用：要说出是哪个记号读不懂（`CARC`/`CIRCLE` 就是这样整块板框归零的，F60）
        why.push(`未识别路径记号 ${[...new Set(outlineAsm.unparsed)].join(',')}`);
      }
      warnings.push(
        `板框不完整：共 ${outlineAsm.pieces} 条 BOARD_OUTLINE、${outlineAsm.openSegments} 个开口段、得到 ${outlineAsm.polys.length} 个轮廓。` +
        (why.length ? why.join('；') + '。' : '') +
        '"板框外"统计仅供参考',
      );
    } else if (outlineAsm.multiContour) {
      // 多个互不相连的轮廓是合法的（拼板 / 一个文档里放多块板），不是错误。
      warnings.push(
        `板框由 ${outlineAsm.polys.length} 个互不相连的轮廓组成（多板文档）：面积 ${outlineArea(outline).toFixed(1)} mm²，` +
        '板框判定按"落在任一轮廓内"，尺寸/面积请按轮廓分别看',
      );
    }
  } else {
    warnings.push(
      `没有可用的 BOARD_OUTLINE：共 ${outlineAsm.pieces} 条、其中 ${outlineAsm.openSegments} 条是开口段，接续后仍未闭合` +
      (outlineAsm.openChains.length ? `（最大缝隙 ${outlineAsm.openChains[0].gapMm}mm @${outlineAsm.openChains[0].at.x},${outlineAsm.openChains[0].at.y}）` : '') +
      (outlineAsm.unparsed.length ? `；未识别路径记号 ${[...new Set(outlineAsm.unparsed)].join(',')}` : '') +
      '；板框相关结论（含"板框外"统计）全部不成立',
    );
  }

  // ---- 铜（与变换无关的部分）----
  /** @type {any[]} */
  const copper = [];
  let uid = 1;
  /**
   * 路径解析失败/降级统计（F60）：`CIRCLE` 曾落到"未知记号"分支，于是圆形铜、
   * 圆形禁布区**整块消失**而只留一个 token 名字在 exportMeta 里——没人看就等于没有。
   * 这里按"路径"计数并强制出 warning；`byToken` 是唯一真相，对外暴露的
   * `unparsedTokens` 由它推导，不再并排维护第二个数组。
   */
  const parseFail = { paths: 0, droppedRings: 0, partialRings: 0, byToken: new Map() };
  /**
   * @param {{unparsed:string[], rings:any[]}} parsed
   * @param {string} what 记录类型（POLY/FILL/POURED/REGION）
   */
  const notePath = (parsed, what) => {
    if (!parsed.unparsed.length) return;
    parseFail.paths++;
    for (const tok of new Set(parsed.unparsed)) {
      const key = `${what}:${tok}`;
      parseFail.byToken.set(key, (parseFail.byToken.get(key) ?? 0) + 1);
    }
    if (parsed.rings.length) parseFail.partialRings++;
    else parseFail.droppedRings++;
  };
  /**
   * 把一条已解析的实心填充环登记成 `pour` 图元。普通 POLY 另按线宽建模。
   *
   * @param {{x:number,y:number}[]} ring
   * @param {{id:string, net:string, layerId:number, locked:boolean, approxErrMm:number, raw:any}} o
   */
  const pushCopperPoly = (ring, o) => {
    copper.push({
      uid: uid++,
      id: o.id,
      kind: 'pour',
      net: o.net,
      layerIds: [o.layerId],
      locked: o.locked,
      name: '',
      priority: 0,
      poly: ring,
      approxErrMm: o.approxErrMm,
      raw: o.raw,
    });
  };
  let arcTrackSegments = 0;
  let teardrops = 0, teardropsModeled = 0;
  let slotFills = 0;
  const cutouts=[];
  const nonCopperFills = [];
  let copperPolys = 0;

  // 走线：LINE
  for (const r of picks(doc, 'LINE')) {
    const b = r.body;
    const w = Number(b.width);
    if (!(w > 0)) continue;
    copper.push({
      uid: uid++,
      id: String(r.hdr.id),
      kind: 'track',
      net: String(b.netName ?? ''),
      layerIds: [Number(b.layerId ?? 0)],
      locked: !!b.locked,
      width: w * MIL,
      points: [
        { x: Number(b.startX) * MIL, y: Number(b.startY) * MIL },
        { x: Number(b.endX) * MIL, y: Number(b.endY) * MIL },
      ],
      raw: { from: 'LINE', wMil: w, unit: 'mil' },
    });
  }

  // 圆弧走线：ARC —— 离散成多段 capsule，不用弦近似（一段 116° 弧的弦高可达 1.7 mm）
  for (const r of picks(doc, 'ARC')) {
    const b = r.body;
    const w = Number(b.width);
    if (!(w > 0)) continue;
    const p0 = { x: Number(b.startX), y: Number(b.startY) };
    const p1 = { x: Number(b.endX), y: Number(b.endY) };
    const arcRes = arcPointsWithSag(p0, p1, Number(b.angle), arcSense, ARC_SAGITTA_MM / MIL);
    const pts = [p0, ...arcRes.pts];
    /** 本段弧的折线化误差上界（mm）：一路带到 IR，供间距判定做三段判定用 */
    const arcErrMm = arcRes.sagitta * MIL;
    const layerIds = [Number(b.layerId ?? 0)];
    const net = String(b.netName ?? '');
    for (let i = 0; i + 1 < pts.length; i++) {
      copper.push({
        uid: uid++,
        id: String(r.hdr.id),
        kind: 'track',
        net,
        layerIds,
        locked: !!b.locked,
        width: w * MIL,
        points: [
          { x: pts[i].x * MIL, y: pts[i].y * MIL },
          { x: pts[i + 1].x * MIL, y: pts[i + 1].y * MIL },
        ],
        approxErrMm: arcErrMm,
        raw: { from: 'ARC', seg: i, of: pts.length - 1, sagMm: arcErrMm, wMil: w, unit: 'mil' },
      });
      arcTrackSegments++;
    }
  }

  // F219 只移除原文明确隐藏的内层焊环。孔仍贯通，剩余各层同属一个过孔。
  const viaRings = { affected: 0, hidden: 0, byLayer: {}, pending: 0 };
  function addVia(def, via) {
    const ids = def.unusedInnerLayers;
    via.layerIds = copperLayers.slice();
    copper.push(via);
    if (ids === undefined || (Array.isArray(ids) && ids.length === 0)) return;
    const validLayer = id => {
      const hit = layers.filter(l => l.id === id);
      return Number.isInteger(id) && id >= 15 && id <= 44 && hit.length === 1 &&
        ['SIGNAL', 'PLANE'].includes(hit[0].type);
    };
    if (def.viaType !== 'NORMAL' || !Array.isArray(ids) || new Set(ids).size !== ids.length ||
        !ids.every(validLayer) || ![1, 2].every(id => copperLayers.includes(id)) ||
        ![def.holeDiameter, def.viaDiameter].every(Number.isFinite) ||
        !(def.holeDiameter > 0 && def.viaDiameter > def.holeDiameter)) {
      viaRings.pending++;
      return;
    }
    via.raw.unusedInnerLayers = ids.slice();
    via.layerIds = copperLayers.filter(id => !ids.includes(id));
    viaRings.affected++;
    viaRings.hidden += ids.length;
    for (const id of ids) viaRings.byLayer[id] = (viaRings.byLayer[id] ?? 0) + 1;
  }

  // 过孔
  for (const r of picks(doc, 'VIA')) {
    const b = r.body;
    const d = Number(b.viaDiameter);
    const h = Number(b.holeDiameter);
    if (!(d > 0)) continue;
    addVia(b, {
      uid: uid++,
      id: String(r.hdr.id),
      kind: 'via',
      net: String(b.netName ?? ''),
      locked: !!b.locked,
      x: Number(b.centerX) * MIL,
      y: Number(b.centerY) * MIL,
      diameter: d * MIL,
      hole: h > 0 ? h * MIL : d * MIL * 0.5,
      raw: { from: 'VIA', viaType: b.viaType, ruleName: b.ruleName, unit: 'mil',
        ...(h>0 ? (2*h===d?{holeExplicit:true}:{}) : {holeInferred:true}) },
    });
  }

  // 板级焊盘（不是器件带的，直接落在 PCB 文档里）
  for (const r of picks(doc, 'PAD')) {
    const b = r.body;
    const shape = padShape(b, { x: 0, y: 0, rotation: Number(b.padAngle ?? 0) });
    copper.push({
      uid: uid++,
      id: String(r.hdr.id),
      kind: 'pad',
      net: String(b.netName ?? ''),
      layerIds: [Number(b.layerId ?? 12)],
      locked: !!b.locked,
      x: Number(b.centerX) * MIL,
      y: Number(b.centerY) * MIL,
      rotation: Number(b.padAngle ?? 0),
      padNumber: String(b.num ?? ''),
      padType: String(b.padType ?? ''),
      shape: shape.shape,
      shapeMm: shape.shapeMm,
      polyAbsoluteMm: null,
      raw: { from: 'PAD', def: b.defaultPad, specialPadCount: (b.specialPad ?? []).length, unit: 'mil' },
    });
  }

  // 填充（FILL）：layerId=12 是槽孔，不是铜
  for (const r of picks(doc, 'FILL')) {
    const b = r.body;
    if (Number(b.layerId) === 12) {
      slotFills++;
      const path=b.path?.length===1 && Array.isArray(b.path[0]) ? b.path[0] : b.path;
      const shape=parsePath(path,{scale:MIL,arcSense,openPaths:'endpoint',tolMm:0.0001});
      const circle=path?.[0]==='CIRCLE' && path.length===4 && path.slice(1).every(Number.isFinite) && path[3]>0;
      const rect=path?.[0]==='R' && Array.isArray(path) && path.length>=5 && path.length<=7 &&
        path.slice(1).every(Number.isFinite) && path[3]>0 && path[4]>0 && (path[6]??0)>=0;
      const valid=!!r.hdr.id && b.fillStyle==='SOLID' && !b.netName && b.width>0 && Number.isFinite(b.width) &&
        Array.isArray(path) && !Array.isArray(path[0]) && !shape.unparsed.length && !shape.open.length &&
        shape.rings.length===1 && shape.rings[0].every(p=>Number.isFinite(p.x+p.y)) &&
        (circle || rect || Number.isFinite(path[0]));
      if(valid)cutouts.push({id:String(r.hdr.id),widthMm:b.width*MIL,
        ...(circle ? {circle:{x:path[1]*MIL,y:path[2]*MIL,diameter:2*path[3]*MIL}} :
          {points:shape.rings[0],approxErrMm:shape.approxErrMm})});
      else warnings.push('槽孔 '+r.hdr.id+' 的完整轮廓没进 IR，不是没有。请核对同版板框与钻孔文件。');
      continue;
    }
    // F210 只按明确、无冲突的层声明排除非铜填充。缺层或未知层仍交给实化检查。
    const layerId = Number(b.layerId);
    const declared = layers.filter(l => l.id === layerId);
    if (declared.length === 1 && ['silk', 'mask', 'paste', 'assembly', 'board'].includes(declared[0].kind)) {
      nonCopperFills.push({ id: String(r.hdr.id), layerId, type: declared[0].type });
      continue;
    }
    const parsed = parsePath(b.path, { scale: MIL, arcSense });
    notePath(parsed, 'FILL');
    // F220 保留独立实心圆的中心、半径。不能凭近圆的多边形猜出原始命令。
    const path = b.path?.length === 1 && Array.isArray(b.path[0]) ? b.path[0] : b.path;
    const circle = b.fillStyle === 'SOLID' && Array.isArray(path) && path.length === 4 && path[0] === 'CIRCLE' &&
      path.slice(1).every(Number.isFinite) && path[3] > 0 && parsed.rings.length === 1;
    for (const ring of parsed.rings) {
      pushCopperPoly(ring, {
        id: String(r.hdr.id),
        net: String(b.netName ?? ''),
        layerId: Number(b.layerId ?? 0),
        locked: !!b.locked,
        approxErrMm: parsed.approxErrMm ?? 0,
        raw: { from: 'FILL', fillStyle: b.fillStyle, unit: 'mil', wMil: b.width,
          ...(Number.isFinite(b.width) ? {wMm: b.width * MIL} : {}),
          ...(circle ? {circleMm:{x:path[1]*MIL, y:path[2]*MIL, r:path[3]*MIL}} : {}) },
      });
    }
  }

  // F216 内电层的 POLY 是平面分割线，实际铜形只取本层保存的 LAYER_FILL。
  const planes=savedPlanes(doc,layers,arcSense,MIL);
  for (const zone of planes.prims) copper.push({...zone,uid:uid++});
  if (planes.meta?.pendingLayers.length) {
    warnings.push('内电层 '+planes.meta.pendingLayers.join('、')+' 的保存填充缺失或无法可靠还原，整层平面待核。焊盘与过孔仍保留。');
  }
  // F221 信号铜层上的普通 POLY 为光圈描边。只有 R / CIRCLE 自带闭合边，
  // 其余路径忠实保留最后一个端点。两点直线也有铜，圆弧不补弦，圆心不填实。
  let pendingPolys = 0, defaultPolyWidths = 0;
  for (const r of picks(doc, 'POLY')) {
    const b = r.body;
    const layerId = Number(b.layerId ?? 0);
    if (!copperLayers.includes(layerId) || layers.some(l => l.id === layerId && l.type === 'PLANE')) continue;
    const paths = Array.isArray(b.path?.[0]) ? b.path : [b.path];
    const valid = b.polyType === 'NORMAL' && Number.isFinite(b.width) && b.width >= 0;
    for (const path of paths) {
      const parsed = parsePath(path, { scale: MIL, arcSense, tolMm: 0.0001 });
      const points = parsed.rings[0] ?? parsed.open[0];
      if (!valid || !points || parsed.unparsed.length) {
        const unparsed = [...parsed.unparsed];
        if (!valid) unparsed.push('type-or-width');
        if (!unparsed.length) unparsed.push('empty-path');
        notePath({unparsed, rings:[]}, 'POLY');
        pendingPolys++;
        continue;
      }
      if (parsed.form === 'rect' || parsed.form === 'circle') points.push({...points[0]});
      // 4.1.123 实测显式零宽在 PolygonModel、Circle、Rect 三组均导出 D=0.254 mm。
      const w = b.width === 0 ? 10 : b.width;
      if (b.width === 0) defaultPolyWidths++;
      copper.push({
        uid: uid++, id: String(r.hdr.id), kind: 'track', net: String(b.netName ?? ''),
        layerIds: [layerId], locked: !!b.locked, points, width: w * MIL,
        approxErrMm: parsed.approxErrMm,
        raw: {from:'POLY', polyType:b.polyType, wMil:b.width, unit:'mil',
          ...(b.width === 0 ? {defaultWidthMil: w} : {})},
      });
      copperPolys++;
    }
  }
  if (defaultPolyWidths) warnings.push(defaultPolyWidths +
    ' 条铜层 POLY 的线宽显式为零，按专业版 4.1.123 原生导出的 10 mil 计算，其他版本请核对制板文件。');
  if (pendingPolys) warnings.push(pendingPolys +
    ' 条铜层 POLY 的类型、宽度或路径无法确认，没进 IR，不是没有。');

  // 覆铜：用**计算结果**（POURED）而不是边框（POUR）。
  //
  // 这是本项目相对上一版的关键修正。覆铜边框只是"铜要铺到哪儿"的范围声明，
  // 真正的铜是 POURED 里那份剔除了反焊盘、加过热焊盘辐条的多边形（findings F15）。
  // 拿边框当铜会把整块板算成一个大短路。
  const pourMeta = { pours: 0, rings: 0, shells: 0, holes: 0, empty: 0, pendingStrokes: 0 };
  pourMeta.strokes = 0;
  pourMeta.strokePaths = 0;
  pourMeta.outlinedFills = 0;
  const pouredByPour = new Map();
  for (const r of picks(doc, 'POURED')) {
    const k = keyedId(r.hdr.id);
    if (k && typeof k[1] === 'string') pouredByPour.set(k[1], r.body);
  }
  for (const r of picks(doc, 'POUR')) {
    const b = r.body;
    pourMeta.pours++;
    const filled = pouredByPour.get(String(r.hdr.id));
    const net = String(b.netName ?? '');
    const layerIds = [Number(b.layerId ?? 0)];
    const name = String(b.name ?? '');
    const priority = Number(b.order ?? 0);
    if (!filled || !Array.isArray(filled.pourFill) || !filled.pourFill.length) {
      pourMeta.empty++;
      // 只识别单段直线精确原路返回。不能按面积小或起终点重合排除圆弧、窄三角或多环。
      const path=Array.isArray(b.path) && b.path.length===1 ? b.path[0] : null;
      const retraced=Array.isArray(path) && path.length===7 && path[2]==='L' &&
        [0,1,3,4,5,6].every(i=>Number.isFinite(path[i])) && path[0]===path[5] && path[1]===path[6];
      const state=!filled ? 'absent' : Array.isArray(filled.pourFill) ? 'empty' : 'invalid';
      (pourMeta.unfilled ??= []).push({id:String(r.hdr.id),name,net,layer:layerIds[0],state,retraced});
      const reason=retraced ? '单线原路折返，边框面积为零' :
        state==='absent' ? '无对应记录' : state==='empty' ? '已保存空数组' : '结果格式无效';
      warnings.push(`覆铜 ${name || r.hdr.id} 没有可用的计算结果（POURED，${reason}），该块铜没进 IR，不是没有`);
      continue;
    }
    // F207 不同 pourFill 记录各有独立的铜和避空，不能打散后跨记录扣洞。
    for (const part of filled.pourFill) {
      if (part.fill === false) {
        const paths = pouredStrokes(part, arcSense);
        if (!paths) {
          pourMeta.pendingStrokes++;
          continue;
        }
        pourMeta.strokes++;
        pourMeta.strokePaths += paths.length;
        for (const [pathIndex, path] of paths.entries()) {
          copper.push({
            uid: uid++, id: String(r.hdr.id), kind: 'pour', stroke: true,
            geometrySource: 'filled', net, layerIds, locked: !!b.locked, name, priority, ...path,
            raw: { from: 'POURED', pourId: String(r.hdr.id), fillId: part.id,
              pathIndex, strokeWidth: part.strokeWidth, unit: '0.254mm', sagMm: path.approxErrMm },
          });
        }
        continue;
      }
      // F212 实心填充的制造图形为区域加同心圆口描边。细度按 mil 计，
      // 与 fill:false 的 strokeWidth 使用不同单位。不能拿 POUR 模板宽度代替。
      const solid = part.fill === true && part.strokeWidth === 0 && b.pourType?.pourType === 'SOLID';
      const fineness = solid ? b.pourType.fineness : 0;
      const edgeWidth = Number.isFinite(fineness) && fineness > 0 ? fineness * MIL : 0;
      const parsed = parsePath(part.path, { scale: POURED_UNIT, arcSense });
      notePath(parsed, 'POURED');
      const pourErrMm=parsed.approxErrMm??0;
      pourMeta.rings+=parsed.rings.length;
      if (parsed.open?.length || part.strokeWidth>0 || (solid && !(Number.isFinite(fineness) && fineness>=0)))
        pourMeta.pendingStrokes++;
      const rings=parsed.rings.filter(ring=>ring.length>=3);
      if (edgeWidth && rings.length) pourMeta.outlinedFills++;
      for (const shell of classifyRings(rings)) {
        pourMeta.shells++;
        pourMeta.holes += shell.holes.length;
        copper.push({
          uid: uid++,
          id: String(r.hdr.id),
          kind: 'pour',
          net,
          layerIds,
          locked: !!b.locked,
          name,
          priority,
          poly: shell.shell,
          holes: shell.holes,
          ...(edgeWidth ? { edgeWidth } : {}),
          approxErrMm: pourErrMm,
          raw: { from:'POURED', pourId:String(r.hdr.id), fillId:part.id, unit:'0.254mm',
            ...(edgeWidth ? { finenessMil: fineness } : {}),
            rings:rings.length, holes:shell.holes.length, sagMm:pourErrMm },
        });
      }
    }
  }

  if (pourMeta.pendingStrokes) warnings.push(`${pourMeta.pendingStrokes} 条 POURED 描边或开放路径的铜形没进 IR，不是没有。须核实描边宽度和最终制造层。`);

  // F214 泪滴有独立的制版区域和网络。按已保存的闭合路径实化，不能从 refs 猜铜形。
  for (const r of picks(doc, 'TEARDROP')) {
    const b = r.body;
    const path = b.path;
    // 通用 parsePath 允许独立的 L 和起始 ARC。泪滴必须以点开始，各指令须有完整参数。
    if (!copperLayers.includes(b.layerId) || !Array.isArray(path) || path.length < 7 ||
        !Number.isFinite(path[0]) || !Number.isFinite(path[1]) ||
        !path.every((t,i) => Number.isFinite(t) ||
          (t === 'L' && Number.isFinite(path[i+1]) && Number.isFinite(path[i+2])) ||
          (t === 'ARC' && Number.isFinite(path[i+1]) && Math.abs(path[i+1]) > 0 && Math.abs(path[i+1]) < 360))) {
      teardrops++;
      continue;
    }
    const parsed = parsePath(path, {scale: MIL, arcSense, openPaths: 'endpoint'});
    const ring = parsed.rings[0];
    const copperArea = ring ? area(ring) : 0;
    if (parsed.unparsed.length || !Number.isFinite(copperArea) || copperArea <= 0) {
      teardrops++;
      continue;
    }
    copper.push({
      uid:uid++, id:String(r.hdr.id), kind:'teardrop', net:String(b.netName ?? ''),
      layerIds:[b.layerId], locked:!!b.locked, poly:ring, approxErrMm:parsed.approxErrMm,
      raw:{from:'TEARDROP', refs:b.refs, unit:'mil'},
    });
    teardropsModeled++;
  }
  if (teardrops) warnings.push(`所选 PCB 有 ${teardrops} 个泪滴未建模。没进 IR，不是没有。`);

  // ---- 禁布区 / 约束区（REGION）----
  //
  // 2026-12-09：官方样本里 REGION 很多（ESP32S31 137 / RA6E2 35 / H610 21），
  // 但解析器一个都没读，于是"铜有没有侵入禁布区"完全不可判（F48）。
  // 这里先把 `PROHIBIT`（且禁铜）的区域收成几何；`CONSTRAINT` 只计数，不冒充支持。
  /** @type {any[]} */
  const keepouts = [];
  const regionMeta = { prohibit: 0, prohibitCopper: 0, constraint: 0, other: 0, withPoly: 0, skippedNoPath: 0 };
  for (const r of picks(doc, 'REGION')) {
    const b = r.body;
    const type = String(b.regionType ?? '').toUpperCase();
    if (type === 'CONSTRAINT') { regionMeta.constraint++; continue; }
    if (type !== 'PROHIBIT') { regionMeta.other++; continue; }
    regionMeta.prohibit++;
    const prohibits = (b.prohibitType ?? []).map((x) => String(x).toUpperCase());
    // 只关心"禁铜"；禁过孔/禁器件等其它语义本版不判
    if (prohibits.length && !prohibits.includes('COPPER')) continue;
    regionMeta.prohibitCopper++;
    const lid = Number(b.layerId ?? 0);
    // layerId 12 = MULTI（多层伪层）→ 对所有铜层生效；否则只对该层生效
    const layerIds = lid === 12 ? copperLayers.slice() : [lid];
    const parsed = parsePath(b.path, { scale: MIL, arcSense });
    notePath(parsed, 'REGION');
    const rings = parsed.rings.filter((x) => x.length >= 3);
    if (!rings.length) { regionMeta.skippedNoPath++; continue; }
    regionMeta.withPoly++;
    keepouts.push({
      id: String(r.hdr.id),
      name: String(b.name ?? ''),
      regionType: type,
      prohibits,
      layerIds,
      polys: rings,
      approxErrMm: parsed.approxErrMm ?? 0,
      raw: { from: 'REGION', unit: 'mil', widthMil: b.width, regionType: type },
    });
  }

  // ---- 器件与焊盘实例化 ----
  const comps = picks(doc, 'COMPONENT');
  const attrsByParent = new Map();
  for (const r of picks(doc, 'ATTR')) {
    const p = r.body.parentId;
    if (!attrsByParent.has(p)) attrsByParent.set(p, []);
    attrsByParent.get(p).push(r.body);
  }
  /**
   * 器件实例（位号 + 位置 + 层 + 封装引用）。
   *
   * 与焊盘实例化分开：焊盘会因为"缺 Footprint 属性/封装文档"而被跳过（F61），
   * 但**器件本身仍然在板上**。和原理图对账时若只数"有焊盘的器件"，
   * 缺封装的那几个会变成假的"原理图多出来的位号"。
   */
  const components = comps.map((c) => {
    const at = attrsByParent.get(String(c.hdr.id)) ?? [];
    const designator = String(at.find((a) => a.key === 'Designator')?.value ?? '');
    const fp = at.find((a) => a.key === 'Footprint')?.value;
    return {
      designator,
      x: +(((c.body.x ?? 0) * MIL)).toFixed(4),
      y: +(((c.body.y ?? 0) * MIL)).toFixed(4),
      rotation: Number(c.body.angle ?? c.body.rotation ?? 0),
      layerId: Number(c.body.layerId ?? 1),
      footprint: fp ? String(fp) : '',
      footprintResolved: !!(fp && docsByUuid.has(String(fp))),
    };
  });

  /** 焊盘→网络：第 3 段（焊盘编号）为空时只有 padId 非空且确实存在于封装 PAD 表才作为焊盘 */
  const padNetsByComp = new Map();
  const componentVias = doc.componentVias ?? [];
  const viaRecords = new Set(componentVias.map(v=>v.record));
  for (const r of picks(doc, 'PAD_NET')) {
    if (viaRecords.has(r)) continue;
    const k = keyedId(r.hdr.id);
    if (!k || k.length < 4) continue;
    if (String(k[2] ?? '') === '' && String(k[3] ?? '') === '') continue;
    if (!padNetsByComp.has(k[1])) padNetsByComp.set(k[1], []);
    padNetsByComp.get(k[1]).push({ padNum: String(k[2]), padId: String(k[3]), net: String(r.body.padNet ?? '') });
  }

  const instMeta = {
    components: comps.length,
    componentsWithFootprint: 0,
    /** 没有 `Footprint` 属性的器件：封装绑定缺失，焊盘一个都生成不了（F61） */
    componentsNoFootprintAttr: 0,
    missingFootprintDocs: 0,
    /** PAD_NET 声明的焊盘绑定总数（"这块板本该有多少个焊盘"的声明侧真值） */
    padBindings: 0,
    /** 绑定存在但封装里找不到那个 padId 的条数 */
    padInstanceUnresolved: 0,
    /** 因为没有 Footprint 属性而整批丢掉的绑定数 */
    padBindingsNoFootprint: 0,
    /** 实际生成了多少个焊盘图元 */
    padInstances: 0,
    padInstanceNoNet: 0,
    /** 焊盘覆盖率 = padInstances / padBindings；<1 表示结论只覆盖了这些焊盘 */
    padCoverage: null,
    specialPads: 0,
  };
  // 预解析器件实例：把"器件 + 它的封装文档 + 焊盘↔网络绑定"先配好，避免在假设搜索里反复做
  /** @type {{comp:any, cid:string, designator:string, fpUuid:string, fpPads:Map<string,any>, binds:any[], bottom:boolean}[]} */
  const instances = [];
  for (const c of comps) {
    const cid = String(c.hdr.id);
    const at = attrsByParent.get(cid) ?? [];
    const fpUuid = at.find((a) => a.key === 'Footprint')?.value;
    const designator = at.find((a) => a.key === 'Designator')?.value ?? '';
    if (!fpUuid) {
      instMeta.componentsNoFootprintAttr++;
      // 这个器件的绑定会随着它一起消失——必须计数，否则"焊盘少了"没有任何痕迹（F61）
      const dropped = (padNetsByComp.get(cid) ?? []).filter(b => String(b.padNum ?? '').trim() !== '').length;
      instMeta.padBindings += dropped;
      instMeta.padBindingsNoFootprint += dropped;
      continue;
    }
    const fp = docsByUuid.get(String(fpUuid));
    if (!fp) {
      instMeta.missingFootprintDocs++;
      instMeta.padBindings += (padNetsByComp.get(cid) ?? []).filter(b => String(b.padNum ?? '').trim() !== '').length;
      continue;
    }
    instMeta.componentsWithFootprint++;
    const fpPads = new Map(picks(fp, 'PAD').map((r) => [String(r.hdr.id), r.body]));
    const binds = (padNetsByComp.get(cid) ?? []).filter(b => String(b.padNum ?? '').trim() !== '' || fpPads.has(b.padId));
    instMeta.padBindings += binds.length;
    let resolved = 0;
    for (const b of binds) if (fpPads.has(b.padId)) resolved++;
    instMeta.padInstanceUnresolved += binds.length - resolved;
    for (const b of binds) {
      const d = fpPads.get(b.padId);
      if (d && (d.specialPad ?? []).length) instMeta.specialPads++;
    }
    instances.push({ comp: footprintFrame(c.body,fp), cid, designator, fpUuid: String(fpUuid), fpPads, binds, bottom: c.body.layerId === 2 });
  }

  /**
   * 按某个变换假设生成焊盘实例。
   * @param {{comp:any, cid:string, designator:string, fpUuid:string, fpPads:Map<string,any>, binds:any[]}[]} list
   * @param {{rotSign:1|-1, mirror:'none'|'x'|'y'}} h
   */
  const padsFor = (list, h) => {
    /** @type {any[]} */
    const pads = [];
    for (const it of list) {
      const c = it.comp;
      for (const bind of it.binds) {
        const def = it.fpPads.get(bind.padId);
        if (!def) continue;
        const at = place({ x: Number(def.centerX ?? 0), y: Number(def.centerY ?? 0) }, c, h);
        const rot = Number(c.angle ?? 0) * h.rotSign + Number(def.padAngle ?? 0);
        const shape = padShape(def, { x: at.x, y: at.y, rotation: rot });
        // POLYGON 焊盘的真几何在 `defaultPad.path` 里，和 POURED/FILL 同一种路径格式，
        // **坐标是封装局部、单位 mil**（实测 83 个可解析样本：质心到 pad.center 的中位偏差
        // 9.15 mil，而"焊盘自身坐标"假设下是 211.97 mil）。F67 之前整类焊盘没实化。
        const polyInfo = {};
        const polyAbs = polygonPadAbs(def, c, h, { arcSense, notePath, info: polyInfo });
        // 焊盘所在层：封装里给的是"顶放"时的层号，底层器件的 1/2 要互换
        let layerId = Number(def.layerId ?? 12);
        if (c.layerId === 2 && layerId === 1) layerId = 2;
        else if (c.layerId === 2 && layerId === 2) layerId = 1;
        // 槽孔的长轴方向按焊盘局部角与相对角合成，再走与焊盘相同的镜像/旋转。
        // 只存原始 hole 的 width/height 不足以在分类阶段重建槽孔胶囊。
        let holeSlotAngleDeg;
        if (String(def.hole?.holeType ?? '').toUpperCase() === 'SLOT' &&
            Number.isFinite(Number(def.centerX)) && Number.isFinite(Number(def.centerY))) {
          const a = (Number(def.padAngle ?? 0) + Number(def.relativeAngle ?? 0)) * Math.PI / 180;
          const q0 = place({ x: Number(def.centerX) - Math.cos(a), y: Number(def.centerY) - Math.sin(a) }, c, h);
          const q1 = place({ x: Number(def.centerX) + Math.cos(a), y: Number(def.centerY) + Math.sin(a) }, c, h);
          const deg = Math.atan2(q1.y - q0.y, q1.x - q0.x) * 180 / Math.PI;
          if (Number.isFinite(deg)) holeSlotAngleDeg = deg;
        }
        pads.push({
          uid: 0,
          id: `${it.cid}/${bind.padId}`,
          kind: 'pad',
          net: bind.net,
          layerIds: [layerId],
          locked: false,
          x: at.x * MIL,
          y: at.y * MIL,
          rotation: rot,
          padNumber: bind.padNum,
          padType: String(def.padType ?? ''),
          shape: shape.shape,
          shapeMm: shape.shapeMm,
          polyAbsoluteMm: polyAbs,
          ...(polyAbs ? { approxErrMm: polyInfo.approxErrMm ?? 0 } : {}),
          raw: { from: 'COMPONENT', component: it.cid, designator: it.designator, footprint: it.fpUuid,
            plated: !!def.plated, hole: def.hole ?? null, relativeAngle: def.relativeAngle ?? null,
            ...(holeSlotAngleDeg !== undefined ? { holeSlotAngleDeg } : {}), unit: 'mil' },
        });
      }
    }
    return pads;
  };

  let transform = opts.transform ?? null;
  let transformSearch = null;
  if (!transform) {
    const search = opts.searchTransform === false
      ? null
      : inferTransform({ instances, padsFor, copper, outline, copperLayers });
    if (search) {
      transform = search.best;
      transformSearch = search;
      if (!search.confident) {
        warnings.push(`器件变换判别力不足：${search.reason}`);
      } else if (search.identical) {
        warnings.push(`器件变换：${search.reason}`);
      }
    } else {
      transform = { rotSign: 1, mirror: 'none' };
    }
  }

  // 与同封装焊盘共用最终旋转和镜像。保留空网名，避免从邻近铜猜测连接。
  if (componentVias.length) {
    instMeta.viaBindings = componentVias.length;
    for (const {id,ref,viaId,def,comp,net,footprint} of componentVias) {
      const at = place({x:def.centerX,y:def.centerY},footprintFrame(comp,docsByUuid.get(footprint)),transform);
      addVia(def, {uid:uid++,id:id+'/'+viaId,kind:'via',net,
        locked:!!def.locked,x:at.x*MIL,y:at.y*MIL,diameter:def.viaDiameter*MIL,hole:def.holeDiameter*MIL,
        raw:{from:'COMPONENT',component:id,designator:ref,footprint,viaType:def.viaType,holeExplicit:true,unit:'mil'}});
    }
    warnings.push(componentVias.length+' 条 PAD_NET 对应封装过孔，已按通孔建模并从焊盘计数中分离。');
  }
  // 封装层 11 的加工线随实例旋转、镜像。不能把封装内的槽或缺口当成板材。
  const footprintEdges = [], edgeSegments = [];
  for (const it of instances) {
    const fp = docsByUuid.get(it.fpUuid);
    for (const edge of picks(fp, 'POLY')) {
      if (Number(edge.body.layerId) !== 11) continue;
      const path = parsePath(edge.body.path, {scale:1, arcSense, openPaths:'endpoint'});
      const lines = [...path.open, ...path.rings].map(line => line.map(p => {
        const at = place(p, it.comp, transform);
        return {x:at.x*MIL,y:at.y*MIL};
      }));
      edgeSegments.push(...lines.slice(0,path.open.length));
      footprintEdges.push({component:it.cid, id:String(edge.hdr.id), lines,
        incomplete:!!path.unparsed.length || !lines.length});
    }
  }
  let outlineTrace;
  if ((!outlineAsm.complete && outlineAsm.pieces) || footprintEdges.length) {
    const box = outlineAsm.traceBox;
    const points = box ? [{x:box.minX,y:box.minY},{x:box.maxX,y:box.maxY}] : [];
    const bounds = outlineBBox({polys:[...(points.length ? [points] : []), ...footprintEdges.flatMap(e=>e.lines)]});
    const unparsed = !!outlineAsm.unparsed.length || footprintEdges.some(e=>e.incomplete);
    const outside = bounds && box && ['minX','minY','maxX','maxY'].some(k=>Math.abs(bounds[k]-box[k])>1e-7);
    const graph = stitchLoops([...outlineAsm.open,...edgeSegments]);
    outlineTrace = {bounds, footprintEdges, pieces:outlineAsm.pieces, unparsed,
      partial:!outlineAsm.complete || !!outside || unparsed,
      gapsMm:graph.openChains.slice(0,3).map(c=>c.gapMm), ambiguous:graph.ambiguous.length,
      degenerate:graph.degenerate.length};
    if (footprintEdges.length) warnings.push(footprintEdges.length+' 条封装板框路径单列，只核对加工范围，不计入板面积。'+
      (unparsed ? '部分路径没进 IR，不是没有。' : ''));
  }

  const padPrims = padsFor(instances, transform);
  for (const p of padPrims) if (!p.net) instMeta.padInstanceNoNet++;
  instMeta.padInstances = padPrims.length;
  instMeta.padCoverage = instMeta.padBindings
    ? +(instMeta.padInstances / instMeta.padBindings).toFixed(4)
    : null;

  // 板框外铜：真实工程里常见（超出板框的板级焊盘、放在板外的器件），
  // 这类东西既会产生"未连接网络"噪声，也可能本身就是设计错误。
  // 单独统计并如实报出，而不是混在连通结论里让读者猜。
  const offBoard = { pads: 0, bySource: { PAD: 0, COMPONENT: 0 }, components: [] };
  if (outline) {
    const seen = new Set();
    for (const p of padPrims) {
      if (pointInOutline(outline, { x: p.x, y: p.y })) continue;
      offBoard.pads++;
      offBoard.bySource.COMPONENT++;
      const tag = p.raw?.designator || p.raw?.component || '(无位号)';
      if (!seen.has(tag)) {
        seen.add(tag);
        offBoard.components.push({ designator: tag, net: p.net, x: +p.x.toFixed(2), y: +p.y.toFixed(2) });
      }
    }
    for (const p of copper) {
      if (p.kind !== 'pad') continue;
      if (pointInOutline(outline, { x: p.x, y: p.y })) continue;
      offBoard.pads++;
      offBoard.bySource.PAD++;
    }
    if (offBoard.pads) {
      warnings.push(
        `${offBoard.pads} 个焊盘落在板框外（板级焊盘 ${offBoard.bySource.PAD} / 器件焊盘 ${offBoard.bySource.COMPONENT}，涉及 ${offBoard.components.length} 个位号）`,
      );
    }
  }

  // 焊盘绑定解析失败必须说出来（F59）：以前 padInstanceUnresolved 只进 meta，
  // 焊盘数照样打印成 0，读者无从判断"这块板没有焊盘"还是"我们没读到焊盘"。
  if (instMeta.padInstanceUnresolved > 0) {
    warnings.push(
      `${instMeta.padInstanceUnresolved} 个焊盘绑定在封装文档里找不到对应 PAD（封装文档版本不符或 uuid 重复）`
      + '——受影响的焊盘**没有进 IR**，不要把焊盘数当"这块板就是这么多"',
    );
  }
  if (instMeta.missingFootprintDocs > 0) {
    warnings.push(`${instMeta.missingFootprintDocs} 个器件引用的封装文档不在包里——这些器件的焊盘一个都没收（不是"没有焊盘"）`);
  }
  // 没有 Footprint 属性的器件（F61）：这不只是"少几个焊盘"，而是**整批焊盘凭空消失**，
  // 而连通/短路/一致率全都在这些焊盘缺席的情况下算出来的。
  // 官方 H610 就有 604/1060 个器件、1477/6529 个焊盘是这种情况，却一直没进任何一行输出。
  if (instMeta.componentsNoFootprintAttr > 0) {
    warnings.push(
      `${instMeta.componentsNoFootprintAttr} 个器件没有 Footprint 属性（封装未绑定或未随包导出），`
      + `它们的 ${instMeta.padBindingsNoFootprint} 个焊盘一个都没进 IR——不是"这些器件没有焊盘"`,
    );
  }
  // 覆盖率是"这份结论到底覆盖了多少焊盘"的唯一量度，必须与焊盘数一起出现。
  if (instMeta.padCoverage !== null && instMeta.padCoverage < 1) {
    const miss = instMeta.padBindings - instMeta.padInstances;
    warnings.push(
      `焊盘覆盖率 ${(instMeta.padCoverage * 100).toFixed(1)}%：PAD_NET 声明 ${instMeta.padBindings} 个焊盘，`
      + `实际进 IR ${instMeta.padInstances} 个（缺 ${miss} 个）——`
      + '连通/短路/一致率只覆盖已进 IR 的这部分，缺的焊盘不会以"未连接"的形式报出来',
    );
  }
  // 形状级缺口（F67）：焊盘**进了 IR 但没有几何**——它同样不会以"未连接"的形式出现。
  // 覆盖率（按焊盘个数）看不出这一类，所以必须单独数、单独说。
  const shapeDead = padPrims.filter((p) => p.kind === 'pad'
    && !(Array.isArray(p.polyAbsoluteMm) && p.polyAbsoluteMm.length >= 3)
    && !(p.shapeMm?.[1] > 0 && p.shapeMm?.[2] > 0));
  if (shapeDead.length) {
    const byShape = {};
    for (const p of shapeDead) {
      const k = String(p.shapeMm?.[0] ?? '?');
      byShape[k] = (byShape[k] ?? 0) + 1;
    }
    warnings.push(
      `${shapeDead.length} 个焊盘进了 IR 但**没有可实化的几何**（`
      + Object.entries(byShape).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}×${n}`).join(' ')
      + '）：它们不参与连通/间距判定，也不会以"未连接"的形式报出来',
    );
  }
  // 路径解析失败必须在第一屏说出来（F60）：以前只有 exportMeta 里躺着个 token 名字，
  // 而"圆形铜整块消失"这条结论根本不会出现在任何一行输出里。
  /** 被读不懂的记号（裸 token 名，按出现次数降序） */
  const badTokens = [...parseFail.byToken.entries()].sort((x, y) => y[1] - x[1]);
  if (badTokens.length) {
    const detail = badTokens
      .slice(0, 6)
      .map(([k, v]) => `${k}×${v}`)
      .join(' ');
    warnings.push(
      `${parseFail.paths} 条路径含未识别记号（${detail}）：其中 ${parseFail.droppedRings} 条**一个环都没解析出来**`
      + `（这些图元的铜/禁布区完全没进 IR，不是"这块板没有这块铜"），${parseFail.partialRings} 条只解析出部分几何`,
    );
  }

  const prims = [...copper, ...padPrims];
  // 重新编号 uid，保证全板唯一且连续
  prims.sort((a, b) => (a.kind === 'pad' ? 1 : 0) - (b.kind === 'pad' ? 1 : 0));
  prims.forEach((p, i) => { p.uid = i + 1; });

  const board = createBoard({
    project: opts.project ?? 'epro2',
    source: `epro2/offline (${doc.uuid})`,
    layers,
    nets: netNames.map((n) => ({ name: n, role: 'unknown', padCount: 0, pins: [] })),
    outline,
    prims: prims.filter((p) => ['track', 'via', 'pad', 'pour', 'teardrop'].includes(p.kind)),
    rules: [],
    components,
  });

  board.keepouts = keepouts;
  if (viaRings.pending) warnings.push(viaRings.pending +
    ' 个过孔的隐藏层声明无法确认，焊环隐藏信息没进 IR，不是没有。按全部铜层保留候选，需核对制板文件。');

  const canvases = picks(doc,'CANVAS');
  const canvas = canvases.length===1 && canvases[0].body;
  const hasOrigin = canvas && [canvas.originX,canvas.originY].every(Number.isFinite);
  if (canvases.length && !hasOrigin) warnings.push('画布原点无效或不唯一，不能据此换算 Gerber 坐标。');
  const copperGraphics=['STRING','IMAGE'].flatMap(type=>picks(doc,type)
    .filter(t=>copperLayers.includes(t.body.layerId))
    .map(t=>({id:String(t.hdr.id),layer:t.body.layerId,group:type==='STRING'?'Text':'Image'})));
  if(copperGraphics.length)warnings.push(copperGraphics.length+' 个铜层文字或图片的实际铜形没进 IR，不是没有。请复核同版制造文件。');
  board.exportMeta = {
    ...(outlineTrace ? {outlineTrace} : {}),
    ...(copperGraphics.length ? {copperGraphics} : {}),
    channel: 'epro2-offline',
    ...(hasOrigin ? {canvasOriginMm:{x:canvas.originX*MIL,y:canvas.originY*MIL}} : canvases.length ? {canvasOriginInvalid:true} : {}),
    docUuid: doc.uuid,
    copperLayers,
    regions: regionMeta,
    ...(planes.meta ? {planes:planes.meta} : {}),
    ...(viaRings.affected || viaRings.pending ? {viaRings} : {}),
    arcSense,
    transform,
    transformSearch,
    instance: instMeta,
    offBoard,
    pours: pourMeta,
    copperPolys,
    ...(pendingPolys ? {pendingPolys} : {}),
    arcTrackSegments,
    teardropsModeled,
    teardropsSkipped: teardrops,
    slotFillsSkipped: slotFills,
    ...(slotFills ? {cutouts} : {}),
    ...(nonCopperFills.length ? { nonCopperFills } : {}),
    unparsedTokens: [...new Set(badTokens.map(([k]) => k.slice(k.indexOf(':') + 1)))],
    parseFail: {
      paths: parseFail.paths,
      droppedRings: parseFail.droppedRings,
      partialRings: parseFail.partialRings,
      byToken: Object.fromEntries(badTokens),
    },
    warnings,
  };
  return { board, meta: board.exportMeta };
}

/**
 * 打分：每个有网络的焊盘，到"同网络铜"的最近距离。
 * 距离 ≤ 0 表示焊盘落在铜上/铜内 —— 正确变换下绝大多数焊盘应该如此。
 *
 * @param {any[]} pads
 * @param {Map<string,any[]>} byNet
 * @param {any} outline
 * @param {number[]} copperLayers
 */
export function scorePads(pads, byNet, outline, copperLayers) {
  let inside = 0;
  let near = 0;
  let seen = 0;
  /** @type {number[]} */
  const dists = [];
  for (const pad of pads) {
    const p = { x: pad.x, y: pad.y };
    if (outline && pointInOutline(outline, p) === true) inside++;
    if (!pad.net) continue;
    const cands = byNet.get(pad.net);
    if (!cands || !cands.length) continue;
    seen++;
    const d = nearestCopperDist(p, cands, copperLayers, pad.layerIds ?? []);
    dists.push(d);
    if (d <= 0.05) near++;
  }
  dists.sort((a, b) => a - b);
  return {
    score: seen ? near / seen : 0,
    // 没有板框时"在板框内"这件事无法判断，如实给 null，不能算 100%
    inside: outline ? (pads.length ? inside / pads.length : 0) : null,
    samples: seen,
    medianDist: dists.length ? Number(dists[Math.floor(dists.length / 2)].toFixed(4)) : null,
  };
}

/**
 * 反推器件变换：旋转旋向 + 底层镜像轴。
 *
 * 分两阶段，因为两者作用的器件集合不相交，混在一起打分会被数量淹没
 * （实测：221 个器件里只有 26 个在底层，混合打分时镜像假设只差 0.35%，
 * 于是"没有明显胜者"——这不是数据不可用，是问法不对）：
 *   阶段 1 只用顶层器件定旋转旋向（顶层不镜像，假设只有 2 个）；
 *   阶段 2 固定旋向后只用底层器件定镜像轴（3 个假设）。
 *
 * @param {{instances:any[], padsFor:(list:any[], h:any)=>any[], copper:any[], outline:any, copperLayers:number[]}} ctx
 */
export function inferTransform({ instances, padsFor, copper, outline, copperLayers }) {
  /** @type {Map<string,any[]>} */
  const byNet = new Map();
  for (const p of copper) {
    if (!p.net) continue;
    if (!byNet.has(p.net)) byNet.set(p.net, []);
    byNet.get(p.net).push(p);
  }
  const top = instances.filter((i) => !i.bottom);
  const bottom = instances.filter((i) => i.bottom);

  const stage1 = [1, -1].map((rotSign) => {
    const h = { rotSign, mirror: 'none' };
    return { h, ...scorePads(padsFor(top, h), byNet, outline, copperLayers) };
  });
  stage1.sort((a, b) => b.score - a.score || b.inside - a.inside);
  const rotSign = stage1[0]?.h.rotSign ?? 1;

  let stage2 = [];
  let mirror = 'none';
  if (bottom.length) {
    stage2 = ['none', 'x', 'y'].map((m) => {
      const h = { rotSign, mirror: m };
      return { h, ...scorePads(padsFor(bottom, h), byNet, outline, copperLayers) };
    });
    stage2.sort((a, b) => b.score - a.score || b.inside - a.inside);
    mirror = stage2[0]?.h.mirror ?? 'none';
  }

  const margin1 = stage1.length > 1 ? stage1[0].score - stage1[1].score : 1;
  const margin2 = stage2.length > 1 ? stage2[0].score - stage2[1].score : 1;

  // 「两种旋向分不出胜负」和「两种旋向给出完全相同的落点」是两件事。
  // 后者说明这个选择**根本不影响结果**（板上器件角度全是 0/180 时就是这样），
  // 这时不该把整块板的结论标成"不可信"——那是过度悲观，反而降低可信度。
  let identical = false;
  if (top.length) {
    const pa = padsFor(top, { rotSign: 1, mirror: 'none' });
    const pb = padsFor(top, { rotSign: -1, mirror: 'none' });
    identical = pa.length > 0 && pa.length === pb.length &&
      pa.every((p, i) => Math.abs(p.x - pb[i].x) < 1e-9 && Math.abs(p.y - pb[i].y) < 1e-9);
  }

  // 镜像轴的判别天然偏弱：对"焊盘关于 y=0 对称"的封装（绝大多数两脚件都是），
  // `y` 与 `none` 给出的焊盘位置**完全一样**。所以镜像只作并列时的择优，
  // 真正的置信门槛压在旋转旋向上（它决定全部器件的落点）。
  const insideOk = stage1[0]?.inside === null ? true : (stage1[0]?.inside ?? 0) >= 0.95;
  return {
    best: { rotSign, mirror },
    stage1,
    stage2,
    topComponents: top.length,
    bottomComponents: bottom.length,
    margin1: Number(margin1.toFixed(4)),
    margin2: bottom.length ? Number(margin2.toFixed(4)) : null,
    mirrorDecisive: bottom.length ? margin2 >= 0.05 : true,
    outlineMissing: !outline,
    identical,
    // 判据：要么两种旋向落点完全相同（选择无差别），要么打分领先且焊盘落在板框内
    confident: identical || (insideOk && margin1 >= 0.2),
    reason: identical
      ? '两种旋向给出完全相同的焊盘落点（器件角度对称），变换选择不影响结果'
      : insideOk && margin1 >= 0.2
        ? '打分领先且焊盘落在板框内'
        : '打分领先不足或焊盘未落在板框内，连通结论需按"未裁定"处理',
  };
}

/**
 * 点到一组铜图元的最近净距（≤0 表示接触/落在内部）。
 * @param {{x:number,y:number}} p
 * @param {any[]} cands
 * @param {number[]} copperLayers
 * @param {number[]} padLayers
 */
function nearestCopperDist(p, cands, copperLayers, padLayers) {
  const want = padLayers.includes(12) ? copperLayers : padLayers;
  let best = Infinity;
  for (const c of cands) {
    const cl = (c.layerIds ?? []).includes(12) ? copperLayers : (c.layerIds ?? []);
    if (!cl.some((l) => want.includes(l))) continue;
    let d;
    if (c.kind === 'track' || (c.kind === 'pour' && c.stroke)) {
      d = Infinity;
      for (let i=1; i<c.points.length; i++) {
        d = Math.min(d, ptSegDist(p, c.points[i-1], c.points[i]) - c.width / 2);
      }
    } else if (c.kind === 'via') {
      d = Math.hypot(p.x - c.x, p.y - c.y) - c.diameter / 2;
    } else if (c.kind === 'pour') {
      d = ptPolySignedDist(c.poly, p) - (c.edgeWidth ?? 0) / 2;
    } else if (c.kind === 'pad') {
      d = Math.hypot(p.x - c.x, p.y - c.y) - Math.max(c.shapeMm?.[1] ?? 0, c.shapeMm?.[2] ?? 0) / 2;
    } else continue;
    if (d < best) best = d;
    if (best <= -1) return best;
  }
  return best;
}
