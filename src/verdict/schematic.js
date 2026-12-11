/**
 * 原理图 ↔ PCB 的**器件级**一致性（位号集合）。
 *
 * 这一层只回答一个问题：**原理图上声明的器件，PCB 上是不是都有（且没有多出来）**。
 * 它不判断封装是否正确、不判断引脚连到哪个网——那些需要原理图网表重建，另做（roadmap P1-4）。
 *
 * 为什么值得单独成层：
 *   · 位号集合是**声明 vs 声明**的比对，不依赖几何，也不受 DRC 影响；
 *   · 它是"原理图改了忘记同步 PCB"这类事故最快的抓手；
 *   · 结论只有三种，且 `unknown` 永远不许被当成 `pass`（读不到就是读不到）。
 */

/** 位号比较按大写归一（EDA 里 R1 与 r1 是同一个；但输出保留原始写法） */
const norm = (s) => String(s ?? '').trim().toUpperCase();

/**
 * @typedef {Object} DesignatorDiff
 * @property {'pass'|'mismatch'|'unknown'} verdict
 * @property {{pcb:number, sch:number}} counts
 * @property {string[]} missingInPcb   原理图有、PCB 没有
 * @property {string[]} missingInSch   PCB 有、原理图没有
 * @property {{pcb:string[], sch:string[]}} duplicates 同一侧位号重复
 * @property {string[]} notes
 */

/**
 * @param {{designator?:string, footprint?:string}[]} pcbComponents  IR 里的 `components`
 * @param {{designator?:string, footprint?:string}[]} schParts       `extractSchParts().parts`
 * @param {{schPages?:number}} [opts]
 * @returns {DesignatorDiff}
 */
export function compareDesignators(pcbComponents, schParts, opts = {}) {
  const notes = [];
  // 原理图里一个位号出现多次通常是**多单元符号**（CPU1 拆成 A/B/C… 几个单元），
  // 那是正常表示，不是"重复位号"。PCB 侧重复才是真问题。
  const multiUnitSch = opts.multiUnitSch !== false;
  const pcb = (pcbComponents ?? []).filter((c) => norm(c?.designator));
  const sch = (schParts ?? []).filter((p) => norm(p?.designator));

  const index = (list) => {
    const map = new Map();
    const dups = [];
    for (const x of list) {
      const k = norm(x.designator);
      if (map.has(k)) dups.push(String(x.designator).trim());
      else map.set(k, x);
    }
    return { map, dups: [...new Set(dups)].sort() };
  };

  const P = index(pcb);
  const S = index(sch);

  const missingInPcb = [...S.map.keys()].filter((k) => !P.map.has(k)).map((k) => String(S.map.get(k).designator).trim()).sort();
  const missingInSch = [...P.map.keys()].filter((k) => !S.map.has(k)).map((k) => String(P.map.get(k).designator).trim()).sort();

  if (!pcb.length) notes.push('PCB 侧没有器件位号（IR 缺 components 字段或全为空）——不能据此说"原理图一致"');
  if (!sch.length) notes.push('原理图侧没有读到位号（没有 SCH_PAGE 或没有 Designator）');
  if (opts.schPages === 0) notes.push('工程里没有原理图页');
  if (P.dups.length) notes.push(`PCB 侧位号重复 ${P.dups.length} 个：${P.dups.slice(0, 8).join(', ')}`);
  if (S.dups.length) {
    notes.push(multiUnitSch
      ? `原理图侧有 ${S.dups.length} 个位号出现在多个单元（多单元符号，属正常，已按同一器件合并）：${S.dups.slice(0, 8).join(', ')}`
      : `原理图侧位号重复 ${S.dups.length} 个：${S.dups.slice(0, 8).join(', ')}`);
  }

  const verdict = (!pcb.length || !sch.length)
    ? 'unknown'
    : (missingInPcb.length || missingInSch.length || P.dups.length || (!multiUnitSch && S.dups.length))
      ? 'mismatch'
      : 'pass';

  return {
    verdict,
    counts: { pcb: pcb.length, sch: sch.length },
    missingInPcb,
    missingInSch,
    duplicates: { pcb: P.dups, sch: S.dups },
    multiUnit: multiUnitSch ? S.dups : [],
    notes,
  };
}