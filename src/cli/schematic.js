/**
 * `copperledger schematic` —— 原理图 ↔ PCB 的一致性：位号 / 引脚编号 / 引脚网络 / 网络划分。
 *
 * 用法：copperledger schematic <工程.epro2|.epru> [--doc UUID] [--json] [--fail-on mismatch]
 *
 * 退出码：0 = 四条链路都一致；1 = 有差异（`--fail-on mismatch` 时）；2 = 读不到 / 无法比较
 * （不是"通过"：多板工程、缺一侧数据都走这里）。
 *
 * 四条链路：位号集合 → 引脚编号 → 引脚网络（按名字）→ 网络划分（不看名字，匿名网也能核）。
 * 边界：跨页端口 / 层次块内部连通、`NO_CONNECT` 标记映射未做；多板工程不做断言（F81）。
 * 见 docs/roadmap.md P1-4 与 docs/acceptance.md E9。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { readProjectFile, indexDocs } from '../ir/project.js';
import { docToBoard, isDeletedBoard, pickBoardDoc, scanDesignators } from '../ir/pcbdoc.js';
import { extractSchParts, extractSymbolPins } from '../ir/schdoc.js';
import { buildProjectNets } from '../ir/schnet.js';
import { compareDesignators, comparePinNumbers, comparePinNets, comparePinConnectivity } from '../verdict/schematic.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

/** 本命令认识的参数（`args.js` 白名单） */
const SPEC = {
  bool: ['--json'],
  value: ['--doc', '--out'],
  enum: { '--fail-on': ['mismatch'] },
};
const USAGE = 'copperledger schematic <工程.epro2|.epru> [--doc UUID] [--out F] [--json] [--fail-on mismatch]';

const norm = (s) => String(s ?? '').trim().toUpperCase();

/**
 * 多板工程选板：按**位号命中率**挑"原理图对应的那块板"（P1-4e）。
 *
 * 依据很直白：原理图和 PCB 是同一份设计的两种视图，位号集合重叠最多的那块板就是它对应的板。
 * 只在命中数唯一最高时才认（并列或零命中一律 `ambiguous` → 结论降级 unknown），
 * 因为"两份候选一样像"时硬挑一块，等于给读的人编一个不存在的对手。
 *
 * 扫描只读 `COMPONENT` + `Designator`（`scanDesignators`），不做几何实例化。
 * @param {any[]} pcbDocs
 * @param {{designator?:string}[]} schParts
 */
export function chooseBoardDoc(pcbDocs, schParts) {
  const schSet = new Set((schParts ?? []).map((p) => norm(p.designator)).filter(Boolean));
  const rows = pcbDocs.filter(d => !isDeletedBoard(d)).map((d) => {
    const set = new Set(scanDesignators(d).map(norm).filter(Boolean));
    const matched = [...set].filter((k) => schSet.has(k)).length;
    return {
      uuid: d.uuid,
      doc: d,
      matched,
      pcbDes: set.size,
      schDes: schSet.size,
      missing: schSet.size - matched,
      extra: set.size - matched,
    };
  });
  rows.sort((a, b) => b.matched - a.matched || (a.missing + a.extra) - (b.missing + b.extra) || (a.uuid < b.uuid ? -1 : 1));
  if (!rows.length) return { mode: 'ambiguous', chosen: null, best: null, ratio: 0, margin: 0,
    runnerUp: null, candidates: [], ambiguous: true };
  const best = rows[0];
  const tied = rows.filter((r) => r.matched === best.matched && (r.missing + r.extra) === (best.missing + best.extra));
  const second = rows[1] ?? null;
  const ratio = best.schDes ? best.matched / best.schDes : 0;
  const margin = best.schDes ? ((best.matched - (second?.matched ?? 0)) / best.schDes) : 0;
  // 判据（两条都要满足，否则不认这块板）：
  //   · 命中率 ≥90%：原理图的位号至少要在这块板上找到九成；
  //   · 领先次优 ≥10 个百分点：两块候选一样像时，硬挑一块等于编一个对手。
  const ambiguous = !best.matched || tied.length > 1;
  const mode = ambiguous ? 'ambiguous' : (ratio >= 0.9 && margin >= 0.1) ? 'scored' : 'weak';
  return {
    mode,
    chosen: mode === 'scored' ? best.doc : null,
    best,
    ratio,
    margin,
    runnerUp: second,
    candidates: rows,
    ambiguous,
  };
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdSchematic(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'schematic', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const file = String(a._[0] ?? '');
  if (!canWriteOutputs([file], a.out)) return 2;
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
  const sch = extractSchParts(proj.docs);
  const pcbDocs = proj.docs.filter((d) => d.docType === 'PCB' && !isDeletedBoard(d));

  // 选板：显式 `--doc` > 只有一块板 > 多块板时按**位号命中率**挑（P1-4e）。
  // 不挑就默认拿"最大那块板"，在 esp32s31/b1 这类工程上会拿错板子刷出假"不一致"（F81）。
  let doc = null;
  let pick = null;
  if (a.doc) {
    doc = pickBoardDoc(proj.docs, String(a.doc));
    if (!doc) { console.error(`工程里没有 uuid=${String(a.doc)} 的 PCB 文档`); return 2; }
    pick = { mode: 'explicit', pcbDocs: pcbDocs.length };
  } else if (pcbDocs.length <= 1) {
    doc = pickBoardDoc(proj.docs);
    pick = { mode: 'single', pcbDocs: pcbDocs.length };
  } else {
    pick = chooseBoardDoc(pcbDocs, sch.parts);
    doc = pick.chosen ?? pickBoardDoc(proj.docs);
  }
  if (!doc) {
    console.error('工程里没有 PCB 文档：无法与原理图对账');
    return 2;
  }
  const { board, meta } = docToBoard(doc, map, { project: proj.title });
  const diff = compareDesignators(board.components, sch.parts, { schPages: sch.pages.length });
  const symbolPins = extractSymbolPins(proj.docs);
  const pins = comparePinNumbers(board.prims, sch.parts, symbolPins);

  // 项目级网络：把每页的导线/网标/引脚连起来（网名跨页合并），
  // 一条链路按名字比（带网名的引脚），另一条按划分比（匿名网也能核对）。
  const project = buildProjectNets(proj.docs.filter((x) => x.docType === 'SCH_PAGE'), symbolPins);
  const pageNets = project.sheets;
  const nets = comparePinNets(board.prims, project.pins);
  const conn = comparePinConnectivity(board.prims, project.pins);

  // 名字分歧的形状：把"原理图网名 → PCB 网名"配对计数。
  // 一边倒的配对（一个原理图网名只对应一个 PCB 网名）通常是**系统性改名**，
  // 不是接错线；否则就是真的连到了别的网络。两者处理方式完全不同，所以先在输出里分开。
  /** @type {Map<string, number>} */
  const renamePairs = new Map();
  /** @type {Map<string, Set<string>>} */
  const schToPcbNames = new Map();
  for (const r of nets.rows) {
    const k = `${r.schNet} → ${r.pcbNet}`;
    renamePairs.set(k, (renamePairs.get(k) ?? 0) + 1);
    const set = schToPcbNames.get(r.schNet) ?? new Set();
    set.add(r.pcbNet);
    schToPcbNames.set(r.schNet, set);
  }
  const renameList = [...renamePairs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const oneToOne = [...schToPcbNames.values()].filter((s) => s.size === 1).length;

  // 复用块这条路已经证伪（F85）：`Reuse Block` / `Group ID` / `Channel ID` 是**每个器件都带的
  // 默认空属性**（三块真实工程非空计数都是 0），`ELE_PLACEHOLDER` 是记录流占位符不是层次块。
  // 所以不再按"复用块未展开"降级；划分分裂改为按 `classifySplit` 归因（多网名 / 网名+匿名 / 全匿名）。

  // 选板结果要落到结论上：
  //   · `scored`（命中率唯一最高且够高）→ 照常比对，并把"选了哪块、次优多少"写进 notes；
  //   · `weak`（最高命中不够高）或 `ambiguous`（并列/零命中）→ 四条链路一并降级 unknown：
  //     选错对手会刷出假"不一致"（F81）。
  if (pick?.mode === 'scored' && pick.best) {
    diff.notes.push(`多板工程按位号命中率选板：${pick.best.uuid}（命中 ${pick.best.matched}/${pick.best.schDes}，`
      + `次优 ${pick.runnerUp ? `${pick.runnerUp.uuid} 命中 ${pick.runnerUp.matched}` : '无'}）——这是启发式选择，文件里没有显式绑定`);
  }
  if (pick?.mode === 'weak' || pick?.mode === 'ambiguous') {
    const cand = (pick.candidates ?? []).slice(0, 5).map((r) => `${r.uuid.slice(0, 8)} 命中 ${r.matched}`).join('、');
    const why = pick.mode === 'weak'
      ? `工程含 ${pick.candidates?.length ?? 0} 块 PCB 文档，最高命中只有 ${pick.best.matched}/${pick.best.schDes}`
        + `（${cand}）：不够确定，不做断言（不是"不一致"）`
      : `工程含 ${pick.candidates?.length ?? 0} 块 PCB 文档，位号命中率无法唯一确定原理图对应哪块板（${cand}），不做断言（不是"不一致"）`;
    diff.verdict = 'unknown';
    diff.notes.push(why);
    const downgrade = (x, what) => {
      x.downgraded = `${what}：${why.replace(/^工程含/, '多板工程（含')}（原本判"${x.verdict}"，不作数）`;
      x.verdict = 'unknown';
    };
    downgrade(pins, '引脚编号');
    downgrade(nets, '引脚网络');
    // 划分层已经有"复用块未展开"的降级理由时，别用选板理由盖掉它
    if (!conn.downgraded) downgrade(conn, '网络划分');
  }

  const out = {
    project: proj.title,
    pcbDoc: doc.uuid,
    boardPick: pick
      ? {
        mode: pick.mode,
        candidates: (pick.candidates ?? []).length || null,
        best: pick.best ? { uuid: pick.best.uuid, matched: pick.best.matched, schDes: pick.best.schDes, pcbDes: pick.best.pcbDes } : null,
        top: (pick.candidates ?? []).slice(0, 5).map((r) => ({ uuid: r.uuid, matched: r.matched, pcbDes: r.pcbDes })),
      }
      : null,
    pcbComponents: (board.components ?? []).length,
    schPages: sch.pages.length,
    schComponents: sch.parts.length,
    schUnique: new Set(sch.parts.map((p) => String(p.designator).trim().toUpperCase())).size,
    schSymbols: sch.symbols.length,
    netLabelsPerPage: sch.pages.map((p) => p.netLabels),
    ...diff,
    pins: {
      verdict: pins.verdict,
      unknownReason: pins.downgraded ?? null,
      compared: pins.compared,
      mismatch: pins.mismatch,
      skipped: pins.skipped.length,
      noNetPads: pins.noNetPads ?? 0,
      mismatchedRows: pins.rows.filter((r) => r.status === 'mismatch').slice(0, 50),
    },
    notes: [...sch.notes, ...diff.notes, ...pins.notes],
    nets: {
      verdict: nets.verdict,
      unknownReason: nets.downgraded ?? null,
      compared: nets.compared,
      mismatch: nets.mismatch,
      unnamed: nets.unlabeled,
      unattached: nets.unattached,
      conflicts: nets.conflicts,
      renamePairs: renameList.slice(0, 20).map(([pair, n]) => ({ pair, pins: n })),
      renamePairTotal: renameList.length,
      renameOneToOne: oneToOne,
      mismatchedRows: nets.rows.slice(0, 50),
    },
    connectivity: {
      verdict: conn.verdict,
      unknownReason: conn.downgraded ?? null,
      compared: conn.compared,
      schNets: conn.schNets,
      pcbNets: conn.pcbNets,
      schSplit: conn.schSplit.length,
      pcbSplit: conn.pcbSplit.length,
      splitKinds: conn.splitKinds,
      splits: [...conn.schSplit, ...conn.pcbSplit].slice(0, 50),
    },
    schNetStats: project.stats,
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
    if (pick?.mode === 'scored' && pick.best) {
      console.log(`  选板        按位号命中率：命中 ${pick.best.matched}/${pick.best.schDes}`
        + `（${pick.candidates.length} 块候选；次优 ${pick.runnerUp ? `${pick.runnerUp.uuid.slice(0, 8)} 命中 ${pick.runnerUp.matched}` : '无'}）`);
    } else if (pick?.mode === 'weak') {
      console.log(`  选板        最高命中 ${pick.best.matched}/${pick.best.schDes}（${pick.candidates.length} 块候选）——不够确定，四条链路一律降级`);
    } else if (pick?.mode === 'ambiguous') {
      console.log(`  选板        未定（${pick.candidates.length} 块候选中没有唯一最高命中，四条链路一律降级）`);
    }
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
      console.log(`  引脚编号    未裁定（${pins.downgraded ?? pins.notes[0] ?? '无可比器件'}）——位号结论不受影响`);
    } else {
      console.log(`  引脚编号    ${pins.verdict === 'pass' ? '一致' : `不一致 ${pins.mismatch} 个`}（比较 ${pins.compared} 个器件，跳过 ${pins.skipped.length} 个无编号焊盘的）`);
      for (const r of pins.rows.filter((x) => x.status === 'mismatch').slice(0, 10)) {
        const miss = r.missingPads.length ? `符号有、焊盘无 [${r.missingPads.slice(0, 8).join(',')}]` : '';
        const extra = r.extraPads.length ? `焊盘有、符号无 [${r.extraPads.slice(0, 8).join(',')}]` : '';
        console.log(`    ${r.designator}：符号 ${r.schPins} 脚 / 焊盘 ${r.pcbPads} 个 ${miss}${miss && extra ? '；' : ''}${extra}`);
      }
    }

    // 引脚网络（按名字）：只比两侧都有网名的引脚
    if (nets.verdict === 'unknown') {
      console.log(`  引脚网络    未裁定（${nets.downgraded ?? nets.notes[0] ?? '无可比引脚'}）`);
    } else {
      console.log(`  引脚网络    ${nets.verdict === 'pass' ? '一致' : `不一致 ${nets.mismatch} 个`}`
        + `（比较 ${nets.compared} 个引脚；未命名 ${nets.unlabeled}、悬空 ${nets.unattached}、网名冲突 ${nets.conflicts}）`);
      for (const r of nets.rows.slice(0, 10)) {
        console.log(`    ${r.designator}.${r.pinNumber}：原理图 ${r.schNet} / PCB ${r.pcbNet}`);
      }
      if (renameList.length) {
        console.log(`    名字分歧形状：${renameList.length} 组"原理图→PCB"配对，其中 ${oneToOne}/${schToPcbNames.size} 个原理图网名只对应一个 PCB 网名（一边倒=系统性改名，不是接错线）`);
        console.log(`    前几组：${renameList.slice(0, 5).map(([p, n]) => `${p}（${n} 脚）`).join('；')}`);
      }
    }

    // 网络划分（不看名字）：匿名网也能核对
    const st = project.stats;
    if (conn.verdict === 'unknown') {
      console.log(`  网络划分    未裁定（${conn.downgraded ?? conn.notes[0] ?? '无可比引脚'}）`);
    } else {
      console.log(`  网络划分    ${conn.verdict === 'pass' ? '一致' : `不一致（原理图侧分裂 ${conn.schSplit.length}、PCB 侧分裂 ${conn.pcbSplit.length}）`}`
        + `（比较 ${conn.compared} 个引脚；原理图 ${conn.schNets} 个网络 ↔ PCB ${conn.pcbNets} 个网络）`);
      const splits = [...conn.schSplit.map((x) => ({ ...x, side: 'sch' })), ...conn.pcbSplit.map((x) => ({ ...x, side: 'pcb' }))];
      for (const s of splits.slice(0, 10)) {
        if (s.side === 'sch') console.log(`    ${s.schNet} → PCB 拆成 ${s.pcbNets.length} 个：${s.pcbNets.slice(0, 6).join(', ')}`);
        else if (s.kind === 'multi-label') console.log(`    PCB ${s.pcbNet} → 原理图上有 ${s.names.length} 个网名：${s.names.slice(0, 6).join(' / ')}（同一铜网两个名字）`);
        else if (s.kind === 'mixed-anonymous') console.log(`    PCB ${s.pcbNet} → 网名 ${s.names.slice(0, 4).join(' / ')} + ${s.anonymous} 个匿名连通体`);
        else console.log(`    PCB ${s.pcbNet} → ${s.anonymous} 个匿名连通体（整条网没网标）`);
      }
      const k = conn.splitKinds ?? {};
      if (k.multiLabel || k.mixedAnonymous || k.anonymousOnly) {
        console.log(`    分裂归因：同一铜网两个网名 ${k.multiLabel ?? 0}、网名+匿名体 ${k.mixedAnonymous ?? 0}、全匿名 ${k.anonymousOnly ?? 0}`);
      }
    }
    console.log(`  原理图网络  ${st.nets} 个命名网络（其中跨页 ${st.multiPageNets} 个）、匿名连通体 ${st.unnamedNets} 个`
      + `；未命名引脚 ${st.unnamed}（含 ${st.pinsOnOpenNets} 个接在悬空线上）`);
    for (const m of out.notes) console.log(`  warn: ${m}`);
    if (meta?.instance?.padCoverage !== null && meta?.instance?.padCoverage !== undefined && meta.instance.padCoverage < 1) {
      console.log(`  注意：焊盘覆盖率 ${(meta.instance.padCoverage * 100).toFixed(1)}%——没进 IR 的焊盘不参与任何结论`);
    }
  }

  if (diff.verdict === 'unknown') return 2;
  if (a['fail-on'] === 'mismatch' && (diff.verdict === 'mismatch' || pins.verdict === 'mismatch' || nets.verdict === 'mismatch' || conn.verdict === 'mismatch')) return 1;
  return 0;
}
