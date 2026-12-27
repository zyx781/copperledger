/**
 * `copperledger kicad` —— 把 KiCad 板文件（`.kicad_pcb`）转成 IR。
 *
 * 用法：
 *   copperledger kicad <board.kicad_pcb> [--out ir.json] [--json]
 *
 * 它存在的理由：现有两条通道都锁在嘉立创 EDA 上，手上的板子只有四块。
 * KiCad 板文件是纯文本、公开工程很多、每段铜自带网络名，于是可以用它做一件
 * 我们自己做不到的事：**拿设计者的网表当独立真值**去检查几何连通重建（见 tools/dataset-scan.mjs）。
 *
 * 退出码：0 = 成功；2 = 文件读不到或不是 .kicad_pcb。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, basename } from 'node:path';
import { validateIR } from '../ir/schema.js';
import { kicadPcbToIr } from '../ir/kicadpcb.js';
import { annotateKicadBoard } from '../report/import-warnings.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const SPEC = { bool: ['--json'], value: ['--out'] };
const USAGE = 'copperledger kicad <board.kicad_pcb> [--out ir.json] [--json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdKicad(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'kicad', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const inPath = String(a._[0] ?? '');
  if (!canWriteOutputs([inPath], a.out)) return 2;
  if (!inPath) {
    console.error('用法：copperledger kicad <board.kicad_pcb> [--out ir.json] [--json]');
    return 2;
  }
  let text, bytes;
  try {
    bytes = readFileSync(resolve(inPath));
    text = bytes.toString('utf8');
  } catch (e) {
    console.error(`读不到文件：${inPath}（${e.message}）`);
    return 2;
  }
  if (!/^\s*\(kicad_pcb/.test(text)) {
    console.error('这不是 .kicad_pcb 文件（顶层应为 (kicad_pcb ...)）');
    return 2;
  }

  const imported = kicadPcbToIr(text, { project: basename(inPath).replace(/\.kicad_pcb$/i, ''), withReferences:true, reviewCopper:true });
  const ir = annotateKicadBoard(imported);
  ir.import.boardSha256 = createHash('sha256').update(bytes).digest('hex');
  const { stats } = imported;
  const { warnings } = ir.exportMeta;
  const issues = validateIR(ir);
  if (issues.length) {
    console.error('生成的 IR 未通过自校验（这是我这边的问题，不是输入的问题）:');
    for (const m of issues.slice(0, 20)) console.error('  ' + m);
    return 2;
  }

  if (a.out) {
    const outPath = resolve(String(a.out));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(ir, null, 1), 'utf8');
  }
  if (a.json) {
    console.log(JSON.stringify({ stats, warnings, prims: ir.prims.length, layers: ir.copperLayers }, null, 2));
    return 0;
  }

  console.log(`KiCad 板 → IR：${ir.project}`);
  console.log(`  铜层      ${ir.copperLayers.join(',')}（F.Cu=1 / B.Cu=2 / In<k>=100+k）`);
  console.log(`  图元      ${ir.prims.length}（走线 ${stats.segments}、弧 ${stats.arcs}、过孔 ${stats.vias}、覆铜 ${stats.zonePolygons}、焊盘 ${stats.pads}${stats.copperRects?`、带网矩形铜 ${stats.copperRects}`:''}）`);
  if (stats.pads) {
    console.log(`  焊盘      ${stats.padsModeled} / 声明 ${stats.pads}`
      + `（覆盖率 ${stats.padCoverage === null ? 'n/a' : (stats.padCoverage * 100).toFixed(1) + '%'}）`
      + (stats.customPads ? `  其中 custom ${stats.customModeled}/${stats.customPads} 已建模` : '')
    + (stats.customParts ? `（并集部件 ${stats.customParts} 个` : '')
    + (stats.customProxies ? `，proxy 跳过 ${stats.customProxies}` : '')
    + (stats.customPads ? '）' : ''));
  if (stats.customPartial) {
    const why = Object.entries(stats.customPartRejected ?? {}).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}×${v}`).join(' ');
    console.log(`  部分建模  ${stats.customPartial} 个 custom 焊盘少建了部件（${why}）——覆盖率仍算它们"已建模"，缺的部件没有铜`);
  }
  }
  if (stats.arcSagittaMaxMm) console.log(`  弧误差界  实际最大弦高 ${stats.arcSagittaMaxMm.toExponential(3)} mm`);
  for (const w of warnings) console.log(`  警告      ${w}`);
  if (a.out) console.log(`\n已写出：${resolve(String(a.out))}`);
  return 0;
}
