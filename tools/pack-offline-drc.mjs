#!/usr/bin/env node
/**
 * `tools/pack-offline-drc.mjs` —— 把"还没有判词的板"打成一个可带走的包（F123）。
 *
 * 背景（任务 2）：本机客户端固定在 ONLINE 模式，ONLINE 下导入 `.epro2` 会往云工程里追加 8 份
 * 删不掉的 PCB 文档（F115），所以补引擎 DRC 只能换一台**离线客户端**的机器。
 * `tools/batch-engine-drc.mjs` 负责在目标机器上跑；这个脚本负责**在出发前把东西装好**：
 *
 *   node tools/pack-offline-drc.mjs                 # 出到 out/offline-drc-bundle/
 *   node tools/pack-offline-drc.mjs --dry-run       # 只列清单与体积
 *   node tools/pack-offline-drc.mjs --only oshwhub-b9 --limit 1
 *
 * 包结构（拷到目标机器后按 README.md 走）：
 *   out/offline-drc-bundle/
 *     README.md           ← 目标机器上的操作步骤（照着敲）
 *     board-list.json     ← 每块板的 epro2 / ir 文件、sha256、字节数
 *     SHA256SUMS.txt      ← `sha256sum -c` 可核
 *     epro2/<id>.epro2    ← 直接放进目标机器克隆的 datasets/cache/
 *     ir/<id>.ir.json     ← 必须带：`--board-of` 靠它对齐"同一块板"（F87）
 *
 * 只打包"还没有 drc.json 的板"：已经有判词的跳过（`--force` 全打）。
 *
 * 退出码：0 成功；2 参数/输入问题（manifest 读不到、某块的包或 IR 不在）；3 写盘失败。
 */

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertKnown, flagValue } from './lib/flags.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const USAGE = 'node tools/pack-offline-drc.mjs [--dry-run] [--force] [--out D] [--manifest F] [--cache D] '
  + '[--drc-dir D] [--only id]... [--limit N]';
const SCRIPT = 'tools/pack-offline-drc.mjs';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

const argv = process.argv.slice(2);
assertKnown(argv, {
  bool: ['--dry-run', '--force'],
  value: ['--out', '--manifest', '--cache', '--drc-dir', '--only', '--limit'],
  script: SCRIPT,
  usage: USAGE,
});

/** `--only` 可重复 */
const only = [];
for (let i = 0; i < argv.length; i++) if (argv[i] === '--only' && argv[i + 1]) only.push(argv[i + 1]);
const flag = (name, fallback) => flagValue(argv, name, { script: SCRIPT, usage: USAGE }) ?? fallback;

const dryRun = argv.includes('--dry-run');
const force = argv.includes('--force');
const outDir = resolve(flag('--out', join(ROOT, 'out', 'offline-drc-bundle')));
const manifestPath = resolve(flag('--manifest', join(ROOT, 'datasets', 'manifest.json')));
const cacheDir = resolve(flag('--cache', join(ROOT, 'datasets', 'cache')));
const drcDir = resolve(flag('--drc-dir', join(ROOT, 'datasets', 'engine-drc')));
const limit = Number(flag('--limit', 0)) || 0;

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (e) {
  console.error(`读不到 manifest：${manifestPath}（${e?.message ?? e}）`);
  process.exit(2);
}

let sources = (manifest.sources ?? []).filter((s) => (s.format ?? 'kicad_pcb') === 'epro2');
if (only.length) sources = sources.filter((s) => only.includes(s.id));
if (limit > 0) sources = sources.slice(0, limit);

const boards = [];
const problems = [];
for (const s of sources) {
  const drc = join(drcDir, `${s.id}.drc.json`);
  if (!force && existsSync(drc)) continue; // 已有判词的不带走
  const pkg = join(cacheDir, `${s.id}.epro2`);
  const ir = join(drcDir, `${s.id}.ir.json`);
  if (!existsSync(pkg)) { problems.push(`${s.id}：语料包不在 ${pkg}（先跑 node tools/fetch-datasets.mjs）`); continue; }
  if (!existsSync(ir)) { problems.push(`${s.id}：IR 不在 ${ir}（先跑离线 import；缺 IR 就没法 --board-of 对板）`); continue; }
  const pkgBuf = readFileSync(pkg);
  const irBuf = readFileSync(ir);
  boards.push({
    id: s.id,
    family: s.family ?? '',
    epro2: basename(pkg),
    epro2Bytes: pkgBuf.length,
    epro2Sha256: sha256(pkgBuf),
    ir: basename(ir),
    irBytes: irBuf.length,
    irSha256: sha256(irBuf),
  });
}

if (!boards.length && !problems.length) {
  console.log('没有要打包的板：manifest 里的 epro2 来源都已有 drc.json（要全打加 --force）');
  process.exit(0);
}

const totalBytes = boards.reduce((n, b) => n + b.epro2Bytes + b.irBytes, 0);
if (dryRun) {
  console.log(`打包计划（dry-run，不写盘）：${boards.length} 块板`);
  for (const b of boards) {
    console.log(`  - ${b.id.padEnd(24)} epro2 ${(b.epro2Bytes / 1048576).toFixed(1)} MB + ir ${(b.irBytes / 1048576).toFixed(1)} MB`
      + `  ${b.epro2Sha256.slice(0, 12)}…`);
  }
  console.log(`  合计 ${(totalBytes / 1048576).toFixed(1)} MB → ${outDir}`);
  for (const p of problems) console.log(`  ? ${p}`);
  process.exit(problems.length ? 2 : 0);
}

if (problems.length) {
  // 宁可不出半截包：缺东西的板单独列出来，让人去补
  console.error('有板缺文件，没有打包：');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(2);
}

try {
  mkdirSync(join(outDir, 'epro2'), { recursive: true });
  mkdirSync(join(outDir, 'ir'), { recursive: true });
  for (const b of boards) {
    copyFileSync(join(cacheDir, b.epro2), join(outDir, 'epro2', b.epro2));
    copyFileSync(join(drcDir, b.ir), join(outDir, 'ir', b.ir));
  }
  writeFileSync(join(outDir, 'board-list.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    outDirNote: 'epro2/ → 目标机器的 datasets/cache/；ir/ → 目标机器的 datasets/engine-drc/',
    boards,
  }, null, 2)}\n`, 'utf8');
  const sums = [];
  for (const b of boards) {
    sums.push(`${b.epro2Sha256}  epro2/${b.epro2}`);
    sums.push(`${b.irSha256}  ir/${b.ir}`);
  }
  writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');
  writeFileSync(join(outDir, 'README.md'), [
    '# 离线引擎 DRC 打包（给目标机器）',
    '',
    `本目录由 \`node tools/pack-offline-drc.mjs\` 生成；共 ${boards.length} 块板，合计 ${(totalBytes / 1048576).toFixed(1)} MB。`,
    '为什么不在本机跑：客户端在 ONLINE 模式，一条 `.epro2` 导入会往云工程追加 8 份删不掉的 PCB 文档（F115）。',
    '',
    '## 目标机器要求',
    '',
    '- 嘉立创EDA 专业版客户端，**离线/半离线**模式（`lceda-pro --help` 能打印版本；`getProjectsPaths()` 可用）',
    '- 客户端版本应与既有判词一致：**4.1.123**（`lceda-pro --help` 第一行；`units --check` 不检测版本漂移）',
    '- Node ≥ 20；仓库已 clone（`git clone https://github.com/zyx781/copperledger`）',
    '',
    '## 步骤',
    '',
    '```bash',
    '# 1) 把本目录的两组文件放到克隆好的仓库里（对应目录不存在就先建）',
    'cp epro2/*.epro2        copperledger/datasets/cache/',
    'cp ir/*.ir.json         copperledger/datasets/engine-drc/',
    'cd copperledger',
    '',
    '# 2) 看计划（不碰客户端）→ 先跑 1 块试水 → 全量（幂等、可续跑）',
    'node tools/batch-engine-drc.mjs --dry-run',
    'node tools/batch-engine-drc.mjs --limit 1',
    'node tools/batch-engine-drc.mjs',
    '',
    '# 3) 带回去的只有：datasets/engine-drc/*.drc.json 与 datasets/engine-drc/_batch-log.jsonl',
    '```',
    '',
    '细节、失败怎么读、带回来怎么核对：`docs/runbook-offline-drc.md`。',
    '',
  ].join('\n'), 'utf8');
} catch (e) {
  console.error(`写盘失败：${e?.message ?? e}`);
  process.exit(3);
}

console.log(`已打包：${boards.length} 块板，${(totalBytes / 1048576).toFixed(1)} MB → ${outDir}`);
console.log('  README.md / board-list.json / SHA256SUMS.txt / epro2/ / ir/');
console.log('  校验：在包目录里跑 `sha256sum -c SHA256SUMS.txt`（Windows 用 `certutil -hashfile` 逐条核）');
process.exit(0);
