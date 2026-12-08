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
import { basename, dirname, extname, join, resolve } from 'node:path';

import { findEntry, listZipEntries, readZipEntry } from '../ir/zip.js';
import { parseGerber } from '../gerber/parse.js';
import { summarizeGerber } from '../gerber/measure.js';
import { layerOfFile, reconcile } from '../gerber/reconcile.js';

/** 常见铜层与板框扩展名 */
const GERBER_RE = /\.(GTL|GBL|GKO|G\d+|GPT|GBP|GTS|GBS|GTO|GBO)$/i;

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { out._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[k] = true;
    else { out[k] = next; i++; }
  }
  return out;
}

/**
 * 把 --gerber 指向的东西读成 [{name, text}]。
 * @param {string} p
 */
export function readGerberSource(p) {
  const abs = resolve(p);
  if (!existsSync(abs)) throw new Error(`找不到 ${abs}`);
  const st = statSync(abs);
  if (st.isDirectory()) {
    return readdirSync(abs)
      .filter((n) => GERBER_RE.test(n))
      .sort()
      .map((n) => ({ name: n, text: readFileSync(join(abs, n), 'utf8') }));
  }
  const buf = readFileSync(abs);
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const entries = listZipEntries(buf);
    return entries
      .filter((e) => e.size > 0 && GERBER_RE.test(e.name))
      .map((e) => ({ name: basename(e.name), text: readZipEntry(buf, e).toString('utf8') }));
  }
  // 单个文件
  if (GERBER_RE.test(abs)) return [{ name: basename(abs), text: buf.toString('utf8') }];
  throw new Error(`${abs} 既不是 Gerber、也不是含 Gerber 的 zip/目录`);
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdReconcile(argv) {
  const a = parseArgs(argv);
  const irPath = a._[0];
  if (!irPath || !a.gerber) {
    console.error('用法: copperledger reconcile <ir.json> --gerber <Gerber.zip|目录> [--json] [--out F]');
    return 2;
  }
  const asJson = !!a.json;
  const ir = JSON.parse(readFileSync(resolve(String(irPath)), 'utf8'));

  let files;
  try {
    files = readGerberSource(String(a.gerber));
  } catch (e) {
    console.error(`读取 Gerber 失败: ${e?.message ?? e}`);
    return 2;
  }
  if (!files.length) {
    console.error(`在 ${a.gerber} 里没找到 Gerber 文件（认的扩展名：${GERBER_RE}）`);
    return 2;
  }

  /** @type {{name:string, summary:any, layer:string|number|null}[]} */
  const parsed = [];
  for (const f of files) {
    const g = parseGerber(f.text);
    parsed.push({ name: f.name, summary: summarizeGerber(g), layer: layerOfFile(f.name) });
  }

  const report = reconcile(ir, parsed, {
    tolMm: a.tol ? Number(a.tol) : undefined,
    areaTolRatio: a['area-tol'] ? Number(a['area-tol']) : undefined,
  });
  report.gerberFiles = parsed.map((p) => ({ name: p.name, layer: p.layer, ...p.summary }));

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
  console.log(`  Gerber 文件 ${files.length} 个，认出的铜层 ${report.layers.length} 个\n`);

  console.log('  层  文件                              flash   draw  region   面积 mm²    近似');
  for (const l of report.layers) {
    const g = l.gerber;
    console.log('  ' + String(l.layerId).padEnd(3) + String(l.file).padEnd(34) +
      String(g.flashes).padStart(6) + String(g.draws).padStart(7) + String(g.regions).padStart(7) +
      String(g.areaTotalMm2.toFixed(2)).padStart(11) +
      `   ${g.approximated.flashes + g.approximated.draws}`);
  }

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

  console.log(`\n结论：${report.verdict === 'pass' ? '对账通过' : `对账不一致（${report.failedCount} 项未通过）`}`);
  return report.verdict === 'pass' ? 0 : 1;
}