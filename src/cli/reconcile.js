/**
 * `copperledger reconcile` —— 三源对账：声明意图 / 版图实物 / 制造输出。
 *
 * 用法：
 *   copperledger reconcile ir.json --gerber Gerber.zip
 *   copperledger reconcile ir.json --gerber ./gerber-dir/
 *
 * 退出码：0 = 对账通过；1 = 有硬约束不满足（mismatch）；2 = 输入有问题。
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { listZipEntries, readZipEntry } from '../ir/zip.js';
import { parseGerber } from '../gerber/parse.js';
import { summarizeGerber } from '../gerber/measure.js';
import { reconcile } from '../gerber/reconcile.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';
import { bridgeReview, manufacturingDigest } from './bridgeReview.js';
import { writeHandoff } from '../report/handoff.js';
import { ncReviewNote, reviewNcGroups } from './ncReview.js';

/** 常见铜层与板框扩展名 */
const GERBER_RE = /\.(GTL|GBL|GKO|GBR|GM1|G\d+|GPT|GTP|GBP|GTS|GBS|GTO|GBO)$/i;

const VIA_DRILL = /^Drill_PTH_Through_Via\.DRL$/i;
const PTH = /^Drill_PTH_Through\.DRL$/i;
const NPTH = /^Drill_NPTH_Through\.DRL$/i;
const SPEC = {
  bool: ['--json'],
  value: ['--gerber', '--out', '--tol', '--area-tol', '--coverage-min', '--unsupported', '--nc-review', '--bridge-review', '--handoff', '--responses'],
};
const USAGE = 'copperledger reconcile <ir.json> --gerber <Gerber.zip|目录|单文件> [--json] [--out F] ' +
  '[--tol mm] [--area-tol ratio] [--coverage-min ratio] [--unsupported policy] [--nc-review F] [--bridge-review F] [--handoff 单.html] [--responses 回执.json]';

/**
 * 把 --gerber 指向的东西读成 [{name, text}]。
 * @param {string} p
 */
export function readGerberSource(p) {
  return readSources(p, false);
}

function readSources(p, includeDrills) {
  const drill=n=>VIA_DRILL.test(basename(n)) || NPTH.test(basename(n)) || PTH.test(basename(n));
  const accept=n=>GERBER_RE.test(n) || (includeDrills && drill(n));
  const abs = resolve(p);
  if (!existsSync(abs)) throw new Error(`找不到 ${abs}`);
  const st = statSync(abs);
  if (st.isDirectory()) {
    return readdirSync(abs)
      .filter(accept)
      .sort()
      .map((n) => ({ name: n, text: readFileSync(join(abs, n), 'utf8') }));
  }
  const buf = readFileSync(abs);
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const entries = listZipEntries(buf);
    return entries
      .filter((e) => accept(e.name) && (e.size > 0 || drill(e.name)))
      .map((e) => ({ name: basename(e.name), ...(includeDrills ? {folder:dirname(e.name)} : {}), text: readZipEntry(buf, e).toString('utf8') }));
  }
  // 单个文件
  if (GERBER_RE.test(abs)) return [{ name: basename(abs), text: buf.toString('utf8') }];
  throw new Error(`${abs} 既不是 Gerber、也不是含 Gerber 的 zip/目录`);
}

// 钻孔文件不能交给 Gerber 解析器，也不在不同的制板子目录之间拼配证据。
export function readReconcileSource(p) {
  const sources=readSources(p,true);
  const files=sources.filter(f=>GERBER_RE.test(f.name));
  const drills=pattern=>sources.filter(f=>pattern.test(f.name)).map(f=>
    files.every(g=>g.folder===f.folder) ? f : {...f,text:''});
  const parsed=files.map(f=>{
    const g=parseGerber(f.text);
    return {name:f.name,summary:summarizeGerber(g),parsed:g};
  });
  return {parsed,manufacturingSha256:manufacturingDigest(sources),viaDrills:drills(VIA_DRILL),npth:drills(NPTH),pth:drills(PTH)};
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdReconcile(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'reconcile', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const irPath = a._[0];
  if (!irPath || !a.gerber) {
    console.error('用法: copperledger reconcile <ir.json> --gerber <Gerber.zip|目录> [--json] [--out F]');
    return 2;
  }
  const asJson = !!a.json;
  if (!canWriteOutputs([irPath, a.gerber, a['nc-review'], a['bridge-review'], a.responses], a.out, a.handoff)) return 2;
  const ir = JSON.parse(readFileSync(resolve(String(irPath)), 'utf8'));

  let parsed, viaDrills, npth, pth, manufacturingSha256;
  try {
    ({parsed,viaDrills,npth,pth,manufacturingSha256} = readReconcileSource(String(a.gerber)));
    if ((a.out || a.handoff) && statSync(a.gerber).isDirectory() &&
        !canWriteOutputs([...parsed,...viaDrills,...npth,...pth].map(f => join(a.gerber, f.name)), a.out, a.handoff)) return 2;
  } catch (e) {
    console.error(`读取 Gerber 失败: ${e?.message ?? e}`);
    return 2;
  }
  if (!parsed.length) {
    console.error(`在 ${a.gerber} 里没找到 Gerber 文件（认的扩展名：${GERBER_RE}）`);
    return 2;
  }

  const report = reconcile(ir, parsed, {
    viaDrills, npth, pth,
    tolMm: a.tol ? Number(a.tol) : undefined,
    areaTolRatio: a['area-tol'] ? Number(a['area-tol']) : undefined,
    coverageMin: a['coverage-min'] ? Number(a['coverage-min']) : undefined,
    unsupportedPolicy: typeof a['unsupported'] === 'string' ? a['unsupported'] : undefined,
  });

  try {
    const file=a['bridge-review'];
    const data=file===undefined ? undefined : JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    const review=bridgeReview(ir,report.crossCheck?.ir.padBridges,manufacturingSha256,data);
    if(review)report.crossCheck.bridgeReview=review;
  } catch(e) {
    console.error('跨网焊盘复核失败：'+e.message);
    return 2;
  }
  const terminals=report.crossCheck?.padCopper?.terminals??[];
  if (a['nc-review']) {
    try {
      const nc=reviewNcGroups(ir,terminals,report.crossCheck?.ir.shorts,a['nc-review']);
      const matched=terminals.filter(t=>t.decision==='same-terminal' && t.plotStatus==='matched');
      report.crossCheck.ncReview={...nc,matchedPlots:matched.length};
    } catch (e) {
      console.error(e.message);
      return 2;
    }
  }

  if (a.handoff || a.responses) {
    try {
      const h=writeHandoff({ir,report,manufacturingSha256},a.handoff,a.responses);
      report.handoff=h;
      if (!asJson) console.log('设计者复核单 '+(a.handoff ?? '')+'　待确认 '+h.pending+'，符合 '+h.intended+'，需改 '+h.change+'，资料不足 '+h.unsure+'。意见不改变原始检查。');
    } catch (e) {
      console.error('设计者复核失败：'+e.message);
      return 2;
    }
  }

  if (a.out) {
    const outPath = resolve(String(a.out));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return report.verdict === 'pass' ? 0 : 1;
  }

  console.log(`三源对账：${report.project || '(未命名)'}（IR 通道 ${report.irChannel}）`);
  console.log(`  Gerber 文件 ${parsed.length} 个，认出的铜层 ${report.layers.length} 个\n`);

  console.log('  层  文件                              flash   draw  region   面积 mm²    近似');
  for (const l of report.layers) {
    const g = l.gerber;
    console.log('  ' + String(l.layerId).padEnd(5) + String(l.file).padEnd(34) +
      String(g.flashes).padStart(6) + String(g.draws).padStart(7) + String(g.regions).padStart(7) +
      String(g.areaTotalMm2.toFixed(2)).padStart(11) +
      `   ${g.approximated.flashes + g.approximated.draws}`);
  }

  const macros=report.layers.reduce((n,l)=>n+(l.gerber.stats?.macroFlashes ?? 0),0);
  if (macros) console.log(`  含 ${macros} 次已识别的 KiCad 模板宏闪绘`);
  console.log('\n对账项:');
  for (const c of report.checks) {
    console.log(`  ${c.ok === false ? 'FAIL' : c.ok === null ? ' n/a' : '  ok'}  ${c.name}`);
    console.log(`        ${c.detail}`);
  }

  const areaRows = report.layers.filter((l) => l.areaInfo);
  if (areaRows.length) {
    console.log('\n面积（只报数、不判定）:');
    for (const l of areaRows) {
      const a = l.areaInfo;
      console.log(`  层 ${l.layerId}: IR 实心铜 ${a.irSolidMm2.toFixed(2)} mm² vs Gerber flash+draw ${a.gerberSolidMm2.toFixed(2)} mm²，比 ${a.ratio ?? 'n/a'}`);
      console.log(`         ${a.why}`);
    }
  }

  if (report.gerberPads) {
    const {splitFlashes,rows}=report.gerberPads;
    if (splitFlashes.length) console.log('  分片闪绘     '+splitFlashes.length+' 个焊盘层，逐块定位 '+
      rows.filter(r=>r.method==='splitPiece').length+' 次。仍须单独检查焊盘内部和整板连通。');
    const review=report.crossCheck?.ncReview;
    if (review) {
      console.log('  版图复核     '+ncReviewNote(review));
      console.log(`  制造对应     已确认端子中 ${review.matchedPlots}/${review.confirmedTerminals} 组的铜层闪绘、标注和完整连通体对应。未验证钻孔，不抵消制造侧跨网记录。`);
      const reasons={incomplete:'层或图形未读全',labels:'脚号或标注不一致',missing:'缺少逐层闪绘',
        shape:'铜形未证实',separate:'分属多个制造连通体',extra:'连通体另含其他图元',nets:'跨网集合不符'};
      for (const g of terminals.filter(t=>t.decision==='same-terminal').slice(0,20)) {
        const detail=g.plotStatus==='matched'?`制造连通体 ${g.plotComponent}，${g.flashes} 次闪绘`:reasons[g.plotStatus];
        console.log(`               ${g.ref}.${g.pin}  ${detail}`);
      }
    }
    const proofs=report.crossCheck?.padCopper;
    for (const s of (proofs?.pieces??[]).slice(0,20)) {
      const match=s.samePartition===null?'输入不全，分组未判定':s.samePartition?'分组一致':'分组冲突';
      console.log(`  分片连通     ${s.ref}.${s.pin}  制造侧 ${s.plotComponents} 组，${match}，`+
        s.parts.map(t=>'片'+(t.piece+1)+'→制造连通体 '+t.plotComponent+'（'+t.plotSize+' 图元）').join('、'));
    }
    for (const s of (proofs?.contacts??[]).slice(0,20)) {
      console.log(`  网名缺失     ${s.ref}.${s.pin}  两侧均与同封装 ${s.peers.map(p=>p.pin+' 脚 '+p.net).join('、')} 接触。保留原网名状态。`);
    }
    const circles=rows.filter(r=>r.method==='circleDiameter').length;
    if (circles) console.log('  同址圆焊盘   按外径逐个区分 '+circles+' 次闪绘。');
    for (const p of report.gerberPads.rows.filter(p => p.status === 'different').slice(0,10)) {
      console.log(`  网名复核     ${p.ref}.${p.pin} 层 ${p.layer} (${p.x}, ${p.y}) mm，PCB ${p.pcbNet}，Gerber ${p.gerberNet}`);
    }
  }
  if (report.crossCheck) {
    const c = report.crossCheck;
    console.log('\n制造输出侧连通重建（只按几何贴合版图网名，独立于制造标注）:');
    console.log(`  Gerber   图元 ${c.gerber.prims}，铜层 ${c.gerber.copperLayers.join('/')}，` +
      `推定跨层连接 ${c.gerber.throughConnections}（仅部分铜层 ${c.gerber.partialThroughConnections}），连通体 ${c.gerber.components}`);
    console.log(`  版图     连通体 ${c.ir.components}，短路 ${c.ir.shorts}`);
    console.log(`  贴合     有网络的图元 ${c.join.irPrimsWithNet}，配上 ${c.join.matched}，配不上 ${c.join.unmatched}` +
      (c.join.outlinesSkipped ? `（跳过覆铜轮廓或未确认填充 ${c.join.outlinesSkipped} 个）` : ''));
    for (const p of c.join.unmatchedItems.slice(0,8)) {
      console.log(`  未贴合       ${p.ref && p.pin ? p.ref + '.' + p.pin : p.kind + '#' + p.uid}，${p.net}，层 ${p.layers.join('/')}`);
    }
    if(c.bridgeReview) {
      const r=c.bridgeReview;
      console.log(`  设计意图  已确认 ${r.confirmedPads}/${r.candidatePads} 个无网焊盘，${r.confirmedContacts}/${r.candidateContacts} 对接触。保留原始跨网告警和检查结论。`);
    }
    console.log(`  制造输出里同时含多个网络的连通体：${c.join.multiNetCount}`);
    for (const m of c.join.multiNet) {

      console.log(`    [${m.nets.join(' × ')}] 图元 ${m.size ?? '?'} 包围盒中心 @${m.position?.x},${m.position?.y}`);
      if (m.fileLabels) {
        const {nets,unlabeled}=m.fileLabels;
        const names=nets.map(t=>t.net+' × '+t.count).join('、') || '无可用单网标注';
        console.log(`      文件标注 ${names}，未取得单一网名的图元 ${unlabeled} 个。标注不抵消几何结果。`);
      }
      for (const g of m.graphicLocations??[]) {
        const note=g.multiNetRisk?'同组桥脚无法解释，请核对设计意图':`桥脚声明 ${g.declaredGroups.join(' / ')}，仍须复核`;
        console.log(`      封装铜 ${g.ref}${g.value?' ('+g.value+')':''} 层 ${g.layer} (${g.position.x}, ${g.position.y}) mm，${g.confirmedNets.join(' × ')}，${note}`);
      }
    }
    const s = c.shorts;
    if (s.irShortPairs > 0) {
      console.log(`  版图短路对 ${s.irShortPairs}：Gerber 印证 ${s.confirmedByGerber.length}，未印证 ${s.onlyInIr.length}`);
    }
    if (c.note) console.log(`  说明     ${c.note}`);
  }

  const notes = report.layers.filter((l) => l.pourNote);
  if (notes.length) {
    console.log('\n覆铜（只报数、不判定）:');
    for (const l of notes) console.log(`  层 ${l.layerId}: ${l.pourNote}`);
  }
  const unsup = new Set();
  for (const l of report.layers) for (const u of l.gerber.unsupported) unsup.add(u);
  if (unsup.size) {
    console.log('\nGerber 里本版不支持的构造（已点名，未静默忽略）:');
    for (const u of unsup) console.log('  - ' + u);
  }

  console.log('\n假设:');
  for (const s of report.assumptions) console.log('  - ' + s);

  const cv = report.crossCheck?.coverage;
  if (cv && cv.coverage !== null) {
    console.log('\n覆盖率（版图铜 → Gerber 铜，采样点命中率）:');
    console.log(`  检查 ${cv.irPrimsChecked} 个图元 / ${cv.samples} 个采样点，总覆盖 ${(cv.coverage * 100).toFixed(3)}%`);
    const interior=cv.interiorSamples;
    if (interior?.relocated || interior?.missing) {
      console.log(`  原图元内重新定位 ${interior.relocated} 个采样点，缺少有效内部点 ${interior.missing} 个`);
    }
    for (const [id, row] of Object.entries(cv.perLayer)) {
      console.log(`  层 ${id}: ${row.prims} 图元，覆盖 ${row.coverage === null ? 'n/a' : (row.coverage * 100).toFixed(3) + '%'}，覆盖不足 ${row.lowCoverage}`);
    }
    for (const o of cv.offenders.slice(0, 10)) {
      console.log(`    ${o.kind}#${o.uid}(${o.net}) 层 ${o.layerIds.join('/')} 覆盖 ${(o.coverage * 100).toFixed(1)}% @${o.position.x},${o.position.y}`);
    }
  }

  const verdictText = report.verdict === 'pass'
    ? '对账通过'
    : report.verdict === 'incomplete'
      ? `对账未完成（${report.unknownCount} 项无法判定：不支持的制造语义 / 缺板框等，不能当作通过）`
      : `对账不一致（${report.failedCount} 项未通过）`;
  console.log(`\n结论：${verdictText}`);
  return report.verdict === 'pass' ? 0 : 1;
}
