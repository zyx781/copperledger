/**
 * 把 KiCad 的 DRC 判词与我们的间距扫描/连通重建**逐对象对账**。
 *
 * 这是本项目第一次拿第二条独立实现当尺子。两条轴分开算，因为它们的假设量不一样：
 *
 *   轴 1「接触/重叠」：KiCad `shorting_items` / `tracks_crossing` vs 我们的 `state==='contact'`。
 *      **零假设**——只看两块异网铜有没有贴上，不需要任何间距规则值。这条轴最硬。
 *   轴 2「间距违规」：KiCad `clearance` vs 我们的 `state==='violation'`。
 *      需要"要求值"，而要求值来自 `.kicad_pro` 的网络类（单文件 `.kicad_pcb` 里没有）。
 *      所以这里必须显式给一个假设值（默认 0.2 mm = KiCad 默认网络类），
 *      并把它写进输出的 `assumptions`——**不许让读者以为这是从板子里读出来的**。
 *
 * 配对方式：优先按 **uuid 对**（KiCad 的 `items[].uuid` 就是文件里 `(uuid …)` 那个值，
 * 我们在导入时把它记进了 `prim.raw.uuid`）。任一侧缺 uuid → 退化为位置匹配（1 µm）。
 * 两种匹配的结果分开计数，缺 uuid 的数量单独报，不许混进"对上了"里。
 */

import { ptSegDist } from '../geom/dist.js';

export const POS_TOL_MM = 1e-3;
export const DEFAULT_ASSUMED_CLEARANCE_MM = 0.2;

const pairKey = (a, b) => (a <= b ? `${a}|${b}` : `${b}|${a}`);
const validUuid = u => typeof u === 'string' && !!u.trim() && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(u);

/** 图元 uid → uuid（导入时写进 raw.uuid；没有就是空串） */
export function uuidByUidOf(ir) {
  const m = new Map();
  for (const p of ir?.prims ?? []) m.set(p.uid, String(p.raw?.uuid ?? ''));
  return m;
}

/**
 * KiCad 判词 → 规范化的"对象对"。
 * 有些违规只有一个 item（例如 dangling track），这种对不成对，单独计数。
 */
function pairsOf(violations) {
  const pairs = [];
  let unpaired = 0;
  for (const v of violations) {
    const uuids = v.items.map((it) => it.uuid).filter(validUuid).sort();
    if (v.items.length === 2 && uuids.length === 2 && uuids[0] !== uuids[1])
      pairs.push({ key: pairKey(uuids[0], uuids[1]), all: uuids, v });
    else unpaired++;
  }
  return { pairs, unpaired };
}

/**
 * @param {ReturnType<import('./kicadDrc.js').parseKiCadDrcReport>} parsed
 * @param {{sweep?:any, conn?:any, ir:any, assumedRequiredMm?:number}} ours
 */
export function compareWithKiCadDrc(parsed, ours) {
  const assumedRequiredMm = typeof ours?.assumedRequiredMm === 'number'
    ? ours.assumedRequiredMm
    : DEFAULT_ASSUMED_CLEARANCE_MM;
  const uuidByUid = uuidByUidOf(ours?.ir);
  const primByUid = new Map((ours?.ir?.prims ?? []).map((p) => [p.uid, p]));

  const types = new Map();
  for (const v of parsed.violations) types.set(v.type, (types.get(v.type) ?? 0) + 1);

  // ── 我方两类判词：contact（零假设）与 violation（带假设）
  const findings = ours?.sweep?.findings ?? [];
  const ourContacts = findings.filter((f) => f.state === 'contact');
  const ourViolations = findings.filter((f) => f.state === 'violation');

  const toUuidPair = (f) => {
    const a = uuidByUid.get(f.aUid) ?? '';
    const b = uuidByUid.get(f.bUid) ?? '';
    return validUuid(a) && validUuid(b) && a !== b ? pairKey(a, b) : null;
  };
  /**
   * 位置匹配兜底：把 KiCad 给的候选点与**我们这一对图元的几何**比。
   *
   * 为什么比几何而不是比中心：KiCad 的 `items[].pos` 对走线是端点（`GetPosition()` 返回起点），
   * 对焊盘/过孔是中心。拿中心去比端点会差半条线长，兜底就永远兜不住。
   * 只在缺 uuid 时使用，并且单独计数。
   */
  const posMatch = (violation, f) => {
    const cands = violation.pos ? [violation.pos, ...violation.items.map((it) => it.pos).filter(Boolean)]
      : violation.items.map((it) => it.pos).filter(Boolean);
    if (!cands.length) return false;
    const geoms = [];
    for (const uid of [f.aUid, f.bUid]) {
      const p = primByUid.get(uid);
      if (!p) continue;
      if (p.kind === 'track' && p.points?.length >= 2) geoms.push({ seg: p.points });
      else if (typeof p.x === 'number') geoms.push({ pt: { x: p.x, y: p.y } });
    }
    for (const pos of cands) {
      const c = { x: pos.x * parsed.unitToMm, y: pos.y * parsed.unitToMm };
      for (const g of geoms) {
        if (g.pt) {
          if (Math.hypot(c.x - g.pt.x, c.y - g.pt.y) <= POS_TOL_MM) return true;
        } else {
          for (let i = 0; i < g.seg.length - 1; i++) {
            if (ptSegDist(c, g.seg[i], g.seg[i + 1]) <= POS_TOL_MM) return true;
          }
        }
      }
    }
    return false;
  };

  /**
   * 一条轴的对账：`kicadList` 是 KiCad 那侧的相关判词，`ourList` 是我方判词。
   */
  const compareAxis = (kicadList, ourList, label) => {
    const { pairs, unpaired } = pairsOf(kicadList);
    const ourKeys = new Map();
    let ourNoUuid = 0;
    for (const f of ourList) {
      const k = toUuidPair(f);
      if (k) ourKeys.set(k, (ourKeys.get(k) ?? 0) + 1);
      else ourNoUuid++;
    }
    const matched = [];
    const onlyKiCad = [];
    for (const p of pairs) {
      if (ourKeys.get(p.key) > 0) {
        matched.push({ key: p.key, type: p.v.type, severity: p.v.severity });
        ourKeys.set(p.key, ourKeys.get(p.key)-1);
      }
      else onlyKiCad.push({ key: p.key, type: p.v.type, severity: p.v.severity, description: p.v.description });
    }
    // 我方有、KiCad 没有：要么是误报，要么是 KiCad 没查（例如被排除项 / 不同网络类）
    const onlyOurs = [];
    for (const [k, n] of ourKeys) {
      for (let i = 0; i < n; i++) onlyOurs.push(k);
    }
    // 位置兜底：只用于把"缺 uuid"的那些捞回来，单独报数，不进 matched。
    // 注意要按 **KiCad 判词**遍历，不能按 uuid 对遍历——两边都缺 uuid 时根本配不出对来。
    let rescuedByPos = 0;
    if (ourNoUuid) {
      const matchedKeys = new Set(matched.map((m) => m.key));
      for (const v of kicadList) {
        const uuids = v.items.map((it) => it.uuid).filter(Boolean).sort();
        const k = uuids.length >= 2 ? pairKey(uuids[0], uuids[1]) : null;
        if (k && matchedKeys.has(k)) continue; // 已按 uuid 配上，别重复计数
        if (ourList.some((f) => !toUuidPair(f) && posMatch(v, f))) rescuedByPos++;
      }
    }
    return {
      axis: label,
      kicad: kicadList.length,
      ours: ourList.length,
      kicadPairs: pairs.length,
      kicadUnpaired: unpaired,
      matched: matched.length,
      onlyKiCad,
      onlyOurs,
      ourWithoutUuid: ourNoUuid,
      rescuedByPos,
    };
  };

  const active = parsed.violations.filter(v => !v.excluded && v.severity !== 'exclusion');
  const contactAxis = compareAxis(
    active.filter((v) => v.type === 'shorting_items' || v.type === 'tracks_crossing'),
    ourContacts, 'contact（零假设）');
  const clearanceAxis = compareAxis(
    active.filter((v) => v.type === 'clearance'),
    ourViolations, `clearance（假设要求值 ${assumedRequiredMm} mm）`);

  // ── 未连接：KiCad 是"哪两个对象之间少一条连接"，我们是"哪个网络被拆开"
  const ourOpenNets = new Set((ours?.conn?.opens ?? []).map((o) => o.net));
  const netOfUuid = new Map();
  for (const [uid, u] of uuidByUid) {
    const p = primByUid.get(uid);
    if (u && p?.net) netOfUuid.set(u, p.net);
  }
  const kicadUnconnNets = new Set();
  let unconnNoNet = 0;
  const activeOpens = parsed.unconnected.filter(v => !v.excluded && v.severity !== 'exclusion');
  for (const v of activeOpens) {
    let hit = false;
    for (const it of v.items) {
      const n = netOfUuid.get(it.uuid);
      if (n) { kicadUnconnNets.add(n); hit = true; }
    }
    if (!hit) unconnNoNet++;
  }
  const bothUnconn = [...kicadUnconnNets].filter((n) => ourOpenNets.has(n));
  const onlyKiCadUnconn = [...kicadUnconnNets].filter((n) => !ourOpenNets.has(n));
  const onlyOurOpen = [...ourOpenNets].filter((n) => !kicadUnconnNets.has(n));

  const assumptions = [
    `间距违规那条轴假设要求值 ${assumedRequiredMm} mm（KiCad 默认网络类 0.2 mm）；`
    + '这个值**不是从板子里读出来的**——要求值在 .kicad_pro 的网络类里，单文件 .kicad_pcb 没有',
    'KiCad 判词里 type 不在 clearance/shorting_items/tracks_crossing 的，不参与对账，但逐类计数（outOfScope）',
    `配对优先按 uuid；任一侧缺 uuid 时按位置（≤${POS_TOL_MM} mm）兜底，兜底命中的单独计数，不算进 matched`,
    'KiCad 的 unconnected_items 是"对象对"，我们的 opens 是"网络"：按网络名对齐，粒度不同，只作定性对照',
  ];

  return {
    kicadVersion: parsed.kicadVersion,
    units: parsed.units,
    coordinateUnits: parsed.units,
    includedSeverities: parsed.includedSeverities,
    assumptions,
    violationTypes: Object.fromEntries([...types.entries()].sort((a, b) => b[1] - a[1])),
    excludedViolations: parsed.violations.length - active.length,
    contact: contactAxis,
    clearance: clearanceAxis,
    unconnected: {
      kicadItems: activeOpens.length,
      kicadNets: kicadUnconnNets.size,
      ourOpenNets: ourOpenNets.size,
      both: bothUnconn.length,
      onlyKiCad: onlyKiCadUnconn.slice(0, 40),
      onlyOurs: onlyOurOpen.slice(0, 40),
      kicadItemsWithoutKnownNet: unconnNoNet,
    },
    outOfScope: parsed.violations
      .filter((v) => !['clearance', 'shorting_items', 'tracks_crossing'].includes(v.type))
      .reduce((acc, v) => { acc[v.type] = (acc[v.type] ?? 0) + 1; return acc; }, {}),
    unknown: parsed.unknown,
  };
}

/**
 * 一句话结论（给 CLI 第一屏用）。**不做"通过/不通过"的自动判定**：
 * 两条实现的分歧可能来自任何一侧，自动判定会把"需要人看"变成"已经看过"。
 */
export function summarizeComparison(cmp) {
  const c = cmp.contact;
  const k = cmp.clearance;
  return [
    `接触轴（零假设）：KiCad ${c.kicadPairs} 对 / 我们 ${c.ours} 对 → 对上 ${c.matched}`
    + `，只有 KiCad ${c.onlyKiCad.length}，只有我们 ${c.onlyOurs.length}`,
    `间距轴（假设要求值）：KiCad ${k.kicadPairs} 对 / 我们 ${k.ours} 对 → 对上 ${k.matched}`
    + `，只有 KiCad ${k.onlyKiCad.length}，只有我们 ${k.onlyOurs.length}`,
    `未连接：KiCad ${cmp.unconnected.kicadNets} 网 / 我们 ${cmp.unconnected.ourOpenNets} 网 → 交集 ${cmp.unconnected.both}`,
  ];
}
