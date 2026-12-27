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
 * F71 起把原来掉进 `other:*` 的三类也认下来（语料实测它们占 39.9%，不能当噪声）：
 *
 *   · `track-via-gap`   走线与过孔之间没接上（与 `via-standoff` 的区别是断口另一侧是走线）
 *   · `route-break`     同一网络的走线中间断了一处——不是差一步，是路线本身断了
 *   · `via-via-gap`     两块同网过孔之间没有铜
 *   · `pour-split`      同网铜皮被切成两块岛，彼此没连
 *   · `pour-unreached:<k>`  同网铜皮的边界离该图元（pad/track/via）还有距离：
 *                       常见于热焊盘辐条没连上、或铜皮被异网反焊盘削掉了一角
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
 * @param {{inPourHole?:boolean}} [ctx] 铜皮是否在自己的焊盘/过孔周围挖了洞（F73）
 * @returns {string} 机制名
 */
export function gapMechanism(a, b, netHasWire, ctx = {}) {
  // 缺过孔：断口两侧根本没有同层可比的形状，`a`/`b` 会是 null。
  // 这不是"没分类"，而是一类有明确修法（补一个过孔）的断口，必须单独成类（F75）。
  if (ctx.missingVia) return 'missing-via';
  if (!a || !b) return 'other';
  if (a.split || b.split) return 'split-pad';
  const kinds = [a.kind, b.kind].sort().join('↔');
  // 铜皮相关的两种要先于 `no-wire-on-net` 判断（F74）：
  // "整组只有焊盘"描述的是**纯焊盘网络**；一个只有两块覆铜、没有任何走线的网络
  // 如果被归成"没布线"，修法就指错了（实际是铜皮被切成两岛）。
  if (kinds === 'pour↔pour') return 'pour-split';
  if (a.kind === 'pour' || b.kind === 'pour') {
    // F73：同网反焊盘不是"没盖到"，修法完全不同（改灌铜/热焊盘，不是挪图元）
    if (ctx.inPourHole) return 'pour-antipad';
    const other = a.kind === 'pour' ? b : a;
    return `pour-unreached:${other.kind}`;
  }
  if (!netHasWire) return 'no-wire-on-net';
  if (kinds === 'pad↔via') return 'via-standoff';
  if (kinds === 'pad↔pad') return 'pad-to-pad';
  if (kinds === 'pad↔track') {
    const pad = a.kind === 'pad' ? a : b;
    const trk = a.kind === 'track' ? a : b;
    const k = trackProjKind(pad, trk);
    return k ? `track-${k}` : 'other';
  }
  // F71：原来这些组合全落在 `other:*` 里，占了全语料断口的 39.9%。
  // 它们各自是不同的事，认下来才谈得上"归因"。
  if (kinds === 'track↔via') return 'track-via-gap';
  if (kinds === 'track↔track') return 'route-break';
  if (kinds === 'via↔via') return 'via-via-gap';
  // 不认识的组合也要**自述**：把图元种类带出去，别留一个说不清的黑桶
  return `other:${kinds}`;
}

/** 机制 → 类别（去掉 `:子类` 后缀）。门禁与聚合按类别看，避免子类把分母切碎 */
export function mechanismFamily(mech) {
  const s = String(mech ?? '');
  const i = s.indexOf(':');
  return i < 0 ? s : s.slice(0, i);
}

/**
 * 机制分布的守门人（F71）：`other*` 的占比超过上限就算失败。
 *
 * 理由和 F25 同一类：**分类器的兜底分支一多，等于没有分类**。
 * 没有门禁的话，"顺手加个新形态、让它躺在 other 里"永远是省事的那条路；
 * 有了门禁，要么补分类，要么把比例压下去。
 *
 * @param {Record<string, number>} totals 机制 → 个数
 * @param {{maxOther?: number}} [opts]
 * @returns {{total:number, other:number, share:number, ok:boolean, over:string[]}}
 */
export function mechGate(totals, opts = {}) {
  const maxOther = opts.maxOther ?? 0.1;
  const entries = Object.entries(totals ?? {});
  const total = entries.reduce((a, [, v]) => a + v, 0);
  const over = entries.filter(([k]) => mechanismFamily(k) === 'other').map(([k]) => k);
  const other = entries.filter(([k]) => mechanismFamily(k) === 'other').reduce((a, [, v]) => a + v, 0);
  const share = total ? other / total : 0;
  return { total, other, share, ok: share <= maxOther, over };
}

/** 机制 → 人读的一句话（报告与归因工具共用同一份措辞） */
export const MECHANISM_NOTE = {
  'track-endpoint': '同网走线的端点停在焊盘外一点点，差一步没够到',
  'track-interior': '同网走线从焊盘旁边路过（多数是按同网间距绕开了一块没连的焊盘）',
  'via-standoff': '同网过孔与焊盘没有接触',
  'pad-to-pad': '两块同网焊盘之间没有任何铜',
  'split-pad': '涉及分离的自定义焊盘铜块，请先核对焊盘定义和制造输出。',
  'no-wire-on-net': '这个网络一条走线/过孔都没有（整组只有焊盘）',
  'track-via-gap': '同网走线与过孔之间没接上（过孔在，走线没够到它）',
  'route-break': '同一网络的走线中间断了一处（不是差一步，是路线本身断了）',
  'via-via-gap': '两块同网过孔之间没有任何铜',
  'pour-split': '同网铜皮被切成两块，彼此没连（常见于被异网反焊盘削成孤岛）',
  'pour-unreached': '同网铜皮的边界离该图元还有距离（热焊盘辐条没连上，或铜皮被削了一角）',
  'pour-antipad': '同网铜皮在这个焊盘/过孔周围挖了一圈洞：洞里就是它自己，辐条一根没连上（改灌铜/热焊盘设置）',
  'missing-via': '同网两段走线分处不同层、端点坐标重合：少放了一个过孔（补孔，不是挪线）',
  other: '机制未分类',
};

/** 取说明：`other:pad↔pour` 这类自述型的回落到通用说明，但把种类补进去 */
export function mechanismNote(mech) {
  const s = String(mech ?? '');
  if (MECHANISM_NOTE[s]) return MECHANISM_NOTE[s];
  const i = s.indexOf(':');
  if (i > 0) {
    const base = s.slice(0, i);
    const sub = s.slice(i + 1);
    if (base !== 'other' && MECHANISM_NOTE[base]) return `${MECHANISM_NOTE[base]}（断口另一侧是 ${sub}）`;
    return `机制未分类（断口两侧是 ${sub}）`;
  }
  return MECHANISM_NOTE.other;
}

/** 图元的参考点：走线取离对方最近的折点，焊盘/过孔取中心 */
function refPointOf(prim, other) {
  if (!prim) return null;
  if (prim.kind === 'track') {
    const pts = prim.points ?? [];
    if (!pts.length) return null;
    const o = other && typeof other.x === 'number' ? other : null;
    if (!o) return pts[0];
    let best = { d: Infinity, p: pts[0] };
    for (const p of pts) {
      const d = Math.hypot(p.x - o.x, p.y - o.y);
      if (d < best.d) best = { d, p };
    }
    return best.p;
  }
  if (typeof prim.x === 'number' && typeof prim.y === 'number') return { x: prim.x, y: prim.y };
  return null;
}

/** 工艺上"还能靠挪一点解决"的下界：低于这个量的间距没有设计规则会给，也就没人能改 */
export const FAB_ACTIONABLE_MM = 0.05;

/**
 * 修复方向（F71）：把哪一头、往哪个方向、挪多少。
 *
 * **量的是几何下界，不是"改完就合规"**：`mm` 就是当前净间距——
 * 把一个图元沿"朝对方最近点"的方向平移这么远，两边的铜正好接触。
 * 方向用**参考点连线**近似（走线取离对方最近的折点、焊盘/过孔取中心），
 * 报告里写清这是"朝对方的方向"，不是精确的最近点连线。
 *
 * 低于 `FAB_ACTIONABLE_MM` 的间距要在文字上区别对待：铜皮断口里有 54% 是
 * ≤0.02 mm 的缝隙（F71 实测），那不是"再拉一点"的活，更像铜皮数据自身的缝。
 *
 * @returns {{mm:number, from:{x:number,y:number}, toward:{x:number,y:number},
 *   actionable:boolean, note:string}|null}
 */
export function gapFix(a, b, gapMm) {
  if (!a || !b || !(gapMm > 0)) return null;
  const fa = refPointOf(a, b);
  const fb = refPointOf(b, a);
  if (!fa || !fb) return null;
  const actionable = gapMm >= FAB_ACTIONABLE_MM;
  return {
    mm: +gapMm.toFixed(6),
    from: { x: +fa.x.toFixed(4), y: +fa.y.toFixed(4) },
    toward: { x: +fb.x.toFixed(4), y: +fb.y.toFixed(4) },
    actionable,
    note: actionable
      ? '几何下界：把这一侧朝对方平移这么多，两块铜正好接触（不含 DRC 余量，也不代表改完就合规）'
      : `几何下界仅 ${(gapMm * 1000).toFixed(1)} µm，低于 ${FAB_ACTIONABLE_MM} mm——`
        + '工艺上没有设计规则会给这么小的余量，这条更可能是铜皮/焊盘数据自身的缝隙，别当成"再拉一点"的活',
  };
}