#!/usr/bin/env node
/**
 * 四层板夹具生成器：`node tools/make-fixture-multilayer.mjs [--write]`
 *
 * 为什么要这块板：语料里 4 层板（H610 / x86 等）占了大头，但**没有任何夹具**覆盖
 * "内层铜"、"通孔跨层"、"盲孔只连一部分层"这三件事。改了 `shapes.js` 的层处理、
 * 或 `connect.js` 的分层连通，现有案例一条都不会红——这类回归会静默穿过去。
 *
 * 几何全部是设计值（合成），所以它只证明"分层语义按设计工作"，
 * **不能**用来算检出率（那类数字必须来自真实板，docs/acceptance.md M3）。
 *
 * 生成物：`cases/case9-multilayer/ir.json`；`case.json` 的期望值手写并经核算。
 */

import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, validateIR } from '../src/ir/schema.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

// 与真实四层板一致的层号（离线 importer 在 4 层板上给的就是 1/2/15/16）
const LAYERS = [
  { id: 1, name: 'Top Layer', kind: 'copper' },
  { id: 2, name: 'Bottom Layer', kind: 'copper' },
  { id: 15, name: 'Inner1', kind: 'copper' },
  { id: 16, name: 'Inner2', kind: 'copper' },
  { id: 3, name: 'Top Silkscreen Layer', kind: 'silk' },
  { id: 11, name: 'Board Outline Layer', kind: 'board' },
];

export function buildMultilayerBoard() {
  const prims = [];
  let uid = 0;
  const next = () => ++uid;

  const track = (net, layers, a, b, width = 0.2) => {
    const id = next();
    prims.push({
      uid: id, id: `track${id}`, kind: 'track', net, layerIds: layers, locked: false,
      width, points: [a, b], approxErrMm: 0, raw: { from: 'LINE' },
    });
  };
  /** 过孔：`layers` 就是它**真正跨到的铜层**（通孔给全部，盲孔只给一部分） */
  const via = (net, x, y, layers, diameter = 0.6) => {
    const id = next();
    prims.push({
      uid: id, id: `via${id}`, kind: 'via', net, layerIds: layers, locked: false,
      x, y, diameter, hole: 0.3, approxErrMm: 0, raw: { viaType: layers.length >= 4 ? 'NORMAL' : 'BLIND' },
    });
  };
  const ALL = [1, 2, 15, 16];

  // 1) 通孔跨四层：顶层走线 → 通孔 → 底层走线，必须**连上**（负例：不许报断口）
  track('N_THRU', [1], { x: 10, y: 10 }, { x: 20, y: 10 });
  via('N_THRU', 20, 10, ALL);
  track('N_THRU', [2], { x: 20, y: 10 }, { x: 30, y: 10 });

  // 2) 盲孔只到内层 1：内层 1 的走线连上了，**内层 2 的走线没连上**（正例：必须报断口）
  track('N_BLIND', [1], { x: 10, y: 20 }, { x: 20, y: 20 });
  via('N_BLIND', 20, 20, [1, 15]);
  track('N_BLIND', [15], { x: 20, y: 20 }, { x: 30, y: 20 });
  track('N_BLIND', [16], { x: 20, y: 20 }, { x: 30, y: 20 }); // 只在 16 层：跨不过去

  // 3) 内层 1 上的断路：两段同网走线中间差 0.05 mm（内层也要能报出来）
  track('N_INNER_BREAK', [15], { x: 10, y: 30 }, { x: 18, y: 30 });
  track('N_INNER_BREAK', [15], { x: 18.25, y: 30 }, { x: 26, y: 30 });

  // 4) 同一点坐标、不同层：叠在一起但**没有过孔**，等于没连（跨层断口 → missing-via）
  track('N_CROSSLAYER', [1], { x: 10, y: 40 }, { x: 20, y: 40 });
  track('N_CROSSLAYER', [2], { x: 20, y: 40 }, { x: 30, y: 40 });

  // 5) 负例：内层正常连通的完整一段，一条判词都不许有
  track('N_OK_INNER', [15], { x: 40, y: 30 }, { x: 60, y: 30 });

  const nets = [...new Set(prims.map((p) => p.net))].sort().map((name) => ({
    name, role: 'unknown', padCount: 0, pins: [],
  }));

  const board = createBoard({
    project: 'multilayer-fixture',
    source: 'tools/make-fixture-multilayer.mjs（四层合成夹具，几何为设计值）',
    exportedAt: '2026-12-11T00:00:00.000Z',
    layers: LAYERS,
    nets,
    outline: {
      uid: 0, id: 'BOARD_OUTLINE', kind: 'outline', net: '', layerIds: [11], locked: false,
      poly: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 60 }, { x: 0, y: 60 }],
      raw: {},
    },
    prims,
    rules: [],
  });
  board.exportMeta = {
    synthetic: true,
    note: '四层夹具：通孔跨层 / 盲孔只连部分层 / 内层断路 / 跨层无过孔；**不能**用来算检出率',
    designGapsMm: { N_INNER_BREAK: 0.05, N_BLIND: 0, N_CROSSLAYER: 0 },
  };
  return board;
}

function main(argv) {
  const write = argv.includes('--write');
  const board = buildMultilayerBoard();
  const issues = validateIR(board);
  if (issues.length) {
    console.error('夹具 IR 校验未通过：');
    for (const m of issues) console.error('  - ' + m);
    return 1;
  }
  if (!write) {
    console.log(`四层板：${board.prims.length} 图元 / ${board.nets.length} 网络 / 铜层 ${board.layers.filter((l) => l.kind === 'copper').map((l) => l.id).join(',')}`);
    console.log('用 --write 写到 cases/case9-multilayer/ir.json');
    return 0;
  }
  const dir = join(ROOT, 'cases', 'case9-multilayer');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ir.json'), JSON.stringify(board, null, 1), 'utf8');
  console.log(`写出 ${join(dir, 'ir.json')}（${board.prims.length} 图元）`);
  console.log('case.json 是手写的期望值，不在这里生成——生成器不能给自己出题。');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}