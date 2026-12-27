/**
 * 网络拆分（"网表说该通、几何上却分成几块"）的**唯一判据**。
 *
 * 为什么要有这个模块（F72）：这条判据原先在 `tools/dataset-scan.mjs` 和
 * `tools/attribute-splits.mjs` 里各写了一份，于是两边对同一条网络给出不同答案
 * （实测 `oshwhub-b13` 一边 1 个拆分、一边 0 个）。两份实现等于零份——
 * F54/F69 已经踩过同一种坑，这次把它变成一次调用。
 *
 * 两边的差别其实是**两个不同的口径**，谁都对，但不能混着报：
 *
 *   · `padGroups`  —— 焊盘被分到了几个连通体。这才是"设计意图被违反"：
 *                     网表说这两个焊盘该连，铜上没连。一致率的分母用这个口径。
 *   · `primGroups` —— 整个网络（含走线/过孔）的铜分成几块。比前者严：
 *                     多出来的是"悬空的一段同网铜"（走线自成一体、没接到任何焊盘）。
 *
 * 所以这里两个都算、都返回，谁要用哪个自己挑，**不许再各自实现一遍**。
 *
 * 覆铜依赖的判定只有一条（F37 之后定的）：
 *   `网络里有覆铜图元`，或 `焊盘所在的连通体里有覆铜` → 判为依赖覆铜，不进一致率。
 * 曾经用过"任一分量含覆铜"这种更宽的口径，会把 openair-max 的 /A0、/A1 整网跳掉。
 */

import { netRoutability } from './intent.js';

/** 设计者自己标了"未连接"的网络不参与一致率（编辑器导出的约定名） */
const UNCONNECTED = /^unconnected-/;

/**
 * @param {any} ir
 * @param {any} conn `buildConnectivity(ir, {full:true, topN:1e9})` 的结果
 * @param {{rout?: any}} [opts] 可传入已算好的 {@link netRoutability} 结果，避免重复计算
 */
export function splitRecords(ir, conn, opts = {}) {
  const rout = opts.rout ?? netRoutability(ir);
  const compOf = new Map();
  for (const c of conn.components ?? []) for (const u of c.uids) compOf.set(u, c.id);

  // 同一自定义焊盘的铜块可能位于多个连通体，不能按最后一个 uid 覆盖。
  const split=new Map((conn.splitPads??[]).map(p=>[p.uid,p.boardComponents]));
  const componentsOf=uid=>split.get(uid)??[compOf.get(uid)];
  const pourUids = new Set(ir.prims.filter((p) => p.kind === 'pour').map((p) => p.uid));
  const compHasPour = new Set();
  for (const c of conn.components ?? []) {
    if (c.uids.some((u) => pourUids.has(u))) compHasPour.add(c.id);
  }

  const netPads = new Map();
  const netPrims = new Map();
  for (const p of ir.prims) {
    if (!p.net) continue;
    if (!netPrims.has(p.net)) netPrims.set(p.net, []);
    netPrims.get(p.net).push(p);
    if (p.kind !== 'pad') continue;
    if (UNCONNECTED.test(p.net)) continue;
    if (!netPads.has(p.net)) netPads.set(p.net, []);
    netPads.get(p.net).push(p);
  }

  const groupOf = (prims) => {
    const groups = new Map();
    for (const p of prims) {
      for (const cid of componentsOf(p.uid)) {
        if (cid===undefined) continue;
        if (!groups.has(cid)) groups.set(cid, []);
        groups.get(cid).push(p);
      }
    }
    return groups;
  };

  const records = [];
  let pourDependentNets = 0;
  for (const [net, pads] of netPads) {
    const prims = netPrims.get(net) ?? pads;
    const dependsOnPour = prims.some((p) => p.kind === 'pour')
      || pads.some(p=>componentsOf(p.uid).some(cid=>compHasPour.has(cid)));
    if (dependsOnPour) pourDependentNets++;

    const padGroups = groupOf(pads);
    const primGroups = groupOf(prims);
    if (primGroups.size <= 1) continue; // 铜本身是连着的，没有任何拆分

    const order = [...padGroups.values()].sort((a, b) => b.length - a.length);
    records.push({
      net,
      pourDependent: dependsOnPour,
      pads: pads.length,
      padGroups: padGroups.size,
      primGroups: primGroups.size,
      /** 焊盘被分到不同连通体：设计意图被违反（一致率口径） */
      padsSplit: padGroups.size > 1,
      routedNet: rout.perNet.get(net)?.routed === true,
      padList: pads,
      prims,
      padGroupList: order,
      primGroupList: [...primGroups.values()].sort((a, b) => b.length - a.length),
      sample: order.slice(0, 2).map((g) => ({ x: +(g[0].x ?? 0).toFixed(2), y: +(g[0].y ?? 0).toFixed(2), n: g.length })),
    });
  }

  const withPads = [...netPads.keys()];
  const routedNets = withPads.filter((n) => rout.perNet.get(n)?.routed === true);
  // pourDependent 的完整集合不能从 records 里取（没拆分的网络也要算进去）
  const pourDependentSet = new Set();
  for (const [net, pads] of netPads) {
    const prims = netPrims.get(net) ?? pads;
    if (prims.some((p) => p.kind === 'pour') || pads.some(p=>componentsOf(p.uid).some(cid=>compHasPour.has(cid)))) {
      pourDependentSet.add(net);
    }
  }

  return {
    rout,
    netPads,
    netPrims,
    records,
    /** 一致率口径：焊盘被拆开且不依赖覆铜 */
    splits: records.filter((r) => r.padsSplit && !r.pourDependent),
    /** 同样被拆开、但依赖覆铜 → 不进一致率，单独报 */
    splitsPourDependent: records.filter((r) => r.padsSplit && r.pourDependent),
    /** 焊盘都连着、但有悬空的同网铜（更严的口径才会算进来） */
    primsOnlySplits: records.filter((r) => !r.padsSplit),
    pourDependentSet,
    pourFreeNets: netPads.size - pourDependentNets,
    pourDependentNets,
    routedPourFreeNets: routedNets.filter((n) => !pourDependentSet.has(n)).length,
    routedWithPourNets: routedNets.length,
  };
}