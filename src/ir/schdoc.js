/**
 * 原理图（`SCH_PAGE`）→ 器件清单。
 *
 * 为什么先做器件清单而不是整张网表：`.epru` 记录流里原理图的连线是
 * `COMPONENT + ATTR + WIRE + ...` 的混排，完整重建网表要先把符号引脚几何（`SYMBOL` 文档）
 * 和导线图统一起来，是个独立的解析器。而**位号集合**已经足够回答一个常见问题：
 * "原理图上有的器件，PCB 上是不是都有？"——它不依赖引脚几何，今天就能做对。
 *
 * 边界（写在这里，也写进 CLI 输出）：
 *   · 只读 `SCH_PAGE`；`SCH` 文档是页的索引，不含器件；
 *   · 没有 `Designator` 的器件当"电源/全局符号"（GND、VCC 这种），单独计数，不进位号集合；
 *   · 本模块只抽**声明**，不判断对错。
 */

/**
 * @typedef {Object} SchPart
 * @property {string} designator 位号（R1 / C12 / PQ44）
 * @property {string} name       显示名（通常是 Value）
 * @property {string} device     器件库 uuid
 * @property {string} footprint  原理图里写的封装名（`PCB Footprint` / `Footprint`）
 * @property {string} page       所属页（META.title 或页 uuid）
 * @property {string} componentId 页内 COMPONENT 记录 id
 */

/**
 * @param {{docType?:string, uuid?:string, records?:any[]}[]} docs
 * @returns {{pages:any[], parts:SchPart[], symbols:any[], notes:string[]}}
 */
export function extractSchParts(docs) {
  const pages = [];
  const parts = [];
  const symbols = [];
  const notes = [];
  const pageDocs = (docs ?? []).filter((d) => d?.docType === 'SCH_PAGE');
  if (!pageDocs.length) {
    notes.push('工程里没有 SCH_PAGE 文档：无法与原理图对账（这不算"原理图一致"）');
    return { pages, parts, symbols, notes };
  }

  for (const d of pageDocs) {
    const recs = Array.isArray(d.records) ? d.records : [];
    /** @type {Map<string, any[]>} */
    const attrs = new Map();
    for (const r of recs) {
      if (r?.hdr?.type !== 'ATTR' || !r.body?.parentId) continue;
      const list = attrs.get(r.body.parentId) ?? [];
      list.push(r.body);
      attrs.set(r.body.parentId, list);
    }
    const meta = recs.find((r) => r?.hdr?.type === 'META')?.body ?? {};
    const page = String(meta.title ?? d.uuid ?? '');
    let components = 0;
    let netLabels = 0;

    for (const r of recs) {
      if (r?.hdr?.type === 'ATTR' && ['NET', 'Global Net Name'].includes(r.body?.key)) netLabels += 1;
      if (r?.hdr?.type !== 'COMPONENT') continue;
      components += 1;
      const at = attrs.get(r.hdr.id) ?? [];
      const get = (k) => String(at.find((a) => a.key === k)?.value ?? '').trim();
      const designator = get('Designator');
      const item = {
        designator,
        name: get('Name') || get('Value'),
        device: get('Device'),
        footprint: get('PCB Footprint') || get('Footprint'),
        symbolUuid: get('Symbol'),
        page,
        componentId: String(r.hdr.id),
      };
      if (designator) parts.push(item);
      else symbols.push(item);
    }

    pages.push({ uuid: d.uuid ?? '', title: page, records: recs.length, components, netLabels });
  }

  if (parts.length === 0) notes.push('SCH_PAGE 里没有读到任何位号（Designator）：无法做位号一致性比较');
  return { pages, parts, symbols, notes };
}

/**
 * 符号引脚的几何与编号：`SYMBOL` 文档里 `PIN` 记录 + 挂在它下面的
 * `Pin Number` / `Pin Name` / `Pin Type` 属性。
 *
 * 为什么需要它：位号集合只能发现"器件少了"，发现不了"**符号画错/封装选错**"
 * （符号 6 个引脚，PCB 上却只有 5 个焊盘）。引脚编号是这一层最小、最硬的事实。
 *
 * 边界：多单元符号（CPU1 拆成几个 PART）的引脚按 `partId` 分开画，这里**全部收进来**，
 * 比较时按位号取并集——因为 PCB 上它们本来就是同一个器件的焊盘。
 *
 * @param {{docType?:string, uuid?:string, records?:any[]}[]} docs
 * @returns {Map<string, {number:string,name:string,type:string,partId:string,x:number,y:number}[]>}
 */
export function extractSymbolPins(docs) {
  const out = new Map();
  for (const d of (docs ?? []).filter((x) => x?.docType === 'SYMBOL')) {
    const recs = Array.isArray(d.records) ? d.records : [];
    /** @type {Map<string, any[]>} */
    const attrs = new Map();
    for (const r of recs) {
      if (r?.hdr?.type !== 'ATTR' || !r.body?.parentId) continue;
      const list = attrs.get(r.body.parentId) ?? [];
      list.push(r.body);
      attrs.set(r.body.parentId, list);
    }
    const pins = [];
    for (const r of recs) {
      if (r?.hdr?.type !== 'PIN') continue;
      const at = attrs.get(r.hdr.id) ?? [];
      const get = (k) => String(at.find((a) => a.key === k)?.value ?? '').trim();
      const number = get('Pin Number');
      if (!number) continue; // 没有编号的引脚不参与"编号集合"比较
      pins.push({
        number,
        name: get('Pin Name'),
        type: get('Pin Type'),
        partId: String(r.body?.partId ?? ''),
        x: Number(r.body?.x ?? 0),
        y: Number(r.body?.y ?? 0),
      });
    }
    if (pins.length) out.set(String(d.uuid ?? ''), pins);
  }
  return out;
}