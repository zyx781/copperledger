#!/usr/bin/env node
/**
 * 受控标注集评测器（回应评审意见"独立 benchmark 仍未落地"）。
 *
 * 这里**不去假装**有一份 200 条真实工程的标注集——那需要按板分层抽样、多人复核、
 * 留出集不参与调参，本轮没做到。这份评测能诚实回答的是另一个问题：
 *
 *   **在"缺陷是人为植入、标签在工具写出来之前就存在"的样本上，工具判对了吗？**
 *
 * 标签来源：`bench/labels-controlled.jsonl`。每条都写明 provenance（哪个人为植入脚本、
 * 哪个 seed.json 行）与 split（dev / holdout）。植入式标签与工具实现无关，
 * 所以在这份集合上算出的指标不是"自己出题自己判"。
 *
 * 指标（分开报，不合成一个漂亮分数）：
 *   recall            真实缺陷被识别为 real-* 的比例
 *   precision         判为 real-* 的位置里确实有标签的比例
 *   waivedReal        真实缺陷被"豁免"的比例 —— **安全关键，必须为 0**
 *   unresolvedReal    真实缺陷落在 unexplained 的比例（诚实但没用，要显式报出来）
 *   falseAlarmOnClean 正常样本被报成 real-* 的比例
 *   unresolvedClean   正常样本附近出现 unexplained 的比例（同样要报）
 *
 * 用法：
 *   node tools/bench.mjs [--json] [--dir bench] [--cases cases]
 * 退出码：1 = 存在 waivedReal（真实缺陷被豁免）或指标低于阈值
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyViolations } from '../src/verdict/classify.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const REAL = new Set(['real-short', 'real-clearance', 'real-short-far']);
const WAIVABLE = new Set(['same-net-contact', 'engine-noise']);

/** @param {string} p */
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/**
 * 读标注集（jsonl，一行一条）。
 * @param {string} p
 */
export function readLabels(p) {
  const text = readFileSync(p, 'utf8');
  return text.split('\n').filter((l) => l.trim()).map((l, i) => {
    try {
      return JSON.parse(l);
    } catch (e) {
      throw new Error(`${p} 第 ${i + 1} 行不是合法 JSON：${e.message}`);
    }
  });
}

/** 位置邻域内的判词 */
function near(items, pos, tol) {
  return items.filter((it) => Math.hypot((it.positionMm?.x ?? 0) - pos.x, (it.positionMm?.y ?? 0) - pos.y) <= tol);
}

/**
 * 跑评测。
 * @param {{labelsPath:string, casesDir:string, verdictOf?:(c:string)=>any}} opts
 */
export function evaluate(opts) {
  const labels = readLabels(opts.labelsPath);
  /** @type {Map<string, any>} */
  const reportCache = new Map();
  const verdictOf = opts.verdictOf ?? ((caseName) => {
    if (reportCache.has(caseName)) return reportCache.get(caseName);
    const dir = join(opts.casesDir, caseName);
    const ir = readJson(join(dir, 'ir.json'));
    const drc = readJson(join(dir, 'drc.json'));
    const rep = classifyViolations(ir, drc);
    reportCache.set(caseName, rep);
    return rep;
  });

  const rows = [];
  for (const l of labels) {
    const rep = verdictOf(l.case);
    const tol = l.toleranceMm ?? 0.05;
    const hits = near(rep.items, l.position, tol);
    const reals = hits.filter((h) => REAL.has(h.cls));
    const waivers = hits.filter((h) => WAIVABLE.has(h.cls));
    const unresolved = hits.filter((h) => h.cls === 'unexplained');
    let outcome;
    if (l.expect === 'real') {
      if (reals.length) outcome = 'hit';
      else if (unresolved.length) outcome = 'unresolved';
      else if (waivers.length) outcome = 'waived';
      else outcome = 'miss';
    } else {
      outcome = reals.length ? 'false-alarm' : unresolved.length ? 'unresolved' : 'clean';
    }
    rows.push({
      id: l.id, case: l.case, split: l.split ?? 'dev', expect: l.expect, outcome,
      cls: hits[0]?.cls ?? null,
      clsOfReal: reals[0]?.cls ?? null,
      hits: hits.length,
      measuredMm: reals[0]?.measuredMm ?? hits[0]?.measuredMm ?? null,
      gapMm: l.gapMm,
    });
  }

  const pos = rows.filter((r) => r.expect === 'real');
  const clean = rows.filter((r) => r.expect === 'clean');
  const count = (list, pred) => list.filter(pred).length;

  const metrics = {
    labelled: rows.length,
    positives: pos.length,
    negatives: clean.length,
    recall: pos.length ? count(pos, (r) => r.outcome === 'hit') / pos.length : null,
    precision: (() => {
      const tp = count(pos, (r) => r.outcome === 'hit');
      const fp = count(clean, (r) => r.outcome === 'false-alarm');
      return tp + fp ? tp / (tp + fp) : null;
    })(),
    waivedReal: count(pos, (r) => r.outcome === 'waived'),
    unresolvedReal: count(pos, (r) => r.outcome === 'unresolved'),
    missedReal: count(pos, (r) => r.outcome === 'miss'),
    falseAlarmOnClean: count(clean, (r) => r.outcome === 'false-alarm'),
    unresolvedClean: count(clean, (r) => r.outcome === 'unresolved'),
  };
  metrics.waivedRate = pos.length ? metrics.waivedReal / pos.length : null;
  metrics.falseAlarmRate = clean.length ? metrics.falseAlarmOnClean / clean.length : null;

  const bySplit = {};
  for (const s of ['dev', 'holdout']) {
    const sub = rows.filter((r) => r.split === s);
    if (!sub.length) continue;
    const sp = sub.filter((r) => r.expect === 'real');
    const sn = sub.filter((r) => r.expect === 'clean');
    bySplit[s] = {
      labelled: sub.length,
      positives: sp.length,
      negatives: sn.length,
      recall: sp.length ? count(sp, (r) => r.outcome === 'hit') / sp.length : null,
      falseAlarmOnClean: count(sn, (r) => r.outcome === 'false-alarm'),
      waivedReal: count(sp, (r) => r.outcome === 'waived'),
      unresolvedReal: count(sp, (r) => r.outcome === 'unresolved'),
    };
  }

  return {
    kind: 'controlled-labels',
    scope: '人为植入缺陷 + 同网/满足间距的正常样本；不代表未知真实工程',
    metrics,
    bySplit,
    rows,
    caveats: [
      '样本量很小（7 条），指标是"能不能做对"，不是"统计显著性"',
      'holdout 只是划分标记，没有真正"不参与调参"的独立采集过程',
      '真实工程的 200 条标注集仍未建立：需要按板分层抽样 + 多人复核，见 bench/README.md',
    ],
  };
}

function main(argv) {
  const asJson = argv.includes('--json');
  const benchDir = resolve(ROOT, String(argv[argv.indexOf('--dir') + 1] ?? 'bench'));
  const casesDir = resolve(ROOT, String(argv[argv.indexOf('--cases') + 1] ?? 'cases'));
  const labelsPath = join(benchDir, 'labels-controlled.jsonl');
  if (!existsSync(labelsPath)) {
    console.error(`找不到标注集 ${labelsPath}`);
    return 2;
  }
  const rep = evaluate({ labelsPath, casesDir });

  if (asJson) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    const m = rep.metrics;
    console.log(`受控标注集评测（${rep.kind}，${m.labelled} 条：${m.positives} 正 / ${m.negatives} 负）`);
    console.log(`  recall            ${m.recall === null ? 'n/a' : (m.recall * 100).toFixed(1) + '%'}`);
    console.log(`  precision         ${m.precision === null ? 'n/a' : (m.precision * 100).toFixed(1) + '%'}`);
    console.log(`  真实缺陷被豁免     ${m.waivedReal}（安全关键，必须为 0）`);
    console.log(`  真实缺陷未裁定     ${m.unresolvedReal}`);
    console.log(`  真实缺陷漏检       ${m.missedReal}`);
    console.log(`  正常样本误报       ${m.falseAlarmOnClean}`);
    console.log(`  正常样本未裁定     ${m.unresolvedClean}`);
    console.log('\n逐条:');
    for (const r of rep.rows) {
      const flag = r.outcome === 'hit' || r.outcome === 'clean' ? 'ok  ' : r.outcome === 'waived' || r.outcome === 'false-alarm' ? 'FAIL' : ' ?? ';
      console.log(`  ${flag} ${r.id.padEnd(16)} [${r.split.padEnd(7)}] ${String(r.expect).padEnd(5)} → ${String(r.outcome).padEnd(13)} ${r.cls ?? '-'}${r.measuredMm !== null ? ` 实测 ${r.measuredMm} mm（植入 ${r.gapMm}）` : ''}`);
    }
    console.log('\n口径与局限:');
    for (const c of rep.caveats) console.log('  - ' + c);
  }

  const bad = rep.metrics.waivedReal > 0 || rep.metrics.falseAlarmOnClean > 0 || rep.metrics.missedReal > 0;
  if (bad) console.error('\n评测未通过：存在被豁免/误报/漏检的条目');
  return bad ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}