/**
 * 对象级连通签名（G4 的执行体）。
 *
 * 为什么不能只比"未连接网络数 / 短路数"：审查 Q1 的反例正是这样被漏掉的——
 * 把一段连接两个焊盘的 GND 走线整体平移，短路数可能不增、未连接网络数也可能不增
 * （原来就有 91 个未连接网络，多一个少一个看不出来），但**某两个焊盘之间的连接断了**。
 * 计数相同 ≠ 连接关系相同。
 *
 * 这里做的比较是**集合级**的：
 *   对每个网络，取它的"端子集合"（pad / via 的 uid，走线与覆铜是导体不是端子），
 *   按连通分量分组，得到签名  net → [ {uid...}, {uid...} ]
 *   修复前后比签名：
 *     · lostConnections   —— 同一网络内，原本同属一个分量的两个端子被拆开了（新断连）
 *     · newMerges         —— 原本分离的端子/网络被合并（可能是修好了，也可能是新短路）
 *     · crossNetMerges    —— 合并后同一分量里出现 ≥2 个网络（新短路）
 *
 * 已知边界（写进报告，不藏着）：
 *   · 覆铜轮廓（outline）不参与合并 → "铜是否真的连上"在轮廓语义下无法判定，
 *     这类对象只统计不裁决（见 connect.js 的 R07）
 *   · 过孔视为贯通全部铜层（未区分盲埋孔）
 *   · 接触判定用 d ≤ CONTACT_TOL；误差界内的"临界接触"单独计数（borderlineContacts）
 */

import { buildConnectivity } from './connect.js';
import { CONTACT_TOL } from './shapes.js';

/** 端子类型：真正代表"电气端点"的对象 */
const TERMINAL_KINDS = new Set(['pad', 'via']);

/**
 * @typedef {Object} ConnSignature
 * @property {Map<string, string[][]>} nets  网络 → 分量列表（每个分量是排序后的端子 uid 字符串）
 * @property {Map<string, string[]>} netIds  网络 → 该网络全部端子 uid
 * @property {number} shorts
 * @property {number} openNets
 * @property {number} components
 * @property {number} terminals
 * @property {string[]} unresolvedNotes
 */

/**
 * 计算连通签名。
 * @param {any} ir
 * @returns {ConnSignature}
 */
export function connectionSignature(ir) {
  const report = buildConnectivity(ir, { full: true, topN: 1e9 });
  const components = report.components ?? [];
  const split=new Map((report.splitPads??[]).map(p=>[p.uid,p.pieces]));
  const byUidKind = new Map();
  for (const p of ir.prims ?? []) byUidKind.set(p.uid, p.kind);

  /** @type {Map<string, Map<string, string[]>>} net → (componentId → terminals) */
  const perNet = new Map();
  /** @type {Map<string, string[]>} net → all terminals */
  const netIds = new Map();
  let terminals = 0;

  for (const c of components) {
    for (const net of c.nets) {
      const term = c.uids
        .filter((u) => TERMINAL_KINDS.has(byUidKind.get(u)))
        .flatMap(u=>{
          const pieces=split.get(u);
          if (!pieces) return [String(u)];
          // 即便经过板上其他铜重新相连，也保留各块身份，供改版时追踪断开。
          return pieces.flatMap((p,i)=>p.component===c.id?[i===0?String(u):String(u)+'@'+i]:[]);
        })
        .sort();
      if (!term.length) continue;
      terminals += term.length;
      if (!perNet.has(net)) perNet.set(net, new Map());
      perNet.get(net).set(String(c.id), term);
      const all = netIds.get(net);
      if (all) all.push(...term); else netIds.set(net, term.slice());
    }
  }

  /** @type {Map<string, string[][]>} */
  const nets = new Map();
  for (const [net, comps] of perNet) {
    nets.set(net, [...comps.values()].sort((a, b) => a.length - b.length || a[0].localeCompare(b[0])));
  }
  for (const [net, arr] of netIds) netIds.set(net, arr.sort());

  const unresolvedNotes = [];
  if (split.size) unresolvedNotes.push(`${split.size} 个自定义焊盘内有分离铜块，端子后缀 @1、@2 表示同一焊盘的其他铜块。`);
  const outlinePours = (ir.prims ?? []).filter((p) => p.kind === 'pour' && p.geometrySource === 'outline').length;
  if (outlinePours) {
    unresolvedNotes.push(`${outlinePours} 块覆铜只有范围轮廓（无填充结果），按 R07 不参与连通合并——涉及这些覆铜的连接关系未裁定`);
  }
  if (report.summary.unrealized) {
    unresolvedNotes.push(`${report.summary.unrealized} 个图元无法实化，未参与连通`);
  }

  return {
    nets,
    netIds,
    shorts: report.summary.shorts,
    openNets: report.summary.openNets,
    components: report.summary.components,
    terminals,
    unresolvedNotes,
  };
}

/**
 * 比较两份签名。
 *
 * @param {ConnSignature} before
 * @param {ConnSignature} after
 * @returns {{lostConnections:any[], gainedConnections:any[], crossNetMerges:any[],
 *            unchanged:boolean, notes:string[]}}
 */
export function diffSignature(before, after) {
  /** @type {any[]} */
  const lostConnections = [];
  /** @type {any[]} */
  const gainedConnections = [];

  const compOf = (sig, net, uid) => {
    for (const [ci, group] of (sig.nets.get(net) ?? []).entries()) {
      if (group.includes(uid)) return ci;
    }
    return -1;
  };

  for (const [net, ids] of before.netIds) {
    const afterIds = after.netIds.get(net) ?? [];
    const survived = ids.filter((u) => afterIds.includes(u));
    // 逐对比较：原本同分量、现在不同分量 → 新断连
    for (let i = 0; i < survived.length; i++) {
      for (let j = i + 1; j < survived.length; j++) {
        const a0 = compOf(before, net, survived[i]);
        const b0 = compOf(before, net, survived[j]);
        if (a0 !== b0 || a0 < 0) continue;
        const a1 = compOf(after, net, survived[i]);
        const b1 = compOf(after, net, survived[j]);
        if (a1 === b1 && a1 >= 0) continue;
        lostConnections.push({
          net, terminals: [survived[i], survived[j]],
          beforeComponent: a0, afterComponents: [a1, b1],
          note: '同一网络内两个端子被拆到不同连通体：修复造成了新的断连',
        });
        if (lostConnections.length >= 200) break;
      }
      if (lostConnections.length >= 200) break;
    }
    // 端子消失（图元被删/被合并）也算状态变化
    const missing = ids.filter((u) => !afterIds.includes(u));
    for (const u of missing.slice(0, 20)) {
      lostConnections.push({ net, terminals: [u], note: '修复后该端子不再存在于任何连通体（图元被删或未实化）' });
    }
  }

  // 新合并：原本分离的两个端子现在同分量
  for (const [net, ids] of after.netIds) {
    const beforeIds = before.netIds.get(net) ?? [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a1 = compOf(after, net, ids[i]);
        const b1 = compOf(after, net, ids[j]);
        if (a1 !== b1 || a1 < 0) continue;
        const a0 = compOf(before, net, ids[i]);
        const b0 = compOf(before, net, ids[j]);
        if (a0 === b0 && a0 >= 0) continue;
        gainedConnections.push({ net, terminals: [ids[i], ids[j]], note: '同一网络内两个端子新变成连通（可能是修复的效果，也可能是意外桥接）' });
        if (gainedConnections.length >= 200) break;
      }
      if (gainedConnections.length >= 200) break;
    }
  }

  // 跨网合并（新短路）：修复后同一连通体里出现 ≥2 个网络，且这个组合修复前不存在
  /** @type {any[]} */
  const crossNetMerges = [];
  const beforePairs = new Set();
  for (const [net, groups] of before.nets) for (const g of groups) beforePairs.add(`${net}#${g.join(',')}`);
  for (const [net, groups] of after.nets) {
    for (const g of groups) {
      const netsInComp = [net];
      for (const other of after.nets.keys()) {
        if (other === net) continue;
        if ((after.nets.get(other) ?? []).some((h) => h.some((u) => g.includes(u)))) netsInComp.push(other);
      }
      if (netsInComp.length < 2) continue;
      const sorted = netsInComp.slice().sort();
      // 修复前：这些网络的这些端子是否**已经**同处一个连通体？
      const existed = sorted.every((n) => beforePairs.has(`${n}#${g.join(',')}`));
      if (existed) continue;
      crossNetMerges.push({
        nets: sorted,
        terminals: g.slice(0, 10),
        note: '修复后不同网络的端子落进同一连通体（新短路）',
      });
      if (crossNetMerges.length >= 50) break;
    }
    if (crossNetMerges.length >= 50) break;
  }

  return {
    lostConnections: lostConnections.slice(0, 50),
    gainedConnections: gainedConnections.slice(0, 50),
    crossNetMerges,
    unchanged: lostConnections.length === 0 && crossNetMerges.length === 0,
    notes: [
      '只比较 pad / via 端子之间的连通关系（走线与覆铜是导体，不单独作为端点）',
      '同一网络内的端子被拆开 → 新断连；不同网络端子落进同一连通体 → 新短路',
    ],
  };
}

/** 终端接触容差（与 connect.js 保持一致，供报告引用） */
export const CONN_CONTACT_TOL = CONTACT_TOL;