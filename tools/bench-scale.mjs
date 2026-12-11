#!/usr/bin/env node
/**
 * `tools/bench-scale.mjs` —— 判定链的**规模**基准：2 千 / 2 万 / 10 万图元跑一遍。
 *
 * 为什么单独一个工具：`tools/ui-bench.mjs` 测的是**渲染层**（合成 10 万图元只画不判），
 * `docs/acceptance.md` M6 的口径是"单板全量**判定**耗时 <10 s（2000+ 图元）"，
 * 而它的已知边界恰好是"未做 10 万图元压力测试"。这个工具补的就是这一格。
 *
 * 测什么（全部是用户真会跑的那几条路，不是内部微基准）：
 *   · `conn`      —— 从铜几何独立重建连通性
 *   · `verdict`   —— 逐条判词归因（含本地几何复核）
 *   · `drcstats`  —— 判词的量化画像（分档 / 热点）
 *
 * 怎么测：**同一进程内**直接调用模块（排除进程启动噪声），另用一次 CLI 子进程跑 10 万那档，
 * 把"模块耗时"和"命令行总耗时"分开报——前者是算法，后者是用户体验。
 *
 * 合成数据是**确定性的**（固定种子），所以数字可复算；但它不是真实板，
 * 不能用来声称"真实板也这么快"（真实板的不规则几何会上更多分支，见 docs/findings F41/F50）。
 *
 * 用法：
 *   node tools/bench-scale.mjs                     # 1 千 / 1 万 / 10 万
 *   node tools/bench-scale.mjs --sizes 2000,20000,100000 --json
 *   node tools/bench-scale.mjs --md docs/perf-scale.md
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { buildConnectivity } from '../src/verdict/connect.js';
import { classifyViolations } from '../src/verdict/classify.js';
import { quantifyDrc } from '../src/verdict/drcstats.js';
import { validateIR, createBoard } from '../src/ir/schema.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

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

const sizes = String(a.sizes ?? '1000,10000,100000').split(',').map((s) => Number(s.trim())).filter((n) => n > 0);

/** 确定性 PRNG（mulberry32）：同种子同数据，数字才可复算 */
function rng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const LAYERS = [
  { id: 1, name: 'Top Layer', kind: 'copper' },
  { id: 2, name: 'Bottom Layer', kind: 'copper' },
  { id: 3, name: 'Top Silkscreen Layer', kind: 'silk' },
  { id: 11, name: 'Board Outline Layer', kind: 'board' },
];

/**
 * 合成一块 N 图元的板：走线对（异网、故意留 0.05 mm 缝）+ 焊盘 + 过孔 + 一块覆铜。
 * 走线对与焊盘按网格排布，**不重叠**，这样 conn 的分量数可预测、也便于交叉核对。
 */
function synthBoard(n) {
  const rand = rng(20261211);
  const prims = [];
  let uid = 0;
  const trackN = Math.round(n * 0.8);
  const padN = Math.round(n * 0.15);
  const viaN = Math.max(0, n - trackN - padN - 1);

  // 网格：每格 4×3 mm，板子按行铺开（宽固定 200 mm，高随之增长）
  const COLS = 50;
  const cellW = 4; const cellH = 3;
  let idx = 0;
  const cell = () => {
    const c = idx % COLS; const r = Math.floor(idx / COLS);
    idx += 1;
    return { x: c * cellW + 1, y: r * cellH + 1, r };
  };

  for (let i = 0; i < trackN; i += 2) {
    const { x, y, r } = cell();
    // 网络按**行**分配，并且同一行的走线互相搭上（长度比格宽多 1 mm）：
    // 真实板的同网铜是成片相连的，不像"全局散布"那样把每个网撕成上百个碎片。
    // 碎片化程度直接决定连通层"断口分析"的量级：第一版按 i%977 分配，10 万图元下
    // 每个图元各自成一个连通体（components = 100000、openNets = 4001），conn 11.8 s——
    // 那 11.8 s 大半是合成数据自己造的假碎片（F100）。
    const netA = `N${2 * r}`;
    const netB = `N${2 * r + 1}`;
    uid += 1;
    prims.push({
      uid, id: `t${uid}`, kind: 'track', net: netA, layerIds: [1], locked: false,
      width: 0.254, points: [{ x, y }, { x: x + cellW + 1, y }], approxErrMm: 0, raw: { from: 'LINE' },
    });
    uid += 1;
    prims.push({
      uid, id: `t${uid}`, kind: 'track', net: netB, layerIds: [1], locked: false,
      width: 0.254, points: [{ x, y: y + 0.304 }, { x: x + cellW + 1, y: y + 0.304 }], approxErrMm: 0, raw: { from: 'LINE' },
    });
  }
  for (let i = 0; i < padN; i++) {
    const { x, y, r } = cell();
    uid += 1;
    prims.push({
      uid, id: `p${uid}`, kind: 'pad', net: `N${2 * r}`, layerIds: [1], locked: false,
      x: x + 1.2, y: y + 1.6, rotation: 0, padNumber: String((i % 4) + 1), metallization: true,
      shape: ['RECT', 1 / 0.0254, 0.6 / 0.0254, 0], shapeMm: ['RECT', 1, 0.6, 0],
      polyAbsoluteMm: null, approxErrMm: 0, raw: {},
    });
  }
  for (let i = 0; i < viaN; i++) {
    const { x, y, r } = cell();
    uid += 1;
    prims.push({
      uid, id: `v${uid}`, kind: 'via', net: `N${2 * r + 1}`, layerIds: [1, 2], locked: false,
      x: x + 1.8, y: y + 0.2, diameter: 0.6, hole: 0.3, approxErrMm: 0, raw: {},
    });
  }
  // 一块覆铜：放在网格**下方**的独立区域，网名取自己独占的，避免与网格铜产生海量"侵入对"
  const rows = Math.ceil(idx / COLS);
  uid += 1;
  prims.push({
    uid, id: `pour${uid}`, kind: 'pour', net: 'POUR_TOP', layerIds: [1], locked: false,
    name: 'POUR_TOP', priority: 0, fillMethod: 'solid', lineWidthMm: 0.2,
    poly: [
      { x: 0, y: rows * cellH + 2 }, { x: COLS * cellW, y: rows * cellH + 2 },
      { x: COLS * cellW, y: rows * cellH + 8 }, { x: 0, y: rows * cellH + 8 },
    ],
    holes: [], approxErrMm: 0, raw: {},
  });

  const height = rows * cellH + 6;
  const nets = [...new Set(prims.map((p) => p.net))].sort().map((name) => ({
    name, role: 'unknown', padCount: 0, pins: [],
  }));

  const board = createBoard({
    project: `synthetic-${n}`,
    source: 'tools/bench-scale.mjs（合成规模基准，确定性种子 20261211）',
    exportedAt: '2026-12-11T00:00:00.000Z',
    layers: LAYERS,
    nets,
    outline: {
      uid: 0, id: 'BOARD_OUTLINE', kind: 'outline', net: '', layerIds: [11], locked: false,
      poly: [{ x: -1, y: -1 }, { x: COLS * cellW + 1, y: -1 }, { x: COLS * cellW + 1, y: height }, { x: -1, y: height }],
      raw: {},
    },
    prims,
    rules: [],
  });
  board.approx = { errMm: 0, source: 'synthetic-exact' };
  void rand;
  return board;
}

/** 合成一批"异网间距不足"的判词：位置取每对走线的中点，clearance 0.5（DRC 单位） */
function synthDrc(board, count) {
  const tracks = board.prims.filter((p) => p.kind === 'track' && p.layerIds.includes(1));
  const violations = [];
  for (let i = 0; i + 1 < tracks.length && violations.length < count; i += 2) {
    const a1 = tracks[i]; const b1 = tracks[i + 1];
    const mx = (a1.points[0].x + a1.points[1].x) / 2;
    const my = (a1.points[0].y + b1.points[0].y) / 2;
    violations.push({
      ruleName: 'copperThickness1oz',
      errorType: 'Safe Spacing',
      layerIds: [1],
      position: { x: mx / 0.0254, y: my / 0.0254 },
      obj1Type: 'Track', obj2Type: 'Track', obj1: a1.id, obj2: b1.id,
      clearance: 0.5, minDistance: 0.1968,
      explanation: 'synthetic', globalIndex: `e${violations.length + 1}`,
    });
  }
  return { totalCount: violations.length, drcState: 'failed', violations };
}

const ms = (t0) => +(Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1);
const mb = (b) => +(b / 1024 / 1024).toFixed(1);

function runOne(n) {
  const t0 = process.hrtime.bigint();
  const board = synthBoard(n);
  const buildMs = ms(t0);
  const issues = validateIR(board);
  if (issues.length) throw new Error(`合成 IR 校验未通过：${issues.slice(0, 3).join('; ')}`);

  const drc = synthDrc(board, Math.max(50, Math.round(n / 40)));
  const heap0 = process.memoryUsage().rss;

  const t1 = process.hrtime.bigint();
  const conn = buildConnectivity(board, { topN: 2000 });
  const connMs = ms(t1);

  const t2 = process.hrtime.bigint();
  const verdict = classifyViolations(board, drc);
  const verdictMs = ms(t2);

  const t3 = process.hrtime.bigint();
  const stats = quantifyDrc(verdict, { ir: board, drc });
  const statsMs = ms(t3);

  const rss = Math.max(heap0, process.memoryUsage().rss);
  return {
    prims: board.prims.length,
    violations: drc.violations.length,
    buildMs, connMs, verdictMs, statsMs,
    totalMs: +(connMs + verdictMs + statsMs).toFixed(1),
    rssMb: mb(rss),
    connSummary: {
      components: conn.summary.components, nets: conn.summary.nets,
      shorts: conn.summary.shorts, openNets: conn.summary.openNets,
    },
    counts: verdict.counts,
    statsKeys: Object.keys(stats ?? {}).length,
  };
}

/** 用真 CLI 再跑一次 10 万那档：模块耗时 + 进程启动 + JSON 解析，才是用户体会到的数字 */
function cliRun(n) {
  const dir = join(ROOT, '.cl-bench');
  mkdirSync(dir, { recursive: true });
  const board = synthBoard(n);
  const drc = synthDrc(board, Math.max(50, Math.round(n / 40)));
  writeFileSync(join(dir, 'ir.json'), JSON.stringify(board), 'utf8');
  writeFileSync(join(dir, 'drc.json'), JSON.stringify(drc), 'utf8');
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [
    join(ROOT, 'bin', 'copperledger.js'), 'verdict', join(dir, 'ir.json'),
    '--drc', join(dir, 'drc.json'), '--out', join(dir, 'verdict.json'),
  ], { cwd: ROOT, encoding: 'utf8', timeout: 600_000, maxBuffer: 256 * 1024 * 1024 });
  const cliMs = ms(t0);
  return { ok: r.status === 0, cliMs, stderr: (r.stderr || '').slice(-300) };
}

const results = [];
for (const n of sizes) {
  const row = runOne(n);
  results.push(row);
  if (!a.json) {
    console.log(`${String(row.prims).padStart(7)} 图元 / ${String(row.violations).padStart(5)} 判词  `
      + `conn ${String(row.connMs).padStart(7)} ms  verdict ${String(row.verdictMs).padStart(7)} ms  `
      + `drcstats ${String(row.statsMs).padStart(6)} ms  合计 ${String(row.totalMs).padStart(7)} ms  RSS ${row.rssMb} MB`);
  }
}

let cli = null;
if (a.cli !== false) {
  const biggest = results[results.length - 1];
  cli = cliRun(biggest.prims);
  if (!a.json) console.log(`CLI 全程（含启动 + 读 10 万图元 JSON + 写结果）：${cli.cliMs} ms  ${cli.ok ? 'ok' : 'FAIL ' + cli.stderr}`);
}

if (a.md) {
  const path = resolve(String(a.md));
  mkdirSync(dirname(path), { recursive: true });
  const rows = results.map((r) => `| ${r.prims} | ${r.violations} | ${r.connMs} | ${r.verdictMs} | ${r.statsMs} | **${r.totalMs}** | ${r.rssMb} |`).join('\n');
  const md = `# 判定链规模基准（\`node tools/bench-scale.mjs --md docs/perf-scale.md\` 生成，不要手改）

> 口径：**同一台机器、同一进程内**直接调用模块（排除进程启动噪声）；另用一次真 CLI 子进程跑最大那档，
> 把"模块耗时"与"用户体会到的总耗时"分开。合成数据确定（种子 20261211），可复算。
> 这是**合成板**：真实板几何不规则、会走更多分支（见 F41/F50），所以这些数字是下界而不是承诺。

## 结果

| 图元 | 合成判词 | conn (ms) | verdict (ms) | drcstats (ms) | 合计 (ms) | RSS (MB) |
|---:|---:|---:|---:|---:|---:|---:|
${rows}

${cli ? `CLI 全程（含进程启动 + 读 ${results[results.length - 1].prims} 图元 JSON + 写结果）：**${cli.cliMs} ms**${cli.ok ? '' : `（失败：${cli.stderr}）`}` : ''}

## 怎么读

- **合计**是"判定链"的算法耗时；CLI 那行才是用户敲一条命令等多久（差值是启动 + JSON 解析）。
- 10 万图元这档是**压力上限**：它回答"会不会卡死/爆内存"，**不承诺**这个规模下仍有交互级响应。
- 判词条数按图元数 1/40 合成（约 2500 条 @ 10 万），与真实板的高判词密度板（H610 1064 条 / 44550 图元）同量级。
- RSS 是**进程峰值近似**（跑完读一次），不是精确峰值；要精确峰值请用 \`--trace-gc\` 或外部 profiler。
`;
  writeFileSync(path, md, 'utf8');
  console.log(`写出 ${path}`);
}

if (a.json) {
  console.log(JSON.stringify({ sizes: results, cli }, null, 1));
}