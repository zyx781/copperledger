/**
 * 间距判定的**三段决策**：safe / violation / unresolved。
 *
 * 这是审查意见 Q2 的落地。关键点只有一个，但错了就全盘错：
 *
 *   若已证明 |d − d̂| ≤ ε（d 真实距离、d̂ 估算距离、ε 可证明的总误差上界），则
 *     d̂ − ε ≥ C   →  d ≥ C      → **safe**（可以下"满足规则"的结论）
 *     d̂ + ε <  C   →  d < C      → **violation**
 *     其余（区间跨阈）           → **unresolved**（证据不足，不许猜）
 *
 * 反例（曾经写反过的那个）：C = 0.20、ε = 0.01、d̂ = 0.205。
 *   "要求值减 ε"（0.20 − 0.01 = 0.19）会判成满足；但真实距离下界是 0.195 < 0.20，
 *   也就是"可能违规"。正确结论是 unresolved，不是 safe。
 *
 * ε 的构成（全部可算，不含经验系数）：
 *   ε = errA + errB + CALC_EPS_MM
 *   · errA / errB：两个图元各自的**几何近似误差上界**（圆弧弦高、椭圆/圆角多边形弦高，
 *     由 shapes.primApproxErrMm 从图元参数解析算出，不是拍的）
 *   · CALC_EPS_MM：双精度距离计算的噪声上界（1e-9 mm）
 * 任何一项无法确定时，调用方必须把 ε 置为 null 并把结论降级为 unresolved——
 * 不允许"这一项算不出来就当 0"。
 */

import { CALC_EPS_MM } from '../geom/arc.js';
import { primApproxErrMm } from './shapes.js';

/** 判定状态 */
export const DECISION_STATES = ['contact', 'safe', 'violation', 'unresolved'];

/**
 * 旧 IR 的误差兜底常数（只在图元没有 `approxErrMm`、IR 也没有 `approx` 时生效）。
 *
 * 为什么是这两个数，不是拍脑袋：
 *   · `LEGACY_ARC_SAG_MM = 0.4`：2026-12 之前的 `arcPoints` 默认弦高就是 0.4 mm（F41），
 *     任何 `raw.from === 'ARC'` 的老图元都可能带着这么大的近似误差，必须按它算 ε。
 *   · `LEGACY_IR_APPROX_MM = 0.01`：同期 `parsePath` 的弦高容差 `ARC_TOL_MM` 是 0.01 mm，
 *     影响的是覆铜/板框这类**由路径解析出来的多边形**。
 */
export const LEGACY_ARC_SAG_MM = 0.4;
export const LEGACY_IR_APPROX_MM = 0.01;

/**
 * 历史 IR 里单个图元的误差上界（不依赖任何新字段，纯按"它当年是怎么生成的"推断）。
 * 未知类型返回 null（→ 调用方必须降级成 unresolved，不许当 0）。
 * @param {any} prim
 * @returns {number|null}
 */
export function legacyApproxErrMm(prim) {
  const kind = prim?.kind;
  const from = String(prim?.raw?.from ?? '').toUpperCase();
  if (kind === 'track') return from === 'ARC' ? LEGACY_ARC_SAG_MM : 0; // 直线走线是解析形状
  if (kind === 'via') return 0;
  if (kind === 'pad') return 0; // 椭圆/圆角多边形的额外项由 primApproxErrMm 追加
  if (kind === 'pour' || kind === 'polyline' || kind === 'outline') return LEGACY_IR_APPROX_MM;
  return null;
}

/**
 * @typedef {Object} Decision
 * @property {'contact'|'safe'|'violation'|'unresolved'} state
 * @property {number} dHatMm      估算距离
 * @property {number|null} epsMm  误差上界；null = 无法界定（此时 state 必为 unresolved）
 * @property {number|null} lowerMm 真实距离下界 d̂ − ε
 * @property {number|null} upperMm 真实距离上界 d̂ + ε
 * @property {number|null} requiredMm
 * @property {string} [reason]
 */

/**
 * @param {Object} p
 * @param {number} p.dHatMm
 * @param {number|null} p.epsMm
 * @param {number|null} p.requiredMm
 * @param {number} [p.contactTolMm]
 * @returns {Decision}
 */
export function decideClearance({ dHatMm, epsMm, requiredMm, contactTolMm = 1e-6 }) {
  if (!Number.isFinite(dHatMm)) {
    return { state: 'unresolved', dHatMm, epsMm: null, lowerMm: null, upperMm: null, requiredMm, reason: 'no-geometry' };
  }
  if (epsMm === null || !Number.isFinite(epsMm) || epsMm < 0) {
    // 误差界建立不起来：不许当 0 用
    return { state: 'unresolved', dHatMm, epsMm: null, lowerMm: null, upperMm: null, requiredMm, reason: 'no-error-bound' };
  }
  const lowerMm = dHatMm - epsMm;
  const upperMm = dHatMm + epsMm;

  // 接触（短路）这一档用**实测值**判定，并且取"更坏"的方向：
  // 实测都已经贴上了（d̂ ≤ 容差），就没有理由把它说成"不是短路"。
  // 同时把"是否可能接触"（下界 ≤ 容差）单独标出来，供证据里说明区间覆盖了 0。
  const contactPossible = lowerMm <= contactTolMm;
  if (dHatMm <= contactTolMm) {
    return {
      state: 'contact', dHatMm, epsMm, lowerMm, upperMm, requiredMm,
      contactPossible, reason: 'measured-contact',
    };
  }
  if (requiredMm === null || requiredMm === undefined || !Number.isFinite(requiredMm)) {
    return { state: 'unresolved', dHatMm, epsMm, lowerMm, upperMm, requiredMm: null, reason: 'no-required' };
  }
  if (upperMm < requiredMm) {
    return {
      state: 'violation', dHatMm, epsMm, lowerMm, upperMm, requiredMm,
      contactPossible, reason: contactPossible ? 'violation-may-contact' : 'proven-violation',
    };
  }
  if (lowerMm >= requiredMm) {
    return { state: 'safe', dHatMm, epsMm, lowerMm, upperMm, requiredMm, contactPossible, reason: 'proven-clearance' };
  }
  return {
    state: 'unresolved', dHatMm, epsMm, lowerMm, upperMm, requiredMm,
    contactPossible, reason: 'interval-straddles-threshold',
  };
}

/**
 * 一对图元的误差预算。
 * @param {any} a
 * @param {any} b
 * @param {{extraMm?:number, irFallbackMm?:number|null, errOf?:(p:any)=>number|null}} [opts]
 *        errOf：自定义单图元误差函数（推荐，可覆盖历史 IR 的兜底策略）；
 *        irFallbackMm：不给 errOf 时，作为图元缺字段时的兜底；null 表示不猜。
 * @returns {number|null} null = 无法界定（调用方必须把它变成 unresolved）
 */
export function pairEpsMm(a, b, opts = {}) {
  const errOf = typeof opts.errOf === 'function'
    ? opts.errOf
    : (p) => primApproxErrMm(p, opts.irFallbackMm ?? null);
  const ea = errOf(a);
  const eb = errOf(b);
  if (ea === null || eb === null) return null;
  if (!Number.isFinite(ea) || !Number.isFinite(eb)) return null;
  return ea + eb + CALC_EPS_MM + Math.max(0, opts.extraMm ?? 0);
}

/**
 * 把三段决策映射成判词分类。`unresolved` 落到 `unexplained`——项目里
 * "未裁定"只有一个桶，且它**永远不会**被当成可豁免。
 * @param {Decision} dec
 */
export function decisionToClass(dec) {
  if (dec.state === 'contact') return 'real-short';
  if (dec.state === 'violation') return 'real-clearance';
  if (dec.state === 'safe') return 'engine-noise';
  return 'unexplained';
}