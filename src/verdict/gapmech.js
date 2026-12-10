/**
 * 断口的**机制**分类（F69）：同样一句"断开"，物理上可能是完全不同的几件事。
 *
 * 为什么需要它：`pad-unreached` 这一个标签在语料里覆盖了 88 个断口，而它们其实是：
 *
 *   · `track-interior`  同网走线从焊盘旁边**路过**（最近点落在走线中段）——
 *                       多是"走线按同网间距绕开了一块没连的焊盘"
 *   · `track-endpoint`  同网走线的**端点**停在焊盘外一点点——差一步没够到（语料里占 93%）
 *   · `via-standoff`    同网过孔与焊盘没接触
 *   · `pad-to-pad`      两块同网焊盘互相没连（中间没有任何铜）
 *   · `no-wire-on-net`  这个网络**一条走线/过孔都没有**：整组只有焊盘（真·没布通）
 *
 * 修法完全不同：前三种是"把端点再拉一点/挪一个栅格"，第四种要加一段铜，
 * 第五种是根本没开始布。所以它值得一个一等字段，而不是靠人去猜。
 *
 * 只用**量到的几何**分类，不引入新假设；分不出来就返回 `other`，不许硬塞。
 */

/**
 * 焊盘中心到同网走线的最近点，落在走线的**端点**还是**中段**。
 * @param {{x:number,y:number}} pad 焊盘（用中心）
 * @param {{points?:{x:number,y:number}[]}} trk 走线（折线，可能多点）
 * @returns {'endpoint'|'interior'|null}
 */
export function trackProjKind(pad, trk) {
  const pts = trk?.points ?? [];
  if (pts.length < 2 || typeof pad?.x !== 'number' || typeof pad?.y !== 'number') return null;
  let best = { d: Infinity, t: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = dx * dx + dy * dy;
    const t = L > 0 ? ((pad.x - a.x) * dx + (pad.y - a.y) * dy) / L : 0;
    const tc = Math.max(0, Math.min(1, t));
    const d = Math.hypot(pad.x - (a.x + tc * dx), pad.y - (a.y + tc * dy));
    if (d < best.d) best = { d, t: tc };
  }
  // 1e-3 是相对参数，不是长度：它只用来区分"最近点正好是端点"，对长走线足够严
  return best.t <= 1e-3 || best.t >= 1 - 1e-3 ? 'endpoint' : 'interior';
}

/**
 * @param {{kind:string, x?:number, y?:number, points?:any[]}|null} a 断口一侧的图元
 * @param {{kind:string, x?:number, y?:number, points?:any[]}|null} b 另一侧
 * @param {boolean} netHasWire 这个网络里有没有任何走线/过孔
 * @returns {string} 机制名
 */
export function gapMechanism(a, b, netHasWire) {
  if (!a || !b) return 'other';
  const kinds = [a.kind, b.kind].sort().join('↔');
  if (!netHasWire) return 'no-wire-on-net';
  if (kinds === 'pad↔via') return 'via-standoff';
  if (kinds === 'pad↔pad') return 'pad-to-pad';
  if (kinds === 'pad↔track') {
    const pad = a.kind === 'pad' ? a : b;
    const trk = a.kind === 'track' ? a : b;
    const k = trackProjKind(pad, trk);
    return k ? `track-${k}` : 'other';
  }
  // 不认识的组合也要**自述**：把图元种类带出去，别留一个说不清的黑桶
  return `other:${kinds}`;
}

/** 机制 → 人读的一句话（报告与归因工具共用同一份措辞） */
export const MECHANISM_NOTE = {
  'track-endpoint': '同网走线的端点停在焊盘外一点点，差一步没够到',
  'track-interior': '同网走线从焊盘旁边路过（多数是按同网间距绕开了一块没连的焊盘）',
  'via-standoff': '同网过孔与焊盘没有接触',
  'pad-to-pad': '两块同网焊盘之间没有任何铜',
  'no-wire-on-net': '这个网络一条走线/过孔都没有（整组只有焊盘）',
  other: '机制未分类',
};

/** 取说明：`other:pad↔pour` 这类自述型的回落到通用说明，但把种类补进去 */
export function mechanismNote(mech) {
  if (MECHANISM_NOTE[mech]) return MECHANISM_NOTE[mech];
  if (String(mech).startsWith('other:')) return `机制未分类（断口两侧是 ${String(mech).slice(6)}）`;
  return MECHANISM_NOTE.other;
}