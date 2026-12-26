/**
 * 修复规划器（W1）：对每条真实违规找最小可行改动，并用 **G1–G7 七道闸**证明它没改坏。
 *
 * 与 v2 原型的差别（也是审查 Q1 的整改点）：
 *
 *   G1 身份映射   修补前后同一实体必须能对上；对不上 → unresolved，不许沿用旧判词
 *   G2 局部筛选   被移动图元邻域内的异网对检查（**只做筛选**，通过 G2 不构成任何结论）
 *   G3 全板复检   在**整块板**上重新扫描全部受支持的规则（sweep.js），这是唯一终审
 *   G4 连通比对   比较 pad/via 端子级的连接关系集合（connsig.js），不是只比计数
 *   G5 分类转移   基线的每条判词在修补后重新分类，逐条核对转移是否可解释
 *   G6 组合复检   多条候选一起施加后再跑一次 G3+G4（单条互不冲突 ≠ 组合没冲突）
 *   G7 证据落盘   每闸的输入/输出/失败原因、搜索空间、规则覆盖、指纹与算法版本
 *
 * 状态机（每个候选都有）：
 *   generated → locally_validated → globally_validated → accepted
 * 任何一闸失败都必须保留拒绝原因，且不能"降级成通过"。
 *
 * `unrepairable` 的含义被收紧为：**在已搜索的候选空间与预算内**没找到满足全部闸门的方案，
 * 不允许解释成"数学上不存在解"。
 */

import { classifyViolations } from './classify.js';
import { decideClearance, decisionToClass } from './decision.js';
import { connectionSignature, diffSignature } from './connsig.js';
import { sweepClearance, rulesFromItems, requiredForNetPair } from './sweep.js';
import { realizePrim, shapeDist, CONTACT_TOL, primLayers } from './shapes.js';
import { digestOf } from '../evidence/hash.js';

export const REPAIR_ALGORITHM_VERSION = 'v3-gates-2';
export const CANDIDATE_STATES = ['generated', 'locally_validated', 'globally_validated', 'accepted', 'rejected'];
export const GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'];

/** 平移一个图元（返回新对象，不改入参） */
export function translatePrim(prim, dx, dy) {
  const p = { ...prim };
  const mv = (q) => ({ ...q, x: q.x + dx, y: q.y + dy });
  if (typeof prim.x === 'number') p.x = prim.x + dx;
  if (typeof prim.y === 'number') p.y = prim.y + dy;
  if (Array.isArray(prim.points)) p.points = prim.points.map(mv);
  if (Array.isArray(prim.poly)) p.poly = prim.poly.map(mv);
  if (Array.isArray(prim.holes)) p.holes = prim.holes.map((h) => h.map(mv));
  if (Array.isArray(prim.polyAbsoluteMm)) p.polyAbsoluteMm = prim.polyAbsoluteMm.map(mv);
  // 并集焊盘的每个部件都要跟着平移（F64）：漏掉一个部件就等于修补后凭空多出/少掉一块铜
  if (Array.isArray(prim.partsAbsMm)) {
    p.partsAbsMm = prim.partsAbsMm.map((q) => {
      if (q.type === 'circle') return { ...q, c: mv(q.c) };
      if (q.type === 'capsule') return { ...q, a: mv(q.a), b: mv(q.b) };
      if (q.type === 'poly') return { ...q, pts: q.pts.map(mv) };
      return q;
    });
  }
  if (Array.isArray(prim.shapeMm) && String(prim.shapeMm[0]).toUpperCase() === 'POLYGON' && Array.isArray(prim.shapeMm[1])) {
    const inner = prim.shapeMm[1];
    const moved = inner.map((v, i) => (typeof v === 'number' ? v + (i % 2 === 0 ? dx : dy) : v));
    p.shapeMm = ['POLYGON', moved];
  }
  return p;
}

/** 改走线/过孔宽度（返回新对象） */
export function resizeWidth(prim, dw) {
  const p = { ...prim };
  if (prim.kind === 'track' && typeof prim.width === 'number') p.width = Math.max(0.05, prim.width + dw);
  if (prim.kind === 'via' && typeof prim.diameter === 'number') p.diameter = Math.max(0.1, prim.diameter + dw);
  return p;
}

/** 图元几何质心（用来定"往哪个方向退"） */
function centroidOf(prim, copperLayers) {
  const { shapes } = realizePrim(prim, copperLayers);
  if (!shapes.length) {
    if (typeof prim.x === 'number') return { x: prim.x, y: prim.y };
    return null;
  }
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const s of shapes) {
    const pts = [];
    if (s.type === 'capsule') pts.push(s.a, s.b);
    else if (s.type === 'circle') pts.push(s.c);
    else if (s.type === 'region') { for (const sh of s.shells) pts.push(...sh); for (const h of s.holes ?? []) pts.push(...h); }
    else if (Array.isArray(s.pts)) pts.push(...s.pts);
    for (const q of pts) { sx += q.x; sy += q.y; n += 1; }
  }
  return n ? { x: sx / n, y: sy / n } : null;
}

/** 两个图元之间的实测净间距（与判定器同一套几何） */
function gapBetween(a, b, copperLayers) {
  const ra = realizePrim(a, copperLayers);
  const rb = realizePrim(b, copperLayers);
  let best = Infinity;
  for (const sa of ra.shapes) for (const sb of rb.shapes) best = Math.min(best, shapeDist(sa, sb));
  return Number.isFinite(best) ? best : null;
}

/** 判词的身份：对象对 + 类别（位置会随修补而移动，所以不能只按坐标认） */
function pairKey(it) {
  const a = it.primA ? `${it.primA.kind}#${it.primA.uid}` : '?';
  const b = it.primB ? `${it.primB.kind}#${it.primB.uid}` : '?';
  return `${it.cls}|${a}|${b}`;
}

/** 只按对象对认身份（不带类别），用于转移矩阵 */
function objectPairKey(it) {
  const a = it.primA ? `${it.primA.kind}#${it.primA.uid}` : '?';
  const b = it.primB ? `${it.primB.kind}#${it.primB.uid}` : '?';
  return `${a}|${b}`;
}

const REAL = new Set(['real-short', 'real-clearance']);

/* ─────────────────────────── G1 身份映射 ─────────────────────────── */

/**
 * 修补前后同一实体是否还能对上。
 *
 * 检查四件事：
 *   ① 图元数量不变（数量变了说明发生了拆分/合并，旧判词的对象对应关系不再成立）
 *   ② 被移动的图元仍然存在，且**只有**它们发生了变化
 *   ③ 允许的变化就是"整体平移/宽度改变"，不允许出现点集长度变化（那等于换了拓扑）
 *   ④ 未参与修补的图元必须逐字段不变（防止顺手改到别处）
 *
 * @param {any[]} beforePrims
 * @param {any[]} afterPrims
 * @param {{movedUids:number[]}} opts
 * @returns {{ok:boolean, drift:any[], notes:string[]}}
 */
export function identityReport(beforePrims, afterPrims, opts) {
  const moved = new Set((opts?.movedUids ?? []).map(Number));
  const before = new Map(beforePrims.map((p) => [p.uid, p]));
  const after = new Map(afterPrims.map((p) => [p.uid, p]));
  const drift = [];

  if (before.size !== after.size) {
    drift.push({
      kind: 'count-changed',
      before: before.size, after: after.size,
      note: '图元数量变化意味着拆分/合并，旧判词与对象的对应关系不再可靠',
    });
    return { ok: false, drift, notes: ['图元数量变化 → 身份映射不可靠'] };
  }

  for (const [u, p] of before) {
    const q = after.get(u);
    if (!q) { drift.push({ kind: 'missing', uid: u, note: '修补后该图元消失' }); continue; }
    const changed = JSON.stringify(p) !== JSON.stringify(q);
    if (!moved.has(u) && changed) {
      drift.push({ kind: 'unexpected-change', uid: u, note: '未参与本次修补的图元被改动' });
      continue;
    }
    if (moved.has(u) && changed) {
      // 拓扑不能变（点集长度、洞的数量）
      const lenOf = (x) => (Array.isArray(x.points) ? x.points.length : Array.isArray(x.poly) ? x.poly.length : 0);
      if (lenOf(p) !== lenOf(q)) {
        drift.push({ kind: 'topology-changed', uid: u, before: lenOf(p), after: lenOf(q), note: '点集长度变化 → 图元被重新分段，旧判词不可沿用' });
      }
      if (Array.isArray(p.holes) && (!Array.isArray(q.holes) || p.holes.length !== q.holes.length)) {
        drift.push({ kind: 'holes-changed', uid: u, note: '覆铜的洞数量变化 → 反焊盘结构变了' });
      }
    }
  }
  for (const u of after.keys()) {
    if (!before.has(u)) drift.push({ kind: 'new-prim', uid: u, note: '修补后出现新图元（本规划器不产生新图元）' });
  }

  return {
    ok: drift.length === 0,
    drift: drift.slice(0, 20),
    notes: drift.length ? [`${drift.length} 处身份漂移，候选按 unresolved 处理`] : ['身份映射完整：数量、移动集合、拓扑均未变'],
  };
}

/* ─────────────────────────── G2 局部筛选 ─────────────────────────── */

/**
 * 局部扫描：只看被移动图元邻域内的异网对。**仅用于快速淘汰**，通过它不算任何结论。
 * @returns {{violations:any[], radiusMm:number, checkedPairs:number}}
 */
export function localScan(patched, ctx) {
  const { movedUids, copperLayers, beforePrims, rules, radiusMm } = ctx;
  const byUid = new Map(patched.prims.map((p) => [p.uid, p]));
  const beforeByUid = new Map(beforePrims.map((p) => [p.uid, p]));
  const violations = [];
  let checked = 0;

  for (const uid of movedUids) {
    const m = byUid.get(uid);
    if (!m) continue;
    const mLayers = primLayers(m, copperLayers);
    const mc = centroidOf(m, copperLayers);
    if (!mc || !mLayers.length) continue;
    for (const o of patched.prims) {
      if (o.uid === uid) continue;
      const oLayers = primLayers(o, copperLayers);
      if (!oLayers.some((l) => mLayers.includes(l))) continue;
      if (!m.net || !o.net || m.net === o.net) continue;
      const oc = centroidOf(o, copperLayers);
      if (!oc) continue;
      if (Math.hypot(mc.x - oc.x, mc.y - oc.y) > radiusMm) continue;
      checked++;
      const after = gapBetween(m, o, copperLayers);
      if (after === null) continue;
      const required = requiredForNetPair(rules, m.net, o.net);
      const eps = (m.approxErrMm ?? 0) + (o.approxErrMm ?? 0) + 1e-9;
      const dec = decideClearance({ dHatMm: after, epsMm: eps, requiredMm: required, contactTolMm: CONTACT_TOL });
      if (dec.state !== 'contact' && dec.state !== 'violation') continue;
      // 只报**新**出现的问题：修补前就存在的不算这次改动造成的
      const beforePrim = beforeByUid.get(uid);
      const beforeGap = beforePrim ? gapBetween(beforePrim, o, copperLayers) : null;
      const decBefore = beforeGap === null
        ? null
        : decideClearance({
          dHatMm: beforeGap,
          epsMm: (beforePrim?.approxErrMm ?? 0) + (o.approxErrMm ?? 0) + 1e-9,
          requiredMm: required,
          contactTolMm: CONTACT_TOL,
        });
      if (decBefore && (decBefore.state === 'contact' || decBefore.state === 'violation')) continue;
      violations.push({
        pair: `${m.kind}#${m.uid}(${m.net}) × ${o.kind}#${o.uid}(${o.net})`,
        beforeMm: beforeGap === null ? null : +beforeGap.toFixed(6),
        afterMm: +after.toFixed(6),
        requiredMm: required,
        state: dec.state,
        note: '被移动图元邻域内出现新的接触/间距不足',
      });
    }
  }
  return { violations, radiusMm, checkedPairs: checked };
}

/* ─────────────────────────── G3 全板复检 ─────────────────────────── */

/**
 * 比较两次全板扫描：找出"新出现的违规"与"新出现的跨阈未裁定"。
 *
 * 判据（任何一个成立即拒绝候选）：
 *   · 修补后出现基线没有的 violation（含接触）
 *   · 修补后出现基线没有的、**规则已知**的跨阈 unresolved（证据不足不许当通过）
 *   · 出现新的未确认覆铜邻接，或原有未确认覆铜的几何判定改变
 * 规则缺失导致的 unresolved（no-rule）单独统计为覆盖缺口，不算候选的错。
 *
 * @param {{findings:any[]}} baseSweep
 * @param {{findings:any[]}} afterSweep
 * @param {{ignorePairKeys?:Set<string>}} [opts]
 */
export function fullBoardDiff(baseSweep, afterSweep, opts = {}) {
  const ignore = opts.ignorePairKeys ?? new Set();
  const keyOf = (f) => f.pairKey;
  const baseViol = new Set(baseSweep.findings.filter((f) => f.state === 'violation' || f.state === 'contact').map(keyOf));
  const baseInterval = new Set(baseSweep.findings.filter((f) => f.state === 'unresolved' && f.unresolvedKind === 'interval').map(keyOf));
  const pendingPour = f => f.unresolvedKind === 'pour-geometry';
  const pourKey = f => keyOf(f) + ':' + f.geometryState;
  const basePour = new Set(baseSweep.findings.filter(pendingPour).map(pourKey));

  const newViolations = afterSweep.findings
    .filter((f) => (f.state === 'violation' || f.state === 'contact') && !baseViol.has(keyOf(f)) && !ignore.has(keyOf(f)));
  const newInterval = afterSweep.findings
    .filter((f) => f.state === 'unresolved' && f.unresolvedKind === 'interval' && !baseInterval.has(keyOf(f)) && !ignore.has(keyOf(f)));
  const newPour = afterSweep.findings
    .filter(f => pendingPour(f) && !basePour.has(pourKey(f)) && !ignore.has(keyOf(f)));
  const disappeared = baseSweep.findings
    .filter((f) => (f.state === 'violation' || f.state === 'contact') && !afterSweep.findings.some((g) => keyOf(g) === keyOf(f)));

  return {
    newViolations,
    newInterval,
    newPour,
    disappeared,
    coverage: {
      afterFindings: afterSweep.findings.length,
      noRuleUnresolved: afterSweep.findings.filter((f) => f.unresolvedKind === 'no-rule').length,
    },
    ok: newViolations.length === 0 && newInterval.length === 0 && newPour.length === 0,
  };
}

/* ─────────────────────────── G5 分类转移 ─────────────────────────── */

/**
 * 基线的每条判词在修补后重新分类，得到转移矩阵。
 *
 * 会话里最容易自欺的一步就是这里：把"违规→未裁定"也当成修好了。
 * 所以规则是：**除目标对象对之外，任何转移都必须原样不变**。
 *
 * @param {any[]} baseItems
 * @param {any} patched
 * @param {{copperLayers:number[], rules:any, targetKeys:Set<string>}} ctx
 */
export function transitionMatrix(baseItems, patched, ctx) {
  const { copperLayers, rules, targetKeys } = ctx;
  const byUid = new Map(patched.prims.map((p) => [p.uid, p]));
  const matrix = {};
  const rows = [];
  const unexplainedTransitions = [];

  for (const it of baseItems) {
    const from = it.cls;
    // 有些基线判词的类别不是"几何量出来的"，而是**关联不确定**导致（unexplained）、
    // 或者当时就有多对图元都能解释（identityAmbiguous）。这类判词不能只按
    // 记录下来的那一对图元重新量距——那等于把"当时无法唯一对应"这件事抹掉。
    // 对它们保持原样并标注 not-recheckable，绝不参与"变好了"的判断。
    const recheckable = !!it.primA && !!it.primB
      && it.association?.agree !== false
      && it.association?.identityAmbiguous !== true
      && it.unresolvedReason !== 'ambiguous-association';
    if (!recheckable) {
      matrix[`${from}>${from}`] = (matrix[`${from}>${from}`] ?? 0) + 1;
      rows.push({
        pair: it.primA && it.primB ? objectPairKey(it) : null,
        from, to: from, kept: true, allowed: true, rechecked: false,
        note: '关联不确定（未裁定/身份歧义）：不做几何复算，类别保持不变',
      });
      continue;
    }
    const a = byUid.get(it.primA.uid);
    const b = byUid.get(it.primB.uid);
    let to;
    let measured = null;
    let reason = null;
    if (!a || !b) {
      to = 'unexplained';
      reason = 'object-missing';
    } else {
      const d = gapBetween(a, b, copperLayers);
      if (d === null) {
        to = 'unexplained';
        reason = 'no-geometry';
      } else {
        measured = +d.toFixed(6);
        const netA = it.primA.net ?? '';
        const netB = it.primB.net ?? '';
        if (netA && netA === netB) {
          to = 'same-net-contact';
        } else {
          const required = it.requiredMm ?? requiredForNetPair(rules, netA, netB);
          const eps = (a.approxErrMm ?? 0) + (b.approxErrMm ?? 0) + 1e-9;
          to = decisionToClass(decideClearance({ dHatMm: d, epsMm: eps, requiredMm: required, contactTolMm: CONTACT_TOL }));
        }
      }
    }
    const key = `${from}>${to}`;
    matrix[key] = (matrix[key] ?? 0) + 1;
    const isTarget = targetKeys.has(objectPairKey(it));
    const kept = from === to;
    // 允许的转移只有两类：
    //   ① 类别不变（kept）
    //   ② 真实违规 → engine-noise（这条真的变好了；顺带修好相邻违规是好事，不该拒）
    // 其余一律视为"无法解释"：任何 →real-*（新违规）、任何 →unexplained（新增不确定）、
    // 非违规类之间的串味（例如 same-net-contact → engine-noise 说明身份对不上）。
    const allowed = kept || (REAL.has(from) && to === 'engine-noise');
    rows.push({ pair: objectPairKey(it), from, to, measuredMm: measured, kept, isTarget, allowed, rechecked: true, reason });
    if (!allowed) unexplainedTransitions.push({ pair: objectPairKey(it), from, to, isTarget, reason: reason ?? 'class-changed' });
  }

  return {
    matrix,
    rows,
    unexplainedTransitions: unexplainedTransitions.slice(0, 30),
    ok: unexplainedTransitions.length === 0,
  };
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

/**
 * @param {any} ir
 * @param {any} drc
 * @param {{maxItems?:number, marginMm?:number, verifyConn?:boolean, maxTranslateMm?:number,
 *          allowWidthShrink?:boolean, localRadiusMm?:number, tolMm?:number, assocTolMm?:number}} [opts]
 */
export function planRepairs(ir, drc, opts = {}) {
  const marginMm = opts.marginMm ?? 0.002;
  const maxItems = opts.maxItems ?? 20;
  const verifyConn = opts.verifyConn !== false;
  const maxTranslateMm = opts.maxTranslateMm ?? 5;
  const allowWidthShrink = opts.allowWidthShrink !== false;
  const localRadiusMm = opts.localRadiusMm ?? 8;
  const copperLayers = Array.isArray(ir.copperLayers) && ir.copperLayers.length
    ? ir.copperLayers
    : (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  const baseline = classifyViolations(ir, drc, { tolMm: opts.tolMm ?? 0.002, assocTolMm: opts.assocTolMm });
  /** 规则表：只从已有判词的对象关联里学（学不到的网络对 → unresolved，不套默认值） */
  const rules = rulesFromItems(baseline.items);
  const baseSweep = sweepClearance(ir, rules, {});
  const baseSig = verifyConn ? connectionSignature(ir) : null;

  const baselineHash = digestOf({ prims: ir.prims, violations: drc.violations });
  const algorithm = { name: 'planRepairs', version: REPAIR_ALGORITHM_VERSION, gates: GATES };

  const targets = baseline.items.filter((it) => REAL.has(it.cls)).slice(0, maxItems);
  /** @type {any[]} */
  const candidates = [];
  /** @type {any[]} */
  const accepted = [];
  /** @type {any[]} */
  const unrepairable = [];
  let current = ir;

  for (const target of targets) {
    const a = target.primA ? current.prims.find((p) => p.uid === target.primA.uid) : null;
    const b = target.primB ? current.prims.find((p) => p.uid === target.primB.uid) : null;
    const targetPair = objectPairKey(target);

    if (!a || !b) {
      unrepairable.push({
        target: brief(target),
        reason: '判词没有唯一对应的图元对（未裁定项无法规划修复）',
        searchSpace: null,
      });
      continue;
    }
    const measured = gapBetween(a, b, copperLayers);
    const required = target.requiredMm ?? null;
    if (measured === null || required === null) {
      unrepairable.push({
        target: brief(target),
        reason: measured === null ? '两个图元之间量不出间距（几何未实化）' : '判词没有给出要求间距，无法确定目标值',
        searchSpace: null,
      });
      continue;
    }
    const need = Math.max(required - measured, 0) + marginMm;
    if (need > maxTranslateMm) {
      unrepairable.push({
        target: brief(target),
        reason: `需要至少 ${need.toFixed(3)} mm 的改动，超过搜索上限 ${maxTranslateMm} mm（这种量级应重布而不是微调）`,
        searchSpace: { maxTranslateMm },
      });
      continue;
    }

    const ca = centroidOf(a, copperLayers);
    const cb = centroidOf(b, copperLayers);
    if (!ca || !cb) {
      unrepairable.push({ target: brief(target), reason: '拿不到图元质心，定不出退让方向', searchSpace: null });
      continue;
    }
    let ux = ca.x - cb.x;
    let uy = ca.y - cb.y;
    const len = Math.hypot(ux, uy);
    if (len < 1e-9) {
      const px = target.positionMm.x - cb.x;
      const py = target.positionMm.y - cb.y;
      const pl = Math.hypot(px, py) || 1;
      ux = px / pl; uy = py / pl;
    } else { ux /= len; uy /= len; }

    /** @type {any[]} */
    const cands = [];
    const dirs = [];
    if (len >= 1e-9) dirs.push({ x: ux, y: uy, tag: '远离质心' });
    for (const d of [{ x: 1, y: 0, tag: '东' }, { x: -1, y: 0, tag: '西' }, { x: 0, y: 1, tag: '北' }, { x: 0, y: -1, tag: '南' }]) {
      if (!dirs.some((u) => Math.abs(u.x - d.x) < 1e-6 && Math.abs(u.y - d.y) < 1e-6)) dirs.push(d);
    }
    for (const d of dirs) {
      cands.push({
        label: `把 ${a.kind}#${a.uid}(${a.net || '-'}) 沿 ${d.tag}(${d.x.toFixed(3)}, ${d.y.toFixed(3)}) 平移 ${need.toFixed(3)} mm`,
        patched: withPrim(current, translatePrim(a, d.x * need, d.y * need)),
        movedUids: [a.uid],
        cost: need,
      });
      cands.push({
        label: `把 ${b.kind}#${b.uid}(${b.net || '-'}) 沿 ${d.tag}反向(${(-d.x).toFixed(3)}, ${(-d.y).toFixed(3)}) 平移 ${need.toFixed(3)} mm`,
        patched: withPrim(current, translatePrim(b, -d.x * need, -d.y * need)),
        movedUids: [b.uid],
        cost: need,
      });
    }
    if (allowWidthShrink) {
      for (const p of [a, b]) {
        if (p.kind !== 'track' && p.kind !== 'via') continue;
        const before = p.kind === 'track' ? p.width : p.diameter;
        if (typeof before !== 'number') continue;
        const after = p.kind === 'track' ? Math.max(0.05, before - 2 * need) : Math.max(0.1, before - 2 * need);
        if (after >= before) continue;
        cands.push({
          label: `收窄 ${p.kind}#${p.uid}(${p.net || '-'}) ${before.toFixed(3)} → ${after.toFixed(3)} mm`,
          patched: withPrim(current, resizeWidth(p, after - before)),
          movedUids: [p.uid],
          cost: (before - after) * 10,
        });
      }
    }

    /** 逐个候选过闸 */
    for (const cand of cands) {
      const rec = evaluateCandidate({
        label: cand.label,
        cost: cand.cost,
        patched: cand.patched,
        movedUids: cand.movedUids,
        basePrims: current.prims,
        baseItems: baseline.items,
        baseSweep,
        baseSig,
        targetPair,
        targetRequired: required,
        rules,
        copperLayers,
        verifyConn,
        localRadiusMm,
        marginMm,
      });
      candidates.push(rec);
      rec.target = brief(target);
      if (rec.state === 'globally_validated') {
        accepted.push({ ...rec, patched: cand.patched });
        break; // 该目标已修好，换下一条
      }
    }

    if (!accepted.some((r) => r.targetPair === targetPair)) {
      const mine = candidates.filter((r) => r.targetPair === targetPair);
      unrepairable.push({
        target: brief(target),
        reason: `在已搜索的候选空间内未找到满足 G1–G5 的方案（试过 ${mine.length} 个候选）`,
        searchSpace: {
          directions: dirs.map((d) => d.tag),
          stepMm: +need.toFixed(4),
          widthShrink: allowWidthShrink,
          maxTranslateMm,
          localRadiusMm,
        },
        tried: mine.map((r) => ({ label: r.label, state: r.state, failedAt: r.failedAt, reasons: r.reasons })),
      });
      continue;
    }
    // 采纳后把虚拟几何推进一格（后续条目在"已修好的板"上继续规划）
    const win = accepted[accepted.length - 1];
    current = win.patched;
  }

  /* ── G6：组合复检（把已接受的候选一起施加后再验一次） ── */
  let combined = null;
  /** @type {any[]} */
  const rollback = [];
  let chain = accepted.slice();
  if (chain.length) {
    for (let attempt = 0; ; attempt++) {
      const patched = chain.length ? chain[chain.length - 1].patched : ir;
      const sweep = sweepClearance(patched, rules, {});
      const diff = fullBoardDiff(baseSweep, sweep);
      const sig = verifyConn ? connectionSignature(patched) : null;
      const sd = verifyConn
        ? diffSignature(baseSig, sig)
        : { lostConnections: [], crossNetMerges: [], unchanged: true, notes: [] };
      const ok = diff.ok && sd.lostConnections.length === 0 && sd.crossNetMerges.length === 0;
      // 组合是否仍然"把每一条都修好了"：两条改动互相抵消时，全板与连通可能都不报新问题
      // （原来的违规又回来了，但它不是"新"违规）。所以还要逐条核对目标是否仍转成 safe。
      const tm2 = transitionMatrix(baseline.items, patched, {
        copperLayers, rules, targetKeys: new Set(chain.map((r) => r.targetPair)),
      });
      const stillFixed = chain.map((r) => {
        const row = tm2.rows.find((x) => x.pair === r.targetPair);
        return { targetPair: r.targetPair, to: row?.to ?? null, ok: row?.to === 'engine-noise' };
      });
      const ineffective = stillFixed.filter((x) => !x.ok);
      combined = {
        attempt,
        candidates: chain.map((r) => r.label),
        sweep: { counts: sweep.counts, newViolations: diff.newViolations.length, newInterval: diff.newInterval.length,
          newPour: diff.newPour.length },
        connection: { lost: sd.lostConnections.length, crossNet: sd.crossNetMerges.length },
        effectiveness: { stillFixed, ineffective: ineffective.length, transitionsOk: tm2.ok },
        ok: ok && ineffective.length === 0 && tm2.ok,
      };
      if (combined.ok) { combined.patched = patched; break; }
      if (!chain.length) break;
      const dropped = chain.pop();
      rollback.push({
        dropped: dropped.label,
        reason: '组合复检失败：与其余已接受候选冲突',
        detail: {
          newViolations: diff.newViolations.length,
          newInterval: diff.newInterval.length,
          newPour: diff.newPour.length,
          lost: sd.lostConnections.length,
          crossNet: sd.crossNetMerges.length,
          ineffective: ineffective.map((x) => `${x.targetPair}→${x.to}`),
        },
      });
      // 被回退的候选在状态机里不再算 accepted
      const rec = candidates.find((c) => c.label === dropped.label && c.state === 'globally_validated');
      if (rec) {
        rec.state = 'rejected';
        rec.failedAt = 'G6';
        rec.reasons.push('组合复检失败，被回退');
      }
    }
    // 以最终链条为准（可能已回退若干条）
    accepted.splice(0, accepted.length, ...chain);
  }

  /* ── G5 汇总：以最终（组合后）几何为准的转移矩阵 ── */
  const finalIr = combined?.ok ? combined.patched : ir;
  const transition = transitionMatrix(baseline.items, finalIr, {
    copperLayers,
    rules,
    targetKeys: new Set(accepted.map((r) => r.targetPair)),
  });
  const finalSweep = sweepClearance(finalIr, rules, {});
  const finalSig = verifyConn ? connectionSignature(finalIr) : null;
  const finalSigDiff = verifyConn ? diffSignature(baseSig, finalSig) : null;

  const repairs = accepted.map((r) => ({
    targetPair: r.targetPair,
    target: r.target,
    fix: r.label,
    state: r.state,
    gates: r.gates,
    proof: {
      measuredBeforeMm: r.measuredBeforeMm,
      requiredMm: r.requiredMm,
      afterGapMm: r.afterGapMm,
      afterState: r.afterState,
      newViolationsAfter: r.evidence?.G3?.newViolations ?? 0,
      lostConnections: r.evidence?.G4?.lostConnections ?? 0,
      transition: r.evidence?.G5?.targetTransition ?? null,
    },
  }));

  return {
    project: ir.project ?? 'PCB',
    algorithm,
    metric: 'copper-clearance-2d',
    input: { hash: baselineHash.digest, bytes: baselineHash.bytes, prims: (ir.prims ?? []).length },
    rules: {
      source: rules.learnedFrom ? 'learned-from-drc-via-object-association' : 'none',
      learnedNetPairs: rules.requiredByNetPair.size,
      executed: baseSweep.rules.executed,
      uncovered: baseSweep.rules.uncovered,
      sweep: baseSweep.stats,
    },
    baseline: {
      realCount: baseline.realCount,
      counts: { ...baseline.counts },
      sweep: baseSweep.counts,
      shorts: baseSig?.shorts ?? null,
      openNets: baseSig?.openNets ?? null,
      terminals: baseSig?.terminals ?? null,
    },
    stateMachine: summarizeStates(candidates),
    candidates: candidates.map(compactCandidate),
    repairs,
    combination: combined ? {
      ok: combined.ok,
      attempt: combined.attempt,
      candidates: combined.candidates,
      sweep: combined.sweep,
      connection: combined.connection,
      effectiveness: combined.effectiveness,
      rollback,
    } : null,
    transitions: {
      matrix: transition.matrix,
      unexplained: transition.unexplainedTransitions,
      ok: transition.ok,
    },
    final: {
      realCount: countReal(baseline.items, finalIr, { copperLayers, rules, targetKeys: new Set(accepted.map((r) => r.targetPair)) }),
      transitionMatrix: transition.matrix,
      sweep: finalSweep.counts,
      shorts: finalSig?.shorts ?? null,
      openNets: finalSig?.openNets ?? null,
      connectionDiff: finalSigDiff ? {
        lost: finalSigDiff.lostConnections.length,
        crossNet: finalSigDiff.crossNetMerges.length,
      } : null,
    },
    planned: repairs.length,
    unrepairable,
    ir: combined?.ok ? combined.patched : null,
    notes: [
      '每条候选都必须同时过 G1–G5 才算 globally_validated；采纳后的组合还要再跑一次 G6（全板 + 连通）。',
      'G3 是**全板扫描**（不是邻域抽查）：局部扫描只用来淘汰候选，不作为结论。',
      'G4 比较 pad/via 端子级的连接关系集合，不只是比短路数/未连接网络数。',
      '规则要求值只从已有判词的对象关联里学；学不到的网络对按 unresolved 处理，不套默认间距。',
      'unrepairable 的含义是"在已搜索的候选空间与预算内未找到"，不是"数学上不存在解"。',
    ],
  };
}

/** 单候选过闸 */
function evaluateCandidate(ctx) {
  const {
    label, cost, patched, movedUids, basePrims, baseItems, baseSweep, baseSig,
    targetPair, targetRequired, rules, copperLayers, verifyConn, localRadiusMm, marginMm,
  } = ctx;
  const gates = {};
  const reasons = [];
  const rec = {
    label, targetPair, cost,
    state: 'generated',
    failedAt: null,
    reasons,
    gates,
    evidence: {},
  };

  // G1 身份映射
  const g1 = identityReport(basePrims, patched.prims, { movedUids });
  gates.G1 = { ok: g1.ok, drift: g1.drift, notes: g1.notes };
  if (!g1.ok) {
    rec.state = 'rejected';
    rec.failedAt = 'G1';
    reasons.push(...g1.notes);
    return rec;
  }
  rec.state = 'locally_validated';

  // G2 局部筛选（只筛不判）
  const g2 = localScan(patched, { movedUids, copperLayers, beforePrims: basePrims, rules, radiusMm: localRadiusMm });
  gates.G2 = { ok: g2.violations.length === 0, radiusMm: g2.radiusMm, checkedPairs: g2.checkedPairs, violations: g2.violations.slice(0, 5) };
  if (g2.violations.length) {
    rec.state = 'rejected';
    rec.failedAt = 'G2';
    reasons.push(`邻域内出现 ${g2.violations.length} 处新接触/间距不足`);
    return rec;
  }

  // G3 全板复检
  const sweep = sweepClearance(patched, rules, {});
  const g3diff = fullBoardDiff(baseSweep, sweep, { ignorePairKeys: new Set() });
  gates.G3 = {
    ok: g3diff.ok,
    newViolations: g3diff.newViolations.length,
    newInterval: g3diff.newInterval.length,
    newPour: g3diff.newPour.length,
    disappeared: g3diff.disappeared.length,
    coverage: g3diff.coverage,
    samples: {
      newViolations: g3diff.newViolations.slice(0, 3),
      newInterval: g3diff.newInterval.slice(0, 3),
      newPour: g3diff.newPour.slice(0, 3),
    },
  };
  rec.evidence.G3 = gates.G3;
  if (!g3diff.ok) {
    rec.state = 'rejected';
    rec.failedAt = 'G3';
    if (g3diff.newViolations.length) reasons.push(`全板复检出现 ${g3diff.newViolations.length} 条新违规`);
    if (g3diff.newInterval.length) reasons.push(`全板复检出现 ${g3diff.newInterval.length} 条新的跨阈未裁定`);
    if (g3diff.newPour.length) reasons.push(`全板复检有 ${g3diff.newPour.length} 对涉及未确认覆铜的几何变化`);
    return rec;
  }

  // G4 对象级连通
  if (verifyConn) {
    const sig = connectionSignature(patched);
    const sd = diffSignature(baseSig, sig);
    gates.G4 = {
      ok: sd.lostConnections.length === 0 && sd.crossNetMerges.length === 0,
      lostConnections: sd.lostConnections.length,
      crossNetMerges: sd.crossNetMerges.length,
      samples: { lost: sd.lostConnections.slice(0, 3), crossNet: sd.crossNetMerges.slice(0, 3) },
      notes: sd.notes,
    };
    rec.evidence.G4 = gates.G4;
    if (!gates.G4.ok) {
      rec.state = 'rejected';
      rec.failedAt = 'G4';
      reasons.push(`对象级连通退化：新断连 ${sd.lostConnections.length}、新跨网合并 ${sd.crossNetMerges.length}`);
      return rec;
    }
  } else {
    gates.G4 = { ok: false, skipped: true, reason: 'verifyConn=false（--no-conn）→ 该候选不得进入 accepted' };
    rec.evidence.G4 = gates.G4;
    // 明确：跳过 G4 就不许再声称"已验证"
    rec.state = 'rejected';
    rec.failedAt = 'G4';
    reasons.push('连通校验被关闭，候选只能停在 locally_validated，不能进入 accepted');
    return rec;
  }

  // G5 分类转移
  const tm = transitionMatrix(baseItems, patched, {
    copperLayers, rules, targetKeys: new Set([targetPair]),
  });
  const targetRow = tm.rows.find((r) => r.pair === targetPair);
  gates.G5 = {
    ok: tm.ok && !!targetRow && targetRow.to === 'engine-noise',
    targetTransition: targetRow ? `${targetRow.from}>${targetRow.to}` : null,
    unexplained: tm.unexplainedTransitions.slice(0, 5),
    matrix: tm.matrix,
  };
  rec.evidence.G5 = gates.G5;
  if (!gates.G5.ok) {
    rec.state = 'rejected';
    rec.failedAt = 'G5';
    if (!targetRow) reasons.push('目标判词在修补后找不到对应对象（身份丢失）');
    else if (targetRow.to !== 'engine-noise') reasons.push(`目标判词转移为 ${targetRow.from}>${targetRow.to}（只有变成 engine-noise 才算"这条违规消失"）`);
    else reasons.push(`目标判词已消失，但另有 ${tm.unexplainedTransitions.length} 条判词出现无法解释的转移`);
    return rec;
  }

  rec.state = 'globally_validated';
  const after = tm.rows.find((r) => r.pair === targetPair);
  rec.afterGapMm = after?.measuredMm ?? null;
  rec.afterState = after?.to ?? null;
  rec.requiredMm = targetRequired;
  rec.target = null;
  return rec;
}

/** 组合复检时把一条接受的候选"重放"到 IR 上（保留给将来按 diff 施加） */
function applyMove(ir, rec) {
  return subst(ir, (p) => {
    const cand = rec.patched;
    const np = cand.prims.find((x) => x.uid === p.uid);
    return np ?? p;
  });
}

/** 把 IR 的图元整体替换 */
function subst(ir, fn) {
  return { ...ir, prims: ir.prims.map(fn) };
}

/** 用新图元替换 uids 里没有的旧图元，返回新的 IR（浅拷贝 prims 数组） */
function withPrim(ir, prim) {
  const prims = ir.prims.map((p) => (p.uid === prim.uid ? prim : p));
  return { ...ir, prims };
}

/** 最终板上"还剩多少真实违规"（用与基线同一套判定，只按对象对跟踪） */
function countReal(baseItems, patched, ctx) {
  const tm = transitionMatrix(baseItems, patched, ctx);
  return tm.rows.filter((r) => r.to === 'real-short' || r.to === 'real-clearance').length;
}

function summarizeStates(candidates) {
  const out = { generated: 0, locally_validated: 0, globally_validated: 0, accepted: 0, rejected: 0 };
  for (const c of candidates) out[c.state] = (out[c.state] ?? 0) + 1;
  return out;
}

function compactCandidate(r) {
  return {
    label: r.label,
    targetPair: r.targetPair,
    state: r.state,
    failedAt: r.failedAt,
    reasons: r.reasons,
    gates: r.gates,
  };
}

/** 判词摘要（给报告用） */
function brief(it) {
  const a = it.primA ? `${it.primA.kind}#${it.primA.uid}(${it.primA.net || '-'})` : '—';
  const b = it.primB ? `${it.primB.kind}#${it.primB.uid}(${it.primB.net || '-'})` : '—';
  return {
    cls: it.cls,
    positionMm: it.positionMm,
    pair: `${a} × ${b}`,
    measuredMm: it.measuredMm,
    requiredMm: it.requiredMm,
    epsMm: it.epsMm ?? null,
    evidence: it.evidence,
  };
}

/** 供 CLI 打印 */
export function formatRepairReport(report) {
  const lines = [];
  lines.push(`修复规划：${report.project}（算法 ${report.algorithm.version}）`);
  lines.push(`  基线   真实违规 ${report.baseline.realCount}（${report.baseline.counts['real-short'] ?? 0} 短路 / ${report.baseline.counts['real-clearance'] ?? 0} 间距）`);
  lines.push(`         全板扫描 接触 ${report.baseline.sweep.contact} / 违规 ${report.baseline.sweep.violation} / 未裁定 ${report.baseline.sweep.unresolved}（其中无规则 ${report.rules.sweep.noRule}、填充未确认 ${report.rules.sweep.pourUnresolved}）`);
  lines.push(`  规则   ${report.rules.learnedNetPairs} 个网络对学到要求值；未覆盖：${report.rules.uncovered.join('、')}`);
  lines.push(`  候选   generated ${report.stateMachine.generated} / locally ${report.stateMachine.locally_validated} / globally ${report.stateMachine.globally_validated} / rejected ${report.stateMachine.rejected}`);
  lines.push(`  规划   ${report.planned} 条通过全部闸门，${report.unrepairable.length} 条在搜索空间内未找到方案`);
  if (report.combination) {
    lines.push(`  组合   第 ${report.combination.attempt + 1} 次${report.combination.ok ? '通过' : '仍未通过'}：新违规 ${report.combination.sweep.newViolations}、新跨阈未裁定 ${report.combination.sweep.newInterval}、新覆铜待核 ${report.combination.sweep.newPour}、新断连 ${report.combination.connection.lost}、新跨网 ${report.combination.connection.crossNet}`);
  }
  lines.push(`  修后   真实违规 ${report.final.realCount}${report.final.shorts !== null ? `，短路 ${report.final.shorts}，未连接网络 ${report.final.openNets}` : ''}`);
  for (const r of report.repairs) {
    lines.push('');
    lines.push(`  [${r.target.cls}] @${r.target.positionMm.x},${r.target.positionMm.y}  ${r.target.pair}`);
    lines.push(`    实测 ${r.target.measuredMm} mm（ε=${fmtEps(r.target.epsMm)}）/ 要求 ${r.target.requiredMm} mm`);
    lines.push(`    修复  ${r.fix}`);
    lines.push(`    闸门  G1 身份 ok / G2 邻域 ok / G3 全板 +${r.proof.newViolationsAfter} / G4 断连 +${r.proof.lostConnections} / G5 ${r.proof.transition} → ${r.state}`);
  }
  for (const u of report.unrepairable) {
    lines.push('');
    lines.push(`  [${u.target.cls}] @${u.target.positionMm.x},${u.target.positionMm.y}  ${u.target.pair}`);
    lines.push(`    未找到方案：${u.reason}`);
    if (u.searchSpace) {
      const s = u.searchSpace;
      lines.push(`    搜索空间  方向[${s.directions?.join(',') ?? '-'}] 步长 ${s.stepMm ?? '-'} mm 上限 ${s.maxTranslateMm} mm 邻域 ${s.localRadiusMm} mm`);
    }
    for (const t of (u.tried ?? []).slice(0, 3)) {
      lines.push(`      ✗ ${t.label}  —— 停在 ${t.failedAt ?? '-'}：${(t.reasons ?? []).join('；') || '无'}`);
    }
  }
  lines.push('');
  for (const n of report.notes) lines.push(`  注：${n}`);
  return lines.join('\n');
}

function fmtEps(v) {
  if (v === null || v === undefined) return '?';
  return v < 1e-6 ? v.toExponential(1) : v.toFixed(4);
}

export { gapBetween, centroidOf, pairKey, objectPairKey };
