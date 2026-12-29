#!/usr/bin/env node
// 直接在源码树或独立技能包内运行，所有用户路径均以调用目录为准。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../../..');
const bundle = join(here, 'runtime');
const root = !existsSync(bundle) && join(source, 'skills', 'copperledger', 'scripts') === here
  ? source : bundle;
const cli = join(root, 'bin', 'copperledger.js');
const cases = join(root, 'cases');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const usage = 'review <板.epro2|板.epru|板.kicad_pcb|ir.json> [--doc UUID] [--drc 嘉立创判词.json] [--nc-review 端子.json] [--responses 回执.json] [--out 新目录]，或 review --demo [--out 新目录]';

function run(args, allowed = [0]) {
  const p = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (p.error) throw p.error;
  if (!allowed.includes(p.status)) throw new Error(p.stderr.trim() || p.stdout.trim() || `${args[0]} 未完成`);
  if (p.stderr) process.stderr.write(p.stderr);
  return p.stdout;
}

async function review(args) {
  const { values: opt, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      demo: { type: 'boolean' }, help: { type: 'boolean' },
      drc: { type: 'string' }, responses: { type: 'string' }, 'nc-review': { type: 'string' }, doc: { type: 'string' }, out: { type: 'string' },
    },
  });
  if (opt.help) return console.log(usage);
  if (Object.values(opt).includes('') ||
      (opt.demo ? positionals.length || opt.doc || opt.drc || opt['nc-review'] : positionals.length !== 1)) {
    throw new Error(usage);
  }
  const demo = join(cases, 'case3-seeded');
  const input = opt.demo ? join(demo, 'ir.json') : resolve(positionals[0]);
  const drc = opt.demo ? join(demo, 'drc.json') : opt.drc && resolve(opt.drc);
  const ext = extname(input).toLowerCase();
  const project = ['.epro2', '.epru'].includes(ext);
  if ((!project && !['.json', '.kicad_pcb'].includes(ext)) || (opt.doc && !project)) throw new Error(usage);
  if (!existsSync(input) || (drc && !existsSync(drc))) throw new Error('找不到输入文件，请核对板文件和 DRC 路径。');
  const report = drc && read(drc);
  if (report?.kicad_version !== undefined || report?.unconnected_items !== undefined ||
      (report?.type === 'drc' && report?.source)) {
    throw new Error('KiCad 原生 DRC 请用 kicad-drc "板.kicad_pcb" --report "报告.json"。review --drc 仅接收嘉立创判词。');
  }

  let doc = opt.doc;
  if (project) {
    const { boards: raw, selectableBoards: boards, warnings } = JSON.parse(run(['import', input, '--list', '--json']));
    if (!boards.length) throw new Error('工程中没有带板号的可选 PCB。' + warnings.join(' '));
    if (!doc && boards.length === 1 && raw.every(b => b.deleted || b.uuid)) doc = boards[0].uuid;
    if (!doc || !boards.some(b => b.uuid === doc)) {
      throw new Error(warnings.join(' ') + '请用 --doc 指定板号。可选 PCB ' + boards.map(b => `${b.title || '未命名'} (${b.uuid})`).join('、'));
    }
  }

  // 输出目录只能新建，避免复用旧报告或误覆盖设计文件。
  let out;
  if (opt.out) {
    out = resolve(opt.out);
    mkdirSync(dirname(out), { recursive: true });
    mkdirSync(out);
  } else {
    out = mkdtempSync(resolve('copperledger-'));
  }
  const file = name => join(out, name);
  const ir = ext === '.json' ? input : file('ir.json');
  if (ir !== input) {
    const cmd = project ? ['import', input, '--doc', doc] : ['kicad', input];
    const imported = JSON.parse(run([...cmd, '--out', ir, '--json']));
    writeFileSync(file('import.json'), JSON.stringify(imported, null, 2));
  }
  const board = read(ir);
  if (!Array.isArray(board?.prims) || !board.prims.length) throw new Error('无法复核空板。没进 IR，不是没有。');
  const uuid = board.exportMeta?.docUuid ?? board.exportMeta?.pcb?.uuid;
  const drcId = report?.pcb?.uuid;
  if (drcId && uuid && uuid !== drcId) throw new Error(`PCB 板号不符，IR 为 ${uuid}，DRC 为 ${drcId}。请提供同板同版的报告。`);

  const conn = file('conn.json');
  const verdict = file('verdict.json');
  const html = file('report.html');
  // conn 退出 1 表示有发现，报告仍须交付。其余异常在此停止。
  run(['conn', ir, '--out', conn, ...(opt['nc-review'] ? ['--nc-review',resolve(opt['nc-review'])] : [])], [0, 1]);
  const connectivity=read(conn);
  const {summary,contactReview,pourInteraction,ncReview} = connectivity;
  const outsideGraphic=contactReview?.rows?.filter(r=>r.outsideGraphic).length ?? 0;
  if (!summary.realized) throw new Error('没有可用于重建连通性的图元。没进 IR，不是没有。');
  if (drc) run(['verdict', ir, '--drc', drc, '--out', verdict]);
  const v = drc ? read(verdict) : null;
  run(['report', ir, '--conn', conn, ...(drc ? ['--verdict', verdict] : []), '--out', html]);
  const {writeHandoff}=await import(pathToFileURL(join(root,'src/report/handoff.js')));
  const sheet=file('handoff.html');
  const handoff=writeHandoff({ir:board,conn:connectivity,verdict:v,drc:report},sheet,opt.responses);
  if (handoff.total) {
    const link='<p><a href="handoff.html">打开设计者复核单</a>　待确认 '+handoff.pending+
      ' 项，资料不足 '+handoff.unsure+' 项。填写意见不改变原始检查。</p>';
    writeFileSync(html,readFileSync(html,'utf8').replace('</header>','</header>'+link));
  }
  const result = {
    handoff:{sheet,...handoff},
    demo: !!opt.demo, project: board.project, uuid: uuid ?? null, input, ir, drc: drc ?? null,
    report: html, conn, verdict: v ? verdict : null, connectivity: summary,
    ...(ncReview ? {ncReview} : {}),
    ...(contactReview ? {
      contactReview:contactReview.counts,pendingPourPairs:pourInteraction.pendingPairs.length,
      footprintPairs:board.footprintContacts?.pairs ?? 0,
      outsideGraphic, copperReviewRequired:!!(summary.pendingPlaneLayers || summary.pendingPourStrokes || summary.pendingPourContacts || summary.multiNetGraphics || summary.unnamedPadContacts || summary.splitPads || outsideGraphic ||
        contactReview.counts.ncPad>(ncReview?.confirmedPairs??0)),
    } : {}),
    ...(!contactReview && (summary.pendingPlaneLayers || summary.pendingPourStrokes) ? {copperReviewRequired:true} : {}),
    judgement: v ? { total: v.items.length, real: v.realCount, counts: v.counts } : null,
    warnings: [
      ...(contactReview?.counts.ncPad ? [`同脚号 NC 共 ${contactReview.counts.ncPad} 对，人工确认同一端子 ${ncReview?.confirmedPairs??0} 对。原始短路及门禁不变。`] : []),
      ...(summary.splitPads ? [`自定义焊盘内有分离铜块 ${summary.splitPads} 个，查看 conn.json 的 splitPads 并核对最终 Gerber。`] : []),
      ...(summary.pendingPourContacts ? [`待核覆铜接触 ${summary.pendingPourContacts} 对，副本重填后请核对最终 Gerber。`] : []),
      ...(summary.unnamedPadContacts ? [`有 ${summary.unnamedPadContacts} 对封装铜与有脚号的无网名焊盘接触，请核对网表和实际铜层。`] : []),
      ...(summary.multiNetGraphics ? [`有 ${summary.multiNetGraphics} 个无法由同组桥脚解释的跨网封装铜图形，请核对制造铜层。`] : []),
      ...(outsideGraphic ? [`有 ${outsideGraphic} 对焊盘在桥接图形外仍有公共铜。请核对图中红点和设计意图。`] : []),
      ...(board.exportMeta?.warnings ?? []), ...(v?.warnings ?? []),
      ...(!v ? ['未提供 DRC，仅复核连通性。'] : []),
      ...(v && !(uuid && drcId) ? ['缺少可比板号，请核对 IR 与 DRC 的来源和版本。'] : []),
      ...(summary.unrealized ? [`${summary.unrealized} 个图元未参与连通重建。`] : []),
    ],
  };
  const json = JSON.stringify(result, null, 2);
  writeFileSync(file('summary.json'), json);
  console.log(json);
}

try {
  if (!existsSync(cli)) throw new Error('缺少铜账运行文件，请解压完整技能包或从仓库内运行。');
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'review') await review(args);
  else if (cmd === 'examples') console.log(cases);
  else if (cmd === 'kicad-drc') {
    const tool = join(root, 'tools', 'kicad-drc.mjs');
    if (!existsSync(tool)) throw new Error('缺少 KiCad 对账工具，请解压完整技能包。');
    const p = spawnSync(process.execPath, [tool, ...args], { stdio: 'inherit' });
    if (p.error) throw p.error;
    if (p.status === null) throw new Error(`KiCad 对账被中断（${p.signal}）。`);
    process.exitCode = p.status;
  } else {
    if (['cases', 'site', 'ui'].includes(cmd) && !args.some(s => s === '--dir' || s.startsWith('--dir='))) {
      process.argv.splice(3, 0, '--dir', cases);
    }
    await import(pathToFileURL(cli).href);
    if (!cmd || ['help', '-h', '--help'].includes(cmd)) {
      console.log('\n技能命令：review --help（复核板文件）、examples（案例目录）、kicad-drc --help（KiCad 原生 DRC 对账）');
    }
  }
} catch (e) {
  console.error(`铜账未完成检查。${e.message}`);
  process.exitCode = 2;
}
