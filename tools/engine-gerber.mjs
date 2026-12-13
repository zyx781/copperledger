#!/usr/bin/env node
/**
 * `tools/engine-gerber.mjs` —— 让编辑器导出**真实 Gerber**，展开到目录里，用来核对
 * "Gerber 文件名 ↔ IR 层号"这条映射（`src/gerber/reconcile.js` 的 `layerOfFile()`）。
 *
 * 为什么必须真的导一次（F108）：
 *   `layerOfFile()` 假设编辑器把第 k 个内层写成 `.G<k>`，于是 `.G1 → 15`（14 + k）。
 *   这条假设此前只有**单测**（`test/gerber.test.js` 断言 `layerOfFile('x.G1') === 15`），
 *   **没有任何一次真实导出**印证过。命名一旦不是 `.G<k>`，内层就会被对到错的层上，
 *   而因为"两层都有图元"，对账还会显示 pass —— 这正是 R10 的老毛病。
 *
 * 两种入口：
 *
 *   A. `--project <工程.eprj3>`（推荐；ONLINE 模式也能用）
 *      直接打开一个**已经在磁盘上**的工程（文件夹型 `.eprj3`），导出 Gerber。
 *      ONLINE 模式禁止 `importProjectByProjectFile` 与 `getProjectsPaths`，
 *      所以 `.epro2` 导入那条路在当前环境走不通（F108 实测报错原文见 findings）。
 *
 *   B. `<导出包.epro2> --stage <工程根>`
 *      复制进工程根 → 导入成 `.eprj3` → 打开 → 导出。仅在半离线/离线模式可用。
 *
 * 用法：
 *   node tools/engine-gerber.mjs --project "C:/.../X86-PC-eprj3/X86-PC-eprj3.eprj3" --out datasets/cache/gerber/x86
 *   node tools/engine-gerber.mjs datasets/cache/jlc-h610.epro2 --stage "C:/Users/<u>/Documents/LCEDA-Pro/projects" --out out/gerber
 *
 * 退出码：0 成功；2 没有客户端 / 路径不对 / 没有工程根；3 导入或导出失败。
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { openBareEditor, openProject, invoke, closeSession } from '../src/eda/session.js';
import { listZipEntries, readZipEntry } from '../src/ir/zip.js';
import { layerOfFile } from '../src/gerber/reconcile.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const IMPORT_ENTRY = resolve(HERE, '..', 'src', 'eda', 'import.entry.js');
const PATHS_ENTRY = resolve(HERE, '..', 'src', 'eda', 'paths.entry.js');
const GERBER_ENTRY = resolve(HERE, '..', 'src', 'eda', 'gerber.entry.js');

const USAGE = 'node tools/engine-gerber.mjs (--project 工程.eprj3 | <导出包.epro2> --stage <工程根>) --out <目录> '
  + '[--keep] [--json] [--timeout 毫秒]';
const SCRIPT = 'tools/engine-gerber.mjs';
const VALUE_FLAGS = ['--out', '--stage', '--project', '--timeout'];

/**
 * 取第一个**位置参数**（要导入的导出包）。不能写 `argv.find(t => !t.startsWith('-'))`：
 * 那会把 `--project` 的取值当成位置参数，于是"打开了工程又说二选一"自相矛盾。
 * @param {string[]} list
 */
function positionalOnly(list) {
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t.startsWith('--')) {
      if (VALUE_FLAGS.includes(t) && !t.includes('=')) i++; // 跳掉它的值
      continue;
    }
    return t;
  }
  return null;
}
const argv = process.argv.slice(2);
assertKnown(argv, {
  bool: ['--keep', '--json'],
  value: ['--out', '--stage', '--project', '--timeout'],
  script: SCRIPT,
  usage: USAGE,
});

const projectArg = flagValue(argv, '--project', { script: SCRIPT, usage: USAGE });
const stageArg = flagValue(argv, '--stage', { script: SCRIPT, usage: USAGE });
const outDirArg = flagValue(argv, '--out', { script: SCRIPT, usage: USAGE });
const timeoutMs = Number(flagValue(argv, '--timeout', { script: SCRIPT, usage: USAGE }) ?? 900_000);
const keep = argv.includes('--keep');
const asJson = argv.includes('--json');

const input = String(positionalOnly(argv) ?? '');
if (!outDirArg || (!projectArg && !input)) {
  console.error(`用法：${USAGE}`);
  process.exit(2);
}
if (projectArg && input) {
  console.error('--project 与 导出包 只能二选一（一个是"打开现成工程"，一个是"导入导出包"）');
  process.exit(2);
}

const outDir = resolve(outDirArg);
const label = projectArg ? basename(projectArg).replace(/\.[^.]+$/, '') : basename(input).replace(/\.[^.]+$/, '');

/** 找一个不会被同名占用的工作目录 */
function makeWorkdir(root, tag) {
  const base = join(root, '_cl-gerber', tag);
  if (!existsSync(base)) { mkdirSync(base, { recursive: true }); return base; }
  const alt = `${base}-${Date.now().toString(36)}`;
  mkdirSync(alt, { recursive: true });
  return alt;
}

/** 在 proj 目录里找到刚导入的 `.eprj3` */
function findEprj3(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      const hit = findEprj3(p);
      if (hit) return hit;
    } else if (name.toLowerCase().endsWith('.eprj3')) return p;
  }
  return null;
}

let session = null;
process.on('exit', () => {
  if (session) { try { closeSession(session, { destroy: true }); } catch { /* 已关闭 */ } }
});

let eprj3;
/** 导入出来的临时工作目录（只有 B 路才有；跑完删） */
let work = null;

if (projectArg) {
  // A 路：直接打开磁盘上的工程
  eprj3 = resolve(projectArg);
  if (!existsSync(eprj3)) {
    console.error(`工程不存在：${eprj3}`);
    process.exit(2);
  }
} else {
  // B 路：导出包 → 工程根 → 导入
  const inputAbs = resolve(input);
  if (!existsSync(inputAbs)) {
    console.error(`文件不存在：${inputAbs}`);
    process.exit(2);
  }
  try {
    session = openBareEditor({ headless: true });
  } catch (e) {
    console.error(`打不开 EDA 客户端会话：${e?.message ?? e}`);
    process.exit(2);
  }
  const roots = await invoke(session.sessionId, PATHS_ENTRY, {}, 60_000);
  // ONLINE 模式下 `sys_FileSystem.getProjectsPaths()` 直接抛"非半、全离线客户端环境无法调用本接口"，
  // 所以工程根必须由调用方给（--stage）。
  const projectsRoot = stageArg ? resolve(stageArg) : roots?.projectsPaths?.[0];
  if (!projectsRoot) {
    console.error('读不到工程根：ONLINE 模式请用 --stage 指定工程根内的目录（或改用 --project 打开现成工程）');
    console.error(`  paths.entry 的返回：${JSON.stringify(roots).slice(0, 200)}`);
    process.exit(2);
  }
  const tag = createHash('sha1').update(inputAbs).digest('hex').slice(0, 10);
  work = makeWorkdir(projectsRoot, tag);
  const staged = join(work, `${basename(inputAbs).replace(/[^\x20-\x7e]/g, '_')}`);
  copyFileSync(inputAbs, staged.endsWith('.epro2') ? staged : `${staged}.epro2`);
  const projDir = join(work, 'proj');
  mkdirSync(projDir, { recursive: true });

  const imported = await invoke(session.sessionId, IMPORT_ENTRY, { uri: staged, folderPath: projDir, fileFormat: 'eprj3' }, timeoutMs);
  if (!imported?.ok) {
    console.error(`导入失败：${JSON.stringify(imported?.error ?? imported)}`);
    if (!keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  eprj3 = findEprj3(projDir);
  if (!eprj3) {
    console.error(`导入成功但没找到 .eprj3（${projDir}）`);
    if (!keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  closeSession(session.sessionId, { destroy: true });
  session = null;
}

// 打开工程、导出 Gerber
const projSession = openProject(eprj3, { headless: true }).sessionId;
let value = null;
try {
  value = invoke(projSession, GERBER_ENTRY, {}, timeoutMs);
} finally {
  try { closeSession(projSession, { destroy: true }); } catch { /* ignore */ }
}
if (!value?.ok || !value.b64) {
  console.error(`Gerber 导出失败：${JSON.stringify(value?.error ?? value?.steps ?? value)}`);
  if (work && !keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}

// 落 zip 并展开（用仓库自己的 zip 读取器，不引依赖）
mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, `${label}-gerber.zip`);
const zipBuf = Buffer.from(value.b64, 'base64');
writeFileSync(zipPath, zipBuf);

const files = [];
for (const e of listZipEntries(zipBuf).filter((x) => x.size > 0)) {
  const name = basename(e.name);
  const data = readZipEntry(zipBuf, e);
  writeFileSync(join(outDir, name), data);
  files.push({ name, bytes: data.length, layerId: layerOfFile(name) });
}

if (work && !keep) rmSync(work, { recursive: true, force: true });

const copperLayers = files
  .filter((f) => typeof f.layerId === 'number')
  .map((f) => ({ name: f.name, layerId: f.layerId, bytes: f.bytes }))
  .sort((a, b) => a.layerId - b.layerId);
const unknown = files.filter((f) => f.layerId === null).map((f) => f.name);

const summary = {
  project: eprj3,
  outDir,
  zip: zipPath,
  zipBytes: zipBuf.length,
  entries: files.length,
  copperLayers,
  unknown,
  steps: value.steps,
};
if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`Gerber 已展开：${outDir}（zip ${(zipBuf.length / 1024).toFixed(1)} KB，${files.length} 个文件）`);
  console.log('  识别为铜层的：');
  for (const l of copperLayers) {
    console.log(`    ${l.name.padEnd(30)} → IR 层 ${String(l.layerId).padStart(2)}  ${(l.bytes / 1024).toFixed(1)} KB`);
  }
  if (unknown.length) console.log(`  未识别层号的 ${unknown.length} 个：${unknown.join(', ')}`);
  if (work && keep) console.log(`  保留现场：${work}`);
}
process.exit(0);
