#!/usr/bin/env node
/**
 * `tools/make-case8-inject.mjs` —— 纯离线植入：在**真实板**的 IR 上补三类已知缺陷，
 * 用来守 elec（跨域直连）/ current（载流不足）/ 连通（网表不一致）三条分析器。
 *
 * 与 `case7-seeded12` 的分工：
 *   · case7 是**引擎 DRC + 判定层**（几何从编辑器里植，引擎自己报）；
 *   · case8 是**我们自己的分析器**（elec / current / conn）——它们吃 IR，不吃引擎判词，
 *     所以植入可以直接在 IR 上做：快、确定、CI 不需要客户端。
 *
 * 用法：
 *   node tools/make-case8-inject.mjs --board oshwhub-b10 --out cases/case8-analyzer
 *
 * 退出码：0 成功；2 参数/输入问题。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { insideAnyContour } from './lib/free-spot.mjs';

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

const board = String(a.board ?? 'oshwhub-b10');
const srcIr = join(ROOT, 'datasets', 'engine-drc', `${board}.ir.json`);
const outDir = resolve(String(a.out ?? join(ROOT, 'cases', 'case8-analyzer')));
if (!existsSync(srcIr)) {
  console.error(`缺少基础 IR：${srcIr}\n先跑：node tools/corpus-drc.mjs --only ${board}`);
  process.exit(2);
}

const ir = JSON.parse(readFileSync(srcIr, 'utf8'));
const W = 10; const H = 10;
// 这里**不要求"无铜"**：真实板顶层几乎都被覆铜铺满（b10 上 66 块顶层覆铜），
// 而本轮要的三类里，跨域直连本来就该落在别人的铜上（那才叫直连），
// 载流只看走线自身截面，不受覆铜影响。所以只要"在板框内"即可。
const outlinePolys = ir.outline?.polys ?? (ir.outline?.poly ? [ir.outline.poly] : []);
if (!outlinePolys.length) { console.error('IR 没有板框轮廓，无法安全选点'); process.exit(2); }
let spot = null;
const xs = outlinePolys.flat().map((q) => q.x);
const ys = outlinePolys.flat().map((q) => q.y);
for (let gy = Math.floor(Math.min(...ys)); !spot && gy + H <= Math.max(...ys); gy += 2) {
  for (let gx = Math.floor(Math.min(...xs)); !spot && gx + W <= Math.max(...xs); gx += 2) {
    const corners = [[gx + 0.5, gy + 0.5], [gx + W - 0.5, gy + 0.5], [gx + 0.5, gy + H - 0.5], [gx + W - 0.5, gy + H - 0.5], [gx + W / 2, gy + H / 2]];
    if (corners.every(([x, y]) => insideAnyContour(ir, x, y))) spot = { x: gx, y: gy };
  }
}
if (!spot) { console.error(`板 ${board} 上找不到 ${W}×${H} mm 的板内区域`); process.exit(2); }

let uid = (ir.prims ?? []).reduce((m, p) => Math.max(m, Number(p.uid) || 0), 0);
const prims = ir.prims ?? [];
const addNet = (name) => {
  ir.nets = ir.nets ?? [];
  if (!ir.nets.some((n) => n.name === name)) ir.nets.push({ name, role: 'unknown', padCount: 0, pins: [] });
};
const addTrack = (net, x1, y1, x2, y2, width) => {
  uid += 1;
  prims.push({
    uid, id: `inj-${net}-${uid}`, kind: 'track', net,
    layerIds: [1], locked: false, width,
    points: [{ x: +x1.toFixed(4), y: +y1.toFixed(4) }, { x: +x2.toFixed(4), y: +y2.toFixed(4) }],
    raw: { from: 'case8-inject', unit: 'mm' },
  });
  return uid;
};
const addPad = (net, x, y, dia) => {
  uid += 1;
  prims.push({
    uid, id: `inj-${net}-pad-${uid}`, kind: 'pad', net,
    layerIds: [12], locked: false,
    x: +x.toFixed(4), y: +y.toFixed(4), rotation: 0, padNumber: '1', padType: 'NORMAL',
    shape: ['ELLIPSE', dia, dia, 0], shapeMm: ['ELLIPSE', dia, dia, 0], polyAbsoluteMm: null,
    raw: { from: 'case8-inject', unit: 'mm' },
  });
  return uid;
};

const x0 = spot.x + 1; const y0 = spot.y + 1;
// ① 跨域直连：两个**新网络**的走线重叠 0.05 mm（异域，elec 应判 shorted）
addNet('CL_HV'); addNet('CL_SGND');
addTrack('CL_HV', x0, y0, x0 + 6, y0, 0.5);
addTrack('CL_SGND', x0, y0 + 0.45, x0 + 6, y0 + 0.45, 0.5);

// ② 载流不足：0.1 mm 宽的细线走 1.5 A（current 应判 over）
addNet('CL_PWR');
addTrack('CL_PWR', x0, y0 + 3, x0 + 8, y0 + 3, 0.1);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'ir.json'), JSON.stringify(ir, null, 1), 'utf8');

writeFileSync(join(outDir, 'elec.json'), JSON.stringify({
  name: 'case8-analyzer-elec',
  note: '植入的 CL_HV 与板上的 GND 分属两个域；距离要求值 0.5 mm 是**本案声明值**（工具不推断标准）。植入走线横穿 GND 覆铜 → 期望 shorted。',
  domains: { HV: ['CL_HV'], SGND: ['GND'] },
  isolation: [{ between: ['HV', 'SGND'], requiredMm: 0.5, note: '声明值：植入的两条走线本应相距 ≥0.5 mm' }],
}, null, 1), 'utf8');

writeFileSync(join(outDir, 'current.json'), JSON.stringify({
  thicknessOz: 1,
  note: '植入的 CL_PWR 只有 0.1 mm 宽，按 1.5 A / 10℃ 的预算应判 over。',
  currents: [
    { net: 'CL_PWR', amp: 1.5, maxRiseC: 10 },
  ],
}, null, 1), 'utf8');

writeFileSync(join(outDir, 'case.json'), JSON.stringify({
  name: 'case8-analyzer',
  title: `分析器受控植入（真实板 ${board}）：跨域直连 / 载流不足`,
  source: `tools/make-case8-inject.mjs（基础 IR：datasets/engine-drc/${board}.ir.json）`,
  note: '引擎 DRC 看不到这两类（它们分别是 elec / current 的判断），所以植入直接在 IR 上做，案例完全离线可复算。只验机制，不计算检出率。「网表不一致」这一类没进本案例：真实板顶层被覆铜铺满，在空白处放的焊盘会经覆铜真的连上，演示不出"声明连通、铜没连"；它要改 PAD_NET（编辑器侧），留到下一批（F90）。',
  inputs: { ir: 'ir.json' },
  elec: {
    config: 'elec.json',
    expect: { pairs: [{ domains: ['HV', 'SGND'], verdict: 'shorted' }] },
  },
  current: {
    config: 'current.json',
    expect: [
      { net: 'CL_PWR', verdict: 'over' },
    ],
  },
  conn: { expect: { shorts: 3 }, why: '基线 2 条（这块板原有）+ 1 条来自植入的 CL_HV 横穿 GND 覆铜（跨域直连就是一条真短路）' },
  seed: { spots: { x: spot.x, y: spot.y }, injected: ['CL_HV', 'CL_SGND', 'CL_PWR'] },
}, null, 1), 'utf8');

console.log(`写出 ${outDir}（基础 ${board}，空位 ${spot.x},${spot.y} mm，新增 3 个网络 / 2 条走线）`);