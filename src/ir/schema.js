/**
 * 工程中间表示（IR）。
 *
 * 设计原则：
 *  1. IR 与 EDA API 解耦——上游由 CLI 导出适配器生产，下游只有几何与判定层消费。
 *  2. 长度一律以 mm 存储；原始工程单位与原始数值同时保留在 `raw` 字段，便于对拍溯源。
 *  3. 每个图元同时保留两种身份：`id`（工程内原始 id，仅用于回指）与 `uid`
 *     （本仓库自己生成的稳定序号）。判定结果只引用 `uid`，因为工程内 id 与
 *     DRC 返回的对象 id 属于两套命名空间（见 docs/findings.md F2）。
 *
 * @typedef {'track'|'via'|'pad'|'pour'|'copperRect'|'text'|'outline'|'teardrop'} PrimKind
 * @typedef {'signal'|'power'|'gnd'|'unknown'} NetRole
 *
 * @typedef {Object} Net
 * @property {string} name
 * @property {NetRole} role
 * @property {number} padCount
 * @property {string[]} pins
 *
 * @typedef {Object} Layer
 * @property {number} id          1=顶层 2=底层 15/16=内层
 * @property {string} name
 * @property {'copper'|'silk'|'mask'|'paste'|'drill'|'board'} kind
 *
 * @typedef {Object} BasePrim
 * @property {number} uid
 * @property {string} id          工程内原始 id
 * @property {PrimKind} kind
 * @property {string} net       网络名；未分配网络为 ''
 * @property {number[]} layerIds
 * @property {boolean} locked
 * @property {Object} raw
 *
 * @typedef {BasePrim & {kind:'track', width:number, points:{x:number,y:number}[]}} TrackPrim
 * @typedef {BasePrim & {kind:'via', x:number, y:number, diameter:number, hole:number}} ViaPrim
 * @typedef {BasePrim & {kind:'pad', x:number, y:number, shape:'rect'|'circle'|'oval'|'poly', width:number, height:number, rotation:number, poly?:{x:number,y:number}[]}} PadPrim
 * @typedef {BasePrim & {kind:'pour', name:string, priority:number, edgeWidth?:number, poly:{x:number,y:number}[], holes:{x:number,y:number}[][]}} PourPrim
 * @typedef {BasePrim & {kind:'outline', poly:{x:number,y:number}[]}} OutlinePrim
 * @typedef {BasePrim & {kind:'copperRect', points:{x:number,y:number}[], width:number, filled:boolean}} CopperRectPrim
 * @typedef {BasePrim & {kind:'pour', stroke:true, name:string, priority:number, points:{x:number,y:number}[], width:number}} PourStrokePrim
 * @typedef {BasePrim & {kind:'teardrop', poly:{x:number,y:number}[]}} TeardropPrim
 * @typedef {TrackPrim|ViaPrim|PadPrim|PourPrim|PourStrokePrim|OutlinePrim|TeardropPrim|CopperRectPrim} Prim
 *
 * @typedef {Object} RuleCell
 * @property {string} group
 * @property {string} table
 * @property {number} row
 * @property {number} col
 * @property {string} label
 * @property {number} valueMm
 *
 * @typedef {Object} Board
 * @property {string} project      工程名
 * @property {string} source       导出方式/版本，便于复现
 * @property {'mm'} units
 * @property {string} exportedAt
 * @property {Layer[]} layers
 * @property {Net[]} nets
 * @property {OutlinePrim|null} outline
 * @property {Prim[]} prims
 * @property {RuleCell[]} rules
 * @property {Component[]} [components] 器件实例（位号 + 位置 + 层 + 封装引用）；旧 IR 没有这个字段
 */

/**
 * @typedef {Object} Component
 * @property {string} designator   位号（R1 / C12 / PQ44）；空串表示没有位号的符号
 * @property {number} x            mm
 * @property {number} y            mm
 * @property {number} rotation     度
 * @property {number} layerId      所在铜层（1 顶层 / 2 底层）
 * @property {string} [footprint]  封装文档 uuid
 * @property {boolean} [footprintResolved] 封装文档是否真的读到了
 */

import { signedArea } from '../geom/poly.js';
import { outlineArea, outlineBBox, outlinePolys } from './outline.js';

/** 当前 IR 结构版本。结构不兼容变更时递增。 */
export const IR_VERSION = 1;

/** 一个坐标点是否是有效数值（R06：几何运算会把 null 隐式转成 0，不能靠它兜底） */
const isPt = (p) => !!p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y);

/**
 * 校验一点的坐标，把问题写进 errs 并返回 false。
 * @param {any[]} errs @param {string} path @param {any} p
 */
function checkPt(errs, path, p) {
  if (!isPt(p)) { errs.push(`${path}: 坐标必须是有限数值 {x,y}`); return false; }
  return true;
}

/**
 * 校验 IR 的完整性与数值有效性。返回问题列表，空数组表示通过。
 *
 * R06 的教训：旧版只数图元条数，`points[0].x = null` 也能过；
 * 之后所有几何运算把 null 当 0 用，结论看着正常、其实无意义。
 * 所以这里逐项校验必需字段、数值有限性、层号与点数，并给出 JSON 字段路径。
 *
 * @param {any} ir
 * @param {{maxPrims?:number, maxIssues?:number}} [opts] 资源上限（防止畸形输入把校验本身拖死）
 * @returns {string[]}
 */
export function validateIR(ir, opts = {}) {
  const maxIssues = opts.maxIssues ?? 50;
  const errs = [];
  const push = (m) => { if (errs.length < maxIssues) errs.push(m); };
  if (!ir || typeof ir !== 'object') return ['IR is not an object'];
  if (ir.irVersion !== IR_VERSION) push(`irVersion mismatch: ${ir.irVersion} != ${IR_VERSION}`);
  if (ir.units !== 'mm') push(`units must be 'mm', got ${ir.units}`);
  if (!Array.isArray(ir.prims)) push('prims must be an array');
  if (!Array.isArray(ir.layers)) push('layers must be an array');
  if (!Array.isArray(ir.nets)) push('nets must be an array');
  const planes=ir.exportMeta?.planes;
  if (planes!==undefined && (!Array.isArray(planes?.pendingLayers) ||
      !planes.pendingLayers.every(Number.isSafeInteger) || new Set(planes.pendingLayers).size!==planes.pendingLayers.length ||
      ![planes.modeled,planes.holes].every(n=>Number.isSafeInteger(n)&&n>=0))) {
    push('exportMeta.planes 内电层计数或待核层号无效');
  }
  const strokes = ir.exportMeta?.pours?.pendingStrokes;
  if (strokes !== undefined && (!Number.isSafeInteger(strokes) || strokes < 0)) {
    push('exportMeta.pours.pendingStrokes 必须是非负整数');
  }

  // 器件实例（可选；旧 IR 没有）。有就必须逐项可校验——位号是用来和原理图对账的，
  // 允许它半残等于让对账悄悄跳过。
  if (ir.components !== undefined && ir.components !== null) {
    if (!Array.isArray(ir.components)) push('components: 必须是数组');
    else {
      ir.components.forEach((c, i) => {
        const at = `components[${i}]`;
        if (!c || typeof c !== 'object') { push(`${at}: 不是对象`); return; }
        if (typeof c.designator !== 'string') push(`${at}.designator: 必须是字符串`);
        if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) push(`${at}: x/y 必须是有限数值`);
        if (!Number.isFinite(c.rotation)) push(`${at}.rotation: 必须是数值`);
        if (!Number.isFinite(c.layerId)) push(`${at}.layerId: 必须是数值`);
      });
    }
  }

  if (Array.isArray(ir.layers)) {
    for (let i = 0; i < ir.layers.length; i++) {
      const l = ir.layers[i];
      if (!l || typeof l !== 'object') { push(`layers[${i}]: 不是对象`); continue; }
      if (!Number.isFinite(l.id)) push(`layers[${i}].id: 必须是数值`);
      if (typeof l.kind !== 'string') push(`layers[${i}].kind: 必须是字符串`);
    }
  }

  if (ir.outline != null) {
    // outline 允许是 null；不是 null 就必须有合法多边形
    if (!Array.isArray(ir.outline.poly)) push('outline.poly: 必须是点数组');
    else if (ir.outline.poly.length < 3) push(`outline.poly: 至少 3 点，实际 ${ir.outline.poly.length}`);
    else ir.outline.poly.forEach((p, i) => checkPt(errs, `outline.poly[${i}]`, p));
  }

  if (Array.isArray(ir.prims)) {
    if (typeof opts.maxPrims === 'number' && ir.prims.length > opts.maxPrims) {
      push(`prims: ${ir.prims.length} 条超出上限 ${opts.maxPrims}`);
    }
    const seen = new Set();
    for (let i = 0; i < ir.prims.length; i++) {
      const p = ir.prims[i];
      const at = `prims[${i}]${p && typeof p.uid === 'number' ? `(uid ${p.uid})` : ''}`;
      if (!p || typeof p !== 'object') { push(`${at}: 不是对象`); continue; }
      if (typeof p.uid !== 'number' || !Number.isFinite(p.uid)) push(`${at}.uid: 必须是数值`);
      else if (seen.has(p.uid)) push(`duplicate uid ${p.uid}`);
      else seen.add(p.uid);
      if (!Array.isArray(p.layerIds)) push(`${at}.layerIds: 必须是数组`);
      else if (!p.layerIds.every((l) => Number.isFinite(l))) push(`${at}.layerIds: 元素必须是数值`);
      if (p.net !== undefined && p.net !== null && typeof p.net !== 'string') push(`${at}.net: 必须是字符串`);

      if (p.kind === 'track' || (p.kind === 'pour' && p.stroke === true)) {
        if (p.kind === 'pour' && (p.poly != null || p.holes != null || p.edgeWidth != null || p.geometrySource !== 'filled'))
          push(`${at}: 覆铜描边必须来自计算结果，不能同时指定填充多边形或洞`);
        if (!Array.isArray(p.points) || p.points.length < 2) push(`${at}.points: 需要 ≥ 2 点`);
        else p.points.forEach((q, k) => checkPt(errs, `${at}.points[${k}]`, q));
        if (!(Number.isFinite(p.width) && p.width > 0)) push(`${at}.width: 必须是 > 0 的数值`);
      } else if (p.kind === 'via') {
        checkPt(errs, `${at}`, p);
        if (!(Number.isFinite(p.diameter) && p.diameter > 0)) push(`${at}.diameter: 必须是 > 0 的数值`);
        if (!(Number.isFinite(p.hole) && p.hole > 0)) push(`${at}.hole: 必须是 > 0 的数值`);
        else if (Number.isFinite(p.diameter) && p.hole >= p.diameter) push(`${at}: hole >= diameter`);
      } else if (p.kind === 'pad') {
        checkPt(errs, `${at}`, p);
        if (p.shapeMm !== undefined && p.shapeMm !== null && !Array.isArray(p.shapeMm)) push(`${at}.shapeMm: 必须是数组或 null`);
        if (Array.isArray(p.polyAbsoluteMm)) {
          if (p.polyAbsoluteMm.length < 3) push(`${at}.polyAbsoluteMm: 至少 3 点`);
          else p.polyAbsoluteMm.forEach((q, k) => checkPt(errs, `${at}.polyAbsoluteMm[${k}]`, q));
        }
        // 并集焊盘的部件表（F64）：poly / circle / capsule 三种，坐标是**已换算到板坐标的 mm**
        if (p.partsAbsMm !== undefined && p.partsAbsMm !== null) {
          if (!Array.isArray(p.partsAbsMm)) push(`${at}.partsAbsMm: 必须是数组或 null`);
          else p.partsAbsMm.forEach((q, k) => {
            const qa = `${at}.partsAbsMm[${k}]`;
            if (!q || typeof q !== 'object') { push(`${qa}: 不是对象`); return; }
            if (q.type === 'poly') {
              if (!Array.isArray(q.pts) || q.pts.length < 3) push(`${qa}.pts: 需要 ≥ 3 点`);
              else q.pts.forEach((pt, m) => checkPt(errs, `${qa}.pts[${m}]`, pt));
            } else if (q.type === 'circle') {
              checkPt(errs, `${qa}.c`, q.c);
              if (!(Number.isFinite(q.r) && q.r > 0)) push(`${qa}.r: 必须是 > 0 的数值`);
            } else if (q.type === 'capsule') {
              checkPt(errs, `${qa}.a`, q.a);
              checkPt(errs, `${qa}.b`, q.b);
              if (!(Number.isFinite(q.r) && q.r > 0)) push(`${qa}.r: 必须是 > 0 的数值`);
            } else {
              push(`${qa}.type: 只能是 poly / circle / capsule`);
            }
          });
        }
      } else if (p.kind === 'pour') {
        if (p.edgeWidth !== undefined && !(Number.isFinite(p.edgeWidth) && p.edgeWidth >= 0))
          push(`${at}.edgeWidth: 必须是非负数值`);
        if (p.stroke !== undefined && p.stroke !== false) push(`${at}.stroke: 必须是布尔值`);
        if (!Array.isArray(p.poly) || p.poly.length < 3) push(`${at}.poly: 需要 ≥ 3 点`);
        else p.poly.forEach((q, k) => checkPt(errs, `${at}.poly[${k}]`, q));
        if (p.holes !== undefined && p.holes !== null) {
          if (!Array.isArray(p.holes)) push(`${at}.holes: 必须是数组或 null`);
          else p.holes.forEach((ring, k) => {
            if (!Array.isArray(ring) || ring.length < 3) push(`${at}.holes[${k}]: 需要 ≥ 3 点`);
            else ring.forEach((q, m) => checkPt(errs, `${at}.holes[${k}][${m}]`, q));
          });
        }
        if (p.geometrySource !== undefined && !['filled', 'outline', 'unknown'].includes(p.geometrySource)) {
          push(`${at}.geometrySource: 只能是 filled / outline / unknown`);
        }
      } else if (p.kind === 'copperRect') {
        if (!Array.isArray(p.points) || p.points.length!==4) push(`${at}.points: 矩形需要 4 点`);
        else p.points.forEach((q,k)=>checkPt(errs,`${at}.points[${k}]`,q));
        if (typeof p.filled!=='boolean' || !Number.isFinite(p.width) || p.width<0 || (!p.filled && !p.width))
          push(`${at}: 铜矩形需要填充或有效描边`);
      } else if (p.kind === 'teardrop') {
        if (!Array.isArray(p.poly) || p.poly.length < 3) push(`${at}.poly: 泪滴需要 ≥ 3 点`);
        else p.poly.forEach((q,k)=>checkPt(errs,`${at}.poly[${k}]`,q));
        if (p.layerIds?.length !== 1) push(`${at}.layerIds: 泪滴需要单一铜层`);
      } else if (p.kind === 'outline') {
        if (!Array.isArray(p.poly) || p.poly.length < 3) push(`${at}.poly: 需要 ≥ 3 点`);
      } else if (p.kind !== 'text') {
        push(`${at}.kind: 未知图元类型 ${String(p.kind)}`);
      }
    }
  }
  return errs;
}

/**
 * 创建空板。
 * @param {Partial<Board>} [init]
 * @returns {Board}
 */
export function createBoard(init = {}) {
  /** @type {Board} */
  const b = {
    irVersion: IR_VERSION,
    project: init.project ?? 'untitled',
    source: init.source ?? '',
    units: 'mm',
    exportedAt: init.exportedAt ?? new Date().toISOString(),
    layers: init.layers ?? [],
    nets: init.nets ?? [],
    outline: init.outline ?? null,
    prims: init.prims ?? [],
    rules: init.rules ?? [],
    components: init.components ?? [],
  };
  let nextUid = 1;
  for (const p of b.prims) if (p.uid >= nextUid) nextUid = p.uid + 1;
  Object.defineProperty(b, 'nextUid', {
    value: () => nextUid++,
    enumerable: false,
    writable: false,
  });
  return b;
}

/**
 * 统计信息，用于 README 与报告的第一屏。
 * @param {Board} ir
 */
export function boardStats(ir) {
  /** @type {Record<string, number>} */
  const byKind = {};
  /** @type {Record<string, number>} */
  const byNet = {};
  for (const p of ir.prims) {
    byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
    if (p.net) byNet[p.net] = (byNet[p.net] ?? 0) + 1;
  }
  const bb = outlineBBox(ir.outline);
  return {
    project: ir.project,
    prims: ir.prims.length,
    byKind,
    nets: ir.nets.length,
    netsWithPrims: Object.keys(byNet).length,
    boardAreaMm2: Number(outlineArea(ir.outline).toFixed(2)),
    outlineCCW: outlinePolys(ir.outline).length ? signedArea(outlinePolys(ir.outline)[0]) > 0 : null,
    bbox: bb,
    layerCount: ir.layers.length,
    copperLayers: ir.layers.filter((l) => l.kind === 'copper').length,
  };
}