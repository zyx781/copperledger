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
 * 只跳过已经通过板号与完整性校验的报告（`--force` 全打）。
 *
 * 退出码：0 成功；2 参数/输入问题（manifest 读不到、某块的包或 IR 不在）；3 写盘失败。
 */

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineOptions, selectedBoards } from './lib/engine-options.mjs';
import { boardUuid, inspectResult } from './lib/engine-results.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const USAGE = 'node tools/pack-offline-drc.mjs [--dry-run] [--force] [--out D] [--manifest F] [--cache D] '
  + '[--drc-dir D] [--only id]... [--limit N]';
const SCRIPT = 'tools/pack-offline-drc.mjs';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

const opts = engineOptions(process.argv.slice(2), {
  bool: ['--dry-run', '--force'],
  value: ['--out', '--manifest', '--cache', '--drc-dir', '--only', '--limit'],
  script: SCRIPT, usage: USAGE,
});
const dryRun = opts['dry-run'];
const outDir = resolve(opts.out ?? join(ROOT, 'out', 'offline-drc-bundle'));
const cacheDir = resolve(opts.cache ?? join(ROOT, 'datasets', 'cache'));
const drcDir = resolve(opts['drc-dir'] ?? join(ROOT, 'datasets', 'engine-drc'));
const sources = selectedBoards(opts.manifest ?? join(ROOT, 'datasets', 'manifest.json'), opts);
const boards = [];
const problems = [];
for (const s of sources) {
  if (boards.length === opts.limit) break;
  const drc = join(drcDir, `${s.id}.drc.json`);
  const pkg = join(cacheDir, `${s.id}.epro2`);
  const ir = join(drcDir, `${s.id}.ir.json`);
  if (!existsSync(ir)) { problems.push(s.id + '：IR 不在 ' + ir); continue; }
  try {
    const uuid = boardUuid(ir);
    if (!opts.force && inspectResult(drc, uuid).total !== null) continue;
  } catch (e) {
    problems.push(s.id + '：IR 无法对板，' + e.message);
    continue;
  }
  if (!existsSync(pkg)) { problems.push(s.id + '：语料包不在 ' + pkg); continue; }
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
  console.log('没有要打包的板：选中的板均已有完整的同板报告（要全打加 --force）');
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
    '# 1) 在使用新版脚本的仓库根目录执行。将本包放在 offline-drc-bundle/，创建目标目录后复制输入文件。',
    'mkdir -p datasets/cache datasets/engine-drc',
    'cp offline-drc-bundle/epro2/*.epro2 datasets/cache/',
    'cp offline-drc-bundle/ir/*.ir.json datasets/engine-drc/',
    '',
    '# 2) 核对清单及哈希 → 先试一块 → 补齐其余 → 验收报告',
    'node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --dry-run',
    'node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --limit 1',
    'node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json',
    'node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --check',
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
