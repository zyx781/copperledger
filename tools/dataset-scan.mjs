#!/usr/bin/env node
/**
 * 外部板卡语料扫描：把 `datasets/manifest.json` 里登记的板逐块跑一遍，产出**可复核**的表。
 *
 *   node tools/dataset-scan.mjs [--json out.json] [--md out.md] [--only id,id] [--family jlc-official]
 *
 * 两条通道，同一张表（这是重点）：
 *   · `jlc-official`：嘉立创EDA **原生** epro2 离线导出包，走 src/ir/project.js → pcbdoc.js，
 *     中间没有格式转换；官方的板子就该由原生通道来证明。
 *   · `kicad-demo`：KiCad `.kicad_pcb`，走 src/ir/kicadpcb.js 的转换通道，用来看"第二条路"会不会抖。
 *
 * 它回答三个问题（三个都必须分开报，不许揉成一个"准确率"）：
 *   ① 解析/建模是否撑得住真实板：图元数、未支持项、耗时
 *   ② 几何连通重建 与 **设计者网表** 是否一致
 *      设计者网表是独立真值：板文件里每个 pad/走线都自带网络名（epro2 的 net 字段 / KiCad 的 (net N "NAME")），
 *      不依赖我们的任何推断。所以"同一网络的两个焊盘被判成不连通"就是一次实打实的分歧。
 *   ③ 有多少"几何上真的接触"的异网铜（contact 对），以及多少因缺规则/覆盖而不裁定
 *
 * 注意（写进 docs/datasets.md，也写在这里防止被误读）：
 *   · 这些板**没有 DRC 判词**，所以本工具"判词归因"那条链在这份语料上没有被检验；
 *     被检验的是几何侧（连通重建、接触判定、近似误差处理）。
 *   · 分歧**不会自动判成我们的 bug**：可能是板子本身的问题、可能是我们不支持的语义
 *     （泪滴、无计算结果的覆铜、特殊焊盘）。每一条都带坐标，供人工复核。
 *   · 解析结果 0 图元 ≠ 通过（例如只含复用模块、没有 PCB 文档的包），扫描表里按"不适用"处理。
 *   · 没有这层复核之前，任何"准确率 X%"的说法都不成立。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { readProjectFile, indexDocs } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { boardStats, validateIR } from '../src/ir/schema.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { netRoutability } from '../src/verdict/intent.js';
import { splitRecords } from '../src/verdict/splits.js';
import { mechGate } from '../src/verdict/gapmech.js';
import { footprintContacts } from '../src/verdict/kicadContacts.js';
import { sweepClearance } from '../src/verdict/sweep.js';
import { reviewPower } from '../src/verdict/power.js';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const args = process.argv.slice(2);
const extended = args.includes('--extended');
const power = args.includes('--power');
const CACHE = join(ROOT, extended ? 'out/wide/cache' : 'datasets/cache');
const manifestName = extended ? 'datasets/extended.json' : 'datasets/manifest.json';
const MANIFEST = join(ROOT, manifestName);
const argOf = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const only = (argOf('--only') ?? '').split(',').filter(Boolean);
const familyOf = argOf('--family');
/** `other:*` 允许的比例上限（F71 的守门人）：超过说明出现了没被认识的断口形态 */
const mechOtherMax = Number(argOf('--mech-other-max') ?? 0.1);
const mechCheck = args.includes('--mech-check');
/** 超过这个图元数就跳过间距扫描（只报 skipped，不报 0）——慢不等于没跑，但也不能假装跑过 */
const sweepCap = Number(argOf('--sweep-cap') ?? 60000);

if (!existsSync(CACHE)) {
  console.error(`没有语料缓存：${CACHE}\n先跑 node tools/fetch-datasets.mjs${extended ? ' --extended' : ''}`);
  process.exitCode = 2;
  process.exit();
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
if (extended && (!manifest.sources.length || manifest.sources.some(s =>
    !/^ext-[a-z0-9-]+$/.test(s.id) || s.format !== 'kicad_pcb' || !/^[a-f0-9]{64}$/.test(s.sha256)) ||
    new Set(manifest.sources.map(s=>s.id)).size !== manifest.sources.length ||
    new Set(manifest.sources.map(s=>s.sha256)).size !== manifest.sources.length)) {
  throw new Error('扩展清单为空、无效或存在重复文件');
}
const sources = manifest.sources.filter((s) => {
  if (only.length && !only.includes(s.id)) return false;
  if (familyOf && (s.family ?? 'kicad-demo') !== familyOf) return false;
  return true;
});

/**
 * 把一块板读成 IR。两条通道返回同一个形状，下游完全不知道数据从哪条路进来。
 *
 * @param {any} src manifest 条目
 * @returns {{ir:any, bytes:number, importStats:any, warnings:string[], loader:string}}
 */
function loadBoard(src) {
  const format = src.format ?? 'kicad_pcb';
  const file = join(CACHE, src.id + '.' + format);
  if (!existsSync(file)) throw new Error(`文件不在缓存里（先跑 fetch-datasets）：${file}`);

  if (format === 'kicad_pcb') {
    const bytes = readFileSync(file);
    if (extended && createHash('sha256').update(bytes).digest('hex') !== src.sha256)
      throw new Error('扩展板文件 SHA-256 不符');
    const text = bytes.toString('utf8');
    const { ir, stats, warnings } = kicadPcbToIr(text, { project: src.id, reviewCopper:true });
    if (extended) {
      const errors = validateIR(ir);
      if (errors.length) throw new Error('IR 校验失败：' + errors[0]);
    }
    return {
      ir,
      bytes: Buffer.byteLength(text, 'utf8'),
      warnings,
      loader: 'kicadpcb',
      importStats: {
        padsUnsupported: stats.padsUnsupported,
        footprintCopper: {...stats.footprintCopper, contacts:footprintContacts(ir).length},
        nonCopperPads: stats.nonCopperPads,
        ...(stats.npthDrillOnly ? {npthDrillOnly:stats.npthDrillOnly} : {}),
        ...(stats.npthCopperReview ? {npthCopperReview:stats.npthCopperReview} : {}),
        chamferedPads: stats.chamferedPads,
        offsetPads: stats.offsetPads,
        partialVias: stats.partialVias,
        ringLayersRemoved: stats.ringLayersRemoved,
        ringSettingsUnknown: stats.ringSettingsUnknown,
        invalidLayers: stats.invalidLayers,
        zonesWithoutFill: stats.zonesWithoutFill,
        pourSemanticsUnresolved: stats.pourSemanticsUnresolved ?? 0,
        arcSagittaMaxMm: stats.arcSagittaMaxMm ?? null,
        teardropsSkipped: 0,
        // 与 .epro2 通道同一口径（F63/F61）：声明 vs 建模
        padsDeclared: stats.pads ?? null,
        padsInIr: stats.padsModeled ?? null,
        padCoverage: stats.padCoverage ?? null,
        componentsNoFootprintAttr: 0,
        // 覆盖率只管"焊盘有没有进 IR"；custom 焊盘可能只建了一部分几何，必须单独说（F64）
        customPartial: stats.customPartial ?? 0,
        customParts: stats.customParts ?? 0,
        customProxies: stats.customProxies ?? 0,
        // 板级铜层图形（`gr_poly` 之类）没建模：0 图元的板上必须靠它区分"没铜"与"没读"（F122）
        copperGraphics: stats.copperGraphics ?? null,
        ...(stats.copperRects ? {copperRects:stats.copperRects} : {}),
        copperImages: stats.copperImages ?? 0,
        padLossReason: [
          (stats.padsUnsupported ?? 0) > 0 ? `trapezoid/读不懂 ${stats.padsUnsupported} 个` : '',
          (stats.customPartial ?? 0) > 0 ? `custom 只建了一部分 ${stats.customPartial} 个` : '',
        ].filter(Boolean).join('，'),
      },
    };
  }

  if (format === 'epro2' || format === 'epru') {
    const buf = readFileSync(file);
    const proj = readProjectFile(file);
    const { map } = indexDocs(proj.docs);
    const doc = pickBoardDoc(proj.docs);
    if (!doc) {
      // 包里没有 PCB 文档：这不是"零违规"，是"不适用"
      throw new Error(`包里没有 PCB 文档（文档 ${proj.docs.length} 份，坏行 ${proj.badLines.length}）`);
    }
    const { board } = docToBoard(doc, map, { project: proj.title });
    const errs = validateIR(board);
    if (errs.length) throw new Error(`IR 校验未通过：${errs[0]}`);
    const m = board.exportMeta ?? {};
    const sagFor = board.prims
      .map((p) => p.approxErrMm)
      .filter((v) => typeof v === 'number');
    return {
      ir: board,
      bytes: buf.length,
      warnings: m.warnings ?? [],
      loader: 'epro2',
      docUuid: doc.uuid,
      importStats: {
        padsUnsupported: m.instance?.specialPads ?? 0,
        zonesWithoutFill: m.pours?.empty ?? 0,
        pourSemanticsUnresolved: m.pours?.empty ?? 0,
        arcSagittaMaxMm: sagFor.length ? Math.max(...sagFor) : null,
        teardropsSkipped: m.teardropsSkipped ?? 0,
        ...(m.planes ? {planes:m.planes} : {}),
        ...(m.teardropsModeled ? {teardropsModeled: m.teardropsModeled} : {}),
        ...(m.pours?.outlinedFills ? { outlinedFills: m.pours.outlinedFills } : {}),
        ...(m.pours?.strokes ? { pourStrokes: m.pours.strokes, pourStrokePaths: m.pours.strokePaths } : {}),
        ...(m.nonCopperFills?.length ? { nonCopperFills: m.nonCopperFills.length } : {}),
        // 焊盘覆盖率（F61）：声明侧 PAD_NET 绑定 vs 实际进 IR 的焊盘
        padsDeclared: m.instance?.padBindings ?? null,
        padsInIr: m.instance?.padInstances ?? null,
        padCoverage: m.instance?.padCoverage ?? null,
        componentsNoFootprintAttr: m.instance?.componentsNoFootprintAttr ?? 0,
        padLossReason: (m.instance?.componentsNoFootprintAttr ?? 0) > 0
          ? `无 Footprint 属性的器件 ${m.instance.componentsNoFootprintAttr} 个`
          : ((m.instance?.padInstanceUnresolved ?? 0) > 0 ? `封装里找不到 padId 的绑定 ${m.instance.padInstanceUnresolved} 条` : ''),
      },
    };
  }

  throw new Error(`未知格式：${format}`);
}

/**
 * 一条拆分记录的**摘要**：`splitRecords` 的记录里带整网的图元数组（F72），
 * 直接序列化会把报告撑到几百 MB（2026-12-10 被 GitHub 的 100 MB 上限打回）。
 * 只留能读懂这条分歧的字段，其余丢掉。
 */
function leanSplit(r) {
  return {
    net: r.net,
    pads: r.pads,
    groups: r.padGroups,
    primGroups: r.primGroups,
    pourDependent: r.pourDependent,
    sample: r.sample,
  };
}

/** 逐块扫描 */
function scanOne(src) {
  // 一块板崩掉不许带走整轮扫描（2026-12-09：一块 QA 板的 NaN 坐标把 57 块的扫描打停在第一块之后）。
  // 解析失败与后续步骤失败要分开记，否则"解析器不认识"会被误读成"几何算错"。
  try {
    return scanOneInner(src);
  } catch (e) {
    return {
      id: src.id,
      family: src.family ?? 'kicad-demo',
      note: src.note,
      error: `扫描失败：${e?.message ?? e}`,
      stack: String(e?.stack ?? '').split('\n').slice(0, 3),
    };
  }
}

function scanOneInner(src) {
  const t0 = Date.now();
  let loaded;
  try {
    loaded = loadBoard(src);
  } catch (e) {
    return { id: src.id, family: src.family ?? 'kicad-demo', error: e.message };
  }
  const { ir, bytes, warnings, loader, importStats, docUuid } = loaded;
  const tParse = Date.now() - t0;

  if (!ir.prims.length) {
    // 0 图元有两种截然不同的原因，必须分开说（F122）：
    //   ① 文件里真的没有铜（约束/规则演示文件、空板）；
    //   ② 文件里有铜，但写成了我们不建模的形式（板级 `gr_poly` 落在铜层）。
    // 混成一句"包里没有可判的铜"就是把"没读到"写成"没有"。
    const cg = importStats?.copperGraphics ?? null;
    const imgs = importStats?.copperImages ?? 0;
    const text = cg?.total
      ? `解析结果 0 图元，但文件里有 ${cg.total} 个铜层图形（${Object.entries(cg.byTag).map(([t, n]) => `${t} ${n}`).join(' / ')}）未建模：`
        + '**是没读，不是没有铜**（F122）'
      : (imgs > 0
        ? `解析结果 0 图元：文件里没有矢量铜，但铜层上有 ${imgs} 张位图（\`(image)\`）未建模——非矢量铜，不判`
        : '解析结果 0 图元：文件里没有可判的铜，不能记成通过');
    return {
      id: src.id,
      family: src.family ?? 'kicad-demo',
      note: src.note,
      loader,
      docUuid,
      bytes,
      notApplicable: text,
      copperGraphics: cg ?? null,
      warnings,
    };
  }

  const t1 = Date.now();
  const conn = buildConnectivity(ir, { full: true, topN: 1e9 });
  const tConn = Date.now() - t1;

  // 设计意图 vs 几何连通
  //
  // 判据在 src/verdict/splits.js（F72）：两边工具共用一份，不再各写一遍。
  //   · 纯走线/过孔/焊盘连通（pour-free）的网络 → 计入一致率，这是真正被检验的部分
  //   · 依赖覆铜的网络 → 单独计数，报"未计入"，并给出具体是哪些网络
  const rsplit = splitRecords(ir, conn, { rout: netRoutability(ir) });
  const { netPads, splits, splitsPourDependent, pourDependentSet, pourFreeNets } = rsplit;
  const pourDependentNets = rsplit.pourDependentNets;
  const pourDepNets = pourDependentSet;
  const crossNet = (conn.components ?? []).filter((c) => c.nets.length >= 2);

  // "焊盘孤儿率"：设计者到底有没有把这块板布通。判据在 src/verdict/intent.js（有单测）。
  // 用途不是给我打分，而是判断"这块板的网表一致率能不能用"——未布通的板子
  // 本来就会给出很多"不连通"，把它算成我们的分歧等于往自己身上泼脏水。
  const rout = netRoutability(ir);
  const { orphanPads, countedPads, orphanRate } = rout;

  // 分歧分桶：这个分歧落在"已布通的网络"上，还是落在"根本没布完的网络"上。
  //
  // 这是本项目最容易被误读的一个数：一块没布完的板子，每个没连上的网络都会变成一条分歧，
  // 于是"一致率"同时被两件事拉动——我们判得准不准，和设计者布完了没有。
  // 分成两套分母才说得清楚：
  //   agreementAll     分母 = 全部纯走线网络（历史口径，保留可比性）
  //   agreementRouted  分母 = 其中"设计者真的布通了"的那些网络（判据见 src/verdict/intent.js）
  // 后者才是"在我们有能力判的范围内，我们判对了吗"。
  const routableOf = (net) => rout.perNet.get(net)?.routed === true;
  const routedNets = [...netPads.keys()].filter(routableOf);
  const routedPourFree = rsplit.routedPourFreeNets;
  const splitsInRouted = splits.filter((s) => routableOf(s.net)).length;
  const splitsInUnrouted = splits.length - splitsInRouted;
  for (const s of splits) s.routedNet = routableOf(s.net);

  // 几何接触（异网）：没有 DRC 判词 → 没有要求值 → 只可能出 contact 与 unresolved
  let sweep;
  let sweepSkip = null;
  if (ir.prims.length > sweepCap) {
    sweepSkip = `图元 ${ir.prims.length} > 上限 ${sweepCap}，间距扫描未执行（--sweep-cap 可放开）`;
    sweep = { counts: { contact: null }, stats: { noRule: null, unresolvedPrims: null } };
  } else {
    sweep = sweepClearance(ir, { requiredByNetPair: new Map() }, {});
  }
  const tSweep = Date.now() - t1 - tConn;

  const stats = boardStats(ir);
  const review = power ? reviewPower(ir, conn) : null;
  const totalNets = netPads.size;
  // 两条通道的 IR 根字段不同名（kicad IR 给 copperLayers，epro2 IR 给 layers[].kind），
  // 这里统一算一次，表里只出现一个数。
  const copperLayerCount = Array.isArray(ir.copperLayers) && ir.copperLayers.length
    ? ir.copperLayers.length
    : (ir.layers ?? []).filter((l) => l.kind === 'copper').length;
  return {
    id: src.id,
    family: src.family ?? 'kicad-demo',
    note: src.note,
    loader,
    docUuid,
    bytes,
    parseMs: tParse,
    connMs: tConn,
    sweepMs: sweepSkip ? null : tSweep,
    sweepSkip,
    copperLayers: copperLayerCount,
    prims: ir.prims.length,
    ...(extended ? {sha256: src.sha256} : {}),
    ...(review ? {power: { networks: review.metrics.length, reviews: review.rows.length,
      priority: review.priority, pairs: review.measuredPairs, closestMm: review.closestMm,
      truncated: review.truncated, warnings: review.warnings, examples: review.rows.slice(0, 3) }} : {}),
    kinds: {
      track: ir.prims.filter((p) => p.kind === 'track').length,
      via: ir.prims.filter((p) => p.kind === 'via').length,
      pad: ir.prims.filter((p) => p.kind === 'pad').length,
      pour: ir.prims.filter((p) => p.kind === 'pour').length,
      ...(ir.exportMeta?.teardropsModeled ? {teardrop: ir.exportMeta.teardropsModeled} : {}),
    },
    import: importStats,
    boardAreaMm2: stats.boardAreaMm2,
    connectivity: {
      components: conn.summary.components,
      shorts: conn.summary.shorts,
      openNets: conn.summary.openNets,
      floating: conn.summary.floating,
      unrealized: conn.summary.unrealized,
      contactPairs: conn.summary.contactPairs,
      // 断口机制分布（F69/F71）：同样一句"断开"，修法不同
      openMechanisms: conn.summary.openMechanisms ?? {},
      // 修复方向的可执行性（F71）：低于 0.05mm 的间距不是"再拉一点"的活
      openFixes: {
        actionable: (conn.opens ?? []).filter((o) => o.gap?.fix?.actionable).length,
        micro: (conn.opens ?? []).filter((o) => o.gap?.fix && !o.gap.fix.actionable).length,
      },
    },
    designIntent: {
      netsWithPads: totalNets,
      pourDependentNets,
      netsSplit: splits.length,
      // 更严口径（F72）：焊盘都连着、但有悬空的同网铜
      netsWithDanglingCopper: rsplit.primsOnlySplits.length,
      netsSplitPourDependent: splitsPourDependent.length,
      agreement: pourFreeNets > 0
        ? +(1 - splits.length / pourFreeNets).toFixed(4)
        : null,
      // 两套分母：全部纯走线网络 / 其中"设计者真的布通了"的网络
      agreementRouted: routedPourFree > 0
        ? +(1 - splitsInRouted / routedPourFree).toFixed(4)
        : null,
      pourFreeNets,
      routedPourFreeNets: routedPourFree,
      netsRouted: routedNets.length,
      netsUnrouted: totalNets - routedNets.length,
      splitsInRouted,
      splitsInUnrouted,
      crossNetMerges: crossNet.length,
      orphanPads,
      countedPads,
      orphanRate,
      // 未布通的板子给出的"不连通"不能算成我们的分歧
      routed: orphanRate === null ? 'unknown' : orphanRate > 0.2 ? 'partial' : 'routed',
      // 只留摘要字段：splitRecords 的记录里带整网的图元数组（F72），
      // 直接塞进 JSON 会把报告撑到几百 MB（2026-12-10 被 GitHub 的 100MB 上限打回）
      splits: splits.slice(0, 12).map(leanSplit),
      splitsPourDependent: splitsPourDependent.slice(0, 6).map(leanSplit),
    },
    geometryContacts: {
      contact: sweep.counts.contact,
      unresolvedNoRule: sweep.stats.noRule,
      ...(sweep.stats.pourUnresolved ? {unconfirmedPour:sweep.stats.pourUnresolved} : {}),
      unresolvedPrims: sweep.stats.unresolvedPrims,
    },
    warnings,
  };
}

const results = sources.map(scanOne);
const ok = results.filter((r) => !r.error && !r.notApplicable);
if (!results.length || (extended && results.some(r=>r.error))) process.exitCode = 2;

const out = {
  generatedAt: new Date().toISOString(),
  corpus: {
    manifest: manifestName,
    boards: results.length,
    scanned: ok.length,
    notApplicable: results.filter((r) => r.notApplicable).length,
    failed: results.filter((r) => r.error).length,
    totalBytes: ok.reduce((a, r) => a + r.bytes, 0),
    note: '板文件不进仓库；URL 与 sha256 钉在 manifest 里，任何人可复现',
  },
  results,
};

const jsonPath = argOf('--json');
if (jsonPath) {
  mkdirSync(dirname(resolve(jsonPath)), { recursive: true });
  const json = JSON.stringify(out, null, 1);
  writeFileSync(resolve(jsonPath), json, 'utf8');
  console.log(`写出 ${resolve(jsonPath)}`);
  // 体积门禁（2026-12-10 的教训）：报告里曾经混进整网的图元数组，撑到 440 MB，
  // 被 GitHub 的 100 MB 上限直接打回。摘要字段必须走 leanSplit()，这里守住底线。
  const mb = Buffer.byteLength(json, 'utf8') / 1024 / 1024;
  if (mb > 5) {
    console.error(`报告 ${mb.toFixed(1)} MB，超过 5 MB 上限：多半是有整网图元数组混进了摘要字段`
      + '（看 leanSplit()）。不许提交这种文件，先瘦身。');
    process.exitCode = 1;
  }
}

// 控制台表（也用于 docs/datasets.md）
const pad = (s, n) => String(s).padEnd(n);
const lines = [];
const header = `${pad('board', 22)} ${pad('层', 3)} ${pad('图元', 6)} ${pad('连接体', 7)} ${pad('短路', 5)} ${pad('断网', 5)} ${pad('网表一致', 9)} ${pad('布通网一致', 10)} ${pad('焊盘覆盖', 8)} ${pad('接触对', 6)} ${pad('解析ms', 7)} ${pad('扫描ms', 7)}`;

let curFamily = null;
for (const r of results) {
  const fam = r.family ?? 'kicad-demo';
  if (fam !== curFamily) {
    curFamily = fam;
    lines.push('');
    lines.push(`# ${fam}  —  ${manifest.families?.[fam] ?? ''}`);
    lines.push(header);
  }
  if (r.error) { lines.push(`${pad(r.id, 22)} 解析失败：${r.error}`); continue; }
  if (r.notApplicable) { lines.push(`${pad(r.id, 22)} 不适用：${r.notApplicable}`); continue; }
  lines.push(`${pad(r.id, 22)} ${pad(r.copperLayers, 3)} ${pad(r.prims, 6)} ${pad(r.connectivity.components, 7)} ${pad(r.connectivity.shorts, 5)} ${pad(r.connectivity.openNets, 5)} ${pad(r.designIntent.agreement === null ? '-' : (r.designIntent.agreement * 100).toFixed(1) + '%', 9)} ${pad(r.designIntent.agreementRouted === null ? '-' : (r.designIntent.agreementRouted * 100).toFixed(1) + '%', 10)} ${pad(r.import.padCoverage === null || r.import.padCoverage === undefined ? '-' : (r.import.padCoverage * 100).toFixed(1) + '%', 8)} ${pad(r.geometryContacts.contact ?? 'skip', 6)} ${pad(r.parseMs, 7)} ${pad(r.sweepMs ?? 'skip', 7)}`);
}

const sumOf = (rows) => rows.reduce((a, r) => ({
  prims: a.prims + r.prims,
  split: a.split + r.designIntent.netsSplit,
  splitRouted: a.splitRouted + (r.designIntent.splitsInRouted ?? 0),
  nets: a.nets + r.designIntent.pourFreeNets,
  netsRouted: a.netsRouted + (r.designIntent.routedPourFreeNets ?? 0),
  pour: a.pour + r.designIntent.pourDependentNets,
  netsUnrouted: a.netsUnrouted + (r.designIntent.netsUnrouted ?? 0),
}), { prims: 0, split: 0, splitRouted: 0, nets: 0, netsRouted: 0, pour: 0, netsUnrouted: 0 });

lines.push('');
for (const fam of [...new Set(ok.map((r) => r.family))]) {
  const rows = ok.filter((r) => r.family === fam);
  const t = sumOf(rows);
  const pct = (bad, n) => (n > 0 ? (100 - (bad / n) * 100).toFixed(1) + '%' : '-');
  lines.push(`${fam}：${rows.length} 块板、${t.prims} 个图元；纯走线网络 ${t.nets} 个（另 ${t.pour} 个依赖覆铜、单独计），`
    + `其中几何连通与设计网表不一致 ${t.split} 个（${pct(t.split, t.nets)} 一致）`);
  lines.push(`${' '.repeat(fam.length)}  只算"设计者真的布通了"的 ${t.netsRouted} 个网络（其余 ${t.netsUnrouted} 个网有焊盘没连线）：`
    + `分歧 ${t.splitRouted} 个 → ${pct(t.splitRouted, t.netsRouted)} 一致`);
  // 一致率的分母是"网络"，但网络能不能判，前提是它的焊盘在场（F61）
  const covs = rows.map((r) => ({ id: r.id, c: r.import.padCoverage })).filter((x) => typeof x.c === 'number');
  if (covs.length) {
    const worst = covs.slice().sort((a, b) => a.c - b.c)[0];
    const med = covs.map((x) => x.c).sort((a, b) => a - b)[Math.floor(covs.length / 2)];
    const bad = covs.filter((x) => x.c < 1);
    lines.push(`${' '.repeat(fam.length)}  焊盘覆盖：最低 ${(worst.c * 100).toFixed(1)}%（${worst.id}）/ 中位 ${(med * 100).toFixed(1)}%`
      + (bad.length ? `；${bad.length}/${covs.length} 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘` : `；有分母的 ${covs.length}/${rows.length} 份均为 100%`));
  }
}
// 断口机制（F69/F71）：族级分布 + "再拉多少就能接上"的量级
const mechAll = {};
for (const r of ok) for (const [k, v] of Object.entries(r.connectivity.openMechanisms ?? {})) mechAll[k] = (mechAll[k] ?? 0) + v;
const mechTot = Object.values(mechAll).reduce((a, b) => a + b, 0);
if (mechTot) {
  const otherN = Object.entries(mechAll).filter(([k]) => k.startsWith('other')).reduce((a, [, v]) => a + v, 0);
  lines.push('');
  lines.push('断口机制（全语料 ' + mechTot + ' 个断口）：'
    + Object.entries(mechAll).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + v).join(' / '));
  lines.push('  未分类 other:* 占 ' + (otherN / mechTot * 100).toFixed(1) + '%'
    + (otherN ? '（' + Object.entries(mechAll).filter(([k]) => k.startsWith('other')).map(([k, v]) => k + ' ' + v).join(' ') + '）' : ''));
  // 修复方向的可执行性（F71）：几何下界里，有多少低于工艺可执行尺度
  const fixA = ok.reduce((a, r) => a + (r.connectivity.openFixes?.actionable ?? 0), 0);
  const fixM = ok.reduce((a, r) => a + (r.connectivity.openFixes?.micro ?? 0), 0);
  if (fixA + fixM) {
    lines.push(`  可给修复方向 ${fixA + fixM} 条：其中 ${fixM} 条（${(fixM / (fixA + fixM) * 100).toFixed(0)}%）`
      + '净间距 < 0.05mm，低于工艺可执行尺度——这些标 ·微缝，不当作"再拉一点"的活');
  }
}
if (mechCheck && mechTot) {
  const gate = mechGate(mechAll, { maxOther: mechOtherMax });
  if (!gate.ok) {
    console.error(`断口机制里 other:* 占 ${(gate.share * 100).toFixed(1)}%，超过上限 ${(mechOtherMax * 100).toFixed(0)}%：`
      + '出现了没被认识的断口形态，先去 docs/findings.md F69/F71 补分类，别让它躺在 other 里');
    process.exitCode = 1;
  }
}
lines.push('注意：分歧未逐条复核前，不能当作"本工具的准确率"，也不能当作"板子有缺陷"。');

// 焊盘覆盖不完整的板（F61）：一致率只覆盖"已进 IR 的焊盘"，
// 覆盖率这一栏低于 100% 的板，它的结论不能当成"整块板都判过了"。
const partial = ok.filter((r) => typeof r.import.padCoverage === 'number' && r.import.padCoverage < 1);
if (partial.length) {
  lines.push('');
  lines.push(`焊盘覆盖不完整：${partial.length}/${ok.length} 块板（这些焊盘没进 IR，不会以"未连接"的形式报出来）`);
  for (const r of partial.sort((a, b) => a.import.padCoverage - b.import.padCoverage)) {
    lines.push(`  ${pad(r.id, 26)} 覆盖 ${(r.import.padCoverage * 100).toFixed(1)}%`
      + `（声明 ${r.import.padsDeclared} / 进 IR ${r.import.padsInIr}${r.import.padLossReason ? `，${r.import.padLossReason}` : ''}）`);
  }
}
const mdPath = argOf('--md');
if (mdPath) {
  mkdirSync(dirname(resolve(mdPath)), { recursive: true });
  writeFileSync(resolve(mdPath), '```\n' + lines.map(s=>s.trimEnd()).join('\n') + '\n```\n', 'utf8');
}
console.log(lines.join('\n'));
