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
import { extractSchParts, extractSymbolPins } from '../ir/schdoc.js';
import { buildSheetNets } from '../ir/schnet.js';
import { compareDesignators, comparePinNumbers, comparePinNets } from '../verdict/schematic.js';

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
  const symbolPins = extractSymbolPins(proj.docs);
  const pins = comparePinNumbers(board.prims, sch.parts, symbolPins);

  // 页内网络（v0）：把每页的导线/网标/引脚连起来，再与 PCB 焊盘网络对
  const schPinsAll = [];
  const pageNets = [];
  for (const d of proj.docs.filter((x) => x.docType === 'SCH_PAGE')) {
    const sheet = buildSheetNets(d, symbolPins);
    schPinsAll.push(...sheet.pins);
    pageNets.push(sheet.stats);
  }
  const nets = comparePinNets(board.prims, schPinsAll);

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
    pins: {
      verdict: pins.verdict,
      compared: pins.compared,
      mismatch: pins.mismatch,
      skipped: pins.skipped.length,
      noNetPads: pins.noNetPads ?? 0,
      mismatchedRows: pins.rows.filter((r) => r.status === 'mismatch').slice(0, 50),
    },
    notes: [...sch.notes, ...diff.notes, ...pins.notes],
    nets: {
      verdict: nets.verdict,
      compared: nets.compared,
      mismatch: nets.mismatch,
      unlabeled: nets.unlabeled,
      unattached: nets.unattached,
      conflicts: nets.conflicts,
      mismatchedRows: nets.rows.slice(0, 50),
    },
    pages: pageNets,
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
    // 引脚编号：位号对上了，封装也可能选错（符号 6 脚 / 焊盘只有 5 个）
    if (pins.verdict === 'unknown') {
      console.log(`  引脚编号    未检查（${pins.notes[0] ?? '无可比器件'}）——位号结论不受影响`);
    } else {
      console.log(`  引脚编号    ${pins.verdict === 'pass' ? '一致' : `不一致 ${pins.mismatch} 个`}（比较 ${pins.compared} 个器件，跳过 ${pins.skipped.length} 个无编号焊盘的）`);
      for (const r of pins.rows.filter((x) => x.status === 'mismatch').slice(0, 10)) {
        const miss = r.missingPads.length ? `符号有、焊盘无 [${r.missingPads.slice(0, 8).join(',')}]` : '';
        const extra = r.extraPads.length ? `焊盘有、符号无 [${r.extraPads.slice(0, 8).join(',')}]` : '';
        console.log(`    ${r.designator}：符号 ${r.schPins} 脚 / 焊盘 ${r.pcbPads} 个 ${miss}${miss && extra ? '；' : ''}${extra}`);
      }
    }

    // 页内网络（v0）：只比两侧都有网名的引脚
    if (nets.verdict === 'unknown') {
      console.log(`  引脚网络    未检查（${nets.notes[0] ?? '无可比引脚'}）`);
    } else {
      console.log(`  引脚网络    ${nets.verdict === 'pass' ? '一致' : `不一致 ${nets.mismatch} 个`}`
        + `（比较 ${nets.compared} 个引脚；未命名 ${nets.unlabeled}、悬空 ${nets.unattached}、网名冲突 ${nets.conflicts}）`);
      for (const r of nets.rows.slice(0, 10)) {
        console.log(`    ${r.designator}.${r.pinNumber}：原理图 ${r.schNet} / PCB ${r.pcbNet}`);
      }
    }
    for (const m of out.notes) console.log(`  warn: ${m}`);
    if (meta?.instance?.padCoverage !== null && meta?.instance?.padCoverage !== undefined && meta.instance.padCoverage < 1) {
      console.log(`  注意：焊盘覆盖率 ${(meta.instance.padCoverage * 100).toFixed(1)}%——没进 IR 的焊盘不参与任何结论`);
    }
  }

  if (diff.verdict === 'unknown') return 2;
  if (a['fail-on'] === 'mismatch' && (diff.verdict === 'mismatch' || pins.verdict === 'mismatch' || nets.verdict === 'mismatch')) return 1;
  return 0;
}