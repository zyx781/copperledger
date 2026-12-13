/**
 * 热焊盘辐条（thermal spoke）的几何判据 —— 纯函数，不碰 IR、不碰 CAD。
 *
 * 为什么要单独一个文件（F113）：
 *   `src/verdict/gapmech.js` 已经有 `pour-antipad`（"焊盘周围一圈洞，辐条一根没连上"），
 *   但没有**部分连上**的判据：真实板上常见"4 根辐条只连了 1–2 根"，
 *   电流密度与工艺（散热/焊接）都跟着变，而我们此前只能报"没连上"或"连上了"。
 *   引擎侧也没有这个规则（F97：它只报 `No Connection`），所以这条必须我们自己定义。
 *
 * 判据（写死在这里，避免各处各解释一遍）：
 *   在"焊盘边缘"与"反焊盘孔边缘"之间取一个环带，沿环带采样，看哪些角度上**有铜**。
 *   每一段连续的"有铜"角弧 = 一根辐条（或一处桥接）。角弧太窄（默认 <3°）的当噪声丢掉——
 *   它多半是反焊盘多边形和焊盘外接圆的数值贴合，不是真的桥。
 *
 * 边界（不许含糊）：
 *   · 它只回答"环带有几段有铜、覆盖多少度"，**不回答"够不够"**——够不够是工艺约定（默认 4 根）；
 *   · 它不知道辐条的宽度是否均匀、也不知道铜厚与电流，所以结论只能是"辐条数/覆盖角"这两个数；
 *   · **尚未接入判词类**（`CLASSES` 不变），因此它不改变任何既有数字。
 */

/**
 * 沿一个圆环采样，数"有铜"的连续角弧（= 辐条/桥）。
 *
 * @param {object} p
 * @param {number} p.cx 圆心 x（通常取焊盘中心）
 * @param {number} p.cy 圆心 y
 * @param {number} p.radius 采样半径（取"焊盘边缘"与"反焊盘孔边缘"之间的中点最稳）
 * @param {(x:number, y:number) => boolean} p.isSolid 该点是否落在铜里（由调用方按自己的多边形实现）
 * @param {number} [p.samples] 采样点数（默认 720 = 每 0.5° 一个点）
 * @param {number} [p.minArcDeg] 小于这个角弧的段当噪声丢弃（默认 3°）
 * @returns {{count:number, coverageDeg:number, arcs:{startDeg:number, endDeg:number, arcDeg:number}[]}}
 *   `count` 是辐条（桥）数；`coverageDeg` 是有铜角度总和（可能 >360 只因浮点，内部会夹到 360）
 */
export function ringBridges({ cx, cy, radius, isSolid, samples = 720, minArcDeg = 3 }) {
  if (!(radius > 0)) throw new Error('ringBridges：radius 必须是正数');
  const n = Math.max(16, Math.floor(samples));
  const flags = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    flags[i] = !!isSolid(cx + radius * Math.cos(a), cy + radius * Math.sin(a));
  }

  const degPer = 360 / n;
  const any = flags.some(Boolean);
  if (!any) return { count: 0, coverageDeg: 0, arcs: [] };
  const all = flags.every(Boolean);
  if (all) return { count: 1, coverageDeg: 360, arcs: [{ startDeg: 0, endDeg: 360, arcDeg: 360 }] };

  // 从第一个 false 之后开始扫，保证跨 0°/360° 的那一段不会被切开
  let start = 0;
  while (start < n && flags[start]) start++;
  /** @type {{startDeg:number, endDeg:number, arcDeg:number}[]} */
  const arcs = [];
  let i = 0;
  while (i < n) {
    const idx = (start + 1 + i) % n;
    if (!flags[idx]) { i++; continue; }
    let len = 0;
    while (i < n && flags[(start + 1 + i) % n]) { len++; i++; }
    const startDeg = +(((start + 1 + (i - len)) * degPer) % 360).toFixed(3);
    const endDeg = +(((start + 1 + i) * degPer) % 360).toFixed(3);
    const arcDeg = +(len * degPer).toFixed(3);
    if (arcDeg >= minArcDeg) arcs.push({ startDeg, endDeg, arcDeg });
  }

  const coverageDeg = +Math.min(360, arcs.reduce((s, a) => s + a.arcDeg, 0)).toFixed(3);
  return { count: arcs.length, coverageDeg, arcs };
}

/**
 * 把"辐条数 / 覆盖角"翻译成结论。**阈值是工艺约定，不是我们从设计里推出来的**——
 * 默认 4 根（常见热焊盘就是四向），调用方可以按板厂要求改。
 *
 * @param {{count:number, coverageDeg?:number}} stats
 * @param {{minSpokes?:number, minCoverageDeg?:number}} [opts]
 * @returns {'ok'|'insufficient'|'none'}
 */
export function classifyThermal(stats, opts = {}) {
  const minSpokes = opts.minSpokes ?? 4;
  const minCoverageDeg = opts.minCoverageDeg ?? 0;
  const count = stats?.count ?? 0;
  if (!count) return 'none';
  if (count < minSpokes) return 'insufficient';
  if (minCoverageDeg > 0 && (stats.coverageDeg ?? 0) < minCoverageDeg) return 'insufficient';
  return 'ok';
}
