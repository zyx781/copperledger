#!/usr/bin/env node
/**
 * `tools/engine-drc.mjs` —— 把一份**导出包**（`.epro2`）变成引擎 DRC 结果（`drc.json`）。
 *
 * 为什么要有这一步（F86 / F87）：
 *   · `.epro2` 在编辑器里**没有工程上下文**（`dmt_*` 全返回空），DRC 是画布层服务，调不到；
 *   · `.eprj3` 工程 8–10 秒就能出 DRC；
 *   · 所以流程是三段：导出包 →（导入成工程）→（打开工程跑 DRC）→ `drc.json`。
 *
 * 全部在**工程根内**的临时目录里做，跑完删掉（`--keep` 保留）：
 *   `<projectsRoot>/_cl-drc/<id>/`          ← 导出包副本（`sys_FileSystem` 只认根内路径）
 *   `<projectsRoot>/_cl-drc/<id>/proj/`     ← 导入出来的 `.eprj3`
 *
 * 用法：
 *   node tools/engine-drc.mjs datasets/cache/oshwhub-b1.epro2 --out out/b1-drc.json
 *   node tools/engine-drc.mjs <导出包> --out drc.json --pcb <UUID> --keep --json
 *   # ONLINE（已登录）模式：导入必须走"已有工程"，且导入→打开→DRC 要在同一会话里做完（F109）
 *   node tools/engine-drc.mjs <导出包> --out drc.json --online --project <临时工程UUID> [--stage <工程根>] [--pcb <uuid|名字>]
 *
 * 退出码：0 成功；2 没有客户端 / 文件不存在 / 工程根读不到（"没检查"不是"通过"）；3 导入或 DRC 失败。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { openBareEditor, openProject, invoke, closeSession } from '../src/eda/session.js';
import { judgeNetlistBinding } from '../src/eda/netlist-fingerprint.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const IMPORT_ENTRY = resolve(HERE, '..', 'src', 'eda', 'import.entry.js');
const IMPORT_ONLINE_ENTRY = resolve(HERE, '..', 'src', 'eda', 'import-online.entry.js');
const PATHS_ENTRY = resolve(HERE, '..', 'src', 'eda', 'paths.entry.js');
const DRC_ENTRY = resolve(HERE, '..', 'src', 'eda', 'drc.entry.js');
const NETLIST_ENTRY = resolve(HERE, '..', 'src', 'eda', 'netlist.entry.js');

const USAGE = 'node tools/engine-drc.mjs <导出包.epro2> --out drc.json [--board-of ir.json] [--pcb UUID|名字] '
  + '[--online --project <临时工程UUID> [--stage <工程根>]] [--keep] [--json] [--timeout 毫秒]';
const argv = process.argv.slice(2);
assertKnown(argv, {
  bool: ['--keep', '--json', '--online'],
  value: ['--out', '--board-of', '--pcb', '--project', '--stage', '--timeout', '--project-wait'],
  script: 'tools/engine-drc.mjs',
  usage: USAGE,
});

const a = { _: [] };
{
  const valueFlags = new Set(['--out', '--board-of', '--pcb', '--project', '--stage', '--timeout', '--project-wait']);
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('-')) { a._.push(t); continue; }
    if (valueFlags.has(t)) { a[t.slice(2)] = argv[i + 1]; i++; continue; }
    a[t.replace(/^-+/, '')] = true; // 开关：--keep / --json / --online
  }
}
const online = argv.includes('--online');

const input = String(a._[0] ?? '');
if (!input) {
  console.error('用法：node tools/engine-drc.mjs <导出包.epro2> --out drc.json [--board-of ir.json] [--pcb UUID] [--keep] [--json] [--timeout 毫秒]');
  process.exit(2);
}
const inputAbs = resolve(input);
if (!existsSync(inputAbs)) {
  console.error(`文件不存在：${inputAbs}`);
  process.exit(2);
}
const outPath = resolve(String(a.out ?? 'out/engine-drc.json'));
const timeoutMs = Number(a.timeout ?? 600_000);

// 对号约束（F87）：ir 与 drc 必须是**同一块板**。多板工程里两边各挑一块的后果是
// "6 条 No Connection" 配到 "2992 个图元的另一块板"上，判定与标注全废。
// `--board-of ir.json` 直接读 IR 的 exportMeta.docUuid 当目标板，并在结束时核对引擎实际用的板。
let pcbUuid = a.pcb ? String(a.pcb) : undefined;
let expectedDocUuid = null;
if (a['board-of']) {
  const irPath = resolve(String(a['board-of']));
  if (!existsSync(irPath)) {
    console.error(`--board-of 指向的 IR 不存在：${irPath}`);
    process.exit(2);
  }
  const ir = JSON.parse(readFileSync(irPath, 'utf8'));
  const docUuid = ir?.exportMeta?.docUuid ?? null;
  if (!docUuid) {
    console.error('--board-of 的 IR 里没有 exportMeta.docUuid，无法确定该对哪块板');
    process.exit(2);
  }
  pcbUuid = docUuid;
  expectedDocUuid = docUuid;
  console.error(`按 IR 对板：${docUuid}（${ir?.exportMeta?.channel ?? '?'}）`);
}

/** 找一个不会被同名占用的工作目录 */
function makeWorkdir(root, tag) {
  const base = join(root, '_cl-drc', tag);
  if (!existsSync(base)) { mkdirSync(base, { recursive: true }); return base; }
  const alt = `${base}-${Date.now().toString(36)}`;
  mkdirSync(alt, { recursive: true });
  return alt;
}

/** 在 proj 目录里找到刚导入的 `.eprj3`（导入会按工程友好名建一层目录） */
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
let work = null;
const cleanup = () => {
  if (session) { try { closeSession(session, { destroy: true }); } catch { /* 已关闭 */ } session = null; }
};
process.on('exit', cleanup);

// 1) 裸编辑器会话：拿工程根
try {
  session = openBareEditor({ headless: true });
} catch (e) {
  console.error(`打不开 EDA 客户端会话（装了客户端并且 lceda-pro 在 PATH 上吗？）：${e?.message ?? e}`);
  process.exit(2);
}

let roots = null;
try {
  roots = await invoke(session.sessionId, PATHS_ENTRY, {}, 60_000);
} catch (e) {
  roots = { ok: false, error: String(e?.message ?? e) };
}

const projectsRoot = a.stage
  ? resolve(String(a.stage))
  : roots?.projectsPaths?.[0];
if (!projectsRoot) {
  console.error('读不到工程根（`sys_FileSystem.getProjectsPaths()` 为空）：请用 --stage <目录> 指定一个工程根内的目录');
  if (online) {
    console.error('  ONLINE 模式必然走到这里：`getProjectsPaths()` 明确报"非半、全离线客户端环境无法调用本接口"，');
    console.error('  所以 ONLINE 必须显式给 --stage（例如 C:/Users/<你>/Documents/LCEDA-Pro/projects）。');
  }
  process.exit(2);
}

// 2) 把导出包复制进工程根（sys_FileSystem 只认根内路径，F87）
const tag = createHash('sha1').update(inputAbs).digest('hex').slice(0, 10);
work = makeWorkdir(projectsRoot, tag);
const stagedName = `${basename(inputAbs).replace(/[^\x20-\x7e]/g, '_')}`;
const staged = join(work, stagedName.endsWith('.epro2') ? stagedName : `${stagedName}.epro2`);
copyFileSync(inputAbs, staged);

if (online) {
  // ---- ONLINE（已登录）分支：导入到已有工程 → 同一会话里打开 → 跑 DRC（F109）----
  if (!a.project) {
    console.error('--online 需要 --project <临时工程 UUID>：ONLINE 模式只能导入到**已有工程**（离线路径形态被禁用）');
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

  const pcbs = imp.pcbs ?? [];
  if (!pcbs.length) {
    console.error('导入后工程里没有 PCB（这不是"0 条判词"，是"没找到板"）');
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  // 选板：--pcb 可以是 uuid 或名字；不给就取**列表最后一块**（最新导入的追加在末尾）
  const baseName = (n) => String(n ?? '').replace(/_\d+$/, '');
  const dup = pcbs.filter((p) => baseName(p.name) === baseName(pcbs[pcbs.length - 1]?.name));
  if (dup.length > 1 && !a.pcb) {
    console.error(`注意：工程里有 ${dup.length} 块同名板（${dup.map((p) => p.name).join(' / ')}）——同一份导出包被导入过多次。`);
    console.error('  重复导入只增不减：建议每批用一个**新的**临时工程，或用 --pcb <板名> 精确选板。');
  }
  // 多板导出包（一个 .epro2 里有多块 PCB）必须点名选板，否则"最后一块"可能不是你要对账的那块（F110 实测）
  if (pcbs.length > 1 && !a.pcb) {
    console.error(`注意：工程里有 ${pcbs.length} 块 PCB：${pcbs.map((p) => p.name).join(' / ')}`);
    console.error(`  默认取最后一块（${pcbs[pcbs.length - 1].name}）；要指定请用 --pcb <板名|uuid>。`);
  }
  let target = null;
  if (pcbUuid) {
    target = pcbs.find((p) => p.uuid === pcbUuid || p.name === pcbUuid) ?? null;
    if (!target) {
      console.error(`--pcb ${pcbUuid} 在工程的 PCB 列表里找不到：${pcbs.map((p) => `${p.name}(${p.uuid})`).join(' / ')}`);
      if (!a.keep) rmSync(work, { recursive: true, force: true });
      process.exit(3);
    }
  } else {
    target = pcbs[pcbs.length - 1];
  }

  let value = null;
  let fingerprint = null;
  try {
    value = await invoke(session.sessionId, DRC_ENTRY, { pcbUuid: target.uuid, projectWaitMs: Number(a['project-wait'] ?? 60_000) }, timeoutMs);
    // 顺手读一次网表指纹（F116）：同一会话、同一块板，"0 条 No Connection"到底是什么意思由它决定。
    // 读失败不能当"没问题"——判据函数对"没读到"给的是 partial/不可比。
    if (value?.ok) {
      try {
        const nl = await invoke(session.sessionId, NETLIST_ENTRY, { pcbUuid: target.uuid, projectWaitMs: Number(a['project-wait'] ?? 60_000), callMs: 20_000 }, timeoutMs);
        const side = nl?.pcbNet?.netlist ?? null;
        const nonEmptyLines = side ? side.text.split(/\r?\n/).filter((l) => l.trim().length).length : null;
        fingerprint = {
          netNames: nl?.pcbNet?.names?.count ?? null,
          nonEmptyLines,
          chars: side?.chars ?? null,
          type: side?.type ?? null,
          calls: nl?.calls ?? [],
        };
      } catch (e) {
        fingerprint = { netNames: null, nonEmptyLines: null, chars: null, error: String(e?.message ?? e) };
      }
    }
  } finally {
    try { closeSession(session.sessionId, { destroy: true }); } catch { /* ignore */ }
    session = null;
  }
  if (!value?.ok) {
    console.error(`DRC 采集失败：${JSON.stringify(value?.error ?? value, null, 2)}`);
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  const ranUuid = value?.pcb?.uuid ?? null;
  if (expectedDocUuid && ranUuid && ranUuid !== expectedDocUuid) {
    // ONLINE 导入会**重新分配文档 uuid**（实测：同一块板离线导入是 f99de79…，在线导入成 ecb28bc…），
    // 所以"按 IR 的 docUuid 对号"在这条路上不成立。这时不许静默接受，必须停下来说清楚怎么对。
    console.error(`对号失败：IR 的板 uuid 是 ${expectedDocUuid}，引擎跑的却是 ${ranUuid}（${value?.pcb?.name ?? '?'}）。`);
    console.error('  ONLINE 模式导入会重新分配文档 uuid，docUuid 对不上是预期行为；请改用 --pcb <板名> 选板，并人工核对板名。');
    if (!a.keep) rmSync(work, { recursive: true, force: true });
    process.exit(3);
  }
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(value, null, 1), 'utf8');
  // 连通/网表类在"导入的板"上是否可判，不再按判词条数猜，而是看**网表本身有没有绑定**（F115/F116）：
  // 导入板实测是 0 网络 / 只有表头（那 0 条 `No Connection` 是"没查"）；
  // 同一会话里的健康板是 72 网络 / 49 KB，所以"网表空"是真空，不是 API 不工作。
  const noConn = value.byErrorType?.['No Connection'] ?? 0;
  const netErr = value.byErrorType?.['Netlist Error'] ?? 0;
  const binding = judgeNetlistBinding(fingerprint ?? {});
  const connectivityComparable = binding.comparable;
  const summary = {
    mode: 'online',
    input: inputAbs,
    out: outPath,
    project: { uuid: String(a.project), name: imp.imported?.friendlyName ?? null },
    pcb: value.pcb ?? null,
    pcbsInProject: pcbs.length,
    drcState: value.drcState,
    totalCount: value.totalCount,
    violations: (value.violations ?? []).length,
    byErrorType: value.byErrorType,
    connectivityComparable,
    netlistBinding: { ...binding, fingerprint },
  };
  if (a.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`DRC 已写出：${outPath}`);
    console.log(`  模式      ONLINE（导入到已有工程 ${summary.project.name ?? summary.project.uuid}）`);
    console.log(`  板        ${value?.pcb?.name ?? '?'}（${value?.pcb?.uuid ?? '?'}）　工程内共 ${pcbs.length} 块`);
    console.log(`  状态      ${value.drcState}   总数 ${value.totalCount}   判词 ${summary.violations} 条`);
    for (const [k, v] of Object.entries(value.byErrorType ?? {}).sort((x, y) => y[1] - x[1])) {
      console.log(`  ${String(k).padEnd(26)} ${v}`);
    }
    console.log(`  网表      ${binding.state}：${binding.reason}`);
    if (!connectivityComparable) {
      console.log('  注意      连通/网表类 **不可比**：连通结论请看离线通道 + `copperledger conn`');
    } else if (noConn + netErr === 0) {
      console.log('  注意      网表有绑定且 `No Connection`=0：这一次是"查过且都连上了"，与"没查"不同');
    }
    console.log('  注意：临时工程里的文档只增不减；`deleteProject` 在 CLI 会话里返回 false，删工程要在客户端 GUI 里做');
  }
  process.exit(0);
}

const projDir = join(work, 'proj');
mkdirSync(projDir, { recursive: true });

// 3) 导入成工程
let imported = null;
try {
  imported = await invoke(session.sessionId, IMPORT_ENTRY, { uri: staged, folderPath: projDir, fileFormat: 'eprj3' }, timeoutMs);
} catch (e) {
  console.error(`导入调用失败：${e?.message ?? e}`);
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}
if (!imported?.ok) {
  console.error(`导入失败：${imported?.error ?? JSON.stringify(imported)}`);
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}
const eprj3 = findEprj3(projDir);
if (!eprj3) {
  console.error(`导入成功但没找到 .eprj3（${projDir} 下）`);
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}
closeSession(session.sessionId, { destroy: true });
session = null;

// 4) 打开工程跑 DRC
let projSession = null;
try {
  const s = openProject(eprj3, { headless: true });
  projSession = s.sessionId;
} catch (e) {
  console.error(`打开导入后的工程失败：${e?.message ?? e}`);
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}

let value = null;
try {
  value = invoke(projSession, DRC_ENTRY, {
    pcbUuid,
    projectWaitMs: a['project-wait'] ? Number(a['project-wait']) : 60_000,
  }, timeoutMs);
} catch (e) {
  console.error(`DRC 调用失败：${e?.message ?? e}`);
} finally {
  try { closeSession(projSession, { destroy: true }); } catch { /* ignore */ }
}

if (!value || value.ok !== true) {
  console.error(`DRC 采集失败：${JSON.stringify(value?.error ?? value, null, 2)}`);
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}

// 对号核对：引擎实际跑的那块板必须就是 IR 说的那块
const ranUuid = value?.pcb?.uuid ?? null;
if (expectedDocUuid && ranUuid && ranUuid !== expectedDocUuid) {
  console.error(`对号失败：IR 的板是 ${expectedDocUuid}，引擎跑的却是 ${ranUuid}（${value?.pcb?.name ?? '?'}）——`
    + '这份 drc.json 与那份 ir.json 不是同一块板，不能一起用');
  if (!a.keep) rmSync(work, { recursive: true, force: true });
  process.exit(3);
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(value, null, 1), 'utf8');

const summary = {
  input: inputAbs,
  out: outPath,
  project: { name: imported.imported.friendlyName, uuid: imported.imported.uuid, eprj3 },
  pcb: value.pcb ?? null,
  drcState: value.drcState,
  totalCount: value.totalCount,
  violations: (value.violations ?? []).length,
  byErrorType: value.byErrorType,
  staged: a.keep ? work : null,
};
if (a.keep) mkdirSync(work, { recursive: true });
if (a.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`DRC 已写出：${outPath}`);
  console.log(`  工程      ${imported.imported.friendlyName}（导入自 ${stagedName}）`);
  console.log(`  板        ${value?.pcb?.name ?? '?'}（${value?.pcb?.uuid ?? '?'}）`);
  console.log(`  状态      ${value.drcState}   总数 ${value.totalCount}   判词 ${summary.violations} 条`);
  for (const [k, v] of Object.entries(value.byErrorType ?? {}).sort((x, y) => y[1] - x[1])) {
    console.log(`  ${String(k).padEnd(26)} ${v}`);
  }
  if (a.keep) console.log(`  保留现场  ${work}`);
}
if (!a.keep) {
  // 导入出来的工程目录在工程根里，跑完就删——不留垃圾，也不动用户自己的工程
  try { rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
}
process.exit(0);