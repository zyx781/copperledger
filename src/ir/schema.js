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
 * @typedef {'track'|'via'|'pad'|'pour'|'text'|'outline'} PrimKind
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
 * @typedef {BasePrim & {kind:'pour', name:string, priority:number, poly:{x:number,y:number}[], holes:{x:number,y:number}[][]}} PourPrim
 * @typedef {BasePrim & {kind:'outline', poly:{x:number,y:number}[]}} OutlinePrim
 * @typedef {TrackPrim|ViaPrim|PadPrim|PourPrim|OutlinePrim} Prim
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
 */

import { polyBBox, area, signedArea } from '../geom/poly.js';
import { outlineArea, outlineBBox, outlinePolys } from './outline.js';

/** 当前 IR 结构版本。结构不兼容变更时递增。 */
export const IR_VERSION = 1;

/**
 * 校验 IR 的最低完整性。返回问题列表，空数组表示通过。
 * @param {any} ir
 * @returns {string[]}
 */
export function validateIR(ir) {
  const errs = [];
  if (!ir || typeof ir !== 'object') return ['IR is not an object'];
  if (ir.irVersion !== IR_VERSION) errs.push(`irVersion mismatch: ${ir.irVersion} != ${IR_VERSION}`);
  if (ir.units !== 'mm') errs.push(`units must be 'mm', got ${ir.units}`);
  if (!Array.isArray(ir.prims)) errs.push('prims must be an array');
  if (!Array.isArray(ir.layers)) errs.push('layers must be an array');
  if (!Array.isArray(ir.nets)) errs.push('nets must be an array');

  if (Array.isArray(ir.prims)) {
    const seen = new Set();
    for (const p of ir.prims) {
      if (typeof p.uid !== 'number') { errs.push('prim without numeric uid'); break; }
      if (seen.has(p.uid)) { errs.push(`duplicate uid ${p.uid}`); break; }
      seen.add(p.uid);
    }
    for (const p of ir.prims) {
      if (p.kind === 'track') {
        if (!Array.isArray(p.points) || p.points.length < 2) { errs.push(`track ${p.uid} needs >= 2 points`); break; }
        if (!(p.width > 0)) { errs.push(`track ${p.uid} width must be > 0`); break; }
      }
      if (p.kind === 'via') {
        if (!(p.diameter > 0) || !(p.hole > 0)) { errs.push(`via ${p.uid} bad size`); break; }
        if (p.hole >= p.diameter) { errs.push(`via ${p.uid} hole >= diameter`); break; }
      }
      if (p.kind === 'pour') {
        if (!Array.isArray(p.poly) || p.poly.length < 3) { errs.push(`pour ${p.uid} needs >= 3 points`); break; }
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