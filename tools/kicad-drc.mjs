#!/usr/bin/env node
/**
 * KiCad DRC 逐对象对账。0 表示已完成，1 表示接触或间距门禁有分歧，
 * 2 表示输入、采集、输出失败或严格核对不完整（含原理图网络冲突）。未连接按网络定性对照，不计入门禁。
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { parseArgs } from 'node:util';

import { footprintWarning } from '../src/verdict/kicadContacts.js';
import { canWriteOutputs } from '../src/cli/output.js';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { sweepClearance } from '../src/verdict/sweep.js';
import { applyNcReview, ncReviewNote } from '../src/cli/ncReview.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { compareWithKiCadDrc, summarizeComparison, DEFAULT_ASSUMED_CLEARANCE_MM } from '../src/evidence/drcCompare.js';
import { checkSchematic, exportSchematic, schematicTree } from './lib/kicad-schematic.mjs';
import { checkProjectSnapshot, contactSettings, drcArgs, projectInputs, projectSnapshot, resolveKicadCli, validateDrcReport } from './lib/kicad-cli.mjs';

const usage = '用法: node tools/kicad-drc.mjs <board.kicad_pcb> [--required 0.2] [--json out.json] [--nc-review 端子.json]\n'
  + '      [--all-track-errors] [--schematic-parity] [--keep-report] [--severity all|error] [--fail-on-mismatch]\n'
  + '      回放改用 --report drc.json [--receipt receipt.json]，不能事后增报走线。\n'
  + '      --all-track-errors 要求 KiCad 报告更多走线问题，仍须留意报告条数限制。\n'
  + '      --schematic-parity 使用同名 .kicad_sch 并导出网表，保留时与凭据一同归档。\n'
  + '      门禁默认要求报告包含 error 和 warning。仅核对错误时显式指定 --severity error。';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function readReport(file, board, boardHash) {
  let bytes, report;
  try {
    bytes = readFileSync(file);
    report = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`无法读取 KiCad 报告 ${file}：${error.message}`);
  }
  const parsed = validateDrcReport(report, basename(board));
  const identity = { id: basename(board, '.kicad_pcb'), sha256: boardHash,
    version: parsed.kicadVersion, drcSha256: sha256(bytes) };
  return { parsed, identity };
}

// 记录和核对实际采集口径。回放时的 --severity error 只缩小对账范围，不能改变原始凭据。
function captureInfo(mode, parsed, identity, args) {
  if (!args && mode === 'unverified') return { mode, ...identity, args: null, allTrackErrors: null, schematicParity: null };
  const allTrackErrors = Array.isArray(args) && args.includes('--all-track-errors');
  const errorsOnly = Array.isArray(args) && args.includes('--severity-error');
  const schematicParity = Array.isArray(args) && args.includes('--schematic-parity');
  const expected = drcArgs(errorsOnly ? 'error' : 'all', allTrackErrors, schematicParity);
  if (JSON.stringify(args) !== JSON.stringify(expected)) throw new Error('不支持的采集凭据参数');
  if (parsed.units !== 'mm') throw new Error('报告与采集参数 --units mm 不符');
  const range = parsed.includedSeverities;
  if (range.length && (errorsOnly ? range.some(s => s !== 'error') : !range.includes('warning'))) {
    throw new Error('报告的 error / warning 范围与采集参数不符');
  }
  if (schematicParity && (!parsed.hasParitySection || parsed.ignoredChecks.some(c => c.key === 'net_conflict'))) {
    throw new Error('缺少 schematic_parity 或已忽略 net_conflict，无法核对原理图网络。没进 IR，不是没有。');
  }
  return { mode, ...identity, args, allTrackErrors, schematicParity };
}

function replay(board, boardHash, report, receipt) {
  const { parsed, identity } = readReport(report, board, boardHash);
  if (!receipt) return { parsed, capture: captureInfo('unverified', parsed, identity, null) };
  let proof;
  try {
    proof = JSON.parse(readFileSync(receipt, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`无法读取采集凭据 ${receipt}：${error.message}`);
  }
  for (const [field, value] of Object.entries(identity)) {
    if (value !== proof?.[field]) throw new Error(`采集凭据 ${field} 与当前板、报告或 KiCad 版本不符`);
  }
  const snapshot = checkProjectSnapshot(board, proof);
  const capture = { ...captureInfo('receipt', parsed, identity, proof.args), ...snapshot };
  if (!capture.schematicParity) {
    if (proof.schematic !== undefined) throw new Error('原理图凭据与采集参数不符');
    return { parsed, capture };
  }
  if (!snapshot) throw new Error('原理图核对缺少同版工程凭据');
  const netlist = checkSchematic(board, dirname(resolve(receipt)), proof.schematic);
  capture.schematic = netlist.proof;
  return { parsed, capture, netlist };
}

function collect(cli, board, boardHash, args, keepReport, tree) {
  const snapshot = projectSnapshot(board);
  const tmp = mkdtempSync(join(tmpdir(), 'cl-kicad-drc-'));
  const file = join(tmp, 'drc.json');
  try {
    const netlist = tree && exportSchematic(cli, tree, tmp);
    try {
      execFileSync(cli, [...args, '--output', file, resolve(board)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
    } catch (error) {
      // 这里没有传 --exit-code-violations。非零退出留下的报告也不能充当已完成结果。
      const detail = String(error.stderr || error.message).trim().slice(-500);
      throw new Error(`kicad-cli 执行失败（${error.status ?? error.code ?? error.signal}）：${detail}`);
    }
    if (!existsSync(file)) throw new Error('kicad-cli 没有生成报告');
    if (sha256(readFileSync(board)) !== boardHash) throw new Error('采集期间板文件发生变化，请重新采集');
    const { parsed, identity } = readReport(file, board, boardHash);
    checkProjectSnapshot(board, snapshot);
    if (netlist) {
      checkSchematic(board, tmp, netlist.proof);
      snapshot.schematic = netlist.proof;
    }
    const capture = { ...captureInfo('live', parsed, identity, args), ...snapshot };
    if (keepReport) {
      const receipt = join(tmp, 'receipt.json');
      writeFileSync(receipt, JSON.stringify({ ...identity, ...snapshot, at: new Date().toISOString(), args }, null, 2) + '\n', { flag: 'wx' });
      capture.files = { report: file, receipt };
      if (netlist) {
        capture.files.netlist = join(tmp, 'netlist.net');
        console.log('原理图导出网表保留在：' + capture.files.netlist);
      }
      console.log(`采集凭据保留在：${receipt}`);
    }
    return { parsed, capture, netlist };
  } finally {
    if (keepReport && existsSync(file)) console.log(`KiCad 原始报告保留在：${file}`);
    else rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const { values: a, positionals, tokens } = parseArgs({
    allowPositionals: true, tokens: true,
    options: {
      required: { type: 'string' }, json: { type: 'string' }, report: { type: 'string' }, severity: { type: 'string' },
      'nc-review': { type: 'string' }, receipt: { type: 'string' }, 'all-track-errors': { type: 'boolean' }, 'schematic-parity': { type: 'boolean' },
      'keep-report': { type: 'boolean' }, 'fail-on-mismatch': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (a.help) { console.log(usage); return 0; }
  const seen = new Set();
  for (const t of tokens) {
    if (t.kind !== 'option') continue;
    if (seen.has(t.name)) throw new Error(`参数 --${t.name} 重复`);
    if (t.value !== undefined && !t.value.trim()) throw new Error(`参数 --${t.name} 不能为空`);
    seen.add(t.name);
  }
  const [board] = positionals;
  if (positionals.length !== 1 || !board.trim()) throw new Error(usage);
  if (a.report && a['keep-report']) throw new Error('--report 和 --keep-report 不能同时使用');
  if (a.report && a['all-track-errors']) throw new Error('--all-track-errors 只用于现场采集，不能与 --report 同用');
  if (a.report && a['schematic-parity']) throw new Error('--schematic-parity 只用于现场采集，不能与 --report 同用');
  if (a.receipt && !a.report) throw new Error('--receipt 需要同时指定 --report');
  const requiredMm = Number(a.required ?? DEFAULT_ASSUMED_CLEARANCE_MM);
  if (!Number.isFinite(requiredMm) || requiredMm <= 0 || !['all', 'error'].includes(a.severity ?? 'all')) {
    throw new Error('要求值应为正数，严重级别仅支持 all 或 error');
  }
  if (a.json) {
    const inputs = projectInputs(board).flatMap(f => f.ext === '.kicad_pro'
      ? [f.path, ...['.kicad_sch','.sch','.net'].map(ext => f.path.slice(0, -f.ext.length) + ext)] : [f.path]);
    if (a.report) inputs.push(join(dirname(resolve(a.report)), 'netlist.net'));
    if (!canWriteOutputs([board, a.report, a.receipt, a['nc-review'], ...inputs], a.json)) return 2;
  }

  const bytes = readFileSync(board), boardHash = sha256(bytes);
  // 在扫描全板前先拒绝错版输入，尤其是有大量覆铜的板。
  const replayed = a.report && replay(board, boardHash, a.report, a.receipt);
  const tree = a['schematic-parity'] ? schematicTree(board) : null;
  if (!canWriteOutputs([...(tree?.paths ?? []), ...(replayed?.netlist?.inputs ?? [])], a.json)) return 2;
  const { ir, stats, warnings } = kicadPcbToIr(bytes.toString('utf8'), {
    project: basename(board, '.kicad_pcb'), withReferences:true, reviewCopper:true,
  });
  const sweep = sweepClearance(ir, { requiredByNetPair: new Map() }, { assumedRequiredMm: requiredMm });
  if (!ir.layers.some(l => l.kind === 'copper') || sweep.stats.realized <= sweep.stats.unresolvedPrims) {
    throw new Error('没有可对账的铜层或有效图元。没进 IR，不是没有。' + warnings.join('；'));
  }

  const cli = a.report ? '(replay)' : resolveKicadCli();
  const { parsed, capture, netlist } = replayed ||
    collect(cli, board, boardHash, drcArgs(a.severity ?? 'all', a['all-track-errors'], !!tree), a['keep-report'], tree);
  if (capture.mode === 'unverified') warnings.push('回放按板文件名核对来源，不能证明板文件、工程规则与报告属于同一版本。未提供采集凭据，走线参数未知。');
  if (capture.mode === 'receipt') {
    warnings.push('已核对凭据中的板与报告哈希、KiCad 版本及采集参数格式。凭据来源仍需确认。');
    if (!capture.projectFiles) warnings.push('旧凭据未记录相邻工程和规则文件，无法确认采集环境。');
  }
  if (capture.projectFiles?.length) {
    warnings.push('相邻工程或规则文件 ' + capture.projectFiles.map(f => f.name).join('、') +
      '。铜账使用统一假设间距，没有套用这些文件中的规则。');
  }
  if (capture.allTrackErrors === false) warnings.push('原报告未使用 --all-track-errors，可能少报同一走线上的其他问题。需要时加该参数重新采集。');
  if (!parsed.includedSeverities.length) {
    if (a['fail-on-mismatch'] || a.severity) throw new Error('旧版报告未声明严重级别范围，无法按指定口径执行门禁');
    warnings.push('旧版报告未声明严重级别范围，仅按已有记录对照。');
  } else if (a.severity === 'error') {
    parsed.violations = parsed.violations.filter(v => v.severity === 'error');
    parsed.unconnected = parsed.unconnected.filter(v => v.severity === 'error');
    parsed.schematicParity = parsed.schematicParity.filter(v => v.severity === 'error');
    parsed.includedSeverities = ['error'];
    warnings.push('已指定 --severity error，仅核对错误级别，不含警告。');
  } else if (!parsed.includedSeverities.includes('warning')) {
    if (!a.report || a.severity === 'all' || a['fail-on-mismatch']) {
      throw new Error('报告未包含 warning，无法执行完整对照。仅核对错误时请显式指定 --severity error');
    }
    warnings.push('回放报告未包含 warning，无法检查警告级别的分歧。');
  }
  ir.import.boardSha256 = boardHash;
  const conn = buildConnectivity(ir, { topN: 999 });
  applyNcReview(ir,conn,a['nc-review']);
  const settings = contactSettings(board, capture);
  capture.exclusionSource = settings.state;
  const cmp = compareWithKiCadDrc(parsed, { sweep, conn, ir, assumedRequiredMm: requiredMm, contactSettings: settings });
  if (conn.ncReview) {
    warnings.push(ncReviewNote(conn.ncReview));
    const confirmed=new Map();
    for (const g of conn.contactReview.terminals) {
      if (g.decision==='same-terminal') for (const uid of g.uids) confirmed.set(uid,g);
    }
    for (const row of cmp.contactReview.rows) {
      const group=confirmed.get(row.aUid);
      if (row.kind==='ncPad' && group && confirmed.get(row.bUid)===group) row.decision=group.decision;
    }
  }
  const parity = cmp.schematicParity;
  if (cmp.padstack.rows.length || cmp.padstack.reported) {
    for (const r of cmp.padstack.rows.slice(0,12)) {
      const via=r.boardComponents.length>1?'板上仍分离':'整板几何有连接';
      const native=r.index===null?'无唯一原生对应':'violations['+r.index+']';
      warnings.push(`${r.ref??'?'}.${r.pin} 焊盘内 ${r.pieces.length} 块铜，最小间距 ${r.gapMm} mm，${via}，${native}。查看 cmp.padstack。`);
    }
    if (cmp.padstack.unlocated.length) warnings.push(`另有 ${cmp.padstack.unlocated.length} 条 padstack_invalid 未关联到唯一分离焊盘，请查原生报告。`);
  }
  if (netlist) {
    for (const { pad } of parity.rows) {
      if (pad) pad.schematicNet = netlist.netFor(pad.ref, pad.pin);
    }
  }
  if (parity.reported) {
    warnings.push(`原理图一致性记录 ${parity.reported} 条，已排除 ${parity.excluded} 条。未排除网络冲突 ${parity.netConflicts} 条，` +
      `其中 ${parity.unlocated} 条无法唯一定位到焊盘。见 cmp.schematicParity。`);
    const source = items => items.map(it => it.description || it.uuid).filter(Boolean).join('、');
    for (const {index,items,description} of parity.excludedRows.slice(0,8)) {
      warnings.push(`schematic_parity[${index}] 本次报告已排除网络冲突，${source(items)}，${description || 'net_conflict'}。`);
    }
    for (const {index,pad,items,description,relatedKeys} of parity.rows.slice(0,8)) {
      const point = pad ? `${pad.ref ?? '?'}.${pad.pin ?? '?'} #${pad.uid}` : '未定位' + (source(items) ? '（' + source(items) + '）' : '');
      const nets = pad && netlist ? `，板上 ${pad.net ?? '?'}，网表 ${pad.schematicNet ?? '无法唯一定位'}` : '';
      warnings.push(`schematic_parity[${index}] ${point}${nets}，${description || 'net_conflict'}` +
        (relatedKeys?.length ? '。关联复核对象，请先确认引脚用途和网络归属。' : '。'));
    }
  } else {
    warnings.push(netlist ? '已核对原理图文件和导出网表，本次范围内未返回一致性判词。仍须检查规则、排除和引脚覆盖。'
      : '本次范围没有原理图一致性记录，空数组不能证明做过原理图核对。');
  }
  const exclusions = cmp.contactExclusions;
  if (['unreadable','ambiguous','unavailable'].includes(settings.state) || exclusions.unparsed) {
    warnings.push(`工程保存的排除项未完整读取（${settings.state}，格式不支持 ${exclusions.unparsed} 条）。没进 IR，不是没有。`);
  }
  if (exclusions.reported) warnings.push(
    `本次原生报告标为排除的接触 ${exclusions.reported} 条，其中 ${exclusions.unlocated} 条无法唯一关联扫描对象。仍保留铜账判词。`);
  const related = exclusions.rows;
  if (related.length) {
    warnings.push('工程中保存的排除项与本次实际排除分列，阻焊桥条目不豁免铜接触。查 cmp.contactExclusions。');
    const byUid = new Map(ir.prims.map(p => [p.uid,p]));
    const label = uid => {
      const item = byUid.get(uid);
      return item.raw?.designator && item.padNumber ? `${item.raw.designator}.${item.padNumber}` : `#${uid}`;
    };
    for (const row of related.slice(0,8)) {
      const notes = [];
      if (row.project.length) notes.push('工程存有接触排除项');
      if (row.mask.length) notes.push('工程存有阻焊桥排除项');
      if (row.report.some(r => r.excluded)) notes.push('本次报告标为已排除');
      if (row.report.some(r => !r.excluded)) notes.push('本次有未排除接触');
      if (!row.report.length) notes.push('本次范围内未关联到接触判词');
      warnings.push(`${label(row.aUid)} × ${label(row.bUid)}，${notes.join('，')}。`);
    }
  }
  if (cmp.pendingPour.some(p => p.relatedClearance.length)) {
    warnings.push('未确认填充的对象对在原生间距判词中也有记录，见 cmp.pendingPour 的 relatedClearance。两轴分列保留。');
  }
  const tieCount = cmp.unmatchedContactDetails.filter(p=>p.declaredTie).length;
  const relatedCount = cmp.unmatchedContactDetails.filter(p=>p.relatedTies?.length).length;
  const pinCount = cmp.unmatchedContactDetails.filter(p=>p.samePin).length;
  if (tieCount) warnings.push(`单方接触中有 ${tieCount} 对位于同一封装声明的网络桥内。保留分歧，未自动豁免。`);
  if (relatedCount) warnings.push(`${relatedCount} 对接触涉及网络桥焊盘，外部铜与同组其他脚同网。需核对接触范围，未自动豁免。`);
  if (pinCount) {
    const known=cmp.contactReview.rows.filter(r=>r.decision==='same-terminal').length;
    warnings.push(`${pinCount} 对同封装同脚号焊盘标有不同网络。`+
      (known ? `其中 ${known} 对已按同一端子复核，保留原始分歧。` : '请核对脚号和网表，未自动合并。'));
  }
  if (cmp.bridgePadChecks.length) {
    const n=cmp.bridgePadChecks.filter(p=>p.matched).length;
    warnings.push(`桥外焊盘接触 ${cmp.bridgePadChecks.length} 对，含严格匹配 ${n} 对。样板实验中曾仅交换两端 UUID 就改变原生告警。请按板上铜形与桥接意图复核，见 cmp.bridgePadChecks。`);
  }
  const beyond=cmp.bridgePadChecks.filter(p=>p.outsideGraphic);
  if (beyond.length) {
    const matched=beyond.filter(p=>p.matched).length;
    warnings.push(`有 ${beyond.length} 对焊盘在桥接图形外仍有公共铜，其中 ${matched} 对已严格匹配。查 cmp.bridgePadChecks 的 outsideGraphic 坐标，图形边界不代表设计许可范围。`);
  }
  if (cmp.objectConflicts.length) warnings.push(`${cmp.objectConflicts.length} 条 UUID 对存在层或坐标冲突，已拒绝严格配对。请核对输入版本与 cmp.objectConflicts。`);
  for (const {net,uid} of cmp.isolatedCopper.candidates.slice(0, 8)) {
    warnings.push(`网络 ${net} 的图元 #${uid} 与原生孤立覆铜警告指向同一区域。核对实际铜层，原生警告可能未指定层。详见 cmp.isolatedCopper。`);
  }
  const artNote=footprintWarning(cmp.footprintCopper);
  if (artNote) warnings.push(artNote);

  console.log(`KiCad DRC 对账：${basename(board)}`);
  console.log(`  kicad-cli    ${cli}`);
  console.log('  工程记录     ' + (capture.projectFiles ? '同名工程或规则文件 ' + capture.projectFiles.length + ' 份' : '未知'));
  console.log('  原理图采集   ' + (netlist
    ? `--schematic-parity，图纸 ${netlist.proof.files.length} 份，网表元件 ${netlist.proof.components} 个 / 网络 ${netlist.proof.nets} 个`
    : capture.schematicParity === null ? '无凭据，参数未知' : '未指定 --schematic-parity'));
  console.log('  走线采集     ' + (capture.allTrackErrors === null ? '未知' :
    capture.allTrackErrors ? '--all-track-errors' : 'KiCad 默认'));
  console.log(`  报告         KiCad ${parsed.kicadVersion || '?'}，单位 ${parsed.units}`
    + `，severity ${parsed.includedSeverities.join('/') || '?'}`
    + `，违例 ${parsed.violations.length} 条 / 未连接 ${parsed.unconnected.length} 条`);
  console.log(`  我方         IR 图元 ${ir.prims.length}（焊盘 ${stats.padsModeled}/${stats.pads}）`
    + `，全板扫描 已判接触 ${sweep.counts.contact} / 违规 ${sweep.counts.violation} / 未裁定 ${sweep.counts.unresolved}`);
  console.log(`  扫描范围     未实化 ${sweep.stats.unrealized} / 误差界未知 ${sweep.stats.unresolvedPrims}`
    + ` / 未建模铜图形 ${stats.copperGraphics.total} / 未填充区域 ${stats.zonesWithoutFill}`);
  for (const warning of warnings) console.log('  复核提示     ' + warning);
  if (parsed.unknown.length) console.log(`  报告里认不出的字段  ${parsed.unknown.join('；')}`);
  for (const line of summarizeComparison(cmp)) console.log(`  ${line}`);
  const c = cmp.contactReview.counts;
  if (c.total) console.log(`  单方接触复核 ${c.total} 条，桥内 ${c.netTie}，桥外 ${c.tieNeighbor}，同脚号 NC ${c.ncPad}，填充待核 ${c.pendingPour}，封装图形 UUID ${c.graphicUuid} / 位置 ${c.graphicPosition}，无充分线索 ${c.unknown}。均未豁免。`);
  if (Object.keys(cmp.outOfScope).length) {
    console.log(`  不在对账口径内的 KiCad 判词  ${Object.entries(cmp.outOfScope).map(([k, n]) => `${k}×${n}`).join(' ')}`);
  }
  if (cmp.contact.onlyKiCad.length) {
    console.log('  原生接触中未在有网名扫描直接配对的对象，另查封装图形：');
    for (const o of cmp.contact.onlyKiCad.slice(0, 8)) console.log(`    ${o.type} ${o.key} ${o.description}`);
  }
  if (cmp.clearance.onlyOurs.length) {
    console.log(`  只有我们报的间距违规 ${cmp.clearance.onlyOurs.length} 对`
      + `（需核对规则、排除项和报告完整性），按 --required=${requiredMm} 口径`);
  }
  console.log('  假设：' + cmp.assumptions[0]);
  if (cmp.unconnected.onlyKiCad.length) {
    console.log(`  只有 KiCad 判未连接的网络（前 10）：${cmp.unconnected.onlyKiCad.slice(0, 10).join(' ')}`);
  }

  if (a.json) {
    mkdirSync(dirname(resolve(a.json)), { recursive: true });
    writeFileSync(a.json, JSON.stringify({
      board, cli, capture, requiredMm, stats, warnings, sweep: { counts: sweep.counts, stats: sweep.stats },
      conn: { summary: conn.summary, ncReview: conn.ncReview }, cmp,
    }, null, 1), 'utf8');
    console.log(`  对账明细已写出：${a.json}`);
  }

  if (a['fail-on-mismatch'] && parity.netConflicts) {
    console.error('原生报告存在未排除的原理图网络冲突。请先核对网络归属，不能仅凭 PCB 的几何结果放行。');
    return 2;
  }
  if (a['fail-on-mismatch'] && cmp.reportLimits?.length) {
    console.error('引擎报告可能受限，不能据此判定门禁。' + cmp.reportLimits.map(r => r.message).join('；'));
    return 2;
  }
  if (a['fail-on-mismatch'] && (conn.summary.splitPads || cmp.padstack.reported)) {
    console.error('自定义焊盘铜块分离或存在未排除的原生焊盘堆叠错误，请核对封装几何与制造输出。');
    return 2;
  }
  if (a['fail-on-mismatch'] && conn.summary.multiNetGraphics) {
    console.error('封装铜图形接触多个网络，缺少同组桥脚证据，严格检查不完整。请核对制造铜层。');
    return 2;
  }
  if (a['fail-on-mismatch'] && conn.summary.unnamedPadContacts) {
    console.error('封装铜接触有脚号的无网名焊盘，严格检查不完整。请核对网名和封装意图。');
    return 2;
  }
  if (a['fail-on-mismatch'] && cmp.pendingPour.length) {
    console.error('覆铜填充状态未确认，严格检查不完整。原始几何记录已保留。');
    return 2;
  }
  const mismatch = [cmp.contact, cmp.clearance].reduce((n, c) =>
    n + c.onlyKiCad.length + c.onlyOurs.length + c.ourWithoutUuid + c.kicadUnpaired, 0);
  if (a['fail-on-mismatch'] && mismatch > 0) {
    console.error(`接触和间距有 ${mismatch} 条单方报告或未配对记录（--fail-on-mismatch）`);
    return 1;
  }
  console.log('（对账跑完了。分歧数在上面——**不是"通过"**。）');
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`KiCad DRC 对账未完成：${error.message}（退出码 2，未检查）`);
  process.exitCode = 2;
}
