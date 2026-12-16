/**
 * 原理图位号集合：用于识别"只存在于 PCB、不在原理图里"的封装。
 *
 * 真实工程里有 PCB 上多出来的封装（复制残留、替代封装、误放的库器件）。
 * 这类器件全部焊盘没有网络绑定，又不在任何原理图页的 Designator 中；
 * 它产生的间距判词不能逐条按网络归属讨论，应归到同一个根因。
 */

/** @param {import('./epru.js').Doc[]} docs */
export function schematicDesignators(docs) {
  const set = new Set();
  for (const d of docs ?? []) {
    if (d.docType !== 'SCH_PAGE' && d.docType !== 'SCH') continue;
    for (const r of d.records ?? []) {
      if (r.hdr?.type !== 'ATTR') continue;
      if (r.body?.key !== 'Designator') continue;
      const v = String(r.body?.value ?? '').trim();
      if (v) set.add(v);
    }
  }
  return set;
}

/**
 * PCB 上有、原理图位号里没有的器件位号（排序后返回）。
 * @param {{components?: any[]}} board
 * @param {import('./epru.js').Doc[]} docs
 */
export function pcbOnlyComponents(board, docs) {
  const sch = schematicDesignators(docs);
  const out = new Set();
  for (const c of board?.components ?? []) {
    const d = String(c?.designator ?? '').trim();
    if (d && !sch.has(d)) out.add(d);
  }
  return [...out].sort();
}

/**
 * 器件位号 → 封装名（来自 FOOTPRINT 文档的 ATTR `Footprint`）。
 * 只作来源备注：net-tie/短接封装（名字含 SHORT / NET_TIE）的识别需要它。
 * @param {{components?: any[]}} board
 * @param {Map<string, import('./epru.js').Doc>} docsByUuid
 */
export function componentFootprintNames(board, docsByUuid) {
  const out = {};
  for (const c of board?.components ?? []) {
    const designator = String(c?.designator ?? '').trim();
    if (!designator) continue;
    const d = docsByUuid?.get?.(String(c.footprint));
    if (!d) continue;
    const at = (d.records ?? []).find(r => r.hdr?.type === 'ATTR' && r.body?.key === 'Footprint');
    const name = String(at?.body?.value ?? '').trim();
    if (name) out[designator] = name;
  }
  return out;
}
