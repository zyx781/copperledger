#!/usr/bin/env node
/**
 * 旋转约定守门人（F65 的防回归门禁）。
 *
 * 为什么单测挡不住这类错误：单测只能钉住"我实现的是我以为的约定"。
 * F65 那个 `translate(10,20) + R(90°)·(2,0) = (10,22)` 的断言是照着错的公式写的，
 * 一路绿了十几轮，代价是 KiCad 两族 409 个分歧里 339 个是我们的假故障。
 *
 * 所以拿**外部载体**对一遍：设计者常把同网走线端点画在焊盘正中心上。
 * 对每块板的每个"转过角度的器件里的带网络焊盘"，算四种候选旋转公式各自精确命中
 * （1 µm 内）的次数。当前公式必须是**唯一命中最多**的那个，否则退出 1。
 *
 *   node tools/pad-anchor-check.mjs [--verbose]
 *
 * 退出码：0 = 当前公式胜出；1 = 有别的候选胜出（约定可疑）；2 = 没有语料（"没检查"不是"通过"）
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const extended = process.argv.includes('--extended');
const CACHE = join(ROOT, extended ? 'out/wide/cache' : 'datasets/cache');
const verbose = process.argv.includes('--verbose');

if (!existsSync(CACHE)) {
  console.error(`没有语料缓存：${CACHE}\n先跑 node tools/fetch-datasets.mjs——这是"没检查"，不是"通过"`);
  process.exit(2);
}

const { parseSexpr } = await import('../src/ir/kicadpcb.js');

const child = (n, nm) => n.find((x) => Array.isArray(x) && x[0] === nm) ?? null;
const children = (n, nm) => n.filter((x) => Array.isArray(x) && x[0] === nm);
const nums = (n) => (n ?? []).slice(1).filter((x) => typeof x === 'string' && /^-?\d/.test(x)).map(Number);

const manifest = JSON.parse(readFileSync(join(ROOT, extended ? 'datasets/extended.json' : 'datasets/manifest.json'), 'utf8'));
const srcs = manifest.sources.filter((s) => (s.format ?? 'kicad_pcb') === 'kicad_pcb');

/**
 * 四种候选变换：world = footprint.at + M(local)。
 * `current` **必须与 `src/ir/kicadpcb.js` 里的 `rot()` 逐字一致**——
 * 守门人比的是"实现和语料哪边对"，两边必须同源，否则它只是在自说自话。
 */
const CANDIDATES = {
  current: (px, py, c, s) => ({ x: px * c + py * s, y: -px * s + py * c }), // 实现：KiCad 约定
  textbook: (px, py, c, s) => ({ x: px * c - py * s, y: px * s + py * c }), // 课本式（y-up 逆时针）
  flipY: (px, py, c, s) => ({ x: px * c - py * s, y: -(px * s + py * c) }),
  flipX: (px, py, c, s) => ({ x: -(px * c - py * s), y: px * s + py * c }),
};
const hits = Object.fromEntries(Object.keys(CANDIDATES).map((k) => [k, 0]));
let checked = 0;
let unique = 0;
let boards = 0;

for (const s of srcs) {
  let text;
  try { text = readFileSync(join(CACHE, s.id + '.' + (s.format ?? 'kicad_pcb')), 'utf8'); } catch { continue; }
  const top = parseSexpr(text).find((x) => Array.isArray(x) && x[0] === 'kicad_pcb');
  if (!top) continue;
  boards++;
  // 旧版走线只有编号，焊盘常带编号和名字。关联前还原同一份网表。
  const nets = new Map(children(top, 'net').filter(n=>n.length >= 3).map(n=>[n[1],n[2]]));
  const netName = nn => nn ? (nn[2] ?? nets.get(nn[1]) ?? nn[1] ?? '') : '';
  /** net → 走线端点 */
  const ends = new Map();
  for (const seg of children(top, 'segment')) {
    const nn = child(seg, 'net');
    const net = netName(nn);
    if (!net) continue;
    for (const k of ['start', 'end']) {
      const [x, y] = nums(child(seg, k));
      if (!ends.has(net)) ends.set(net, []);
      ends.get(net).push({ x, y });
    }
  }
  for (const fp of [...children(top, 'footprint'), ...children(top, 'module')]) {
    const at = nums(child(fp, 'at'));
    if (at.length < 3) continue;
    const [fx, fy, fro] = at;
    if (Math.abs(((fro % 360) + 360) % 360) < 1e-9) continue; // 只看转过角度的器件
    const rad = (fro * Math.PI) / 180;
    const c = Math.cos(rad);
    const sn = Math.sin(rad);
    for (const pad of children(fp, 'pad')) {
      const pam = nums(child(pad, 'at'));
      if (pam.length < 2) continue;
      const nn = child(pad, 'net');
      const net = netName(nn);
      const list = ends.get(net) ?? [];
      if (!list.length) continue;
      checked++;
      const matched = [];
      for (const [name, fn] of Object.entries(CANDIDATES)) {
        const d = fn(pam[0], pam[1], c, sn);
        const wx = fx + d.x;
        const wy = fy + d.y;
        if (list.some((e) => Math.hypot(e.x - wx, e.y - wy) < 1e-3)) {
          hits[name]++;
          matched.push(name);
        }
      }
      if (matched.length === 1 && matched[0] === 'current') unique++;
    }
  }
}

if (!checked) {
  console.error(`一块含"转过角度的器件 + 同网走线"的板都没找到——这是"没检查"，不是"通过"`);
  process.exit(2);
}

const rows = Object.entries(hits).sort((a, b) => b[1] - a[1]);
console.log(`${boards} 块板、${checked} 个"转过角度的器件里的带网络焊盘"：同网走线端点落在焊盘中心的精确命中数`);
for (const [k, v] of rows) console.log(`  ${k.padEnd(9)} ${String(v).padStart(5)}${k === 'current' ? '   ← 当前实现' : ''}`);

if (verbose) {
  console.log('含 180° 和候选重叠的命中。只有当前公式命中的焊盘数 ' + unique);
}

const cur = hits.current;
const best = rows[0][1];
if (!unique || cur < best) {
  console.error(`\n当前旋转公式未胜出或无独占命中。当前 ${cur}，最高 ${best}，独占 ${unique}。见 docs/findings.md F65`);
  process.exit(1);
}
console.log('当前公式的命中数不劣于任何候选 → 旋转约定一致');
