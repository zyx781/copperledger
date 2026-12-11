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
export const GEOMETRIC = ['real-short', 'real-clearance', 'same-net-contact', 'engine-noise', 'unexplained'];

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** 稳定的字符串排序（不依赖本地化，跨机器一致） */
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 枚举仓库里**带 DRC 判词**的案例，返回 [{slug, verdict}]。
 * @param {string} root
 */
export function loadVerdicts(root = ROOT) {
  const casesDir = join(root, 'cases');
  const out = [];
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
    const items = (verdict.items ?? []).filter((it) => GEOMETRIC.includes(it.cls));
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

  // 配额：按池子比例分，至少 1 条（池子存在的类），不超出池子大小
  const classes = Object.keys(pool).sort(byString);
  const quota = {};
  if (classes.length) {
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
  const r = pickCandidates(sources, { target, seed: Number(a.seed ?? 7) });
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