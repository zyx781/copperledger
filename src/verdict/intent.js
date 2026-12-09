/**
 * 布通率判据：**设计者到底有没有把这个网络布通**。
 *
 * 为什么需要它：一致率的分母是"设计者网表"，而网表只是声明。一块没布完的板子，
 * 每个没连上的网络都会被算成"我们的分歧"——等于把别人的半成品记成自己的错。
 * 实测对照：`multichannel_mixer`（布线版）一致率 35.7%，`multichannel_mixer-unrouted`
 * （同一块板的未布线版）2.0%。同一个解析器、同一套判定，差别全在"有没有布线"。
 *
 * 判据（刻意做得窄而可复核）：
 *   一个焊盘算**已被布线** ⟺ 同网走线/过孔到它的净距离 ≤ `WIRE_PROX_MM`（0.05 mm）
 *   一个网络算**已布通** ⟺ 它的**全部**焊盘都已被布线
 *
 * 净距离 = 焊盘中心到走线中心线（或过孔中心）的距离 − 走线半宽（或过孔半径）− 焊盘半边长，
 * 也就是"铜与铜之间还剩多少毫米"。取 `max(shapeMm[1], shapeMm[2]) / 2` 当焊盘半边长，
 * 是**保守**做法：比真实外接半径大，于是更容易判成"没碰到"→ 更容易判成未布通。
 * 宁可把板子判成"没布通"（少算我们的分歧），也不要把半成品算成"已布通却断网"（多算我们的分歧）。
 *
 * 边界：
 *   · 只看同网走线/过孔，**不看覆铜**——覆铜算不算"布通"是另一个语义（见 F15/R07）；
 *   · 只回答"这个网有没有开始布并且走线够到焊盘"，不回答"布得对不对"（间距、串扰都不管）；
 *   · `unconnected-*` 网络在设计者看来本就不连，调用方应自行排除（本模块不替他决定）。
 *
 * @typedef {{ gapMm: number|null, orphan: boolean, hasWire: boolean }} PadRoutability
 * @typedef {{ pads: number, orphans: number, hasWire: boolean, routed: boolean }} NetRoutability
 */

import { primLayers } from './shapes.js';

/** 焊盘"已被布线"的距离阈值（mm）。与 dataset-scan 历史口径一致。 */
export const WIRE_PROX_MM = 0.05;

/**
 * 判定"这个网络算不算**已布通**"的更严阈值（mm）。
 *
 * 为什么要跟 `WIRE_PROX_MM` 分开：0.05 mm 是"这块板有没有开始布线"的宽松口径
 * （孤儿率用它，历史可比）。但用它当一致率的分母会自相矛盾——真实用户工程里
 * 出现了"焊盘与同网走线净距 11.6 µm / 23.4 µm"的网络，按 0.05 算"已布通"，
 * 可几何上它们并没有接触（连通判定用 1e-6），归因工具于是把它判成
 * `pad-unreached`：**同一个网络既"已布通"又"走线没走到焊盘"**（F59 第五节）。
 *
 * 取 10 µm 与 `MICROGAP_MM` 对齐：≤10 µm 视为接触（覆盖多边形近似那几个 µm），
 * 大于它就是真的没连上。分母必须严，否则"已布通网络的一致率"会替半成品背锅。
 */
export const WIRE_CONTACT_MM = 0.01;

/** 点到线段的距离 */
function segDist(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = dx * dx + dy * dy;
  if (L <= 1e-18) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** 焊盘半边长（保守：取形状两个尺寸里大的那个的一半） */
function padHalf(pad) {
  return Math.max(pad.shapeMm?.[1] ?? 0, pad.shapeMm?.[2] ?? 0) / 2;
}

/** 单个焊盘到同网布线的净距离（mm）；该网没有走线/过孔时返回 Infinity
 *  @param {(w:any)=>boolean} [acceptWire] 额外过滤（层匹配用；不给则全部参与） */
export function padWireGap(pad, wires, proxMm = WIRE_PROX_MM, acceptWire = null) {
  let best = Infinity;
  const half = padHalf(pad);
  for (const w of wires) {
    if (acceptWire && !acceptWire(w)) continue;
    const d = w.kind === 'via'
      ? Math.hypot(pad.x - w.x, pad.y - w.y) - w.diameter / 2 - half
      : segDist({ x: pad.x, y: pad.y }, w.points[0], w.points[1]) - w.width / 2 - half;
    if (d < best) best = d;
    if (best <= proxMm) break;
  }
  return best;
}

/** 铜层清单（两条通道的 IR 根字段不同名） */
function copperLayersOf(ir) {
  if (Array.isArray(ir.copperLayers) && ir.copperLayers.length) return ir.copperLayers;
  return (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
}

/**
 * 全板布通率。
 *
 * **层必须匹配**（F55 的坑）：焊盘与走线要在同一铜层才算"够到它"。
 * 早期版本只算二维投影，于是"底层焊盘上方压着一条顶层同网走线"会被判成已布线，
 * 而几何连通重建那边照样把它判成断开——两边口径打架，生出一批假分歧
 * （实测 `jlc-esp32s31` 的 `CAM_I2C_SDA` / `CAM_I2C_SCL`：间隙 2.0 / 1.48 mm，
 *  焊盘确实存在，只是顶层的同网走线从正上方掠过）。
 * 过孔按"贯通全部铜层"处理（与连通重建同一假设）。
 * 拿不到层信息时（合成 IR 没有 layers）不做层过滤，并在结果里记 `layerAware:false`。
 *
 * @param {object} ir
 * @param {{proxMm?: number}} [opts]
 * @returns {{perPad: Map<string, PadRoutability>, perNet: Map<string, NetRoutability>,
 *            orphanPads: number, countedPads: number, orphanRate: number|null,
 *            layerAware: boolean}}
 */
export function netRoutability(ir, { proxMm = WIRE_PROX_MM, contactMm = WIRE_CONTACT_MM } = {}) {
  const copper = copperLayersOf(ir);
  const layerAware = copper.length > 0;

  const wireByNet = new Map();
  for (const w of ir.prims) {
    if (w.kind !== 'track' && w.kind !== 'via') continue;
    if (!w.net) continue;
    if (!wireByNet.has(w.net)) wireByNet.set(w.net, []);
    wireByNet.get(w.net).push(w);
  }

  const perPad = new Map();
  const perNet = new Map();
  let orphanPads = 0;
  let countedPads = 0;

  for (const pad of ir.prims) {
    if (pad.kind !== 'pad' || !pad.net) continue;
    countedPads++;
    const wires = wireByNet.get(pad.net) ?? [];

    let acceptWire = null;
    if (layerAware) {
      const ls = primLayers(pad, copper);
      const padLayers = new Set(ls);
      acceptWire = (w) => {
        const wl = primLayers(w, copper);
        return wl.some((l) => padLayers.has(l));
      };
    }
    // 精确量到 min(两阈值) 里较大的那个即可：再远就不影响任何判定
    const gap = padWireGap(pad, wires, Math.max(proxMm, contactMm), acceptWire);
    const orphan = !(gap <= proxMm);
    const contacted = gap <= contactMm;
    if (orphan) orphanPads++;
    perPad.set(pad.uid, {
      gapMm: Number.isFinite(gap) ? +gap.toFixed(6) : null,
      orphan,
      contacted,
      hasWire: wires.length > 0,
    });

    const acc = perNet.get(pad.net) ?? { pads: 0, orphans: 0, contacted: 0, hasWire: wires.length > 0, routed: true };
    acc.pads++;
    if (orphan) acc.orphans++;
    if (contacted) acc.contacted++;
    acc.hasWire = acc.hasWire || wires.length > 0;
    perNet.set(pad.net, acc);
  }
  // "已布通"用**严格**口径：全部焊盘都与同网走线真接触（≤ contactMm），
  // 而不是"0.05mm 内有过走线"——后者会把"差 11 µm 没接上"算进分母（见 WIRE_CONTACT_MM）。
  for (const acc of perNet.values()) acc.routed = acc.pads > 0 && acc.contacted === acc.pads;

  return {
    perPad,
    perNet,
    orphanPads,
    countedPads,
    orphanRate: countedPads ? +(orphanPads / countedPads).toFixed(4) : null,
    layerAware,
    contactMm,
  };
}