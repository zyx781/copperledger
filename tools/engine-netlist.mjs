#!/usr/bin/env node
/**
 * `tools/engine-netlist.mjs` —— 让引擎自己导出一份原理图网表，当**第二把尺子**。
 *
 * 链路（和 `tools/seed-real.mjs` 的第一段相同）：
 *   导出包 →（导入成工程）→（打开工程、等图纸一致）→ `getNetlistFile()` → `netlist.txt`
 *
 * 为什么值得单独做一个工具：`copperledger schematic` 的四层对账全是我们从记录流重建的，
 * 一直**没有外部尺子**（PCB 侧有引擎 DRC 当尺子，原理图侧没有）。有了这份网表，
 * 才能回答"我们自己重建的引脚→网络，和引擎算的是不是同一张图"。
 *
 * 用法：
 *   node tools/engine-netlist.mjs datasets/cache/oshwhub-sample7.epro2 --out .cl-netlist
 *   node tools/engine-netlist.mjs <包.epro2> --type Protel2 --keep
 *
 * 退出码：0 成功；2 环境/参数问题；3 导入或取网表失败。
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openBareEditor, openProject, invoke, closeSession } from '../src/eda/session.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const IMPORT_ENTRY = resolve(ROOT, 'src', 'eda', 'import.entry.js');
const PATHS_ENTRY = resolve(ROOT, 'src', 'eda', 'paths.entry.js');
const NETLIST_ENTRY = resolve(ROOT, 'src', 'eda', 'sch-netlist.entry.js');

const argv = process.argv.slice(2);
const a = { _: [] };
for (let i = 0; i < argv.length; i++) {
  const t = argv[i];
  if (!t.startsWith('--')) { a._.push(t); continue; }
  const k = t.slice(2);
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('--')) a[k] = true;
  else { a[k] = next; i++; }
}

const input = String(a._[0] ?? '');
if (!input) {
  console.error('用法：node tools/engine-netlist.mjs <导出包.epro2> [--out 目录] [--type JLCEDA] [--keep]');
  process.exit(2);
}
const inputAbs = resolve(input);
if (!existsSync(inputAbs)) { console.error(`文件不存在：${inputAbs}`); process.exit(2); }
const outDir = resolve(String(a.out ?? '.cl-netlist'));
const timeoutMs = Number(a.timeout ?? 600_000);
/** `--visible`：用**可见窗口**开一个会话（F99 的未验证假设：文档层 API 可能要渲染才初始化） */
const headless = a.visible !== true;

function findEprj3(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { const hit = findEprj3(p); if (hit) return hit; }
    else if (name.toLowerCase().endsWith('.eprj3')) return p;
  }
  return null;
}

let session = null;
let projSession = null;
let work = null;
const close = (id) => { if (id) { try { closeSession(id, { destroy: true }); } catch { /* ignore */ } } };
const fail = (code, msg) => {
  console.error(msg);
  close(projSession); close(session);
  if (!a.keep && work) rmSync(work, { recursive: true, force: true });
  process.exit(code);
};

try { session = openBareEditor({ headless }).sessionId; } catch (e) { fail(2, `打不开 EDA 会话：${e?.message ?? e}`); }
let roots = null;
try { roots = await invoke(session, PATHS_ENTRY, {}, 60_000); } catch { roots = null; }
const projectsRoot = a.stage ? resolve(String(a.stage)) : roots?.projectsPaths?.[0];
if (!projectsRoot) fail(2, '读不到工程根：请用 --stage 指定');

const tag = createHash('sha1').update(inputAbs).digest('hex').slice(0, 10);
work = join(projectsRoot, '_cl-netlist', tag);
mkdirSync(work, { recursive: true });
const staged = join(work, basename(inputAbs));
copyFileSync(inputAbs, staged);
const projDir = join(work, 'proj');
mkdirSync(projDir, { recursive: true });

let imported = null;
try { imported = await invoke(session, IMPORT_ENTRY, { uri: staged, folderPath: projDir, fileFormat: 'eprj3', importOption: a.importOption }, timeoutMs); } catch (e) { imported = { ok: false, error: String(e?.message ?? e) }; }
if (!imported?.ok) fail(3, `导入失败：${imported?.error ?? JSON.stringify(imported)}`);
console.log(`导入选项：${imported.importOption ?? '(默认)'}；工程：${imported.imported?.friendlyName ?? '?'}`);
const eprj3 = findEprj3(projDir);
if (!eprj3) fail(3, '导入成功但找不到 .eprj3');
close(session); session = null;

try { projSession = openProject(eprj3, { headless }).sessionId; } catch (e) { fail(3, `打开工程失败：${e?.message ?? e}`); }
if (!headless) console.log('用了可见窗口（--visible）：会短暂弹出编辑器窗口，结束时自动关闭。');

let nl = null;
try { nl = await invoke(projSession, NETLIST_ENTRY, { netlistType: String(a.type ?? 'JLCEDA') }, timeoutMs); } catch (e) { nl = { ok: false, error: String(e?.message ?? e) }; }
if (!nl?.ok) {
  if (nl?.warnings?.length) for (const w of nl.warnings) console.error('  warn ' + w);
  if (nl?.schematicRawKeys) console.error('  图纸列表对象的键：' + nl.schematicRawKeys.join(','));
  if (nl?.apiProbe) console.error('  API 探测：' + JSON.stringify(nl.apiProbe));
  if (nl?.schematics) console.error('  图页数：' + nl.schematics.length + ' → ' + JSON.stringify(nl.schematics.slice(0, 3)));
  fail(3, `取网表失败：${nl?.error ?? JSON.stringify(nl)}`);
}
if (a.debug) console.log('DEBUG invoke 返回字段：' + Object.keys(nl).join(',') + '\n' + JSON.stringify({ ...nl, text: undefined }).slice(0, 1500));

mkdirSync(outDir, { recursive: true });
const txtPath = join(outDir, 'netlist.txt');
writeFileSync(txtPath, nl.text ?? '', 'utf8');
writeFileSync(join(outDir, 'meta.json'), JSON.stringify({
  source: basename(inputAbs),
  project: imported.imported?.friendlyName ?? null,
  netlistType: nl.netlistType, fileName: nl.fileName,
  chars: nl.chars, lines: nl.lines, warnings: nl.warnings ?? [],
}, null, 1), 'utf8');

console.log(`网表：${txtPath}（格式 ${nl.netlistType}，${nl.chars} 字符 / ${nl.lines} 行）`);
if (nl.warnings?.length) for (const w of nl.warnings) console.log('  warn ' + w);
console.log('--- 前 12 行 ---');
console.log(String(nl.head ?? '').split('\n').slice(0, 12).join('\n'));

close(projSession); projSession = null;
if (!a.keep) rmSync(work, { recursive: true, force: true });
process.exit(0);