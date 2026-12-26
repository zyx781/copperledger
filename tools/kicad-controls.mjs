#!/usr/bin/env node
/**
 * 每块板只有两条走线。KiCad 读取同名工程规则，铜账用同一要求值回放其原始报告。
 * 只验接触与间距对象对。等于阈值时，铜账必须保留区间跨阈的未裁定状态。
 * 用法 node tools/kicad-controls.mjs --out <新目录>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { KICAD_CLEARANCE_TYPES, KICAD_CONTACT_TYPES } from '../src/evidence/kicadDrc.js';
import { resolveKicadCli, validateDrcReport } from './lib/kicad-cli.mjs';
import { probeBridge } from './lib/kicad-bridge.mjs';
import { probeLimit } from './lib/kicad-limit.mjs';

const replay = fileURLToPath(new URL('./kicad-drc.mjs', import.meta.url));
const usage = '用法 node tools/kicad-controls.mjs --out <新目录> [--probe-limit | --probe-bridge]';
const write = (file, data) => writeFileSync(file, data, { flag: 'wx' });
const json = obj => JSON.stringify(obj, null, 2) + '\n';
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const mm = um => (um / 1000).toFixed(3);

// 期望值独立于判定器。线宽均为 200 µm，坐标先用整数 µm 计算。
export function controlCases() {
  const cases = [];
  function add(id, required, gap, state, kind = 'parallel') {
    const series = String(cases.length + 1).padStart(10, '0');
    const ids = ['01', '02', '03'].map(n => '7a144bd6-8910-4cab-b06a-' + series + n);
    const probe = { id, kind, ids, requiredMm: required / 1000, gapUm: gap, state };
    cases.push(probe);
    if (state === 'violation' || state === 'contact') {
      cases.push({ ...probe, id: id + '-moved', movedFrom: id, gapUm: required + 20, state: 'safe' });
    }
  }
  add('gap140-rule200', 200, 140, 'violation');
  add('gap180-rule200', 200, 180, 'violation');
  add('gap270-rule300', 300, 270, 'violation');
  for (const limit of [200, 300]) {
    add('below-' + limit, limit, limit - 1, 'violation');
    add('equal-' + limit, limit, limit, 'unresolved');
    add('above-' + limit, limit, limit + 1, 'safe');
  }
  add('cross-net', 200, null, 'contact', 'cross');
  add('same-net', 200, null, 'out-of-scope', 'same-net');
  add('other-layer', 200, null, 'out-of-scope', 'other-layer');
  return cases.map(c => ({
    ...c, expected: {
      contact: Number(c.state === 'contact'), clearance: Number(c.state === 'violation'),
      // 移开的交叉线距第一根线及其右端焊盘均为 0.22 mm，对应两个安全对象对。
      safe: c.state === 'safe' ? (c.kind === 'cross' ? 2 : 1) : 0,
      unresolved: Number(c.state === 'unresolved'),
    },
  }));
}

// 交叉裸线可能在 KiCad 装载时合并为同一网络。每个端点用同宽焊盘固定所属网。
// 仅在交叉组加焊盘，避免在平行线间距对照中增加新的相邻对象。
function endpoint(c, index, x, y, layer, net) {
  const uuid = tag => c.ids[0].slice(0, -2) + index + tag;
  const silk = layer === 'F.Cu' ? 'F.SilkS' : 'B.SilkS';
  return `  (footprint "CL_Anchor" (layer "${layer}") (uuid "${uuid(1)}") (at ${x} ${y})
    (property "Reference" "TP${index}" (at 0 0) (layer "${silk}") (hide yes)
      (uuid "${uuid(2)}") (effects (font (size 1 1) (thickness 0.15))))
    (attr smd board_only exclude_from_pos_files exclude_from_bom)
    (pad "1" smd circle (at 0 0) (size 0.2 0.2) (layers "${layer}")
      (net ${net} "${net === 1 ? 'A' : 'B'}") (uuid "${uuid(3)}")))
`;
}

export function controlFiles(c) {
  const [first, second, outline] = c.ids;
  const x = c.movedFrom ? mm(30200 + c.gapUm) : '20';
  const y = mm(10200 + c.gapUm);
  const coords = c.kind === 'parallel' ? `(start 10 ${y}) (end 30 ${y})` : `(start ${x} 5) (end ${x} 15)`;
  const layer = c.kind === 'other-layer' ? 'B.Cu' : 'F.Cu';
  const net = c.kind === 'same-net' ? 1 : 2;
  const anchors = c.kind === 'parallel' ? '' : [
    endpoint(c, 1, 10, 10, 'F.Cu', 1), endpoint(c, 2, 30, 10, 'F.Cu', 1),
    endpoint(c, 3, x, 5, layer, net), endpoint(c, 4, x, 15, layer, net),
  ].join('');
  const pcb = `(kicad_pcb (version 20240108) (generator "CopperLedger")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (net 0 "") (net 1 "A") (net 2 "B")
  (gr_rect (start 1 1) (end 40 20) (stroke (width 0.05) (type default))
    (fill none) (layer "Edge.Cuts") (uuid "${outline}"))
${anchors}  (segment (start 10 10) (end 30 10) (width 0.2) (layer "F.Cu") (net 1) (uuid "${first}"))
  (segment ${coords} (width 0.2) (layer "${layer}") (net ${net}) (uuid "${second}"))
)
`;
  const pro = json({ net_settings: { classes: [{ name: 'Default', clearance: c.requiredMm }] } });
  const dru = `(version 1)\n(rule "CL-gap" (constraint clearance (min ${c.requiredMm}mm)))\n`;
  return { kicad_pcb: pcb, kicad_pro: pro, kicad_dru: dru };
}

// 不允许“双方同时漏掉”或“双方同时多报”成为通过的依据。
export function checkControl(c, parsed, result) {
  const issues = [];
  const check = (label, value, want) => {
    if (value !== want) issues.push(`${label} 期望 ${want}，实际 ${value}`);
  };
  check('单位', parsed.units, 'mm');
  check('回放要求值', result.requiredMm, c.requiredMm);
  const anchored = c.kind !== 'parallel';
  check('图元数', result.sweep.stats.prims, anchored ? 6 : 2);
  check('参与扫描的图元', result.sweep.stats.realized, anchored ? 6 : 2);
  if (anchored) check('交叉线悬空端点', parsed.violations.filter(v => v.type === 'track_dangling').length, 0);
  check('误差界未知的图元', result.sweep.stats.unresolvedPrims, 0);
  const relevant = parsed.violations.filter(v => KICAD_CLEARANCE_TYPES.has(v.type));
  const pair = c.ids.slice(0, 2).sort().join('|');
  for (const v of relevant) {
    check('排除项', v.excluded, false);
    check('严重级别', v.severity, 'error');
    check('KiCad 对象对', v.items.map(it => it.uuid).sort().join('|'), pair);
  }
  for (const axis of ['contact', 'clearance']) {
    const group = result.cmp[axis];
    const count = c.expected[axis];
    check('原始报告 ' + axis, relevant.filter(v => KICAD_CONTACT_TYPES.has(v.type) === (axis === 'contact')).length, count);
    for (const field of ['kicad', 'ours', 'matched']) check(axis + '.' + field, group[field], count);
    check(axis + ' 单方判词', group.onlyKiCad.length + group.onlyOurs.length, 0);
    check(axis + ' 无效对象对', group.ourWithoutUuid + group.kicadUnpaired, 0);
  }
  for (const state of ['contact', 'violation', 'safe', 'unresolved']) {
    check('扫描 ' + state, result.sweep.counts[state], c.expected[state === 'violation' ? 'clearance' : state]);
  }
  check('区间跨阈', result.sweep.stats.intervalUnresolved, c.expected.unresolved);
  return issues;
}

function collectCase(c, dir, cli) {
  const base = join(dir, c.id);
  const board = base + '.kicad_pcb';
  const raw = base + '.drc.json';
  const comparison = base + '.comparison.json';
  const row = { ...c, ok: false, sha256: {} };
  try {
    const files = Object.entries(controlFiles(c)).map(([ext, data]) => {
      const file = base + '.' + ext;
      write(file, data);
      row.sha256[basename(file)] = sha256(file);
      return file;
    });
    execFileSync(cli, ['pcb', 'drc', '--format', 'json', '--units', 'mm', '--severity-all',
      '--output', raw, board], { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
    const parsed = validateDrcReport(read(raw), basename(board));
    row.version = parsed.kicadVersion;
    row.sha256[basename(raw)] = sha256(raw);
    const run = spawnSync(process.execPath, [replay, board, '--report', raw, '--required', String(c.requiredMm),
      '--severity', 'all', '--fail-on-mismatch', '--json', comparison], { encoding: 'utf8', timeout: 120000 });
    if (run.error) throw run.error;
    row.replayExit = run.status;
    if (![0, 1].includes(run.status)) throw new Error(run.stderr || '回放失败');
    const result = read(comparison);
    row.sha256[basename(comparison)] = sha256(comparison);
    for (const file of [...files, raw]) {
      if (sha256(file) !== row.sha256[basename(file)]) throw new Error('对照期间输入内容发生变化');
    }
    row.counts = result.sweep.counts;
    row.axes = Object.fromEntries(['contact', 'clearance'].map(axis => {
      const { kicad, ours, matched } = result.cmp[axis];
      return [axis, { kicad, ours, matched }];
    }));
    row.issues = checkControl(c, parsed, result);
    if (run.status !== 0) row.issues.push(run.stderr.trim() || '回放对象不一致');
    row.ok = row.issues.length === 0;
  } catch (error) {
    row.error = String(error.stderr || error.message).trim().slice(0, 800);
  }
  return row;
}

function main() {
  const { values } = parseArgs({ options: {
    out: { type: 'string', multiple: true }, help: { type: 'boolean' }, 'probe-limit': { type: 'boolean' }, 'probe-bridge': { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return 0; }
  if (values.out?.length !== 1 || !values.out[0].trim()) throw new Error(usage);
  if (values['probe-limit'] && values['probe-bridge']) throw new Error(usage);
  const dir = resolve(values.out[0]);
  if (existsSync(dir)) throw new Error('--out 需要新目录，已存在 ' + dir);
  const cli = resolveKicadCli();
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir);
  if (values['probe-bridge']) return probeBridge(dir,cli);
  if (values['probe-limit']) return probeLimit(dir, cli);
  const rows = [];
  for (const c of controlCases()) {
    const row = collectCase(c, dir, cli);
    rows.push(row);
    console.log(row.ok ? 'ok' : 'FAIL', c.id, row.error || row.issues?.join(' / ') || c.state);
  }
  const passed = rows.filter(row => row.ok).length;
  const ok = passed === rows.length;
  const file = join(dir, 'summary.json');
  write(file, json({ cli, scope: '两条走线的接触与间距，不含未连接及其他 DRC 类别', passed, total: rows.length, ok, rows }));
  console.log(`${passed}/${rows.length} 项符合预期，证据 ${file}`);
  return rows.some(row => row.error) ? 2 : ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
