import { realCount, pendingCount } from '../verdict/categories.js';
/**
 * `copperledger site` —— 把全部案例渲染成一个静态网页（双击即开）。
 *
 * 用法：
 *   copperledger site [--dir cases] [--out site] [--title "..."] [--json]
 *
 * 它不重算任何判词：判词归因、连通重建、电气、载流、对账全部复用
 * `copperledger cases` 的那条代码路径（evaluateCases），所以网页上的数字
 * 与命令行输出必然一致——"网页另算一套"是这类交付物最常见的翻车点。
 *
 * 输出：<out>/index.html + <out>/<案例名>.html，全部单文件、零外部资源。
 */

import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluateCases } from './cases.js';
import { buildSite, GEOMETRIC, NON_GEOMETRIC } from '../report/site.js';
import { classCounts } from '../report/html.js';
import { buildConnectivity } from '../verdict/connect.js';
import { readArgs } from './args.js';

const SPEC = {
  bool: ['--json'],
  value: ['--dir', '--out', '--title'],
};
const USAGE = 'copperledger site [--dir cases] [--out site] [--title T] [--json]';

/** @param {string} p */
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** 案例名 → 安全的文件名/链接 */
export function slugOf(name) {
  return String(name)
    .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/** 案例名 → 目录（供页面取 IR 用） */
function caseDirs(root) {
  const map = new Map();
  for (const d of readdirSync(root)) {
    const p = join(root, d);
    try {
      if (!statSync(p).isDirectory()) continue;
      const meta = readJson(join(p, 'case.json'));
      if (meta?.name) map.set(meta.name, { dir: p, meta });
    } catch { /* 不是案例目录 */ }
  }
  return map;
}

/**
 * 离线通道的案例没有 DRC 判词（引擎不参与），此时页面上不该假装有判词：
 * 只把连通侧的数字留出来，几何判词全 0 并可由"没有 DRC 通道"解释。
 */
function emptyCounts() {
  const counts = {};
  for (const c of [...GEOMETRIC, ...NON_GEOMETRIC]) counts[c] = 0;
  return counts;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdSite(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'site', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const dir = resolve(String(a.dir ?? 'cases'));
  const outDir = resolve(String(a.out ?? 'site'));

  let ev;
  try {
    ev = evaluateCases({ dir });
  } catch (e) {
    console.error(`跑案例失败：${e?.message ?? e}`);
    return 2;
  }

  const dirs = caseDirs(dir);
  const items = [];

  for (const r of ev.results) {
    // 跨案例回归是"两个案例之间"的检查，不是案例本身，不单独出页
    if (r.name.includes('⇐')) continue;

    const hit = dirs.get(r.name);
    let ir = null;
    let meta = hit?.meta ?? {};
    if (hit) {
      const irPath = join(hit.dir, meta.inputs?.ir ?? 'ir.json');
      if (existsSync(irPath)) {
        try { ir = readJson(irPath); } catch { ir = null; }
      }
    }

    const report = ev.reports[r.name] ?? null;
    const verdict = report && Array.isArray(report.items) ? report : null;

    // 连通摘要：案例本身没声明 conn.expect 时现算一次，
    // 免得网页上"短路 / 未连接网络"是一串破折号（纯离线通道尤其常见）。
    let conn = ev.reports[`${r.name}::conn`] ?? null;
    if (!conn && ir?.prims?.length) {
      try { conn = buildConnectivity(ir, {}); } catch { conn = null; }
    }

    items.push({
      slug: slugOf(r.name),
      name: r.name,
      title: r.title ?? meta.title ?? '',
      ok: r.ok,
      checks: r.checks,
      ir,
      verdict,
      counts: verdict ? classCounts(verdict) : emptyCounts(),
      conn,
      elec: ev.reports[`${r.name}::elec`] ?? null,
      current: ev.reports[`${r.name}::current`] ?? null,
      reconcile: ev.reports[`${r.name}::reconcile`] ?? null,
    });
  }

  const generatedAt = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const files = buildSite({
    title: a.title ? String(a.title) : 'CopperLedger · 案例总览',
    generatedAt,
    items,
    assertions: { passed: ev.passed, total: ev.total },
    notes: [
      '判词 ≠ 缺陷。<b>真实违规</b>是"本地几何实测确认"的那几条；引擎报的其余条目要么同网、要么实测满足、要么找不到对象（灰点），要么两种解释都成立（黄点，未裁定）。',
      '<b>未裁定</b>既不算通过也不算豁免：它出现在门禁里就是"没结论"，需要人工或更多几何证据。',
      '<b>连通性 / 网表不一致</b>是引擎自己给的判词类型，本工具只统计、不替你裁决。',
    ],
  });

  mkdirSync(outDir, { recursive: true });
  for (const f of files) writeFileSync(join(outDir, f.path), f.html, 'utf8');

  const indexPath = join(outDir, 'index.html');
  const bytes = files.reduce((n, f) => n + Buffer.byteLength(f.html, 'utf8'), 0);

  if (a.json) {
    console.log(JSON.stringify({
      out: outDir,
      index: indexPath,
      pages: files.map((f) => f.path),
      cases: items.length,
      assertions: { passed: ev.passed, total: ev.total },
      bytes,
    }, null, 2));
  } else {
    console.log(`站点已写出：${indexPath}`);
    console.log(`  页面      ${files.length} 个（1 张总览 + ${items.length} 个案例），共 ${(bytes / 1024).toFixed(0)} KB`);
    console.log(`  断言      ${ev.passed}/${ev.total}`);
    for (const it of items) {
      const geo = GEOMETRIC.reduce((n, c) => n + (it.counts[c] ?? 0), 0);
      const non = NON_GEOMETRIC.reduce((n, c) => n + (it.counts[c] ?? 0), 0);
      const real = realCount(it.counts);
      console.log(`  ${it.ok ? 'ok  ' : 'FAIL'} ${it.name.padEnd(16)} 判词 ${String(geo).padStart(4)} 条（非几何 ${non}）  真实 ${real}  待复核 ${pendingCount(it.counts)}`);
    }
    console.log('\n用浏览器打开它：');
    console.log(`  file:///${indexPath.replace(/\\/g, '/')}`);
  }

  return ev.allOk ? 0 : 1;
}