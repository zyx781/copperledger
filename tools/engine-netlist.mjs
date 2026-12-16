#!/usr/bin/env node
/**
 * `tools/engine-netlist.mjs` —— 读引擎里那张**网表**的指纹，用来回答 F110 留下的那个问题：
 * 「连通/网表类判词以哪条通道为准？」
 *
 * 背景：`jlc-full-objects` 离线 DRC 报 21 条（含 16 条 `No Connection` + 1 条 `Netlist Error`），
 * 同一份 `.epro2` 走在线通道只报 4 条（全是 Safe Spacing）。0 条既可能是"真的都连上了"，
 * 也可能是"引擎根本没查"。判据是：**PCB 自己那张网表里有没有引脚绑定**。
 * 所以这个工具不跑 DRC，只把三条读数摆在一起：
 *   ① PCB 侧网表（`pcb_Net.getNetlist` / `getAllNetName`）—— 引擎 DRC 判连通时用的就是它；
 *   ② 原理图侧网表（`sch_ManufactureData.getNetlistFile`）—— 有原理图才有；
 *   ③ 我们离线 IR 的连通重建（可选 `--ir`，读 `exportMeta` 与网络数）。
 *
 * 用法：
 *   # 离线通道：导入成临时本地工程再读（结论对"离线导入是否丢网表绑定"直接可判）
 *   node tools/engine-netlist.mjs datasets/cache/jlc-full-objects.epro2 --json
 *   # 在线通道：导入到已有云工程（同 engine-drc 的 --online 约束）
 *   node tools/engine-netlist.mjs <导出包> --online --project <工程UUID> --stage <工程根> [--pcb <板名|UUID>]
 *
 * 退出码：0 成功；2 环境/参数问题（没客户端、文件不存在、没有工程根）；3 导入或采集失败。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { openBareEditor, openProject, invoke, closeSession } from '../src/eda/session.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const IMPORT_ENTRY = resolve(HERE, '..', 'src', 'eda', 'import.entry.js');
const IMPORT_ONLINE_ENTRY = resolve(HERE, '..', 'src', 'eda', 'import-online.entry.js');
const PATHS_ENTRY = resolve(HERE, '..', 'src', 'eda', 'paths.entry.js');
const NETLIST_ENTRY = resolve(HERE, '..', 'src', 'eda', 'netlist.entry.js');

const SCRIPT = 'tools/engine-netlist.mjs';
const USAGE = 'node tools/engine-netlist.mjs <导出包.epro2> [--out netlist.json] [--ir ir.json] [--pcb UUID|名字] '
  + '[--online --project <工程UUID> [--stage <工程根>]] [--bindings [--pad-refs U1,U3]] [--deep] [--sch] [--call-ms 60000] [--keep] [--json] [--timeout 毫秒]';

const argv = process.argv.slice(2);
assertKnown(argv, {
  bool: ['--keep', '--json', '--online', '--deep', '--sch', '--bindings'],
  value: ['--pad-refs', '--out', '--ir', '--pcb', '--project', '--stage', '--timeout', '--project-wait', '--call-ms'],
  script: SCRIPT,
  usage: USAGE,
});

const a = { _: [] };
{
  const valueFlags = new Set(['--pad-refs', '--out', '--ir', '--pcb', '--project', '--stage', '--timeout', '--project-wait', '--call-ms']);
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('-')) { a._.push(t); continue; }
    if (valueFlags.has(t)) { a[String(t).slice(2)] = argv[i + 1]; i++; continue; }
    a[t.replace(/^-+/, '')] = true;
  }
}
const online = argv.includes('--online');
if (a.bindings && (online || !a.pcb)) { console.error('--bindings 仅支持明确指定 PCB UUID 的离线副本'); process.exit(2); }
const padRefs=a['pad-refs']?.split(',').map(s=>s.trim());
if(padRefs && (!a.bindings || padRefs.some(s=>!s))){console.error('--pad-refs 需要 --bindings 和明确位号');process.exit(2);}
const input = String(a._[0] ?? '');
if (!input) {
  console.error(`用法：${USAGE}`);
  process.exit(2);
}
const inputAbs = resolve(input);
if (!existsSync(inputAbs)) {
  console.error(`文件不存在：${inputAbs}`);
  process.exit(2);
}
const timeoutMs = Number(flagValue(argv, '--timeout', { script: SCRIPT, usage: USAGE }) ?? 600_000);
const outPath = resolve(String(a.out ?? 'out/engine-netlist.json'));

/** 网表文本 → 指纹 + 粗粒度形状（不同格式行结构不同，这里只数"能数清楚的"） */
function summarize(text) {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const nonEmpty = lines.filter((l) => l.trim().length);
  const sha1 = createHash('sha1').update(text).digest('hex');
  // 常见网表格式的"声明行"前缀：Protel/PADS 用 '[' ']' '(' ')' '*'，JLCEDA_PRO 用 'NET'/'~'，
  // 数不清就只给总数，绝不猜一个"网络数"出来（没读到 ≠ 没有）。
  const byPrefix = {};
  for (const l of nonEmpty) {
    const m = /^([^\sA-Za-z0-9_]{0,2}[A-Za-z]{0,8})/.exec(l.trim());
    const k = (m?.[1] ?? '').slice(0, 8) || '(其他)';
    byPrefix[k] = (byPrefix[k] ?? 0) + 1;
  }
  return {
    chars: text.length, lines: lines.length, nonEmptyLines: nonEmpty.length, sha1,
    byPrefix: Object.fromEntries(Object.entries(byPrefix).sort((x, y) => y[1] - x[1]).slice(0, 12)),
    head: text.slice(0, 1600),
  };
}

let session = null;
const cleanup = () => {
  if (session) { try { closeSession(session.sessionId, { destroy: true }); } catch { /* 已关闭 */ } session = null; }
};
process.on('exit', cleanup);

let work = null;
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

try {
  session = openBareEditor({ headless: true });
} catch (e) {
  console.error(`打不开 EDA 客户端会话（装了客户端并且 lceda-pro 在 PATH 上吗？）：${e?.message ?? e}`);
  process.exit(2);
}

let roots = null;
try {
  roots = await invoke(session.sessionId, PATHS_ENTRY, {}, 60_000);
} catch (e) { roots = { ok: false, error: String(e?.message ?? e) }; }
const projectsRoot = a.stage ? resolve(String(a.stage)) : roots?.projectsPaths?.[0];
if (!projectsRoot) {
  console.error('读不到工程根：请用 --stage <目录> 指定一个工程根内的目录');
  if (online) console.error('  ONLINE 模式必然走到这里（`getProjectsPaths()` 明确报"非半、全离线客户端环境无法调用本接口"）。');
  process.exit(2);
}

// 导出包必须先复制进工程根（`sys_FileSystem` 只认根内路径，F87）
const tag = createHash('sha1').update(inputAbs).digest('hex').slice(0, 10);
work = join(projectsRoot, '_cl-netlist', tag);
if (existsSync(work)) work = `${work}-${Date.now().toString(36)}`;
mkdirSync(work, { recursive: true });
const stagedName = basename(inputAbs).replace(/[^\x20-\x7e]/g, '_');
const staged = join(work, stagedName.endsWith('.epro2') ? stagedName : `${stagedName}.epro2`);
copyFileSync(inputAbs, staged);
const sourceSha256 = createHash('sha256').update(readFileSync(staged)).digest('hex');

let pcbUuid = a.pcb ? String(a.pcb) : undefined;
let pcbs = [];
let imported = null;

if (online) {
  if (!a.project) {
    console.error('--online 需要 --project <工程 UUID>：ONLINE 模式只能导入到**已有工程**');
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(2);
  }
  let imp = null;
  try {
    imp = await invoke(session.sessionId, IMPORT_ONLINE_ENTRY, { uri: staged, projectUuid: String(a.project) }, timeoutMs);
  } catch (e) {
    console.error(`导入（ONLINE）调用失败：${e?.message ?? e}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  if (!imp?.ok) {
    console.error(`导入（ONLINE）失败：${imp?.error ?? JSON.stringify(imp)}`);
    for (const s of imp?.steps ?? []) console.error(`  ${s.k}: ${JSON.stringify(s.v)}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  if (imp.warning) console.error(`注意：${imp.warning}`);
  imported = imp.imported ?? null;
  pcbs = imp.pcbs ?? [];
} else {
  const projDir = join(work, 'proj');
  mkdirSync(projDir, { recursive: true });
  let imp = null;
  try {
    imp = await invoke(session.sessionId, IMPORT_ENTRY, { uri: staged, folderPath: projDir, fileFormat: 'eprj3' }, timeoutMs);
  } catch (e) {
    console.error(`导入调用失败：${e?.message ?? e}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  if (!imp?.ok) {
    console.error(`导入失败：${imp?.error ?? JSON.stringify(imp)}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  const eprj3 = findEprj3(projDir);
  if (!eprj3) {
    console.error(`导入成功但没找到 .eprj3（${projDir} 下）`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  imported = { ...(imp.imported ?? {}), eprj3 };
  // 本地工程换一个会话打开（导入会话拿不到工程上下文）
  closeSession(session.sessionId, { destroy: true });
  session = null;
  try {
    session = openProject(eprj3, { headless: true });
  } catch (e) {
    console.error(`打开导入后的工程失败：${e?.message ?? e}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  // 离线通道不在这里列 PCB：工程树可能在会话刚起来时还没装载完，
  // 交给 `netlist.entry` 里的 `waitProjectTree` 去等（F40 的老坑）。
  pcbs = null;
}

if (pcbs && !pcbs.length) {
  console.error('工程里没有 PCB（这不是"0 个网络"，是"没找到板"）');
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}
if (pcbs && pcbs.length > 1 && !a.pcb) {
  console.error(`注意：工程里有 ${pcbs.length} 块 PCB：${pcbs.map((p) => p.name).join(' / ')}；默认取最后一块`);
}
let target = null;
if (pcbs) {
  target = pcbUuid ? (pcbs.find((p) => p.uuid === pcbUuid || p.name === pcbUuid) ?? null) : pcbs[pcbs.length - 1];
  if (!target) {
    console.error(`--pcb ${pcbUuid} 在列表里找不到：${pcbs.map((p) => `${p.name}(${p.uuid})`).join(' / ')}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  pcbUuid = target.uuid;
}

let value = null;
try {
  value = await invoke(session.sessionId, NETLIST_ENTRY, {
    pcbUuid,
    projectWaitMs: Number(a['project-wait'] ?? 60_000),
    callMs: Number(a['call-ms'] ?? 60_000),
    deep: argv.includes('--deep'),
    padRefs,
    bindings: Boolean(a.bindings),
    projectUuid: imported?.uuid,
    maxChars: a.bindings ? 4000000 : 200000,
    sch: argv.includes('--sch'),
  }, timeoutMs);
} catch (e) {
  console.error(`网表采集调用失败：${e?.message ?? e}`);
} finally {
  try { closeSession(session.sessionId, { destroy: true }); } catch { /* ignore */ }
  session = null;
}

if (!a.keep) rmSync(work, { recursive: true, force: true });
if (!value?.ok) {
  console.error(`网表采集失败：${JSON.stringify(value?.error ?? value, null, 2)}`);
  process.exit(3);
}

// 可选：把离线 IR 的网络数摆进来对账（同一块板的第三条读数）
let irSide = null;
if (a.ir) {
  const irPath = resolve(String(a.ir));
  if (!existsSync(irPath)) {
    console.error(`--ir 指向的 IR 不存在：${irPath}`);
    process.exit(2);
  }
  const ir = JSON.parse(readFileSync(irPath, 'utf8'));
  const pads = (ir.prims ?? []).filter((p) => p.kind === 'pad');
  const nets = new Set(pads.map((p) => p.net).filter(Boolean));
  irSide = {
    file: irPath,
    docUuid: ir?.exportMeta?.docUuid ?? null,
    prims: (ir.prims ?? []).length,
    padInstances: pads.length,
    padInstancesWithoutNet: pads.filter((p) => !p.net).length,
    distinctPadNets: nets.size,
  };
}

const pcbNet = value.pcbNet?.netlist ?? null;
const schNet = value.schNet?.netlist ?? null;
const summary = {
  sourceSha256,
  mode: online ? 'online' : 'offline',
  input: inputAbs,
  project: { uuid: String(online ? a.project : imported?.uuid ?? ''), name: imported?.friendlyName ?? null },
  pcb: value.pcb ?? target,
  padInventory:value.padInventory,
  pcbsInProject: pcbs ? pcbs.length : null,
  pcbSide: {
    netNames: value.pcbNet?.names?.count ?? null,
    netNamesSample: value.pcbNet?.names?.sample ?? null,
    detailCount: value.pcbNet?.detail?.count ?? null,
    detailKeys: value.pcbNet?.detail?.keys ?? null,
    netlist: pcbNet ? { type: pcbNet.type, ...summarize(pcbNet.text) } : null,
  },
  schSide: {
    docs: value.schNet?.docs ?? null,
    netlist: schNet ? { type: schNet.type, ...summarize(schNet.text) } : null,
  },
  irSide,
  calls: value.calls ?? [],
  warnings: value.warnings ?? [],
};

if (a.bindings) {
  if (online || !pcbUuid || value.pcb?.uuid !== pcbUuid || (irSide && irSide.docUuid!==pcbUuid) ||
      !pcbNet?.text || pcbNet.type !== 'Protel2' || pcbNet.chars!==pcbNet.text.length) {
    console.error('网表不完整、格式不符或同板身份未确认，拒绝导出绑定');
    process.exit(3);
  }
  summary.bindings={type:pcbNet.type,text:pcbNet.text,sha256:createHash('sha256').update(pcbNet.text).digest('hex')};
}
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(summary, null, 1), 'utf8');

if (a.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`网表指纹：${outPath}`);
  console.log(`  模式      ${summary.mode}　工程 ${summary.project.name ?? summary.project.uuid}`);
  console.log(`  板        ${summary.pcb?.name ?? '?'}（${summary.pcb?.uuid ?? '?'}）　工程内 ${pcbs ? pcbs.length : '?'} 块`);
  console.log(`  PCB 侧    网络名 ${summary.pcbSide.netNames ?? '读不到'} 个；详细结构 ${summary.pcbSide.detailCount ?? '读不到'} 条`
    + `；网表 ${pcbNet ? `${pcbNet.type} ${pcbNet.chars} 字符 / ${pcbNet.lines} 行 / sha1 ${summary.pcbSide.netlist?.sha1?.slice(0, 12)}` : '取不到'}`);
  console.log(`  原理图侧  ${value.schNet?.docs ? `${value.schNet.docs.length} 张图` : '清单读不到'}；`
    + `网表 ${schNet ? `${schNet.type} ${schNet.chars} 字符 / ${schNet.lines} 行 / sha1 ${summary.schSide.netlist?.sha1?.slice(0, 12)}` : '取不到'}`);
  if (irSide) {
    console.log(`  离线 IR   ${irSide.prims} 图元 / ${irSide.padInstances} 个焊盘实例（无网络 ${irSide.padInstancesWithoutNet}）/ ${irSide.distinctPadNets} 个焊盘网络`);
  }
  for (const w of summary.warnings) console.log(`  警告      ${w}`);
  for (const c of summary.calls) {
    console.log(`  调用      ${String(c.api).padEnd(42)} ${c.ok ? 'ok' : 'FAIL'} ${String(c.ms).padStart(7)} ms${c.error ? `  ${c.error}` : ''}`);
  }
  console.log('  注意：`getAllNetName` 为空 **不等于** 这块板没有网络，也可能是"这个通道不提供"——两种要分开看');
}
process.exit(0);
