/**
 * 单位与归一化。
 *
 * ⚠️ 本文件是项目的第一条实证结论的代码化，改动前请先读 docs/findings.md 的 F1。
 *
 * 事实（实测，可复现）：嘉立创 EDA DRC 接口 pcb_Drc.checkDetailed 返回的
 * `clearance` / `minDistance` 数值，并不以 mm 表示，而是以 **0.254 mm（= 10 mil）为单位**
 * 归一化后的结果。即：
 *
 *     报告值 R = 规则表值 A(mm) ÷ 0.254
 *
 * 四组实测数据点：
 *     0.10199878 → 0.40157
 *     0.15200122 → 0.59843
 *     0.254      → 1.00000
 *     0.500      → 1.96850
 * 比值恒为 1 / 0.254 = 3.937007874...
 *
 * 这**不是引擎缺陷**，是单位语义不透明。但它足以让阅读报告的人把安全间距按报告值
 * 去改——实测整板违规会从 300 条涨到 2828 条。任何"判词可信化"工具必须先做单位归一化，
 * 并用独立几何测量交叉验证。
 */

/** 1 mm = 39.3700787401575 mil */
export const MIL_PER_MM = 1 / 0.0254;

/** DRC 接口的隐含基准单位：10 mil = 0.254 mm */
export const DRC_BASE_MM = 0.254;

/** 报告值 → mm */
export const drcUnitsToMm = (v) => v * DRC_BASE_MM;

/** mm → 报告值（用于构造对拍输入） */
export const mmToDrcUnits = (mm) => mm / DRC_BASE_MM;

/** mm → mil */
export const mmToMil = (mm) => mm * MIL_PER_MM;

/** mil → mm */
export const milToMm = (mil) => mil / MIL_PER_MM;

/** inch → mm */
export const inchToMm = (inch) => inch * 25.4;

/**
 * 把任意长度换算到 mm。
 * @param {number} value
 * @param {'mm'|'mil'|'inch'|'drc'|'cm'} unit  'drc' 是本仓库对 DRC 报告值的专有单位
 * @returns {number} 以 mm 表示的长度
 */
export function toMm(value, unit) {
  switch (unit) {
    case 'mm': return value;
    case 'mil': return milToMm(value);
    case 'inch': return inchToMm(value);
    case 'cm': return value * 10;
    case 'drc': return drcUnitsToMm(value);
    default: throw new Error(`unknown unit: ${unit}`);
  }
}

/**
 * 长度格式化，统一保留 4 位有效小数，避免报告里出现 0.10000000000000002。
 * @param {number} mm
 * @param {number} [digits]
 * @returns {string}
 */
export function fmtMm(mm, digits = 4) {
  return `${Number(mm.toFixed(digits))} mm`;
}

/**
 * 由实测报告值反推基准单位，用于未知版本的客户端自检。
 * 传入一组 {reported, ruleMm} 对，返回推断出的基准与残差。
 * @param {{reported:number, ruleMm:number}[]} samples
 * @returns {{baseMm:number, maxRelError:number, ok:boolean}}
 */
export function inferDrcBase(samples) {
  if (!samples.length) return { baseMm: DRC_BASE_MM, maxRelError: 0, ok: false };
  let num = 0;
  let den = 0;
  for (const s of samples) {
    num += s.ruleMm * s.reported;
    den += s.reported * s.reported;
  }
  const baseMm = den > 0 ? num / den : DRC_BASE_MM;
  let maxRelError = 0;
  for (const s of samples) {
    const pred = s.ruleMm / baseMm;
    const rel = Math.abs(pred - s.reported) / Math.max(Math.abs(s.reported), 1e-12);
    if (rel > maxRelError) maxRelError = rel;
  }
  return { baseMm, maxRelError, ok: maxRelError < 1e-3 };
}