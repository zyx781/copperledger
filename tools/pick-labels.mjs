#!/usr/bin/env node
/**
 * 标注候选抽样器：`node tools/pick-labels.mjs [--target 40] [--out bench/candidates.jsonl]`
 *
 * 为什么需要它：`docs/acceptance.md` 的 M3（噪声识别准确率 ≥95%）是唯一没有数据的指标。
 * 要让它成立，必须先有一份**可复核的标注集**，而不是作者说"我觉得这几条是噪声"。
 * 这一步只做"把判词摆到人面前"：分层抽样、固定顺序、带上全部几何证据；
 * 标签留空，由人工填（两个人独立填，第三人裁决）。
 *
 * 硬约束（写进实现）：
 *   · 只抽**几何判词**（real-short / real-clearance / same-net-contact / engine-noise / unexplained）；
 *     连通性 / 网表不一致不是"这条判词是不是噪声"的问题，混进来会把 M3 的分母搞脏；
 *   · 抽样是**确定性**的（同一输入同一 seed → 同一批 id），否则"评测集"会自己漂移；
 *   · 数量不够就**如实报缺口**，不拿别的东西凑数。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyViolations } from '../src/verdict/classify.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
export const GEOMETRIC = ['real-short', 'real-clearance', 'board-edge', 'same-net-contact', 'engine-noise', 'unexplained'];

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** 稳定的字符串排序（不依赖本地化，跨机器一致） */
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 枚举仓库里**带 DRC 判词**的来源，返回 [{slug, verdict}]。
 *
 * 两个来源：
 *   1. `cases/<slug>/{ir,drc}.json`（随仓库提交）；
 *   2. `datasets/engine-drc/<id>.{ir,drc}.json`（`tools/corpus-drc.mjs` 从语料跑出来的，已 gitignore）——
 *      这一层是 P1-1e 加的：只靠 6 个案例，几何判词池永远只有 6 条，扩不到 40。
 * @param {string} root
 */
export function loadVerdicts(root = ROOT, opts = {}) {
  const casesDir = join(root, 'cases');
  const out = [];
  const withCorpus = opts.corpus !== false;
  for (const name of readdirSync(casesDir).sort(byString)) {
    const dir = join(casesDir, name);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    const irPath = join(dir, 'ir.json');
    const drcPath = join(dir, 'drc.json');
    if (!existsSync(irPath) || !existsSync(drcPath)) continue;
    const ir = readJson(irPath);
    const drc = readJson(drcPath);
    out.push({ slug: name, ir, drc, verdict: classifyViolations(ir, drc) });
  }

  const corpusDir = join(root, 'datasets', 'engine-drc');
  if (withCorpus && existsSync(corpusDir)) {
    for (const name of readdirSync(corpusDir).sort(byString)) {
      if (!name.endsWith('.ir.json')) continue;
      const id = name.slice(0, -'.ir.json'.length);
      const drcPath = join(corpusDir, `${id}.drc.json`);
      const irPath = join(corpusDir, name);
      if (!existsSync(drcPath)) continue;
      try {
        const ir = readJson(irPath);
        const drc = readJson(drcPath);
        // 空 IR（离线通道没读出板）不能当标注来源：它没有几何，任何判词都无从归因
        if (!Array.isArray(ir?.prims) || ir.prims.length < 10) continue;
        out.push({ slug: `corpus/${id}`, ir, drc, verdict: classifyViolations(ir, drc) });
      } catch { /* 坏文件跳过，不让它污染池子 */ }
    }
  }
  return out;
}

/**
 * 分层抽样（确定性）。
 *
 * @param {{slug:string, verdict:any}[]} sources
 * @param {{target?:number, seed?:number}} [opts]
 * @returns {{candidates:any[], available:number, shortfall:number, byClass:Record<string,number>}}
 */
export function pickCandidates(sources, opts = {}) {
  const target = opts.target ?? 40;
  const seed = opts.seed ?? 7;

  /** @type {Record<string, any[]>} */
  const pool = {};
  for (const { slug, verdict } of sources) {
    const items = (verdict.items ?? []).filter((it) => GEOMETRIC.includes(it.cls))
      // 归因时**一对图元都没找到**的条目不能进标注池：那不是"这条判词难判"，
      // 而是"我们没建模这类几何"。F88：H610 的 998 条 `Hole × Hole` 间距判词就是这样，
      // 拿它们去标"是否噪声"等于让人给一个没画出来的东西打分。
      .filter((it) => it.cls !== 'unexplained' || it.primA || it.primB || (it.association?.pairs ?? 0) > 0);
    // 固定顺序：类别 → 坐标 → 错误类型 → uid/索引；与 DRC 返回顺序无关
    items.sort((a, b) => byString(a.cls, b.cls)
      || (a.positionMm?.y ?? 0) - (b.positionMm?.y ?? 0)
      || (a.positionMm?.x ?? 0) - (b.positionMm?.x ?? 0)
      || byString(String(a.errorType), String(b.errorType))
      || (a.primA?.uid ?? 0) - (b.primA?.uid ?? 0));
    for (const it of items) {
      (pool[it.cls] ??= []).push({ slug, it });
    }
  }

  const available = Object.values(pool).reduce((n, arr) => n + arr.length, 0);
  const byClass = Object.fromEntries(Object.entries(pool).map(([k, v]) => [k, v.length]));

  // 配额策略（`strategy`）：
  //   · `balanced`（默认）：每类先保底 `minPerClass`（默认 floor(target/类数)），余量按池子比例补。
  //     为什么不是纯比例——P1-1e 实测池子是 1035 unexplained + 46 clearance + 38 short + 12 contact，
  //     纯比例会抽出 36 条 unexplained、2 条 clearance，那一类 n=2 的"准确率"没有意义（M3 是逐类指标）。
  //   · `proportional`：按池子比例，保留给"想反映真实分布"的场合。
  const strategy = opts.strategy ?? 'balanced';
  const classes = Object.keys(pool).sort(byString);
  const quota = {};
  if (classes.length && strategy === 'balanced') {
    const minPer = Math.max(0, Math.min(
      opts.minPerClass ?? Math.floor(target / classes.length),
      target,
    ));
    let assigned = 0;
    // 保底也不能超过 target（target 比类数还小时，按类顺序发，发完即止）
    for (const c of classes) {
      if (assigned >= target) break;
      const take = Math.min(minPer, pool[c].length, target - assigned);
      quota[c] = take;
      assigned += take;
    }
    // 余量：先按池子剩余量轮转（大池子补得多），直到够 target 或所有池子取尽
    let guard = 0;
    while (assigned < target && guard++ < 10_000) {
      let grew = false;
      for (const c of classes) {
        if (assigned >= target) break;
        if (quota[c] < pool[c].length) { quota[c]++; assigned++; grew = true; }
      }
      if (!grew) break;
    }
  } else if (classes.length) {
    const exact = classes.map((c) => ({ c, want: Math.max(1, Math.floor((pool[c].length / available) * target)) }));
    let assigned = 0;
    for (const { c, want } of exact) {
      quota[c] = Math.min(want, pool[c].length);
      assigned += quota[c];
    }
    // 余量按池子剩余空间轮转补齐（仍受 target 与池子大小双重限制）
    let guard = 0;
    while (assigned < target && guard++ < 1000) {
      let grew = false;
      for (const c of classes) {
        if (assigned >= target) break;
        if (quota[c] < pool[c].length) { quota[c]++; assigned++; grew = true; }
      }
      if (!grew) break;
    }
  }

  const candidates = [];
  let n = 0;
  for (const c of classes) {
    const arr = pool[c];
    const take = quota[c] ?? 0;
    if (!take) continue;
    // 等距抽样 + seed 偏移，保证覆盖整个空间而不是只取前 N 条
    const step = arr.length / take;
    for (let k = 0; k < take; k++) {
      const idx = Math.min(arr.length - 1, Math.floor((k + 0.5) * step) + (seed % Math.max(1, Math.floor(step))));
      const { slug, it } = arr[idx];
      n += 1;
      candidates.push({
        id: `${slug}#${it.cls}#${String(n).padStart(3, '0')}`,
        case: slug,
        cls: it.cls,
        errorType: it.errorType ?? '',
        rule: it.rule ?? '',
        positionMm: it.positionMm ?? null,
        measuredMm: it.measuredMm ?? null,
        requiredMm: it.requiredMm ?? null,
        epsMm: it.epsMm ?? null,
        primA: it.primA ?? null,
        primB: it.primB ?? null,
        evidence: it.evidence ?? '',
        // 人工填写区：label ∈ real-short / real-clearance / same-net-contact / engine-noise / unclear
        label: null,
        why: null,
        reviewers: [],
        split: 'unlabeled',
        provenance: { source: 'copperledger classify', generatedBy: 'tools/pick-labels.mjs' },
      });
    }
  }

  return { candidates, available, shortfall: Math.max(0, target - candidates.length), byClass };
}

function main(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }
  const target = Number(a.target ?? 40);
  const sources = loadVerdicts();
  if (!sources.length) {
    console.error('没有任何带 DRC 判词的案例（cases/*/drc.json），无法抽样。');
    return 2;
  }
  const r = pickCandidates(sources, {
    target,
    seed: Number(a.seed ?? 7),
    strategy: a.proportional ? 'proportional' : 'balanced',
    minPerClass: a['min-per-class'] ? Number(a['min-per-class']) : undefined,
  });
  const outPath = resolve(String(a.out ?? join(ROOT, 'bench', 'candidates.jsonl')));

  if (a.json) {
    console.log(JSON.stringify({ available: r.available, picked: r.candidates.length, shortfall: r.shortfall, byClass: r.byClass }, null, 2));
  } else {
    console.log(`可用几何判词 ${r.available} 条（${Object.entries(r.byClass).map(([k, v]) => `${k}=${v}`).join(' ') || '无'}）`);
    console.log(`抽出 ${r.candidates.length} 条 → ${outPath}`);
    if (r.shortfall) {
      console.log(`缺口 ${r.shortfall} 条：仓库里带几何判词的板不够。要补到 ${target} 条，必须先给更多真实板跑 DRC，`);
      console.log('而不是把连通性判词混进来充数（那会把 M3 的分母搞脏）。');
    }
  }
  if (a.dry !== true) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, r.candidates.map((c) => JSON.stringify(c)).join('\n') + (r.candidates.length ? '\n' : ''), 'utf8');
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}