#!/usr/bin/env node
/**
 * 分歧归因：把"几何连通重建 vs 设计者网表"的每一个分歧，判成三种之一，并给出可复核的坐标。
 *
 *   node tools/attribute-splits.mjs [--family jlc-official] [--json out.json] [--verbose]
 *
 * 为什么必须有这一步：一致率只有在"分歧被逐条解释"之后才有资格叫数字。
 * 本工具只做**可判定的**归因，判不了的明说判不了：
 *
 *   not-routed      同一网络被拆成的两个组之间，最近的两块同网铜也隔着 > nearMissMm
 *                   → 设计者根本没有把这两处连起来（板子未布通 / 靠覆铜连 / 留待手工飞线）
 *   microgap        最近间隙 ≤ microGapMm（默认 0.01mm = 10µm）
 *                   → 同网铜之间只剩微米级缝隙：**网表说连通、铜其实没连上**
 *                     （实测两例：0.000853mm / 0.005613mm，图元都是精确几何，不是我们的误差）
 *   near-miss       最近间隙 ≤ nearMissMm（默认 0.2mm）但 > microGapMm
 *                   → 可疑：常见间隙量级，可能是我们算错、也可能是设计者故意留的空隙
 *   pad-unreached   ≤ nearMissMm，但最近的那一侧是**孤立焊盘**（它自己就是一个连通体，
 *                   旁边没有任何同网走线/过孔）
 *                   → 走线根本没走到焊盘：未布通的子类，不占用 near-miss 的警示名额
 *   missing-via     同层量不出断口（或断口 > nearMissMm），但两条走线的**端点坐标重合**
 *                   且分属不同层、中间没有过孔
 *                   → 少放了一个过孔。分层判据会把它误报成"另一处同层差 1.8 mm"
 *   contact-separated  两块铜几何上已经接触，却被判成两个连通体
 *                   → 这是引擎缺陷（同一连通体被拆开），必须当场点名
 *   unmodeled-near  最近间隙很大，但组里有"未建模"的东西（泪滴、覆铜无语义、REGION 禁布区）
 *                   → 判不了：需要先补建模
 *
 * 两个口径分开计数，避免"分歧数"被读成两回事：
 *   padSplits     只按**焊盘**分组（与 dataset-scan 的一致率同口径）
 *   objectSplits  按**全部铜图元**分组（更严：同网一段孤立走线也算断开，本轮官方语料 28 → 30）
 *
 * 注意：归因只覆盖"这一个网络为什么没连上"，不构成对整块板的准确率结论。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { readProjectFile, indexDocs } from '../src/ir/project.js';
import { docToBoard, pickBoardDoc } from '../src/ir/pcbdoc.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { netRoutability } from '../src/verdict/intent.js';
import { splitRecords } from '../src/verdict/splits.js';
import { realizePrim, shapeDist, primLayers, CONTACT_TOL } from '../src/verdict/shapes.js';
import { gapMechanism } from '../src/verdict/gapmech.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CACHE = join(ROOT, 'datasets/cache');

const args = process.argv.slice(2);
const argOf = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const family = argOf('--family');
const onlyArg = argOf('--only');
const onlyIds = onlyArg ? new Set(onlyArg.split(',').map((s) => s.trim())) : null;
const nearMissMm = Number(argOf('--near-miss') ?? 0.2);
const microGapMm = Number(argOf('--micro-gap') ?? 0.01);
const routedOnly = args.includes('--routed-only');
const verbose = args.includes('--verbose');

const manifest = JSON.parse(readFileSync(join(ROOT, 'datasets/manifest.json'), 'utf8'));
const sources = manifest.sources.filter((s) => (!family || (s.family ?? 'kicad-demo') === family)
  && (!onlyIds || onlyIds.has(s.id)));

function loadIr(src) {
  const file = join(CACHE, `${src.id}.${src.format ?? 'kicad_pcb'}`);
  if ((src.format ?? 'kicad_pcb') === 'kicad_pcb') {
    return kicadPcbToIr(readFileSync(file, 'utf8'), { project: src.id }).ir;
  }
  const proj = readProjectFile(file);
  const { map } = indexDocs(proj.docs);
  const doc = pickBoardDoc(proj.docs);
  if (!doc) return null;
  return docToBoard(doc, map, { project: proj.title }).board;
}

/** 图元 → 可实化形状（失败返回空数组） */
function shapesOf(prim, copper) {
  const r = realizePrim(prim, copper);
  return { shapes: r.shapes ?? [], layers: primLayers(prim, copper), unrealized: r.unrealized };
}

/** 两个组之间的最近距离（只比同层相交的形状对） */
function groupDistance(gA, gB, copper) {
  let best = { d: Infinity, a: null, b: null };
  for (const pa of gA) {
    const A = shapesOf(pa, copper);
    if (!A.shapes.length) continue;
    for (const pb of gB) {
      const B = shapesOf(pb, copper);
      if (!B.shapes.length) continue;
      if (!A.layers.some((l) => B.layers.includes(l))) continue;
      for (const s1 of A.shapes) {
        for (const s2 of B.shapes) {
          const d = shapeDist(s1, s2);
          if (d < best.d) best = { d, a: pa, b: pb };
        }
      }
    }
  }
  return best;
}

const out = { generatedAt: new Date().toISOString(), nearMissMm, boards: [] };

/**
 * 跨层端点重合：两条走线的**端点坐标完全相同**却分属两个组、且不在同一层。
 *
 * 这是"缺一个过孔"的教科书形态（实测 `kicad-qa-issue16182`）：
 *
 *   seg53 (L1) (182.750,106.500) → (182.750,105.575)
 *   seg56 (L2) (182.712,106.538) → (182.750,106.500)   ← 端点与 seg53 完全重合
 *
 * 设计者显然认为这里连上了（在别的工具里两端点重合就"连"，层是后来才加的），
 * 但铜在不同层、中间没有任何过孔，做出来就是开路。分层判据（同层最近距离）
 * 会把它量成"另一对同层图元差 1.8 mm"——把真正的原因遮住，所以单列一类。
 *
 * 只比**端点/中心**（track 的折点、via 中心），不比铜块投影：
 * 不同层的铜在同一区块投影重叠是常态（本来就不该连），会造成大量假 missing-via。
 */
const VIA_ENDPOINT_TOL_MM = 0.001;

function crossLayerEndpointGap(gl, copper) {
  const eps = [];
  gl.forEach((g, gi) => {
    for (const p of g) {
      const ls = primLayers(p, copper);
      if (p.kind === 'track') for (const pt of p.points) eps.push({ p, pt, ls, gi });
      else if (p.kind === 'via') eps.push({ p, pt: { x: p.x, y: p.y }, ls, gi });
    }
  });
  let best = { d: Infinity, a: null, b: null };
  for (let i = 0; i < eps.length; i++) {
    for (let j = i + 1; j < eps.length; j++) {
      const A = eps[i];
      const B = eps[j];
      if (A.gi === B.gi) continue; // 同一个连通体：它本来就连着（漏这一条会报出成片的假 missing-via）
      if (A.ls.some((l) => B.ls.includes(l))) continue; // 同层交给同层判据
      const d = Math.hypot(A.pt.x - B.pt.x, A.pt.y - B.pt.y);
      if (d < best.d) best = { d, a: A.p, b: B.p, at: A.pt, la: A.ls, lb: B.ls };
    }
  }
  return best;
}

for (const src of sources) {
  let ir;
  try { ir = loadIr(src); } catch (e) {
    out.boards.push({ id: src.id, family: src.family, error: String(e?.message ?? e) });
    continue;
  }
  if (!ir || !ir.prims.length) {
    out.boards.push({ id: src.id, family: src.family, notApplicable: true });
    continue;
  }

  const copper = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const conn = buildConnectivity(ir, { full: true, topN: 1e9 });

  // 哪条网络算"被拆开"，判据只有一份：src/verdict/splits.js（F72）。
  // 以前本工具自己数"全部图元分成几块"，dataset-scan 数"焊盘分成几块"，
  // 于是 oshwhub-b13 出现 1 vs 0、issue16182 出现 5 vs 4 —— 两份实现等于零份。
  // 现在两边都调这一个函数：一致率用焊盘口径，悬空铜单独报一条。
  const rout = netRoutability(ir);
  const routedOf = (net) => rout.perNet.get(net)?.routed === true;
  const rsplit = splitRecords(ir, conn, { rout });

  const splits = [];
  for (const rec of rsplit.splits) {
    const prims = rec.prims;
    const pads = rec.padList;
    const gl = rec.primGroupList;
    let minD = { d: Infinity, a: null, b: null };
    for (let i = 0; i < gl.length; i++) {
      for (let j = i + 1; j < gl.length; j++) {
        const r = groupDistance(gl[i], gl[j], copper);
        if (r.d < minD.d) minD = r;
      }
    }
    const unmodeled = prims.some((p) => p.raw?.from === 'POLY' && p.kind === 'pour' && !p.poly);
    const unreachable = gl.some((g) => g.every((p) => p.kind === 'pad'));

    // "孤立焊盘"判据：最近的一对里有一块焊盘，而它自己就是完整的一个连通体
    // （没有半条同网走线/过孔挨着）。此时 0.1~0.2mm 的"擦边"不是可疑间隙，
    // 而是**走线根本没走到焊盘**：属于未布通的子类，不该占用 near-miss 这个警示名额。
    // 实测两例：openair-max `+5V`（pad2600 距同网 track 0.170mm）、
    //           issue16182 `/MCU/~{RST}`（pad175 距同网 track 0.150mm），
    //           两块焊盘都是"组内仅此一个图元"。见 F54。
    const groupOfUid = new Map();
    for (const g of gl) for (const p of g) groupOfUid.set(p.uid, g);
    const lone = (p) => p && p.kind === 'pad' && (groupOfUid.get(p.uid) ?? []).length === 1
      && (groupOfUid.get(p.uid) ?? []).every((q) => q.kind === 'pad');
    const nearestIsLonePad = lone(minD.a) || lone(minD.b);

    // 跨层端点重合（缺过孔）：只有在"同层量不出东西"时才有意义——
    // 若同层已经有 2.0mm 的断口，说明这块网断在同层上，缺不缺孔是另一回事。
    const xLayer = crossLayerEndpointGap(gl, copper);
    const missingVia = Number.isFinite(minD.d) === false
      ? xLayer.d <= VIA_ENDPOINT_TOL_MM
      : (minD.d > nearMissMm && xLayer.d <= VIA_ENDPOINT_TOL_MM);

    let verdict;
    if (minD.d <= CONTACT_TOL) verdict = 'contact-separated';
    else if (minD.d <= microGapMm) verdict = 'microgap';
    else if (missingVia) verdict = 'missing-via';
    else if (minD.d <= nearMissMm && nearestIsLonePad) verdict = 'pad-unreached';
    else if (minD.d <= nearMissMm) verdict = 'near-miss';
    else if (unmodeled) verdict = 'unmodeled-near';
    else verdict = 'not-routed';

    // 两个口径（F72）：焊盘级 = 一致率口径（与 dataset-scan 同一个函数）；铜图元级 = 更严
    splits.push({
      net: rec.net,
      pads: pads.length,
      padGroups: rec.padGroups,
      groups: gl.length,
      minGapMm: Number.isFinite(minD.d) ? +minD.d.toFixed(6) : null,
      where: verdict === 'missing-via' && xLayer.at
        ? { x: +xLayer.at.x.toFixed(2), y: +xLayer.at.y.toFixed(2) }
        : (minD.a ? { x: +(minD.a.x ?? minD.a.points?.[0]?.x ?? 0).toFixed(2), y: +(minD.a.y ?? minD.a.points?.[0]?.y ?? 0).toFixed(2) } : null),
      pairKinds: minD.a ? [minD.a.kind, minD.b.kind].join('↔') : null,
      /** 机制分类（F69）：只有 pad-unreached 才有意义，其余记 null */
      mechanism: verdict === 'pad-unreached'
        ? gapMechanism(minD.a, minD.b, prims.some((p) => p.kind === 'track' || p.kind === 'via'))
        : null,
      crossLayerEndpointMm: Number.isFinite(xLayer.d) ? +xLayer.d.toFixed(6) : null,
      groupSizes: gl.map((g) => g.length),
      groupsWithoutWire: gl.filter((g) => g.every((p) => p.kind === 'pad')).length,
      routedNet: rec.routedNet,
      verdict,
      note: verdict === 'missing-via'
        ? `跨层端点重合：${xLayer.a?.kind}#${xLayer.a?.id}[L${(xLayer.la ?? []).join(',')}] ↔ ${xLayer.b?.kind}#${xLayer.b?.id}[L${(xLayer.lb ?? []).join(',')}]`
        : (unreachable ? '有整组只有焊盘、没有任何走线/过孔' : ''),
    });
  }

  const kept = routedOnly ? splits.filter((s) => s.routedNet) : splits;
  const counts = {};
  for (const s of kept) counts[s.verdict] = (counts[s.verdict] ?? 0) + 1;
  const padSplits = kept.filter((s) => s.padGroups > 1).length;
  out.boards.push({
    id: src.id, family: src.family, nets: rsplit.pourFreeNets,
    splits: kept.length, padSplits, objectSplits: kept.length,
    // 焊盘都连着、但有悬空的同网铜：更严的口径才看得见，单独记，不混进上面的数
    danglingOnly: rsplit.primsOnlySplits.length,
    splitsInRouted: splits.filter((s) => s.routedNet).length,
    counts, detail: kept,
  });
  if (verbose) {
    console.log(`${src.id}: 焊盘级分歧 ${padSplits} / 铜图元级 ${kept.length}（另有 ${rsplit.primsOnlySplits.length} 条只有悬空铜）`
      + `  ${JSON.stringify(counts)}（落在已布通网络上 ${splits.filter((s) => s.routedNet).length} 个）`);
    for (const s of kept) {
      console.log(`  ${s.verdict.padEnd(18)} ${String(s.minGapMm).padStart(10)}mm  ${String(s.pairKinds).padEnd(14)} ${s.net}  @${s.where?.x},${s.where?.y}  组 ${s.groupSizes.join('+')}${s.routedNet ? '  [已布通]' : ''}${s.note ? '  ' + s.note : ''}`);
    }
  }
}

const jsonPath = argOf('--json');
if (jsonPath) {
  mkdirSync(dirname(resolve(jsonPath)), { recursive: true });
  writeFileSync(resolve(jsonPath), JSON.stringify(out, null, 1), 'utf8');
  console.log(`写出 ${resolve(jsonPath)}`);
}

if (!verbose) {
  const tot = {};
  for (const b of out.boards) for (const [k, v] of Object.entries(b.counts ?? {})) tot[k] = (tot[k] ?? 0) + v;
  console.log('归因汇总：' + Object.entries(tot).map(([k, v]) => `${k} ${v}`).join(' / '));
  // pad-unreached 再按机制分一层（F69）：同样一句话，修法不同
  const mech = {};
  for (const b of out.boards) {
    for (const s of b.detail ?? []) if (s.mechanism) mech[s.mechanism] = (mech[s.mechanism] ?? 0) + 1;
  }
  if (Object.keys(mech).length) {
    console.log('pad-unreached 的机制：'
      + Object.entries(mech).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' / '));
    // track-endpoint 的"差多少"分布（F71）：这些是"再拉一点就能接上"的那一类
    const te = [];
    for (const b of out.boards) {
      for (const s of b.detail ?? []) if (s.mechanism === 'track-endpoint' && typeof s.minGapMm === 'number') te.push(s.minGapMm);
    }
    if (te.length) {
      te.sort((a, b) => a - b);
      const bucket = (lo, hi) => te.filter((g) => g >= lo && g < hi).length;
      const med = te[Math.floor(te.length / 2)];
      console.log(`  track-endpoint 的间隙分布（n=${te.length}）：`
        + `<10µm ${bucket(0, 0.01)} / 10–50µm ${bucket(0.01, 0.05)} / 50–100µm ${bucket(0.05, 0.1)}`
        + ` / 100–200µm ${bucket(0.1, 0.2001)}；中位 ${(med * 1000).toFixed(1)} µm`
        + `，最小 ${(te[0] * 1000).toFixed(2)} µm，最大 ${(te[te.length - 1] * 1000).toFixed(1)} µm`);
    }
  }
  console.log('口径：not-routed / pad-unreached 只说明"这两块同网铜之间没有任何可连的铜"');
  console.log('      （板子没布通 / 靠覆铜 / 待飞线），不是我们的结论；');
  console.log('      near-miss 与 contact-separated 才是需要人看的信号。');
  // 上面这些是"焊盘级"口径（一致率用它）。焊盘都连着、只有一段同网铜悬空的，不计入，
  // 但要报出来，否则读者会以为"没算就是没有"（F25 那类错误，F72）。
  const dangling = out.boards.reduce((a, b) => a + (b.danglingOnly ?? 0), 0);
  if (dangling) {
    console.log(`另有 ${dangling} 条网络：焊盘都连着，但有悬空的同网铜（走线自成一体、没接到任何焊盘）。`);
    console.log('      它们不进上面的汇总，也不进一致率：改板的人要清掉这段铜，但它不是"网表没连上"。');
  }
}