// 独立走线的告警条数实验。期望对象对由夹具定义，原生报告只记录实测结果。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { kicadPcbToIr } from '../../src/ir/kicadpcb.js';
import { sweepClearance } from '../../src/verdict/sweep.js';
import { KICAD_CLEARANCE_TYPES } from '../../src/evidence/kicadDrc.js';
import { validateDrcReport } from './kicad-cli.mjs';

const write = (file, text) => writeFileSync(file, text, {flag: 'wx'});
const json = value => JSON.stringify(value, null, 2) + '\n';
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const diff = (a, b) => [...a].filter(key => !b.has(key));
const uuid = n => '40865d29-3602-4f7a-959e-' + String(n).padStart(12, '0');
const pair = (a, b) => [a, b].sort().join('|');
export const limitCases = [
  ...[498, 499, 500, 501, 510].map(total => ({label: 'n' + total, total})),
  {label: 'n510-default', total: 510, defaults: true},
  {label: 'n510-a', total: 510, half: 0},
  {label: 'n510-b', total: 510, half: 1},
];

export function limitFixture({total, half}) {
  const expected = new Set();
  const lines = ['(kicad_pcb (version 20240108) (generator "CopperLedger")',
    '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))',
    '(net 0 "") (net 1 "A") (net 2 "B")',
    '(gr_rect (start 1 1) (end 155 65) (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts") (uuid "' + uuid(0) + '"))'];
  for (let i = 0; i < total; i++) {
    const x = 5 + 5 * (i % 30), y = 5 + 3 * Math.floor(i / 30);
    // 只移动每对中的第二条线，两个半板保留整板 UUID，净距分别为 0.14 / 0.30 mm。
    const active = half === undefined || Math.floor(i / 255) === half;
    const segment = (net, sy) => `(segment (start ${x} ${sy}) (end ${x + 2} ${sy}) (width 0.2) (layer "F.Cu") (net ${net}) (uuid "${uuid(2 * i + net)}"))`;
    lines.push(segment(1, y), segment(2, (y + (active ? 0.34 : 0.5)).toFixed(3)));
    if (active) expected.add(pair(uuid(2 * i + 1), uuid(2 * i + 2)));
  }
  return {pcb: lines.join('\n') + '\n)\n', expected};
}

export function checkLimitReport(report, version, expected) {
  const parsed = validateDrcReport(report, 'independent.kicad_pcb');
  if (parsed.kicadVersion !== version || parsed.units !== 'mm' || !parsed.includedSeverities.includes('warning')) {
    throw Error('KiCad 版本、单位或严重级别范围与采集参数不符');
  }
  const observed = new Set();
  for (const v of parsed.violations) {
    if (!KICAD_CLEARANCE_TYPES.has(v.type)) continue;
    if (v.type !== 'clearance' || v.excluded || v.severity !== 'error' || v.items.length !== 2) {
      throw Error('夹具出现意外的接触、排除项或无效间距判词');
    }
    const key = pair(v.items[0].uuid, v.items[1].uuid);
    if (!expected.has(key) || observed.has(key)) throw Error('报告包含未知或重复 UUID 对：' + key);
    observed.add(key);
  }
  if (!observed.size) throw Error('未采集到有效间距判词');
  return observed;
}

function collect(c, dir, cli, version) {
  const folder = join(dir, c.label);
  mkdirSync(folder);
  const board = join(folder, 'independent.kicad_pcb'), report = join(folder, 'drc.json');
  const {pcb, expected} = limitFixture(c);
  const inputs = [[board, pcb],
    [join(folder, 'independent.kicad_pro'), json({net_settings: {classes: [{name: 'Default', clearance: 0.2}]}})],
    [join(folder, 'independent.kicad_dru'), '(version 1)\n(rule "CL-gap" (constraint clearance (min 0.2mm)))\n']];
  const sha256 = {};
  for (const [file, text] of inputs) {
    write(file, text);
    sha256[basename(file)] = hash(file);
  }
  const {ir} = kicadPcbToIr(readFileSync(board, 'utf8'));
  const scan = sweepClearance(ir, {requiredByNetPair: new Map()}, {assumedRequiredMm: 0.2});
  const ids = new Map(ir.prims.map(p => [p.uid, p.raw.uuid]));
  const ours = new Set(scan.findings.filter(f => f.state === 'violation').map(f => pair(ids.get(f.aUid), ids.get(f.bUid))));
  if (scan.stats.realized !== 2 * c.total || scan.counts.contact || scan.counts.unresolved ||
      scan.counts.violation !== expected.size || ours.size !== expected.size || diff(expected, ours).length) {
    throw Error(c.label + ' 铜账扫描结果或 UUID 对不符合夹具定义');
  }
  const args = ['pcb', 'drc', '--format', 'json', '--units', 'mm', '--severity-all'];
  if (!c.defaults) args.push('--all-track-errors');
  args.push('--output', basename(report), basename(board));
  const log = execFileSync(cli, args, {cwd: folder, encoding: 'utf8', timeout: 120000});
  for (const [file] of inputs) if (hash(file) !== sha256[basename(file)]) throw Error('采集期间输入变动：' + file);
  const raw = JSON.parse(readFileSync(report, 'utf8').replace(/^\uFEFF/, ''));
  const observed = checkLimitReport(raw, version, expected);
  sha256['drc.json'] = hash(report);
  const row = {label: c.label, total: c.total, expected: expected.size, ours: ours.size, kicad: observed.size,
    omitted: diff(expected, observed), sha256};
  write(join(folder, 'receipt.json'), json({...row, args, log, version}));
  console.log(c.label, '已知违规对', expected.size, '铜账', ours.size, 'KiCad', observed.size);
  return {expected, observed, row};
}

export function probeLimit(dir, cli) {
  const version = execFileSync(cli, ['version'], {encoding: 'utf8', timeout: 30000}).trim();
  const runs = limitCases.map(c => collect(c, dir, cli, version));
  const fixture = runs.map(r => r.row);
  const [full, defaults, a, b] = runs.slice(-4);
  const union = new Set([...a.observed, ...b.observed]);
  const halves = {union: union.size, intersection: a.observed.size + b.observed.size - union.size,
    missing: diff(full.expected, union), extra: diff(union, full.expected), recovered: diff(union, full.observed)};
  const sameInputs = JSON.stringify(full.row.sha256, ['independent.kicad_pcb','independent.kicad_pro','independent.kicad_dru']) ===
    JSON.stringify(defaults.row.sha256, ['independent.kicad_pcb','independent.kicad_pro','independent.kicad_dru']);
  const ok = sameInputs && !halves.intersection && !halves.missing.length && !halves.extra.length;
  const summary = {version, ok, sameInputs, fixture, halves,
    scope: '仅记录当前 KiCad 版本和这些夹具的实测条数。ok 表示输入及两半并集校验通过，不保证整板报告完整。'};
  const output = join(dir, 'summary.json');
  write(output, json(summary));
  console.log('KiCad', version, '两半并集', halves.union, '补回整板未报', halves.recovered.length, output);
  return ok ? 0 : 1;
}
