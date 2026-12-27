/**
 * `copperledger import` —— 从工程导出包离线生成 IR。
 *
 * 与 `copperledger ir` 的区别只有一个，但很关键：
 *  - `ir` 要**驱动编辑器**（装客户端、开会话、能连 GUI）；
 *  - `import` **只读磁盘**，零依赖、零会话，因此 CI 能跑、评委能跑、结果可复现。
 *
 * 两者产出同一种 IR，下游（conn / verdict / regress / elec / current / report）
 * 完全不知道数据是从哪条路进来的。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { linkedBoard, associateBoard } from '../ir/associate.js';
import { dirname, resolve } from 'node:path';

import { indexDocs, readProjectFile } from '../ir/project.js';
import { docToBoard, inventoryBoards, listBoards, pickBoardDoc } from '../ir/pcbdoc.js';
import { pcbOnlyComponents, componentFootprintNames } from '../ir/schematic-refs.js';
import { boardStats, validateIR } from '../ir/schema.js';
import { buildConnectivity } from '../verdict/connect.js';
import { annotateProjectBoard, getProjectWarnings } from '../report/import-warnings.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

// 同一 PCB 可能被拆为标题、空壳和带图元的多份文档。清单沿用 --doc
// 的选取规则，只允许用唯一的非空标题补全展示名称，不拼接不同版本的图元。
function selectableBoards(docs, rows) {
  const groups = new Map();
  const pcb = docs.filter(d => d.docType === 'PCB');
  for (const [i, doc] of pcb.entries()) {
    if (!doc.uuid || rows[i].deleted) continue;
    if (!groups.has(doc.uuid)) groups.set(doc.uuid, []);
    groups.get(doc.uuid).push({ doc, row: rows[i] });
  }
  return Array.from(groups, ([uuid, group]) => {
    const selected = pickBoardDoc(group.map(g => g.doc), uuid);
    const { row } = group.find(g => g.doc === selected);
    const titles = new Set(group.map(g => g.row.title).filter(Boolean));
    return {
      ...row, title: row.title || (titles.size === 1 ? [...titles][0] : ''),
      documentCount: group.length,
    };
  });
}

const SPEC = {
  bool: ['--json', '--list', '--all', '--no-transform-search', '--raw-bindings'],
  value: ['--doc', '--out', '--arc-sense', '--netlist'],
};
const USAGE = 'copperledger import <工程.epro2|.epru> [--list] [--all] [--doc UUID] [--out ir.json] ' +
  '[--arc-sense 1|-1] [--no-transform-search] [--netlist proof.json | --raw-bindings] [--json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdImport(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'import', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const file = a._[0];
  if (!file) {
    console.error('用法: copperledger import <工程.epro2|.epru> [--list] [--doc UUID] [--out ir.json] [--json]');
    return 2;
  }
  const asJson = !!a.json;
  if (a.netlist && (a.all || a.list || a['raw-bindings'])) {
    console.error('--netlist 仅支持单板关联导入');
    return 2;
  }
  const outPath = a.out ? resolve(String(a.out)) : resolve('ir.json');
  if (!a.list && !a.all && !canWriteOutputs([file, a.netlist], outPath)) return 2;

  let proj;
  try {
    proj = readProjectFile(String(file));
  } catch (e) {
    console.error(`读取失败: ${e?.message ?? e}`);
    return 2;
  }
  const { map: docsByUuid, duplicates } = indexDocs(proj.docs);

  const badLines = proj.badLines.length;
  const projectWarnings = getProjectWarnings(proj);

  if (a.list) {
    const boards = listBoards(proj.docs);
    const choices = selectableBoards(proj.docs, boards);
    if (asJson) {
      console.log(JSON.stringify({ file, container: proj.container, entry: proj.entry, docs: proj.docs.length,
        duplicates, boards, selectableBoards: choices, badLines, warnings: projectWarnings }, null, 2));
      return 0;
    }
    console.log(`工程      ${proj.title}`);
    console.log(`容器      ${proj.container}（${proj.entry}，${(proj.sizeBytes / 1048576).toFixed(1)} MB）`);
    console.log(`文档      ${proj.docs.length} 份（uuid 重复 ${duplicates}，坏行 ${proj.badLines.length}）`);
    for (const w of projectWarnings) console.log('  warn: ' + w);
    const types = new Map();
    for (const d of proj.docs) types.set(d.docType, (types.get(d.docType) ?? 0) + 1);
    console.log('文档类型  ' + [...types.entries()].sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}=${v}`).join('  '));
    console.log(`\n可选 PCB（${choices.length} 个板号，${boards.length} 份原始文档，已删除 ${boards.filter(b => b.deleted).length} 份）:`);
    console.log('  ' + ['uuid', '记录', '器件', '走线', '弧', '过孔', '焊盘', '覆铜', '网络', '文档数', '名称'].map((s, i) => s.padEnd(i === 0 ? 34 : 7)).join(''));
    for (const b of choices.sort((x, y) => y.records - x.records)) {
      console.log('  ' + [
        b.uuid.padEnd(34),
        String(b.records).padEnd(7),
        String(b.components).padEnd(7),
        String(b.tracks).padEnd(7),
        String(b.arcs).padEnd(7),
        String(b.vias).padEnd(7),
        String(b.pads).padEnd(7),
        String(b.pours).padEnd(7),
        String(b.nets).padEnd(7),
        String(b.documentCount).padEnd(7),
        b.title,
      ].join(''));
    }
    return 0;
  }

  if (a.all) {
    // 一块板只盘点一次。图元统计和连通检查必须取自同一份文档。
    const choices = selectableBoards(proj.docs, listBoards(proj.docs));
    const prepared = choices.map(({uuid}) => {
      const doc = pickBoardDoc(proj.docs, uuid);
      return a['raw-bindings'] ? doc : associateBoard(doc, proj.docs).doc;
    });
    const inv = inventoryBoards(prepared, docsByUuid, { project: proj.title });
    const preparedMap=indexDocs(prepared).map;
    const t0 = Date.now();
    for (const b of inv) {
      if (b.error) continue;
      const doc = preparedMap.get(b.uuid);
      const { board } = docToBoard(doc, docsByUuid, { project: proj.title });
      const c = buildConnectivity(board, {});
      b.conn = { components: c.summary.components, shorts: c.summary.shorts, openNets: c.summary.openNets, floating: c.summary.floating };
    }
    if (asJson) {
      console.log(JSON.stringify({ file, project: proj.title, boards: inv, badLines, warnings: projectWarnings, ms: Date.now() - t0 }, null, 2));
      return 0;
    }
    console.log(`工程 ${proj.title}  ·  ${inv.length} 块 PCB  ·  全部读一遍 ${Date.now() - t0} ms（纯离线）\n`);
    for (const w of projectWarnings) console.log('  warn: ' + w);
    const head = ['uuid', '图元', '器件', '焊盘', '走线', '过孔', '覆铜', '洞', '网络', '板外', '轮廓', '尺寸mm', '短路', '未连', '悬空'];
    console.log('  ' + head.map((h, i) => (i === 0 ? h.padEnd(34) : h.padStart(6))).join(''));
    for (const b of inv) {
      if (b.error) { console.log(`  ${b.uuid.padEnd(34)} 读取失败：${b.error}`); continue; }
      const cells = [
        String(b.uuid).padEnd(34),
        String(b.prims).padStart(6),
        String(b.components).padStart(6),
        String(b.padInstances).padStart(6),
        String(b.byKind.track ?? 0).padStart(6),
        String(b.byKind.via ?? 0).padStart(6),
        String(b.pours).padStart(6),
        String(b.holes).padStart(6),
        String(b.nets).padStart(6),
        String(b.offBoardPads ?? '-').padStart(6),
        String(b.outlines ?? '-').padStart(6),
        (b.sizeMm ? `${b.sizeMm.w}×${b.sizeMm.h}` : '-').padStart(12),
        String(b.conn?.shorts ?? '-').padStart(6),
        String(b.conn?.openNets ?? '-').padStart(6),
        String(b.conn?.floating ?? '-').padStart(6),
      ];
      console.log('  ' + cells.join('') + (b.routable ? '' : '   ← 没有布通'));
    }
    console.log('\n提示：用 --doc <uuid> 指定某一块导出 IR；不带 --doc 时自动取规模最大的一块。');
    return 0;
  }

  const doc = pickBoardDoc(proj.docs, a.doc ? String(a.doc) : undefined);
  if (!doc) {
    const deleted = listBoards(proj.docs).some(b => b.deleted && (!a.doc || b.uuid === String(a.doc)));
    console.error(deleted ? '匹配的 PCB 文档已删除，不能作为现行板导入。' :
      a.doc ? '工程里没有与指定板号匹配的 PCB 文档' : '工程里没有 PCB 文档');
    return 3;
  }

  const t0 = Date.now();
  const arcSense = a['arc-sense'] ? (Number(a['arc-sense']) >= 0 ? 1 : -1) : 1;
  const opts = {
    project: proj.title,
    arcSense,
    searchTransform: a['no-transform-search'] ? false : true,
  };
  let board;
  try {
    if(a.netlist) {
      opts.proof=JSON.parse(readFileSync(a.netlist,'utf8'));
      opts.sourceSha256=createHash('sha256').update(readFileSync(file)).digest('hex');
      if(!opts.proof) throw new Error('缺少网表凭据');
    }
    board=(a['raw-bindings'] ? docToBoard(doc,docsByUuid,opts)
      : linkedBoard(doc,proj.docs,docsByUuid,opts)).board;
  } catch(e) { console.error('关联失败：'+e.message); return 3; }
  annotateProjectBoard(board, proj);
  board.exportMeta.pcbOnlyComponents = pcbOnlyComponents(board, proj.docs);
  board.exportMeta.componentFootprints = componentFootprintNames(board, docsByUuid);
  const ms = Date.now() - t0;

  const errs = validateIR(board);
  if (errs.length) {
    console.error('IR 校验未通过：');
    for (const e of errs) console.error('  - ' + e);
    return 4;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(board, null, 1), 'utf8');

  const stats = boardStats(board);
  const m = board.exportMeta;

  if (asJson) {
    console.log(JSON.stringify({ out: outPath, docUuid: doc.uuid, stats, exportMeta: m, badLines, ms }, null, 2));
    return 0;
  }

  console.log(`IR 已写出：${outPath}（${ms} ms，纯离线）`);
  console.log(`  工程      ${board.project}`);
  console.log(`  PCB 文档  ${doc.uuid}`);
  console.log(`  板框面积  ${stats.boardAreaMm2} mm²   包围盒 ${stats.bbox ? `${stats.bbox.minX.toFixed(1)},${stats.bbox.minY.toFixed(1)} → ${stats.bbox.maxX.toFixed(1)},${stats.bbox.maxY.toFixed(1)}` : 'n/a'}`);
  console.log(`  层        ${stats.layerCount}（铜层 ${stats.copperLayers}：${m.copperLayers.join('/')}）`);
  console.log(`  网络      ${stats.nets}   图元 ${stats.prims}（${Object.entries(stats.byKind).map(([k, v]) => `${k}=${v}`).join(' ')}）`);
  console.log(`  器件      ${m.instance.components}（有封装 ${m.instance.componentsWithFootprint}，缺封装文档 ${m.instance.missingFootprintDocs}`
    + (m.instance.componentsNoFootprintAttr ? `，**无 Footprint 属性 ${m.instance.componentsNoFootprintAttr}**` : '') + '）');
  // 焊盘覆盖率（F61）：焊盘数必须与"声明了多少个"一起出现，否则读者会把 5052 当成这块板的全部焊盘
  console.log(`  焊盘实例  ${m.instance.padInstances} / 声明 ${m.instance.padBindings}`
    + `（覆盖率 ${m.instance.padCoverage === null ? 'n/a' : (m.instance.padCoverage * 100).toFixed(1) + '%'}）`
    + `  无网络 ${m.instance.padInstanceNoNet}，特殊焊盘 ${m.instance.specialPads}`);
  console.log(`  覆铜      ${m.pours.pours} 块 → 填充多边形 ${m.pours.rings} 片（无结果 ${m.pours.empty}）`);
  console.log(`  弧走线    离散成 ${m.arcTrackSegments} 段 capsule（圆弧旋向 ${m.arcSense > 0 ? '+' : '-'}，由 F20 实验定）`);
  if (m.planes) console.log(`  内电层    ${m.planes.modeled} 块保存铜形，${m.planes.holes} 个避空孔，待核 ${m.planes.pendingLayers.length} 层`);
  if (m.teardropsModeled) console.log(`  泪滴补铜  ${m.teardropsModeled} 个独立区域`);
  if (m.pours.strokePaths) console.log(`  覆铜描边  ${m.pours.strokes} 条记录，${m.pours.strokePaths} 条独立路径`);
  if (m.nonCopperFills?.length) console.log(`  非铜填充  ${m.nonCopperFills.length} 条，来源见 exportMeta.nonCopperFills`);
  if (m.offBoard?.pads) {
    console.log(`  板框外    焊盘 ${m.offBoard.pads} 个（板级 ${m.offBoard.bySource.PAD} / 器件 ${m.offBoard.bySource.COMPONENT}）` +
      (m.offBoard.components.length ? `：${m.offBoard.components.map((c) => `${c.designator}(${c.net || '无网'})`).join(' ')}` : ''));
  }
  // 未识别记号不在这里另起一行：`m.warnings` 里那条带计数与"铜没进 IR"的说明更完整，
  // 两处各说一遍只会让人以为其中一条是另一条的补充。
  if (m.transformSearch) {
    const s = m.transformSearch;
    console.log(`  器件变换  ${m.transform.rotSign > 0 ? '角度取正' : '角度取负'} + 底层镜像${m.transform.mirror === 'none' ? '（无）' : m.transform.mirror + '轴'}` +
      `  置信 ${s.confident ? '是' : '否'}（顶层 ${s.topComponents} 个 / 底层 ${s.bottomComponents} 个）`);
    if (s.stage1.length) {
      console.log('    旋转旋向（只用顶层器件）: ' + s.stage1.map((x) => `${x.h.rotSign > 0 ? '+' : '-'}→${(x.score * 100).toFixed(1)}%`).join('  ') +
        `   领先 ${(s.margin1 * 100).toFixed(1)}%   在板框内 ${s.stage1[0].inside === null ? 'n/a（无板框）' : (s.stage1[0].inside * 100).toFixed(1) + '%'}`);
    }
    if (s.stage2.length) {
      console.log('    镜像轴（只用底层器件）:   ' + s.stage2.map((x) => `${x.h.mirror}→${(x.score * 100).toFixed(1)}%`).join('  ') +
        `   领先 ${(s.margin2 * 100).toFixed(1)}%${s.mirrorDecisive ? '' : '（并列：对称封装上 y 与 none 落点相同）'}`);
    }
  }
  for (const w of m.warnings) console.log('  warn: ' + w);
  return 0;
}
