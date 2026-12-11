/**
 * `copperledger schematic` —— 原理图 ↔ PCB 的器件级一致性（位号集合）。
 *
 * 用法：copperledger schematic <工程.epro2|.epru> [--doc UUID] [--json] [--fail-on mismatch]
 *
 * 退出码：0 = 位号集合一致；1 = 有差异（门禁）；2 = 读不到 / 无法比较（不是"通过"）。
 *
 * 边界：只比**位号集合**。封装名是否对应、引脚连到哪个网，需要原理图网表重建，
 * 本命令不做（见 docs/roadmap.md P1-4 与 docs/acceptance.md E 段）。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { readProjectFile, indexDocs } from '../ir/project.js';
import { docToBoard, pickBoardDoc } from '../ir/pcbdoc.js';
import { extractSchParts } from '../ir/schdoc.js';
import { compareDesignators } from '../verdict/schematic.js';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdSchematic(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }

  const file = String(a._[0] ?? '');
  if (!file) {
    console.error('用法：copperledger schematic <工程.epro2|.epru> [--doc UUID] [--json] [--fail-on mismatch]');
    return 2;
  }

  let proj;
  try {
    proj = readProjectFile(resolve(file));
  } catch (e) {
    console.error(`读取失败：${e?.message ?? e}`);
    return 2;
  }
  const { map } = indexDocs(proj.docs);
  const doc = pickBoardDoc(proj.docs, a.doc ? String(a.doc) : undefined);
  if (!doc) {
    console.error('工程里没有 PCB 文档：无法与原理图对账');
    return 2;
  }
  const { board, meta } = docToBoard(doc, map, { project: proj.title });
  const sch = extractSchParts(proj.docs);
  const diff = compareDesignators(board.components, sch.parts, { schPages: sch.pages.length });

  // 多板工程：一套原理图对应多块 PCB 时，位号集合不能直接和"某一块板"比——
  // 那会把别的板上的器件算成"PCB 缺少"。这种情况结论只能是 unknown。
  const pcbDocs = proj.docs.filter((d) => d.docType === 'PCB');
  if (pcbDocs.length > 1) {
    diff.verdict = 'unknown';
    diff.notes.push(`工程含 ${pcbDocs.length} 块 PCB 文档：原理图与"哪一块板"对应无法从文件结构唯一确定，位号集合不做断言`);
  }

  const out = {
    project: proj.title,
    pcbDoc: doc.uuid,
    pcbComponents: (board.components ?? []).length,
    schPages: sch.pages.length,
    schComponents: sch.parts.length,
    schUnique: new Set(sch.parts.map((p) => String(p.designator).trim().toUpperCase())).size,
    schSymbols: sch.symbols.length,
    netLabelsPerPage: sch.pages.map((p) => p.netLabels),
    ...diff,
    notes: [...sch.notes, ...diff.notes],
    padCoverage: meta?.instance?.padCoverage ?? null,
  };

  if (a.out) {
    const outPath = resolve(String(a.out));
    writeFileSync(outPath, JSON.stringify(out, null, 1), 'utf8');
    if (!a.json) console.log(`结果已写出：${outPath}`);
  }

  if (a.json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`原理图 ↔ PCB 位号一致性：${proj.title}`);
    console.log(`  PCB 文档    ${doc.uuid}（${out.pcbComponents} 个器件实例）`);
    console.log(`  原理图      ${out.schPages} 页 / ${out.schComponents} 条位号记录（去重 ${out.schUnique}；另有 ${out.schSymbols} 个电源符号无位号）`);
    const text = diff.verdict === 'pass' ? '一致：位号集合相同'
      : diff.verdict === 'mismatch' ? '不一致：两侧位号集合不同'
        : '未裁定：有一侧读不到位号（不算通过）';
    console.log(`  结论        ${text}`);
    if (diff.missingInPcb.length) {
      console.log(`  原理图有、PCB 没有（${diff.missingInPcb.length}）：${diff.missingInPcb.slice(0, 20).join(', ')}${diff.missingInPcb.length > 20 ? ' …' : ''}`);
    }
    if (diff.missingInSch.length) {
      console.log(`  PCB 有、原理图没有（${diff.missingInSch.length}）：${diff.missingInSch.slice(0, 20).join(', ')}${diff.missingInSch.length > 20 ? ' …' : ''}`);
    }
    for (const m of out.notes) console.log(`  warn: ${m}`);
    if (meta?.instance?.padCoverage !== null && meta?.instance?.padCoverage !== undefined && meta.instance.padCoverage < 1) {
      console.log(`  注意：焊盘覆盖率 ${(meta.instance.padCoverage * 100).toFixed(1)}%——没进 IR 的焊盘不参与任何结论`);
    }
  }

  if (diff.verdict === 'unknown') return 2;
  if (a['fail-on'] === 'mismatch' && diff.verdict === 'mismatch') return 1;
  return 0;
}