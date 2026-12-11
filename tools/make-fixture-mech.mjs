#!/usr/bin/env node
/**
 * 机制夹具生成器：`node tools/make-fixture-mech.mjs [--write]`
 *
 * 现有四个真实案例只覆盖了"间距"与少量"断口"。F69/F71 把断口机制分成
 * 端点差一步 / 路线断了 / 走线没够到过孔 / 过孔互不相连 / 整组只有焊盘 /
 * 铜皮被切成两岛 / 铜皮没盖到 等十几种，但**没有一块板把这些机制逐个摆出来**，
 * 于是这些分类只能靠语料扫，改了没人能一眼看出回归。
 *
 * 这里用**设计值**合成一块小 IR：每个网络故意造成一种断口。几何是算出来的
 * （不是从真实板抄的），所以它只证明"机制分类器按设计工作"，
 * **不能**用来算检出率或准确率——那类数字必须来自真实板（docs/acceptance.md M3）。
 *
 * 生成物：`cases/case5-mech/ir.json`（几何）+ `case.json`（数字期望值，手写并经核算）。
 */

import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, validateIR } from '../src/ir/schema.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

const LAYERS = [
  { id: 1, name: 'Top Layer', kind: 'copper' },
  { id: 2, name: 'Bottom Layer', kind: 'copper' },
  { id: 3, name: 'Top Silkscreen Layer', kind: 'silk' },
  { id: 11, name: 'Board Outline Layer', kind: 'board' },
];

/**
 * 构造"每个网络一种断口"的合成板。
 * 所有尺寸都是设计值，坐标单位 mm。
 */
export function buildMechBoard() {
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
  const via = (net, x, y, diameter = 0.6) => {
    const id = next();
    prims.push({
      uid: id, id: `via${id}`, kind: 'via', net, layerIds: [1, 2], locked: false,
      x, y, diameter, hole: 0.3, approxErrMm: 0, raw: {},
    });
  };
  const pad = (net, x, y, w = 1, h = 1) => {
    const id = next();
    prims.push({
      uid: id, id: `pad${id}`, kind: 'pad', net, layerIds: [1], locked: false,
      x, y, rotation: 0, padNumber: '1', metallization: true,
      shape: ['RECT', w / 0.0254, h / 0.0254, 0],
      shapeMm: ['RECT', w, h, 0],
      polyAbsoluteMm: null, approxErrMm: 0, raw: {},
    });
  };
  const pour = (net, x0, y0, x1, y1, holes = []) => {
    const id = next();
    prims.push({
      uid: id, id: `pour${id}`, kind: 'pour', net, layerIds: [1], locked: false,
      name: `POUR${id}`, priority: 0, fillMethod: 'solid', lineWidthMm: 0.2,
      poly: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
      holes, approxErrMm: 0, raw: {},
    });
  };

  // 0) 正常网络：焊盘 + 走线，连上了（负向对照，必须不出现在断口里）
  pad('N_OK', 10, 10);
  track('N_OK', [1], { x: 10, y: 10 }, { x: 20, y: 10 });

  // 1) 端点差一步：焊盘边 30.5，走线端帽边 30.55 → 净距 0.05 mm
  pad('N_END', 30, 10);
  track('N_END', [1], { x: 30.65, y: 10 }, { x: 40, y: 10 });

  // 2) 路线断了：两段同网走线之间 0.05 mm（中心线相距 0.25，两端各 0.1 半径）
  track('N_BREAK', [1], { x: 50, y: 10 }, { x: 55, y: 10 });
  track('N_BREAK', [1], { x: 55.25, y: 10 }, { x: 60, y: 10 });

  // 3) 走线没够到过孔：过孔边 70.3，走线端帽边 70.4 → 0.1 mm
  via('N_TRACKVIA', 70, 10);
  track('N_TRACKVIA', [1], { x: 70.5, y: 10 }, { x: 80, y: 10 });

  // 4) 同网两个过孔互不相连：中心距 0.7，半径各 0.3 → 0.1 mm
  via('N_VIAVIA', 10, 30);
  via('N_VIAVIA', 10.7, 30);

  // 5) 整组只有焊盘（真没布）：两块同网焊盘，没有任何走线/过孔
  pad('N_NOWIRE', 30, 30);
  pad('N_NOWIRE', 35, 30);

  // 6) 焊盘之间没铜：一块焊盘接着走线，另一块同网焊盘孤零零（净距 2 mm）
  pad('N_PAD2PAD', 50, 30);
  track('N_PAD2PAD', [1], { x: 50, y: 30 }, { x: 50, y: 36 });
  pad('N_PAD2PAD', 53, 30);

  // 7) 同网铜皮被切成两岛：两块覆铜之间 0.2 mm
  pour('N_SPLIT', 10, 50, 20, 60);
  pour('N_SPLIT', 20.2, 50, 30, 60);

  // 8) 铜皮没盖到：铜皮边 60，同网焊盘在 65（隔着 4.5 mm），中间有走线连到焊盘
  pour('N_POURGAP', 50, 50, 60, 60);
  pad('N_POURGAP', 65, 55);
  track('N_POURGAP', [1], { x: 65, y: 55 }, { x: 70, y: 55 });

  // 9) 微缝：同网走线差 0.005 mm（低于 MICROGAP_MM = 0.01，打样必开路）
  track('N_MICRO', [1], { x: 100, y: 30 }, { x: 105, y: 30 });
  track('N_MICRO', [1], { x: 105.205, y: 30 }, { x: 110, y: 30 });

  // 10) 真短路：两个异网走线交叉（N_SHORT_A × N_SHORT_B）
  track('N_SHORT_A', [1], { x: 90, y: 10 }, { x: 95, y: 10 });
  track('N_SHORT_B', [1], { x: 92, y: 8 }, { x: 92, y: 12 });

  // 11) 缺过孔：同网两段走线分处上下层、端点坐标完全相同
  track('N_MISSVIA', [1], { x: 100, y: 10 }, { x: 105, y: 10 });
  track('N_MISSVIA', [2], { x: 105, y: 10 }, { x: 110, y: 10 });

  // 12) 悬空：孤立过孔（有网络、但没有任何同网铜）
  via('N_FLOAT', 100, 60);

  // 13) 反焊盘缺失 / 热焊盘辐条不足：同网铜皮在焊盘周围挖了一圈洞，**辐条一根都没连上**。
  //     这不是"铜皮没盖到"（修法是挪图元），是灌铜/热焊盘设置的问题（修法是改参数），
  //     所以机制必须落到 `pour-antipad`（F73/F96）。
  //     几何：外层铜皮 10..20 × 70..80；洞是围着焊盘的一圈 2.6×2.6 方环；
  //     焊盘 1×1 在正中，四周与洞壁各留 0.8 mm（真正的反焊盘净空）。
  const antipadHole = [
    { x: 13.7, y: 73.7 }, { x: 16.3, y: 73.7 }, { x: 16.3, y: 76.3 }, { x: 13.7, y: 76.3 },
  ];
  pour('N_ANTIPAD', 10, 70, 20, 80, [antipadHole]);
  pad('N_ANTIPAD', 15, 75);

  const nets = [...new Set(prims.map((p) => p.net))].sort().map((name) => ({
    name, role: 'unknown', padCount: 0, pins: [],
  }));

  const board = createBoard({
    project: 'mech-fixture',
    source: 'tools/make-fixture-mech.mjs（合成机制夹具，几何为设计值）',
    exportedAt: '2026-12-11T00:00:00.000Z',
    layers: LAYERS,
    nets,
    outline: {
      uid: 0, id: 'BOARD_OUTLINE', kind: 'outline', net: '', layerIds: [11], locked: false,
      poly: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }],
      raw: {},
    },
    prims,
    rules: [],
  });
  board.exportMeta = {
    synthetic: true,
    note: '机制夹具：每个网络故意造成一种断口；**不能**用来计算检出率或准确率（那需要真实板）',
    designGapsMm: {
      'N_END': 0.05, 'N_BREAK': 0.05, 'N_TRACKVIA': 0.1, 'N_VIAVIA': 0.1,
      'N_PAD2PAD': 2.0, 'N_SPLIT': 0.2, 'N_POURGAP': 4.5, 'N_MICRO': 0.005,
    },
  };
  return board;
}

function main(argv) {
  const write = argv.includes('--write');
  const board = buildMechBoard();
  const issues = validateIR(board);
  if (issues.length) {
    console.error('夹具 IR 校验未通过：');
    for (const m of issues) console.error('  - ' + m);
    return 1;
  }
  const json = JSON.stringify(board, null, 1);
  if (!write) {
    console.log(`合成板：${board.prims.length} 图元 / ${board.nets.length} 网络 / ${JSON.stringify(json).length} 字节`);
    console.log('用 --write 写到 cases/case5-mech/ir.json');
    return 0;
  }
  const dir = join(ROOT, 'cases', 'case5-mech');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ir.json'), json, 'utf8');
  console.log(`写出 ${join(dir, 'ir.json')}（${board.prims.length} 图元）`);
  console.log('case.json 是手写的期望值，不在这里生成——生成器不能给自己出题。');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}