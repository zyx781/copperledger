#!/usr/bin/env node
/**
 * `tools/thermal-census.mjs` —— 热焊盘辐条普查的 CLI（内核在 `src/geom/thermal-census.js`）。
 *
 * 判据本体在 `src/geom/thermal.js`（环带采样数桥），IR → 候选的翻译与口径三件套在
 * `src/geom/thermal-census.js`（F114 定的口径、F119 补的第二把尺子）。本文件只负责参数、循环与打印。
 *
 * 为什么先做成只读报告、不接进 `buildConnectivity`：
 *   `buildConnectivity` 是 `conn` / `verdict` / 全部案例的共同入口，往里加一项几何普查会拖慢
 *   每一块板（F100 的教训：别再引入逐条扫全局）。等口径稳定了再决定要不要进判定层。
 *
 * 用法：
 *   node tools/thermal-census.mjs cases/case5-mech/ir.json
 *   node tools/thermal-census.mjs datasets/engine-drc/jlc-h610.ir.json --top 20 --json
 *   node tools/thermal-census.mjs --dir datasets/engine-drc --top 0 --cross-conn   # 全语料普查（F119）
 *
 * 退出码：0 成功；2 输入问题。**它不做门禁**：这里没有"够不够"，只有数字。
 */

import { readFileSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { censusThermal, crossCheckConnectivity } from '../src/geom/thermal-census.js';
import { assertKnown, flagValue } from './lib/flags.mjs';

const USAGE = 'node tools/thermal-census.mjs <ir.json…> [--dir <目录>] [--top N] [--json] [--cross-conn] [--min-spokes 4] [--hole-max 4]';
const SCRIPT = 'tools/thermal-census.mjs';

const argv = process.argv.slice(2);
assertKnown(argv, { bool: ['--json', '--cross-conn'], value: ['--top', '--min-spokes', '--hole-max', '--dir'], script: SCRIPT, usage: USAGE });

const topN = Number(flagValue(argv, '--top', { script: SCRIPT, usage: USAGE }) ?? 20);
const minSpokes = Number(flagValue(argv, '--min-spokes', { script: SCRIPT, usage: USAGE }) ?? 4);
/** 环状洞的包围盒上限（mm）：热焊盘/反焊盘的洞是焊盘量级，板级清空区动辄十几毫米 */
const holeMax = Number(flagValue(argv, '--hole-max', { script: SCRIPT, usage: USAGE }) ?? 4);
const asJson = argv.includes('--json');
/** 第二把尺子：对"哪儿都没连"的候选再跑一次连通重建（只在真有候选的板上付费） */
const crossConn = argv.includes('--cross-conn');
const dir = flagValue(argv, '--dir', { script: SCRIPT, usage: USAGE });
/** 位置参数 = 既不是开关、也不是取值开关后面那一位（`--top 3` 里的 3 不是文件名） */
const VALUE_FLAGS = new Set(['--top', '--min-spokes', '--hole-max', '--dir']);
const files = argv.filter((t, i) => !t.startsWith('-') && !VALUE_FLAGS.has(argv[i - 1]));
if (!files.length && !dir) {
  console.error(`用法：${USAGE}`);
  process.exit(2);
}

const targets = [];
for (const f of files) targets.push(resolve(f));
if (dir) {
  const d = resolve(dir);
  let entries;
  try {
    entries = readdirSync(d).filter((n) => n.endsWith('.ir.json')).sort();
  } catch (e) {
    console.error(`读不到目录：${dir}（${e?.message ?? e}）`);
    process.exit(2);
  }
  for (const n of entries) targets.push(resolve(d, n));
}

const tally = (results) => ({
  byVerdict: results.reduce((m, r) => { m[r.verdict] = (m[r.verdict] ?? 0) + 1; return m; }, {}),
  noSpokeElsewhere: results.filter((r) => !r.spokesRadial && r.elsewhere),
  noSpokeAlone: results.filter((r) => !r.spokesRadial && !r.elsewhere),
});

/** `--cross-conn` 时把第二把尺子的读数接在行尾；没跑就空串（不假装没这一栏） */
const connText = (r) => (r.conn
  ? `　连通重建：本体 ${r.conn.compSize ?? '?'} 个图元，该网 ${r.conn.netComponents} 个连通体/${r.conn.netPrims} 图元，`
    + `${r.conn.isolated ? '**孤立**' : r.conn.inLargest ? '在最大体里' : '不在最大体'}`
  : '');

const perBoard = [];
let bad = 0;
for (const file of targets) {
  let ir;
  try {
    ir = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`读不到 IR：${file}（${e?.message ?? e}）`);
    bad++;
    continue;
  }
  const out = censusThermal(ir, { minSpokes, holeMax });
  if (crossConn) out.crossChecked = crossCheckConnectivity(ir, out);
  perBoard.push({ file, board: basename(file).replace(/\.ir\.json$/, ''), ...out, ...tally(out.results) });
}

const aggregate = {
  boards: perBoard.length,
  withPour: perBoard.filter((b) => b.pours > 0).length,
  rings: perBoard.reduce((n, b) => n + b.results.length, 0),
  noSpokeElsewhere: perBoard.reduce((n, b) => n + b.noSpokeElsewhere.length, 0),
  noSpokeAlone: perBoard.reduce((n, b) => n + b.noSpokeAlone.length, 0),
  byVerdict: perBoard.reduce((m, b) => {
    for (const [k, v] of Object.entries(b.byVerdict)) m[k] = (m[k] ?? 0) + v;
    return m;
  }, {}),
  crossChecked: perBoard.reduce((acc, b) => {
    for (const [k, v] of Object.entries(b.crossChecked ?? {})) acc[k] = (acc[k] ?? 0) + v;
    return acc;
  }, {}),
};

if (asJson) {
  console.log(JSON.stringify({
    dir: dir ?? null, aggregate,
    boards: perBoard.map((b) => ({
      board: b.board, file: b.file, pours: b.pours, rings: b.results.length,
      skipped: b.skipped, byVerdict: b.byVerdict,
      noSpokeElsewhere: b.noSpokeElsewhere.length, noSpokeAlone: b.noSpokeAlone.length,
      crossChecked: b.crossChecked ?? null,
      top: b.results.slice(0, topN),
    })),
  }, null, 2));
} else if (perBoard.length === 1) {
  const b = perBoard[0];
  console.log(`热焊盘辐条普查：${b.file}`);
  if (!b.pours) {
    console.log('  一条覆铜几何都没有（不是"没有热焊盘问题"，是没东西可查）');
  } else {
    console.log(`  覆铜 ${b.pours} 块（填充方式 ${[...b.fillStyles].map(([k, v]) => `${k} ${v}`).join(' / ')}）`);
    console.log(`  环状同网洞 ${b.results.length} 个 = 判据的候选；跳过：板级大洞 ${b.skipped.bigHole} / 非环状 ${b.skipped.notRing} / 洞里没焊盘 ${b.skipped.noPad} / 异网 ${b.skipped.crossNet} / 异层 ${b.skipped.crossLayer} / 缝宽不够 ${b.skipped.noGap}`);
    console.log(`  结论分布：${Object.entries(b.byVerdict).map(([k, v]) => `${k} ${v}`).join('　') || '（无）'}`);
    console.log(`  辐条不足的 ${b.noSpokeElsewhere.length + b.noSpokeAlone.length} 个里：别处连着 ${b.noSpokeElsewhere.length} 个（不算缺陷）；哪儿都没连 ${b.noSpokeAlone.length} 个（可疑，对应 pour-unreached:pad）`);
    for (const r of b.results.slice(0, topN)) {
      console.log(`  ${String(r.verdict).padEnd(12)} 辐条 环${String(r.spokes).padStart(2)}/径${String(r.spokesRadial).padStart(2)} 覆盖 ${String(r.coverageDeg).padStart(6)}°`
        + `/[径向 ${String(r.coverageRadialDeg ?? 0).padStart(6)}°]  `
        + `${r.kind}#${r.id}(${r.net}) L${r.layerIds.join('/')} @${r.at.x},${r.at.y} 焊盘半径 ${r.padR} 缝半径 ${r.gapR}`
        + (r.elsewhere ? `　[${r.elsewhere}]` : '') + connText(r));
    }
    if (b.crossChecked?.checked) {
      console.log(`  第二把尺子（连通重建）覆盖 ${b.crossChecked.checked} 个：`
        + `**孤立**（自己一个连通体）${b.crossChecked.isolated} 个 / 在最大体里 ${b.crossChecked.inLargest} 个 / 不在最大体 ${b.crossChecked.notLargest} 个`);
    }
    console.log(`  注意：这里只报数字，不做门禁——"够不够"是工艺约定（当前按 ${minSpokes} 根）`);
  }
} else {
  console.log(`热焊盘辐条普查（${aggregate.boards} 块板，有覆铜 ${aggregate.withPour} 块，按 ${minSpokes} 根）`);
  console.log(`  环状同网洞 ${aggregate.rings} 个 = 判据的候选；辐条不足 ${aggregate.noSpokeElsewhere + aggregate.noSpokeAlone} 个`
    + `（别处连着 ${aggregate.noSpokeElsewhere} 个 / 哪儿都没连 ${aggregate.noSpokeAlone} 个）`);
  console.log(`  结论分布：${Object.entries(aggregate.byVerdict).map(([k, v]) => `${k} ${v}`).join('　') || '（无）'}`);
  const withRings = perBoard.filter((b) => b.results.length);
  console.log(`  有候选的板 ${withRings.length} 块：`);
  for (const b of withRings.sort((x, y) => y.results.length - x.results.length)) {
    console.log(`    ${b.board.padEnd(24)} 覆铜 ${String(b.pours).padStart(3)}  候选 ${String(b.results.length).padStart(3)}`
      + `  别处连着 ${String(b.noSpokeElsewhere.length).padStart(2)}  哪儿都没连 ${String(b.noSpokeAlone.length).padStart(2)}`);
  }
  const alone = perBoard.flatMap((b) => b.noSpokeAlone.map((r) => ({ board: b.board, r })));
  if (alone.length) {
    console.log(`  哪儿都没连的 ${alone.length} 个（可疑 = 热焊盘原地没辐条、同网走线/过孔/覆铜也都没接上）：`);
    for (const { board, r } of alone) {
      console.log(`    ${board.padEnd(24)} ${String(r.verdict).padEnd(12)} 辐条 环${String(r.spokes).padStart(2)}/径${String(r.spokesRadial).padStart(2)} 覆盖 ${String(r.coverageDeg).padStart(6)}°/${String(r.coverageRadialDeg ?? 0).padStart(6)}°  `
        + `${r.kind}#${r.id}(${r.net}) L${r.layerIds.join('/')} @${r.at.x},${r.at.y} 焊盘半径 ${r.padR} 缝半径 ${r.gapR}` + connText(r));
    }
  }
  if (aggregate.crossChecked.checked) {
    console.log(`  第二把尺子（连通重建）覆盖 ${aggregate.crossChecked.checked} 个：`
      + `**孤立**（自己一个连通体）${aggregate.crossChecked.isolated} 个 / 在最大体里 ${aggregate.crossChecked.inLargest} 个 / 不在最大体 ${aggregate.crossChecked.notLargest} 个`);
  }
  const noPour = perBoard.filter((b) => !b.pours).map((b) => b.board);
  if (noPour.length) console.log(`  没有任何覆铜几何的 ${noPour.length} 块（不是"没问题"，是没东西可查）：${noPour.join(' / ')}`);
  console.log(`  注意：这里只报数字，不做门禁——"够不够"是工艺约定（当前按 ${minSpokes} 根）`);
}

process.exit(bad ? 2 : 0);
