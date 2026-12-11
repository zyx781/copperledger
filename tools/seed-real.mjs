#!/usr/bin/env node
/**
 * `tools/seed-real.mjs` —— 在**真实板**上植入已知几何的缺陷，把引擎判词 + 我们的判定一起收进案例。
 *
 * 链路（F87 的三段 + 一段植入）：
 *   导出包 →（导入成工程）→（打开 PCB）→（seed12 植入）→（同一会话里导出 IR + 跑 DRC）→ 案例目录
 *
 * 与 `cases/case3-seeded` 的区别：case3 是当年手工在编辑器里做的；这个工具把它变成一条可复跑的命令，
 * 并且把"植了什么、设计值多少"写进 `seed.json`，判定层逐条对照（正例要命中、负例不许误报）。
 *
 * 用法：
 *   node tools/seed-real.mjs datasets/cache/oshwhub-b1.epro2 --doc <PCB_UUID> \
 *        --out cases/case7-seeded12 --name case7-seeded12
 *
 * 退出码：0 成功；2 环境/参数问题；3 导入、植入、导出或 DRC 失败。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { openBareEditor, openProject, invoke, closeSession } from '../src/eda/session.js';
import { findFreeSpot, findQuietSpot } from './lib/free-spot.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const IMPORT_ENTRY = resolve(HERE, '..', 'src', 'eda', 'import.entry.js');
const PATHS_ENTRY = resolve(HERE, '..', 'src', 'eda', 'paths.entry.js');
const SEED_ENTRY = resolve(HERE, '..', 'src', 'eda', 'seed12.entry.js');
const DRC_ENTRY = resolve(HERE, '..', 'src', 'eda', 'drc.entry.js');
const EXPORT_ENTRY = resolve(HERE, '..', 'src', 'eda', 'exporter.entry.js');
const BIN = resolve(HERE, '..', 'bin', 'copperledger.js');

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
  console.error('用法：node tools/seed-real.mjs <导出包.epro2> --doc <PCB_UUID> --out <案例目录> [--name 名字] [--keep]');
  process.exit(2);
}
const inputAbs = resolve(input);
if (!existsSync(inputAbs)) { console.error(`文件不存在：${inputAbs}`); process.exit(2); }
const outDir = resolve(String(a.out ?? 'cases/case7-seeded12'));
const caseName = String(a.name ?? basename(outDir));
const timeoutMs = Number(a.timeout ?? 900_000);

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
  close(projSession);
  close(session);
  if (!a.keep && work) rmSync(work, { recursive: true, force: true });
  process.exit(code);
};

// 1) 裸编辑器 → 工程根 → 暂存导出包 → 导入
try { session = openBareEditor({ headless: true }).sessionId; } catch (e) { fail(2, `打不开 EDA 会话：${e?.message ?? e}`); }
let roots = null;
try { roots = await invoke(session, PATHS_ENTRY, {}, 60_000); } catch { roots = null; }
const projectsRoot = a.stage ? resolve(String(a.stage)) : roots?.projectsPaths?.[0];
if (!projectsRoot) fail(2, '读不到工程根：请用 --stage 指定');

const tag = createHash('sha1').update(inputAbs).digest('hex').slice(0, 10);
work = join(projectsRoot, '_cl-seed', tag);
mkdirSync(work, { recursive: true });
const staged = join(work, basename(inputAbs));
copyFileSync(inputAbs, staged);
const projDir = join(work, 'proj');
mkdirSync(projDir, { recursive: true });

let imported = null;
try { imported = await invoke(session, IMPORT_ENTRY, { uri: staged, folderPath: projDir, fileFormat: 'eprj3' }, timeoutMs); } catch (e) { imported = { ok: false, error: String(e?.message ?? e) }; }
if (!imported?.ok) fail(3, `导入失败：${imported?.error ?? JSON.stringify(imported)}`);
const eprj3 = findEprj3(projDir);
if (!eprj3) fail(3, '导入成功但找不到 .eprj3');
close(session); session = null;

// 2) 离线 import（先拿 IR：空位要按**板框多边形**选，不能靠会话里的 bbox 猜）
mkdirSync(outDir, { recursive: true });
const irPath = join(outDir, 'ir.json');
const drcPath = join(outDir, 'drc.json');
const impArgs = [BIN, 'import', inputAbs, '--out', irPath];
if (a.doc) impArgs.push('--doc', String(a.doc));
const impRun = spawnSync(process.execPath, impArgs, { cwd: ROOT, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
if (impRun.status !== 0 || !existsSync(irPath)) fail(3, `离线 import 失败：${(impRun.stderr || impRun.stdout).trim().split('\n').slice(-3).join(' ')}`);
const baseIr = JSON.parse(readFileSync(irPath, 'utf8'));
// `--spot x,y`：显式指定植入区（mm）。留空时按板框多边形找 16×26 mm 无铜区。
// 为什么要这个开关：真实板（F89/F90）基本没有 16×26 mm 的整块无铜区——板上要么是密集布线，
// 要么顶层整块覆铜。这时候"机制验证"与"在板上成立"必须分开：显式给一块**可控**的空区先验机制，
// 板内可放置性另行记录为已知缺陷，绝不用"放到板框外"冒充"放到板上"。
let spotMm = null;
let quiet = null;
if (a.spot && String(a.spot) !== 'quiet') {
  const [sx, sy] = String(a.spot).split(',').map(Number);
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) fail(2, '--spot 需要形如 -44,-42 的 mm 坐标，或 quiet');
  spotMm = { x: sx, y: sy };
  console.log(`显式植入区：${sx},${sy} mm（跳过空位搜索，机制验证与可放置性分开记）`);
} else {
  spotMm = findFreeSpot(baseIr, 16, 26);
  if (spotMm) {
    console.log(`离线定空位：${spotMm.x},${spotMm.y} mm（板内 + 无铜，按板框多边形判）`);
  } else {
    // 真实板基本没有整块无铜区（F89/F90）：退到"最大净空区"，并把实测净空和"在不在板上"一起写进案例。
    const q = findQuietSpot(baseIr, 16, 26, {});
    if (!q) fail(3, '既找不到 16×26 mm 空区，也定不出最大净空区');
    spotMm = { x: q.x, y: q.y };
    quiet = q;
    console.log(`无整块空区 → 取最大净空区：${q.x},${q.y} mm，净空 ${q.clearanceMm} mm，${q.inside ? '在板框内' : '在板框外（已知缺陷 F89）'}`);
  }
}

// 3) 打开工程 → 跑一次 DRC（拿该板的要求值，供 ε 跨阈用）→ 植入 → 再跑 DRC
try { projSession = openProject(eprj3, { headless: true }).sessionId; } catch (e) { fail(3, `打开工程失败：${e?.message ?? e}`); }
const pcbUuid = a.doc ? String(a.doc) : undefined;

let pre = null;
try { pre = invoke(projSession, DRC_ENTRY, { pcbUuid, projectWaitMs: 90_000 }, timeoutMs); } catch { pre = null; }
const requiredMm = (() => {
  // 优先用操作者显式给的值（该板自己的规则值）；退而求其次从跑前 DRC 的 clearance 字段读
  if (a.required) return Number(a.required);
  const v = (pre?.violations ?? []).find((x) => Number.isFinite(Number(x.clearance)) && Number(x.clearance) > 0.02);
  return v ? Number(v.clearance) : null;
})();
console.log(`跑前 DRC：${pre?.drcState ?? '?'} / ${pre?.violations?.length ?? '?'} 条；要求值 ${requiredMm ?? '未取到'}`);

let seed = null;
try {
  seed = invoke(projSession, SEED_ENTRY, {
    pcbUuid, requiredMm: requiredMm ?? undefined, spotX: spotMm.x, spotY: spotMm.y,
    withThermal: a.thermal === true,
  }, timeoutMs);
} catch (e) { seed = { ok: false, error: String(e?.message ?? e) }; }
if (!seed?.ok) fail(3, `植入失败：${seed?.error ?? JSON.stringify(seed)}`);
console.log(`植入 ${seed.manifest.length} 条（板 ${seed.pcb.name}，网络 ${seed.nets.A} / ${seed.nets.B}，空白区 ${seed.spotMm.x},${seed.spotMm.y} mm）`);

// 4) 跑 DRC；IR 用离线 import 的结果再并进植入图元
//
// 为什么不从会话导出 IR：`ir --session` 在导入出来的工程上拿不到板框
// （`outline.poly: 至少 3 点，实际 0`，F89）——引擎侧导出器对导入项目的板框有缺口。
// 而植入的几何是我们自己算出来的（manifest 里有精确 mm 坐标），直接并进离线 IR 更准，
// 也让"案例"保持离线可复算（CI 不需要客户端）。

// 把植入的走线并进 IR（uid 接着往后排，raw 标 from:'seed12' 便于复核）
const ir = JSON.parse(readFileSync(irPath, 'utf8'));
const maxUid = (ir.prims ?? []).reduce((m, p) => Math.max(m, Number(p.uid) || 0), 0);
let uid = maxUid;
const W = seed.widthMm;
const added = [];
for (const m of seed.manifest) {
  const segs = [];
  if (m.kind === 'pair') {
    segs.push({ net: m.netA, x1: m.xRangeMm[0], y1: m.yAMm, x2: m.xRangeMm[1], y2: m.yAMm });
    segs.push({ net: m.netB, x1: m.xRangeMm[0], y1: m.yBMm, x2: m.xRangeMm[1], y2: m.yBMm });
  } else if (m.kind === 'via') {
    // 过孔 + 一段"没够到它"的同网走线：走线起点离过孔中心 centerGapMm
    uid += 1;
    ir.prims.push({
      uid,
      id: `seed12-${m.name}-via-${uid}`,
      kind: 'via',
      net: m.netA,
      layerIds: [1, 2],
      locked: false,
      x: +m.centerMm.x.toFixed(4),
      y: +m.centerMm.y.toFixed(4),
      diameter: +(m.viaRadiusMm * 2).toFixed(4),
      hole: +(m.viaHoleMm ?? m.viaRadiusMm * 2).toFixed(4),
      raw: { from: 'seed12', name: m.name, unit: 'mm' },
    });
    segs.push({
      net: m.netA, x1: m.centerMm.x + m.centerGapMm, y1: m.centerMm.y,
      x2: m.xRangeMm[1], y2: m.centerMm.y,
    });
  } else if (m.kind === 'netlist' || m.kind === 'thermal') {
    // 只改声明/参数，不动铜：IR 里没有新几何可并。
    // netlist-mismatch：离线 IR 用的是原始板文件，焊盘声明网没变；
    // thermal：离线 IR 拿不到"编辑器里改过热焊盘参数之后的灌铜结果"。
    // 两条都由引擎 DRC 侧证实，判定层侧的几何证据分别由 cases/case7 与 cases/case5 的夹具固定。
  } else {
    const len = (m.xRangeMm[1] - m.xRangeMm[0] - m.gapMm) / 2;
    segs.push({ net: m.netA, x1: m.xRangeMm[0], y1: m.yAMm, x2: m.xRangeMm[0] + len, y2: m.yAMm });
    segs.push({ net: m.netA, x1: m.xRangeMm[0] + len + m.gapMm, y1: m.yAMm, x2: m.xRangeMm[1], y2: m.yAMm });
  }
  for (const s of segs) {
    uid += 1;
    ir.prims.push({
      uid,
      id: `seed12-${m.name}-${uid}`,
      kind: 'track',
      net: s.net,
      layerIds: [1],
      locked: false,
      width: W,
      points: [{ x: +s.x1.toFixed(4), y: +s.y1.toFixed(4) }, { x: +s.x2.toFixed(4), y: +s.y2.toFixed(4) }],
      raw: { from: 'seed12', name: m.name, unit: 'mm' },
    });
  }
  added.push({ name: m.name, cls: m.cls, segs: segs.length });
}
writeFileSync(irPath, JSON.stringify(ir, null, 1), 'utf8');
console.log(`IR  ${irPath}（离线 import + 并入 ${added.reduce((n, x) => n + x.segs, 0)} 段植入走线）`);

let drc = null;
try { drc = invoke(projSession, DRC_ENTRY, { pcbUuid, projectWaitMs: 90_000 }, timeoutMs); } catch (e) { drc = { ok: false, error: String(e?.message ?? e) }; }
if (!drc?.ok) fail(3, `DRC 失败：${drc?.error ?? JSON.stringify(drc)}`);
writeFileSync(drcPath, JSON.stringify(drc, null, 1), 'utf8');

// 4) 落盘植入清单 + 元数据
writeFileSync(join(outDir, 'seed.json'), JSON.stringify({
  source: basename(inputAbs),
  project: { name: imported.imported.friendlyName, uuid: imported.imported.uuid },
  pcb: seed.pcb,
  nets: seed.nets,
  spotMm: seed.spotMm,
  spotQuiet: quiet,
  spotSource: seed.spotSource ?? null,
  widthMm: seed.widthMm,
  requiredMm: seed.requiredMm ?? null,
  preDrc: { state: pre?.drcState ?? null, violations: pre?.violations?.length ?? null },
  postDrc: { state: drc.drcState, violations: (drc.violations ?? []).length },
  manifest: seed.manifest,
  warnings: seed.warnings ?? [],
}, null, 1), 'utf8');

// 5) 案例元数据（期望值先写成空壳，由人工核对后填；这里给出建议值便于对照）
const casePath = join(outDir, 'case.json');
if (!existsSync(casePath) || a.force) {
  writeFileSync(casePath, JSON.stringify({
    name: caseName,
    title: `受控植入（真实板）：${imported.imported.friendlyName} + ${seed.manifest.length} 条已知几何`,
    source: `嘉立创EDA专业版 / tools/seed-real.mjs（${basename(inputAbs)} → ${seed.pcb.name}）`,
    note: '在真实板上植入已知间距/断口的走线对，逐条与设计值对照；只验机制，检出率仍须对照真实缺陷（docs/acceptance.md M3）。',
    inputs: { ir: 'ir.json', drc: 'drc.json' },
    seed: { file: 'seed.json', entries: seed.manifest.length },
    expected: {},
  }, null, 1), 'utf8');
}

console.log(`IR  ${irPath}`);
console.log(`DRC ${drcPath}（状态 ${drc.drcState}，判词 ${(drc.violations ?? []).length} 条）`);
close(projSession); projSession = null;
if (!a.keep) rmSync(work, { recursive: true, force: true });
process.exit(0);