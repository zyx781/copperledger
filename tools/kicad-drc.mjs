#!/usr/bin/env node
/**
 * KiCad DRC 逐对象对账。0 表示已完成，1 表示接触或间距门禁有分歧，
 * 2 表示参数、输入、采集或输出失败。未连接按网络定性对照，不计入门禁。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename, parse } from 'node:path';
import { parseArgs } from 'node:util';

import { footprintWarning } from '../src/verdict/kicadContacts.js';
import { canWriteOutputs } from '../src/cli/output.js';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { sweepClearance } from '../src/verdict/sweep.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { compareWithKiCadDrc, summarizeComparison, DEFAULT_ASSUMED_CLEARANCE_MM } from '../src/evidence/drcCompare.js';
import { resolveKicadCli, validateDrcReport } from './lib/kicad-cli.mjs';

const usage = '用法: node tools/kicad-drc.mjs <board.kicad_pcb> [--required 0.2] [--json out.json]\n'
  + '      [--report drc.json | --keep-report] [--severity all|error] [--fail-on-mismatch]\n'
  + '      门禁默认要求报告包含 error 和 warning。仅核对错误时显式指定 --severity error。';

// 现场 DRC 会读取同名工程和规则。回放也不应覆盖这些文件或其文件别名。
function projectInputs(board) {
  const paths = new Set([resolve(board), realpathSync.native(board)]);
  return [...paths].flatMap(path => {
    const { dir, name } = parse(path);
    return ['.kicad_pro', '.kicad_dru', '.kicad_prl', '.pro'].map(ext => join(dir, name + ext));
  });
}

function readReport(file, board) {
  let report;
  try {
    report = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`无法读取 KiCad 报告 ${file}：${error.message}`);
  }
  return validateDrcReport(report, basename(board));
}

function collect(cli, board, severity, keepReport) {
  const tmp = mkdtempSync(join(tmpdir(), 'cl-kicad-drc-'));
  const file = join(tmp, 'drc.json');
  try {
    const args = ['pcb', 'drc', '--format', 'json', '--output', file, '--units', 'mm', '--severity-' + severity, resolve(board)];
    try {
      execFileSync(cli, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
    } catch (error) {
      // 这里没有传 --exit-code-violations。非零退出留下的报告也不能充当已完成结果。
      const detail = String(error.stderr || error.message).trim().slice(-500);
      throw new Error(`kicad-cli 执行失败（${error.status ?? error.code ?? error.signal}）：${detail}`);
    }
    if (!existsSync(file)) throw new Error('kicad-cli 没有生成报告');
    const parsed = readReport(file, board);
    if (parsed.units !== 'mm') throw new Error('kicad-cli 报告与采集参数 --units mm 不符');
    return parsed;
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
  const requiredMm = Number(a.required ?? DEFAULT_ASSUMED_CLEARANCE_MM);
  if (!Number.isFinite(requiredMm) || requiredMm <= 0 || !['all', 'error'].includes(a.severity ?? 'all')) {
    throw new Error('要求值应为正数，严重级别仅支持 all 或 error');
  }
  if (a.json && !canWriteOutputs([board, a.report, ...projectInputs(board)], a.json)) return 2;

  const { ir, stats, warnings } = kicadPcbToIr(readFileSync(board, 'utf8'), {
    project: basename(board, '.kicad_pcb'), withReferences:true, reviewCopper:true,
  });
  const sweep = sweepClearance(ir, { requiredByNetPair: new Map() }, { assumedRequiredMm: requiredMm });
  if (!ir.layers.some(l => l.kind === 'copper') || sweep.stats.realized <= sweep.stats.unresolvedPrims) {
    throw new Error('没有可对账的铜层或有效图元。没进 IR，不是没有。' + warnings.join('；'));
  }

  const cli = a.report ? '(replay)' : resolveKicadCli();
  const parsed = a.report ? readReport(a.report, board) : collect(cli, board, a.severity ?? 'all', a['keep-report']);
  if (a.report) warnings.push('回放按板文件名核对来源，不能证明板文件、工程规则与报告属于同一版本。');
  if (!parsed.includedSeverities.length) {
    if (a['fail-on-mismatch'] || a.severity) throw new Error('旧版报告未声明严重级别范围，无法按指定口径执行门禁');
    warnings.push('旧版报告未声明严重级别范围，仅按已有记录对照。');
  } else if (a.severity === 'error') {
    parsed.violations = parsed.violations.filter(v => v.severity === 'error');
    parsed.unconnected = parsed.unconnected.filter(v => v.severity === 'error');
    parsed.includedSeverities = ['error'];
    warnings.push('已指定 --severity error，仅核对错误级别，不含警告。');
  } else if (!parsed.includedSeverities.includes('warning')) {
    if (!a.report || a.severity === 'all' || a['fail-on-mismatch']) {
      throw new Error('报告未包含 warning，无法执行完整对照。仅核对错误时请显式指定 --severity error');
    }
    warnings.push('回放报告未包含 warning，无法检查警告级别的分歧。');
  }
  const conn = buildConnectivity(ir, { topN: 999 });
  const cmp = compareWithKiCadDrc(parsed, { sweep, conn, ir, assumedRequiredMm: requiredMm });
  if (cmp.pendingPour.some(p => p.relatedClearance.length)) {
    warnings.push('未确认填充的对象对在原生间距判词中也有记录，见 cmp.pendingPour 的 relatedClearance。两轴分列保留。');
  }
  const tieCount = cmp.unmatchedContactDetails.filter(p=>p.declaredTie).length;
  const relatedCount = cmp.unmatchedContactDetails.filter(p=>p.relatedTies?.length).length;
  const pinCount = cmp.unmatchedContactDetails.filter(p=>p.samePin).length;
  if (tieCount) warnings.push(`单方接触中有 ${tieCount} 对位于同一封装声明的网络桥内。保留分歧，未自动豁免。`);
  if (relatedCount) warnings.push(`${relatedCount} 对接触涉及网络桥焊盘，外部铜与同组其他脚同网。需核对接触范围，未自动豁免。`);
  if (pinCount) warnings.push(`${pinCount} 对同封装同脚号焊盘标有不同网络。请核对脚号和网表，未自动合并。`);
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
      board, cli, requiredMm, stats, warnings, sweep: { counts: sweep.counts, stats: sweep.stats },
      conn: { summary: conn.summary }, cmp,
    }, null, 1), 'utf8');
    console.log(`  对账明细已写出：${a.json}`);
  }

  if (a['fail-on-mismatch'] && cmp.reportLimits?.length) {
    console.error('引擎报告可能受限，不能据此判定门禁。' + cmp.reportLimits.map(r => r.message).join('；'));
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
