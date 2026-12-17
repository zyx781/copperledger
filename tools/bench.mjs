#!/usr/bin/env node
/**
 * 标注集评测器（受控集回归 + **人工复核集**评测）。
 *
 * 这个工具回答两个不同的问题，绝不合成一个漂亮分数：
 *
 *   ① 受控集（`bench/labels-controlled.jsonl`）：**缺陷是人为植入、标签在工具写出来之前就存在**。
 *      用于检验受控案例的判定回归，样本不足以推断跨工程准确率。
 *   ② 复核集（`bench/label-sheet.html` 导出的 `labels.jsonl`，新格式：`label` + `positionMm`）：
 *      人逐条看图定类。它才是 M3（噪声识别准确率）的数字来源。
 *
 * 指标（分开报）：
 *   recall            真实缺陷被识别为 real-* 的比例
 *   precision         判为 real-* 的位置里确实有标签的比例
 *   waivedReal        真实缺陷被"豁免"的比例 —— **安全关键，必须为 0**
 *   unresolvedReal    真实缺陷落在 unexplained 的比例（诚实但没用，要显式报出来）
 *   missedReal        真实缺陷一条判词都没有（引擎没报 → 召回上界问题，也要报）
 *   falseAlarmOnClean 正常样本被报成 real-* 的比例
 *   unclear           人标了"看不清"的条数（**不进任何分母**，单独报）
 *   byClass           复核集的混淆矩阵：人标 label × 工具 cls
 *   bySplit           dev / holdout 分别报，并给 Wilson 95% 置信区间（小样本不许外推）
 *
 * 用法：
 *   node tools/bench.mjs                          # 受控集基线
 *   node tools/bench.mjs --labels labels.jsonl    # 评测人工复核集
 *   node tools/bench.mjs --dir bench --cases cases --json
 *
 * 退出码：0 通过；1 安全门禁失败（有被豁免 / 误报 / 漏检）；2 入参或输入文件问题。
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyViolations } from '../src/verdict/classify.js';
import { REAL, WAIVABLE, PENDING } from '../src/verdict/categories.js';
import { checkLabels, LABELS } from './label-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

/** 人工标签 → 期望类别（这里的映射就是"人判的后果"，写死在这里，别散落各处） */
export const LABEL_TO_EXPECT = {
  'real-short': 'real',
  'real-clearance': 'real',
  'board-edge': 'real',
  'hole-spacing': 'real',
  'same-net-contact': 'clean',
  'engine-noise': 'clean',
  unclear: 'unclear',
};

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/**
 * 严格参数解析。
 *
 * 老版本用 `argv[argv.indexOf('--dir') + 1]`：参数缺失时 `indexOf` 返回 −1，加 1 得 0，
 * 于是读成 `argv[0]`（也就是 `--json` 本身）——`node tools/bench.mjs --json` 会去
 * `bench/--json/labels-controlled.jsonl` 找标注集并退出 2（评审 B01）。
 * 现在：未知参数、缺值、布尔参数被当成值，全部报错退出 2，绝不猜。
 *
 * @param {string[]} argv
 * @returns {{json:boolean, dir:string, cases:string, corpus:string, labels:string|null, allowUnlabeled:boolean}}
 */
export function parseBenchArgs(argv) {
  const BOOL = new Set(['json', 'help', 'allow-unlabeled']);
  const VAL = new Set(['dir', 'cases', 'corpus', 'labels']);
  const out = {
    json: false, help: false, allowUnlabeled: false,
    dir: 'bench', cases: 'cases', corpus: join('datasets', 'engine-drc'), labels: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const t = String(argv[i]);
    if (!t.startsWith('--')) throw new Error(`多余的参数「${t}」（这个工具只接 --name value 形式）`);
    const key = t.slice(2);
    if (key.includes('=')) throw new Error(`不支持 --k=v 写法：「${t}」，请用「--${key.split('=')[0]} 值」`);
    if (BOOL.has(key)) {
      const next = argv[i + 1];
      if (next !== undefined && !String(next).startsWith('--') && VAL.has(key)) i += 1;
      out[key === 'allow-unlabeled' ? 'allowUnlabeled' : key] = true;
      continue;
    }
    if (!VAL.has(key)) throw new Error(`未知参数「${t}」`);
    const val = argv[i + 1];
    if (val === undefined || String(val).startsWith('--')) throw new Error(`参数「--${key}」缺少取值`);
    out[key] = String(val);
    i += 1;
  }
  return out;
}

/**
 * 两套标签格式归一化。
 *
 * 受控集（老）：`{id, case, expect:'real'|'clean', position:{x,y}, toleranceMm, split, gapMm}`
 * 复核集（新）：`{id, case, cls, positionMm:{x,y}, label:'real-short'|…, reviewers, split}`
 *
 * 归一化只做**读**：不替人补标签。缺 label 的候选在 `requireLabels` 下直接拒绝
 * （评审 B02：不能拿"候选文件"冒充"标注集"，更不能悄悄退回默认受控集）。
 *
 * @param {any[]} rows
 * @param {{requireLabels?:boolean}} [opts]
 * @returns {{rows:any[], format:'controlled'|'reviewed'|'mixed', rejected:string[]}}
 */
export function normalizeLabels(rows, opts = {}) {
  const requireLabels = opts.requireLabels !== false;
  const rejected = [];
  const out = [];
  let sawControlled = false;
  let sawReviewed = false;

  for (const [i, r] of rows.entries()) {
    const at = r?.id ?? `第 ${i + 1} 行`;
    if (typeof r?.case !== 'string' || !r.case) { rejected.push(`${at}：缺 case`); continue; }
    const controlled = typeof r.expect === 'string';
    let label = null;
    let expect = null;
    let positionMm = null;

    if (controlled) {
      sawControlled = true;
      if (!['real', 'clean'].includes(r.expect)) { rejected.push(`${at}：expect 只能是 real / clean`); continue; }
      expect = r.expect;
      label = r.expect === 'real' ? (r.cls ?? null) : null;
      const p = r.position;
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { rejected.push(`${at}：position 必须是 {x,y}`); continue; }
      positionMm = { x: p.x, y: p.y };
    } else {
      sawReviewed = true;
      label = r.label ?? null;
      if (label === null || label === undefined) {
        rejected.push(`${at}：没有 label（候选文件不能当标注集用；确要跑就加 --allow-unlabeled，但指标没有意义）`);
        if (requireLabels) continue;
      } else if (!LABELS.includes(label)) {
        rejected.push(`${at}：label「${label}」不在允许集合 ${LABELS.join(' / ')}`);
        continue;
      }
      expect = label ? LABEL_TO_EXPECT[label] : 'clean';
      const p = r.positionMm;
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { rejected.push(`${at}：positionMm 必须是 {x,y}`); continue; }
      positionMm = { x: p.x, y: p.y };
    }

    out.push({
      id: r.id ?? `row-${i + 1}`,
      case: r.case,
      format: controlled ? 'controlled' : 'reviewed',
      expect,
      label,
      positionMm,
      toleranceMm: Number.isFinite(r.toleranceMm) ? r.toleranceMm : 0.05,
      split: r.split ?? 'dev',
      gapMm: r.gapMm ?? null,
    });
  }

  return {
    rows: out,
    format: sawControlled && sawReviewed ? 'mixed' : sawReviewed ? 'reviewed' : 'controlled',
    rejected,
  };
}

/**
 * 定位一条标签对应的 IR / DRC。
 *
 * 复核集的 `case` 有两种：语料板（`corpus/<board>`）与仓库案例（`case7-seeded12`）。
 * 找不到就**报错退出**，不许"跳过这条"——那样指标会静默变小。
 */
export function resolveCaseInputs(caseName, opts = {}) {
  const casesDir = opts.casesDir ?? join(ROOT, 'cases');
  const corpusDir = opts.corpusDir ?? join(ROOT, 'datasets', 'engine-drc');
  const c = String(caseName);
  if (c.startsWith('corpus/')) {
    const board = c.slice('corpus/'.length);
    return {
      irPath: join(corpusDir, `${board}.ir.json`),
      drcPath: join(corpusDir, `${board}.drc.json`),
      corpus: true,
    };
  }
  return { irPath: join(casesDir, c, 'ir.json'), drcPath: join(casesDir, c, 'drc.json'), corpus: false };
}

/** Wilson 95% 置信区间（小样本不许外推，所以每个比例都要带区间） */
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt(p * (1 - p) / n + (z * z) / (4 * n * n))) / d;
  return { p: +p.toFixed(4), lo: +Math.max(0, center - half).toFixed(4), hi: +Math.min(1, center + half).toFixed(4), n };
}

/** 位置邻域内的判词 */
function near(items, pos, tol) {
  return items.filter((it) => Math.hypot((it.positionMm?.x ?? 0) - pos.x, (it.positionMm?.y ?? 0) - pos.y) <= tol);
}

/**
 * 跑评测。
 * @param {{labelsPath:string, casesDir?:string, corpusDir?:string, allowUnlabeled?:boolean,
 *          verdictOf?:(c:string)=>{items:any[],counts?:Record<string,number>}}} opts
 */
export function evaluate(opts) {
  const text = readFileSync(opts.labelsPath, 'utf8');
  const checked = checkLabels(text, { requireLabels: opts.allowUnlabeled !== true });
  const raw = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
  const { rows: labels, format, rejected } = normalizeLabels(raw, { requireLabels: opts.allowUnlabeled !== true });

  /** @type {Map<string, any>} */
  const reportCache = new Map();
  const verdictOf = opts.verdictOf ?? ((caseName) => {
    if (reportCache.has(caseName)) return reportCache.get(caseName);
    const { irPath, drcPath } = resolveCaseInputs(caseName, opts);
    if (!existsSync(irPath)) throw new Error(`找不到 ${caseName} 的 IR：${irPath}`);
    if (!existsSync(drcPath)) throw new Error(`找不到 ${caseName} 的 DRC：${drcPath}（IR-only 的夹具不能用来评测判词）`);
    const rep = classifyViolations(readJson(irPath), readJson(drcPath));
    reportCache.set(caseName, rep);
    return rep;
  });

  const rows = [];
  const byClass = {};
  for (const l of labels) {
    const rep = verdictOf(l.case);
    const hits = near(rep.items, l.positionMm, l.toleranceMm);
    const reals = hits.filter((h) => REAL.includes(h.cls));
    const waivers = hits.filter((h) => WAIVABLE.includes(h.cls));
    const unresolved = hits.filter((h) => PENDING.includes(h.cls));
    let outcome;
    if (l.expect === 'unclear') {
      outcome = 'unclear';
    } else if (l.expect === 'real') {
      if (reals.length) outcome = 'hit';
      else if (unresolved.length) outcome = 'unresolved';
      else if (waivers.length) outcome = 'waived';
      else outcome = 'miss';
    } else {
      outcome = reals.length ? 'false-alarm' : unresolved.length ? 'unresolved' : 'clean';
    }
    const toolCls = reals[0]?.cls ?? waivers[0]?.cls ?? unresolved[0]?.cls ?? hits[0]?.cls ?? null;
    if (l.format === 'reviewed') {
      const key = `${l.label ?? '(未标)'} → ${toolCls ?? '(无判词)'}`;
      byClass[key] = (byClass[key] ?? 0) + 1;
    }
    rows.push({
      id: l.id, case: l.case, format: l.format, split: l.split,
      expect: l.expect, label: l.label, outcome,
      cls: toolCls,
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
    unclear: count(rows, (r) => r.outcome === 'unclear'),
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
  for (const s of [...new Set(rows.map((r) => r.split))].sort()) {
    const sub = rows.filter((r) => r.split === s);
    const sp = sub.filter((r) => r.expect === 'real');
    const sn = sub.filter((r) => r.expect === 'clean');
    const hit = count(sp, (r) => r.outcome === 'hit');
    const fp = count(sn, (r) => r.outcome === 'false-alarm');
    bySplit[s] = {
      labelled: sub.length,
      positives: sp.length,
      negatives: sn.length,
      recall: sp.length ? hit / sp.length : null,
      recallCi95: wilson(hit, sp.length),
      falseAlarmOnClean: fp,
      falseAlarmCi95: wilson(fp, sn.length),
      waivedReal: count(sp, (r) => r.outcome === 'waived'),
      unresolvedReal: count(sp, (r) => r.outcome === 'unresolved'),
    };
  }

  const reviewed = rows.filter((r) => r.format === 'reviewed').length > 0;
  const preliminary = reviewed && raw.some(r => r.reviewers?.some?.(v => v?.name === 'assistant-preaudit') ||
    String(r.provenance?.generatedBy).includes('prelabel-real.mjs'));
  const sourceLabel = preliminary ? '含自动预标注的复核集' : reviewed ? '复核集' : '受控标注集';
  return {
    preliminary, sourceLabel,
    kind: reviewed ? 'reviewed-labels' : 'controlled-labels',
    labelsPath: opts.labelsPath,
    format,
    labelsCheck: { ok: checked.ok, labeled: checked.labeled, unlabeled: checked.unlabeled, issues: checked.issues },
    scope: reviewed
      ? preliminary ? '含自动预标注，仅检查自洽性，不能据此宣称 M3 准确率' : '复核集只反映样本内结果，标签格式不证明双人独立评审'
      : '人为植入缺陷 + 同网/满足间距的正常样本；不代表未知真实工程',
    metrics,
    byClass: reviewed ? byClass : null,
    bySplit,
    rejected,
    rows,
    caveats: reviewed
      ? [
        ...(preliminary ? ['自动预标注只用于自洽检查，不能代替独立人工评审'] : []),
        ...(metrics.negatives === 0 ? ['没有正常样本，无法估计误报率'] : []),
        `样本量 ${rows.length} 条：给的是逐条证据 + 比例 + Wilson 区间，不是跨工程准确率`,
        'holdout 只是划分标记，没有真正"不参与调参"的独立采集过程',
        '人标「看不清」的条目不进任何分母（它是有效答案，不是弃权）',
      ]
      : [
        `受控样本量 ${rows.length} 条，结果仅用于回归验证，不能推断跨工程准确率`,
        'holdout 只是划分标记，没有真正"不参与调参"的独立采集过程',
        '真实工程的标注集要用 `bench/label-sheet.html` 人工复核后导出，再 `--labels` 评测',
      ],
  };
}

function main(argv) {
  let args;
  try {
    args = parseBenchArgs(argv);
  } catch (e) {
    console.error(`参数错误：${e.message}`);
    console.error('用法：node tools/bench.mjs [--json] [--dir bench] [--cases cases] [--corpus datasets/engine-drc] [--labels 文件] [--allow-unlabeled]');
    return 2;
  }
  if (args.help) {
    console.log('用法：node tools/bench.mjs [--json] [--dir bench] [--cases cases] [--corpus 目录] [--labels 文件] [--allow-unlabeled]');
    console.log('  （不给 --labels 时评测受控集 bench/labels-controlled.jsonl）');
    return 0;
  }

  const benchDir = resolve(ROOT, args.dir);
  const casesDir = resolve(ROOT, args.cases);
  const corpusDir = resolve(ROOT, args.corpus);
  const labelsPath = args.labels
    ? resolve(ROOT, args.labels)
    : join(benchDir, 'labels-controlled.jsonl');

  // 明确失败，绝不退回默认受控集（评审 B02）
  if (!existsSync(labelsPath)) {
    console.error(`找不到标注集：${labelsPath}`);
    if (args.labels) console.error('（--labels 指定的文件不存在；不会自动改用受控集）');
    return 2;
  }

  let rep;
  try {
    rep = evaluate({ labelsPath, casesDir, corpusDir, allowUnlabeled: args.allowUnlabeled });
  } catch (e) {
    console.error(`评测失败：${e?.message ?? e}`);
    return 2;
  }

  if (!rep.labelsCheck.ok) {
    console.error(`标注文件不合规（${rep.labelsCheck.issues.length} 条问题）：`);
    for (const it of rep.labelsCheck.issues.slice(0, 10)) console.error('  - ' + it);
    if (rep.labelsCheck.issues.length > 10) console.error(`  …另有 ${rep.labelsCheck.issues.length - 10} 条`);
    return 2;
  }
  if (rep.rejected.length) {
    console.error(`有 ${rep.rejected.length} 条标签无法使用：`);
    for (const it of rep.rejected.slice(0, 10)) console.error('  - ' + it);
    return 2;
  }

  if (args.json) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    const m = rep.metrics;
    const pct = (v) => (v === null || v === undefined ? 'n/a' : (v * 100).toFixed(1) + '%');
    console.log(`${rep.sourceLabel}评测（${m.labelled} 条：${m.positives} 正 / ${m.negatives} 负${m.unclear ? ` / ${m.unclear} 看不清` : ''}）`);
    if (rep.preliminary) console.log('  ' + rep.scope);
    console.log(`  文件              ${rep.labelsPath}`);
    console.log(`  recall            ${pct(m.recall)}`);
    console.log(`  precision         ${pct(m.precision)}`);
    console.log(`  真实缺陷被豁免     ${m.waivedReal}（安全关键，必须为 0）`);
    console.log(`  真实缺陷未裁定     ${m.unresolvedReal}`);
    console.log(`  真实缺陷漏检       ${m.missedReal}`);
    console.log(`  正常样本误报       ${m.falseAlarmOnClean}`);
    console.log(`  正常样本未裁定     ${m.unresolvedClean}`);

    const splits = Object.entries(rep.bySplit);
    if (splits.length) {
      console.log('\n按 split（带 Wilson 95% 区间）:');
      for (const [s, v] of splits) {
        const ci = v.recallCi95 ? `[${(v.recallCi95.lo * 100).toFixed(0)}–${(v.recallCi95.hi * 100).toFixed(0)}%]` : '—';
        console.log(`  ${s.padEnd(8)} n=${String(v.labelled).padStart(3)}  正 ${v.positives} / 负 ${v.negatives}  recall ${v.recall === null ? 'n/a' : (v.recall * 100).toFixed(1) + '%'} ${ci}  误报 ${v.falseAlarmOnClean}`);
      }
    }
    if (rep.byClass) {
      console.log('\n混淆矩阵（标签 → 工具判）:');
      for (const [k, n] of Object.entries(rep.byClass).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${k}`);
    }

    console.log('\n逐条:');
    for (const r of rep.rows) {
      const flag = r.outcome === 'hit' || r.outcome === 'clean' ? 'ok  '
        : r.outcome === 'waived' || r.outcome === 'false-alarm' ? 'FAIL'
          : r.outcome === 'unclear' ? ' ?? ' : ' !  ';
      const pos = r.measuredMm !== null
        ? ` 实测 ${r.measuredMm} mm${r.gapMm !== null ? `（植入 ${r.gapMm}）` : ''}`
        : '';
      console.log(`  ${flag} ${String(r.id).padEnd(20)} [${r.split.padEnd(7)}] ${String(r.expect).padEnd(7)} → ${String(r.outcome).padEnd(13)} ${r.cls ?? '-'}${pos}`);
    }
    console.log('\n口径与局限:');
    for (const c of rep.caveats) console.log('  - ' + c);
  }

  const bad = rep.metrics.waivedReal > 0 || rep.metrics.falseAlarmOnClean > 0 || rep.metrics.missedReal > 0;
  if (bad) console.error('\n评测未通过：存在被豁免 / 误报 / 漏检的条目');
  return bad ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
