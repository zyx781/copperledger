/**
 * 输入闸门与**退出码语义**：0 / 1 / 2 三个码不能互相冒充。
 *
 * 这个文件来自一次实测：`copperledger report ir.json --verdict drc.json`
 * （把 DRC 报告当 verdict 报告传）会让 `verdict.items.length` 抛 TypeError，
 * 进程按 Node 默认记成退出码 **1**——和"门禁命中、结论不通过"完全同码。
 * 于是日志里"报告说不通过"与"工具崩了"无法区分，这正是本项目一直禁的那类
 * "把没做到写成做到"（F25/F32/F49/F59/F60/F104/F105），只是这次是反方向：
 * **把没跑起来写成了不通过。**
 *
 * 修法两条：
 *   1. 每条吃下游报告的命令自己做**形状闸门**（缺 `items` / 缺 `summary` → 退出 2 并说明该跑哪条命令）；
 *   2. `bin/copperledger.js` 兜住任何未捕获异常 → 退出 2，并打印"这不是不通过"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { projectInputs, projectSnapshot } from '../tools/lib/kicad-cli.mjs';
import { existsSync, symlinkSync, linkSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BIN = resolve(ROOT, 'bin', 'copperledger.js');
const IR = join(ROOT, 'cases', 'case3-seeded', 'ir.json');
const DRC = join(ROOT, 'cases', 'case3-seeded', 'drc.json');

/** @param {string[]} args */
const run = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: ROOT });

// 全部使用合成板、离线报告或本地 Node 替身，不查找或调用真实 KiCad。
function kicadFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cl-kicad-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const board = '123 demo.kicad_pcb', report = 'drc.json', output = 'comparison.json';
  const native = { source: board, coordinate_units: 'mm', kicad_version: '10.0.8',
    included_severities: ['error', 'warning'], violations: [], unconnected_items: [] };
  const setBoard = gap => writeFileSync(join(dir, board), `(kicad_pcb (version 20241229)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (net 1 "GND") (net 2 "VCC")
    (segment (start 0 0) (end 2 0) (width 0.2) (layer "F.Cu") (net 1) (uuid "a"))
    (segment (start 0 ${gap + 0.2}) (end 2 ${gap + 0.2}) (width 0.2) (layer "F.Cu") (net 2) (uuid "b"))) `);
  const setReport = changes => writeFileSync(join(dir, report), JSON.stringify({ ...native, ...changes }));
  const invoke = (args, cli = join(dir, 'no-such-cli')) => spawnSync(process.execPath,
    [join(ROOT, 'tools', 'kicad-drc.mjs'), ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, KICAD_CLI: cli } });
  setBoard(0.4);
  setReport({});
  return { dir, board, report, output, setBoard, setReport, invoke };
}

test('KiCad 对账：默认及自定义间距覆盖扫描半径，只有接触和间距参与门禁', t => {
  const { dir, board, report, output, setBoard, setReport, invoke } = kicadFixture(t);
  const args = ['--report', report, board, '--json', output, '--fail-on-mismatch'];
  for (const [gap, flags] of [[0.18, []], [0.27, ['--required=0.3']]]) {
    setBoard(gap);
    const r = invoke([...args, ...flags]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const result = JSON.parse(readFileSync(join(dir, output)));
    assert.equal(result.sweep.counts.violation, 1);
    assert.equal(result.cmp.clearance.onlyOurs.length, 1);
  }
  const pair = { type: 'unconnected_items', severity: 'error', items: [{ uuid: 'a' }, { uuid: 'b' }] };
  setReport({ source: 'C:\\demo\\' + board, unconnected_items: [pair] });
  assert.equal(invoke(args).status, 0);
  setReport({ violations: [{ ...pair, type: 'shorting_items', severity: 'warning' }] });
  assert.equal(invoke(args).status, 1);
  assert.equal(invoke([...args, '--severity', 'error']).status, 0);
  assert.equal(invoke([board, '--report', report]).status, 0);
});

test('KiCad 对账：严格解析参数，输出不能覆盖板、报告及其硬链接', t => {
  const { dir, board, report, invoke } = kicadFixture(t);
  const before = [board, report].map(file => readFileSync(join(dir, file)));
  linkSync(join(dir, report), join(dir, 'alias.json'));
  const args = [board, '--report', report];
  for (const flags of [['--fail-on-mismtach'], ['--required'], ['--json'], ['--required', '0'],
    ['--severity', 'warn'], ['--report', report], ['--json='], ['--keep-report'], [board]]) {
    const r = invoke([...args, ...flags]);
    assert.equal(r.status, 2, flags.join(' ') + r.stderr);
  }
  for (const target of [board, report, 'alias.json']) {
    const r = invoke([...args, '--json', target]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /输出不能覆盖输入/);
  }
  assert.deepEqual([board, report].map(file => readFileSync(join(dir, file))), before);
});

test('KiCad 对账：严格回放默认覆盖警告，仅显式 error 允许缩小门禁范围', t => {
  const { dir, board, report, output, setReport, invoke } = kicadFixture(t);
  const args = [board, '--report', report, '--json', output];
  setReport({ included_severities: ['error'] });
  for (const flags of [['--fail-on-mismatch'], ['--severity', 'all']]) {
    const r = invoke([...args, ...flags]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /warning/);
    assert.equal(existsSync(join(dir, output)), false);
  }
  const replay = invoke(args);
  assert.equal(replay.status, 0, replay.stderr);
  assert.match(replay.stdout, /未包含 warning/);
  const warnings = JSON.parse(readFileSync(join(dir, output))).warnings.join('；');
  assert.match(warnings, /未包含 warning/);
  assert.match(warnings, /文件名.*同一版本/);
  const explicit = invoke([...args, '--fail-on-mismatch', '--severity', 'error']);
  assert.equal(explicit.status, 0, explicit.stderr);
  setReport({ kicad_version: '9.0.1', included_severities: undefined });
  assert.equal(invoke(args).status, 0);
  assert.equal(invoke([...args, '--fail-on-mismatch']).status, 2);
});

test('KiCad 对账：采集和回放都保护工程、规则与别名，允许复用邻近目录的 JSON', t => {
  const { dir, board, report, invoke } = kicadFixture(t);
  const base = board.replace(/\.kicad_pcb$/, '');
  const sidecars = ['kicad_pro', 'kicad_dru', 'kicad_prl', 'pro'].map(ext => base + '.' + ext);
  for (const file of sidecars) writeFileSync(join(dir, file), 'keep');
  linkSync(join(dir, sidecars[1]), join(dir, 'rule-alias.json'));
  for (const input of [[board], [board, '--report', report]]) {
    for (const file of [...sidecars, 'rule-alias.json']) {
      const result = invoke([...input, '--json', file]);
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /输出不能覆盖输入/);
      assert.equal(readFileSync(join(dir, file), 'utf8'), 'keep');
    }
  }
  mkdirSync(join(dir, 'results'));
  const file = join('results', base + '.json');
  writeFileSync(join(dir, file), '{}');
  const ok = invoke([board, '--report', report, '--json', file]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(readFileSync(join(dir, file))).board, board);
});

test('KiCad 对账：错误来源、残缺报告和空板不能当成零分歧', t => {
  const { dir, board, report, output, setReport, invoke } = kicadFixture(t);
  const args = [board, '--report', report, '--json', output, '--fail-on-mismatch'];
  for (const bad of [{ source: 'other.kicad_pcb' }, { violations: [null] }, { violations: [{ items: [], severity: 'error' }] },
      { ignored_checks: [{ key: 'clearance' }] }, { ignored_checks: [null] },
      { violations: [{ type: 'clearance', severity: 'invalid', items: [] }] },
      { included_severities: ['warning'] }, { coordinate_units: null }, { unconnected_items: undefined }]) {
    setReport(bad);
    const r = invoke(args);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(existsSync(join(dir, output)), false);
  }
  setReport({ kicad_version: '8.0.0', included_severities: undefined });
  assert.equal(invoke([board, '--report', report]).status, 0);
  assert.equal(invoke(args).status, 2);
  setReport({});
  writeFileSync(join(dir, board), '(kicad_pcb (version 20241229) (layers (0 "F.Cu" signal)))');
  const empty = invoke(args);
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /没进 IR，不是没有/);
  assert.equal(existsSync(join(dir, output)), false);
});

test('KiCad 对账：原生报告疑似达到条数限制时保留明细，严格门禁退出 2', t => {
  const { dir, board, report, output, setReport, invoke } = kicadFixture(t);
  const args = [board, '--report', report, '--json', output];
  const row = { type: 'clearance', severity: 'error', items: [{ uuid: 'a' }, { uuid: 'b' }] };
  setReport({ kicad_version: '10.0.9', violations: Array(499).fill(row) });
  const gate = invoke([...args, '--fail-on-mismatch']);
  assert.equal(gate.status, 2, gate.stderr);
  assert.match(gate.stderr, /报告可能受限/);
  const result = JSON.parse(readFileSync(join(dir, output)));
  assert.equal(result.cmp.reportLimits[0].observed, 499);
  assert.equal(result.cmp.clearance.onlyKiCad.length, 499);
  assert.equal(invoke(args).status, 0);
  setReport({ kicad_version: '10.0.9', violations: Array(498).fill(row) });
  assert.equal(invoke([...args, '--fail-on-mismatch']).status, 1);
});

test('KiCad 对账：采集非零退出即使留下有效报告也不采用', t => {
  const { dir, board, report, output, invoke } = kicadFixture(t);
  const args = [board, '--json', output];
  assert.equal(invoke(args).status, 2);
  // 把 Node 设为 KICAD_CLI，首个参数 pcb 是仅在临时目录内运行的测试脚本。
  const fake = join(dir, 'pcb');
  const script = `require('node:fs').copyFileSync('${report}', process.argv[process.argv.indexOf('--output') + 1]);`;
  writeFileSync(fake, script + 'process.exitCode = 5;');
  const failed = invoke(args, process.execPath);
  assert.equal(failed.status, 2, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /kicad-cli 执行失败.*5/);
  assert.equal(existsSync(join(dir, output)), false);
  writeFileSync(fake, script);
  const good = invoke(args, process.execPath);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(JSON.parse(readFileSync(join(dir, output))).cmp.clearance.ours, 0);
});

test('F186 单板采集按需转交走线开关，保留的报告和凭据可以一起回放', t => {
  const { dir, board, report, output, invoke } = kicadFixture(t);
  const file = join(dir, output);
  writeFileSync(join(dir, 'pcb'), `
    const fs = require('node:fs'), pos = process.argv.indexOf('--output');
    fs.writeFileSync('flags.json', JSON.stringify(process.argv.slice(2, pos)));
    fs.copyFileSync('${report}', process.argv[pos + 1]);`);
  const base = [board, '--json', output];
  const normal = invoke(base, process.execPath);
  assert.equal(normal.status, 0, normal.stderr);
  const { capture, warnings } = JSON.parse(readFileSync(file));
  assert.equal(capture.allTrackErrors, false);
  assert.ok(!capture.files);
  assert.match(warnings.join(' '), /未使用 --all-track-errors/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'flags.json'))), capture.args.slice(1));
  const live = invoke([...base, '--all-track-errors', '--keep-report'], process.execPath);
  assert.equal(live.status, 0, live.stderr);
  const result = JSON.parse(readFileSync(file));
  const { files, args, mode, allTrackErrors } = result.capture;
  const folder = dirname(files.report);
  assert.equal(dirname(files.receipt), folder);
  assert.ok(folder.startsWith(join(tmpdir(), 'cl-kicad-drc-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  assert.equal(mode, 'live');
  assert.equal(allTrackErrors, true);
  assert.deepEqual(args, ['pcb','drc','--format','json','--units','mm','--severity-all','--all-track-errors']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'flags.json'))), args.slice(1));
  const proof = JSON.parse(readFileSync(files.receipt));
  assert.deepEqual(proof.args, args);
  assert.equal(proof.id, '123 demo');
  assert.equal(proof.sha256, createHash('sha256').update(readFileSync(join(dir, board))).digest('hex'));
  assert.equal(proof.drcSha256, createHash('sha256').update(readFileSync(join(dir, report))).digest('hex'));
  const replay = invoke([...base, '--report', files.report, '--receipt', files.receipt]);
  assert.equal(replay.status, 0, replay.stderr);
  const copy = JSON.parse(readFileSync(file));
  assert.deepEqual(copy.cmp, result.cmp);
  assert.equal(copy.capture.mode, 'receipt');
  assert.equal(copy.capture.allTrackErrors, true);
  assert.deepEqual(copy.capture.args, args);
  assert.equal(invoke([...base, '--report', files.report]).status, 0);
  const unverified = JSON.parse(readFileSync(file)).capture;
  assert.equal(unverified.mode, 'unverified');
  assert.equal(unverified.args, null);
  assert.equal(unverified.allTrackErrors, null);
});

test('F186 回放拒绝错版板、报告、凭据、参数和范围，保护凭据及其别名', t => {
  const { dir, board, report, output, invoke, setBoard, setReport } = kicadFixture(t);
  const receipt = 'receipt.json', proof = join(dir, receipt);
  const hash = name => createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
  const args = ['pcb','drc','--format','json','--units','mm','--severity-all'];
  const identity = { args, id: '123 demo', version: '10.0.8', sha256: hash(board), drcSha256: hash(report) };
  const put = changes => writeFileSync(proof, JSON.stringify({ ...identity, ...changes }));
  const base = [board, '--report', report, '--receipt', receipt];
  for (const flags of [[board, '--receipt', receipt], [...base, '--all-track-errors'],
    [board, '--all-track-errors', '--all-track-errors'], [...base, '--receipt', receipt]]) {
    const result = invoke(flags);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /重复|只用于现场采集|需要同时指定/);
  }
  const reject = (change, reason) => {
    put(change);
    const r = invoke([...base, '--json', output]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, reason);
    assert.equal(existsSync(join(dir, output)), false);
  };
  for (const field of ['version', 'id', 'sha256', 'drcSha256']) reject({ [field]: 'wrong' }, new RegExp(field));
  for (const value of [undefined, null, 'all', [...args, '--other'], [...args, '--all-track-errors', '--all-track-errors']]) {
    reject({ args: value }, /采集凭据参数/);
  }
  setBoard(0.31);
  reject({}, /sha256/);
  setBoard(0.4);
  setReport({ date: 'changed' });
  reject({}, /drcSha256/);
  setReport({ coordinate_units: 'mils' });
  reject({ drcSha256: hash(report) }, /--units mm/);
  setReport({ included_severities: ['error'] });
  reject({ drcSha256: hash(report) }, /范围与采集参数不符/);
  const onlyErrors = [...args.slice(0, -1), '--severity-error'];
  put({ drcSha256: hash(report), args: onlyErrors });
  assert.equal(invoke([...base, '--severity', 'error']).status, 0);
  setReport({});
  reject({ args: onlyErrors }, /范围与采集参数不符/);
  put({});
  linkSync(proof, join(dir, 'alias.json'));
  for (const file of [receipt, 'alias.json']) {
    const r = invoke([...base, '--json', file]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /输出不能覆盖输入/);
  }
  assert.deepEqual(JSON.parse(readFileSync(proof)), identity);
  assert.equal(invoke([...base, '--severity', 'error', '--json', output]).status, 0);
  const result = JSON.parse(readFileSync(join(dir, output)));
  assert.deepEqual(result.capture.args, args);
  assert.equal(result.capture.allTrackErrors, false);
});

test('F186 现场采集时板文件发生变化，停止比较，不复用旧报告', t => {
  const { dir, board, report, output, invoke } = kicadFixture(t);
  writeFileSync(join(dir, 'pcb'), `
    const fs = require('node:fs');
    fs.copyFileSync('${report}', process.argv[process.argv.indexOf('--output') + 1]);
    fs.appendFileSync(process.argv.at(-1), ' ');`);
  const result = invoke([board, '--json', output], process.execPath);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /采集期间板文件发生变化/);
  assert.equal(existsSync(join(dir, output)), false);
});

test('F187 采集凭据区分相邻工程、规则与界面状态，同名同字节的 PCB 不能替代它们', t => {
  const { dir, board, report, output, invoke } = kicadFixture(t);
  const name = board.replace(/\.kicad_pcb$/, '');
  const pro = name + '.kicad_pro', dru = name + '.kicad_dru', old = name + '.pro', prl = name + '.kicad_prl';
  const put = (file, content) => writeFileSync(join(dir, file), content);
  put(pro, '{"board":{}}');
  put(dru, '(version 1)');
  put(prl, 'before');
  put('another.kicad_pro', 'ignore');
  put('pcb', `require('node:fs').copyFileSync('${report}', process.argv[process.argv.indexOf('--output') + 1]);`);
  const live = invoke([board, '--keep-report', '--json', output], process.execPath);
  assert.equal(live.status, 0, live.stderr);
  const { capture } = JSON.parse(readFileSync(join(dir, output)));
  const folder = dirname(capture.files.receipt);
  assert.ok(folder.startsWith(join(tmpdir(), 'cl-kicad-drc-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const proof = JSON.parse(readFileSync(capture.files.receipt));
  assert.equal(proof.captureVersion, 2);
  assert.deepEqual(capture.projectFiles, [pro, dru].map(file => ({
    name: file, location: 'board', sha256: createHash('sha256').update(readFileSync(join(dir, file))).digest('hex'),
  })));
  assert.deepEqual(proof.projectFiles, capture.projectFiles);
  const replay = () => invoke([board, '--report', report, '--receipt', capture.files.receipt, '--json', output]);
  put(prl, 'after');
  assert.equal(replay().status, 0);
  const previous = readFileSync(join(dir, output));
  const reject = () => {
    const r = replay();
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, /工程或规则文件与采集时不一致/);
    assert.deepEqual(readFileSync(join(dir, output)), previous);
  };
  put(pro, '{"board":{}} ');
  reject();
  put(pro, '{"board":{}}');
  rmSync(join(dir, dru));
  reject();
  put(dru, '(version 1)');
  put(old, 'legacy');
  reject();
  rmSync(join(dir, old));
  assert.equal(replay().status, 0);
  writeFileSync(capture.files.receipt, JSON.stringify({ ...proof, projectFiles: undefined }));
  assert.match(replay().stderr, /工程文件清单或版本无效/);
  writeFileSync(capture.files.receipt, JSON.stringify({ ...proof, captureVersion: 9 }));
  assert.equal(replay().status, 2);
});

test('F187 采集中途出现新工程文件时不能签发原环境的凭据', t => {
  const { dir, board, report, output, invoke } = kicadFixture(t);
  writeFileSync(join(dir, 'pcb'), `
    const fs = require('node:fs');
    fs.copyFileSync('${report}', process.argv[process.argv.indexOf('--output') + 1]);
    fs.writeFileSync('123 demo.kicad_pro', '{}');`);
  const r = invoke([board, '--json', output], process.execPath);
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /工程或规则文件与采集时不一致/);
  assert.equal(existsSync(join(dir, output)), false);
});

test('F188 从目录别名进入时只记录一次工程文件，真实板名不同的文件链接分别保护', t => {
  const { dir, board } = kicadFixture(t);
  const target = join(dir, 'source');
  const alias = join(dir, 'alias');
  mkdirSync(target);
  symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const file = join(target, board);
  writeFileSync(file, readFileSync(join(dir, board)));
  writeFileSync(join(target, '123 demo.kicad_pro'), '{}');
  writeFileSync(join(target, '123 demo.kicad_dru'), '(version 1)');
  const direct = projectSnapshot(file);
  assert.equal(direct.projectFiles.length, 2);
  assert.deepEqual(projectSnapshot(join(alias, board)), direct);
  assert.equal(projectInputs(join(alias, board)).length, 4);
  if (process.platform !== 'win32') {
    const link = join(dir, 'another.kicad_pcb');
    symlinkSync(file, link);
    writeFileSync(join(dir, 'another.kicad_pro'), '{}');
    assert.equal(projectInputs(link).length, 8);
    assert.deepEqual(projectSnapshot(link).projectFiles.map(f => [f.location, f.name]), [
      ['board', 'another.kicad_pro'], ['target', '123 demo.kicad_pro'], ['target', '123 demo.kicad_dru'],
    ]);
  }
});

test('F189 单板只引用已核对的项目排除项，实际报告的 excluded 不能抵销单方接触', t => {
  const { dir, board, report, output, setBoard, setReport, invoke } = kicadFixture(t);
  const path = join(dir, board), name = '123 demo.kicad_pro';
  const proof = 'proof.json';
  setBoard(-0.04);
  const row = { type: 'shorting_items', severity: 'error', excluded: true, items: [{ uuid: 'b' }, { uuid: 'a' }] };
  setReport({ violations: [row] });
  const hash = file => createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');
  const project = settings => {
    writeFileSync(join(dir, name), settings);
    writeFileSync(join(dir, proof), JSON.stringify({ id: '123 demo', version: '10.0.8',
      sha256: hash(board), drcSha256: hash(report), ...projectSnapshot(path),
      args: ['pcb','drc','--format','json','--units','mm','--severity-all'] }));
  };
  project(JSON.stringify({ board: { design_settings: { drc_exclusions: [
    ['shorting_items|123|456|a|b','note'], 'solder_mask_bridge|0|100|b|a',
  ] } } }));
  const base = [board, '--report', report, '--json', output, '--fail-on-mismatch'];
  const run = (...args) => {
    const p = invoke([...base,...args]);
    assert.equal(p.status, 1, p.stderr);
    assert.match(p.stdout, /本次报告标为已排除/);
    const result = JSON.parse(readFileSync(join(dir, output)));
    assert.equal(result.cmp.contact.onlyOurs.length, 1);
    assert.equal(result.cmp.contactExclusions.reported, 1);
    return result;
  };
  const raw = run();
  assert.equal(raw.capture.exclusionSource, 'unknown');
  assert.deepEqual(raw.cmp.contactExclusions.rows[0].project, []);
  const ok = run('--receipt', proof);
  assert.equal(ok.capture.exclusionSource, 'read');
  assert.equal(ok.cmp.contactExclusions.rows[0].project.length, 1);
  assert.equal(ok.cmp.contactExclusions.rows[0].mask.length, 1);
  assert.match(ok.warnings.join(' '), /工程存有阻焊桥排除项/);
  for (const [input,state] of [['not-json','unreadable'], ['{}','unavailable']]) {
    project(input);
    const partial = run('--receipt', proof);
    assert.equal(partial.capture.exclusionSource, state);
    assert.match(partial.warnings.join(' '), /未完整读取.*没进 IR，不是没有/);
    assert.deepEqual(partial.cmp.contactExclusions.rows[0].project, []);
  }
});

test('F190 严格回放不能忽略原理图网络冲突，错误级范围、排除、空数组和损坏记录有别', t => {
  const { dir, board, report, output, invoke, setReport } = kicadFixture(t);
  const args = [board, '--report', report, '--json', output, '--fail-on-mismatch'];
  const conflict = { type: 'net_conflict', severity: 'warning', description: 'missing pad', items: [{ uuid: 'part' }] };
  const result = () => JSON.parse(readFileSync(join(dir, output)));
  setReport({ schematic_parity: [conflict] });
  const blocked = invoke(args);
  assert.equal(blocked.status, 2, blocked.stdout);
  assert.match(blocked.stderr, /原理图网络冲突/);
  assert.match(blocked.stdout, /schematic_parity\[0\].*未定位.*missing pad/);
  assert.equal(result().cmp.schematicParity.unlocated, 1);
  assert.equal(result().cmp.contact.ours, 0);
  assert.equal(result().cmp.clearance.ours, 0);
  assert.equal(invoke([board, '--report', report]).status, 0);
  assert.equal(invoke([...args, '--severity', 'error']).status, 0);
  setReport({ schematic_parity: [{ ...conflict, excluded: true }, { ...conflict, severity: 'exclusion' }] });
  assert.equal(invoke(args).status, 0);
  assert.equal(result().cmp.schematicParity.excluded, 2);
  assert.deepEqual(result().cmp.schematicParity.excludedRows.map(v=>v.index), [0,1]);
  assert.match(invoke(args).stdout,/已排除网络冲突.*part.*missing pad/);
  setReport({ schematic_parity: [] });
  const empty = invoke(args);
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /空数组不能证明/);
  const previous = readFileSync(join(dir, output));
  for (const bad of [null, {}, [null], [{ ...conflict, items: [null] }], [{ ...conflict, severity: 'wrong' }]]) {
    setReport({ schematic_parity: bad });
    const r = invoke(args);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, /schematic_parity/);
    assert.deepEqual(readFileSync(join(dir, output)), previous);
  }
});

test('编辑器导出：ir 参数解析可用，工程与输出同名时在打开编辑器前停止', () => {
  const help = run(['ir', '--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /copperledger ir .*--session/);
  for (const cmd of ['ir', 'drc']) {
    const p = run([cmd, '--open', 'no-such-project.eprj3', '--out', './no-such-project.eprj3']);
    assert.equal(p.status, 2);
    assert.match(p.stderr, /输出不能覆盖输入/);
    const archive = run([cmd, '--open', 'board.epro2']);
    assert.equal(archive.status, 2);
    assert.match(archive.stderr, /导出包.*eprj3/);
  }
});

test('文件输出：板、DRC、配置、网表及对照资料不能被报告覆盖，包括默认路径与硬链接', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-inputs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const board = readFileSync(IR);
  const drc = readFileSync(DRC);
  const irFile = join(dir, 'ir.json');
  const drcFile = join(dir, 'drc.json');
  writeFileSync(irFile, board);
  writeFileSync(drcFile, drc);
  linkSync(irFile, join(dir, '别名.json'));
  for (const args of [
    ['conn', '--out', '别名.json'],
    ['verdict', '--out', 'drc.json'],
    ['drcstats', '--out', 'ir.json'],
    ['pack', '--out', './drc.json'],
    ['report', 'ir.json', '--verdict', 'drc.json', '--out', 'drc.json'],
    ['report', '--conn', 'report.html'],
    ['import', 'demo.epru', '--netlist', 'drc.json', '--out', 'drc.json'],
    ['kicad', 'demo.kicad_pcb', '--out', 'demo.kicad_pcb'],
    ['schematic', 'demo.epru', '--out', 'demo.epru'],
    ['current', '--config', 'drc.json', '--out', 'drc.json'],
    ['elec', '--config', 'drc.json', '--out', 'drc.json'],
    ['keepout', 'ir.json', '--out', 'ir.json'],
    ['regress', '--before', 'a', '--after', 'b', '--conn-before', 'c', '--conn-after', 'd', '--out', 'c'],
  ]) {
    const p = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: dir });
    assert.equal(p.status, 2, args.join(' ') + p.stderr);
    assert.match(p.stderr, /输出不能覆盖输入/, args.join(' ') + p.stderr);
  }
  assert.deepEqual(readFileSync(irFile), board);
  assert.deepEqual(readFileSync(drcFile), drc);
});

test('修复方案与修后 IR 一起预检，制造对账保护目录里的铜层原文件', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-apply-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const patched = join(dir, '修后.json');
  const board = join(dir, 'board.json');
  writeFileSync(board, readFileSync(IR));
  const repair = target => run(['repair', board, '--drc', DRC, '--out', patched, '--apply', target]);
  const same = repair(patched);
  assert.equal(same.status, 2);
  assert.match(same.stderr, /多个输出/);
  assert.equal(repair(board).status, 2);
  assert.equal(existsSync(patched), false);
  assert.deepEqual(readFileSync(board), readFileSync(IR));
  const layers = join(dir, 'gerber');
  mkdirSync(layers);
  const top = join(layers, 'board.GTL');
  writeFileSync(top, 'G04 input*');
  const p = run(['reconcile', IR, '--gerber', layers, '--out', top]);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /输出不能覆盖输入/);
  assert.equal(readFileSync(top, 'utf8'), 'G04 input*');
});

test('pack --json 输出可读的文件回执，verify 对缺少段落的输入给出结构化结果', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, '现场 复算.json');
  const p = run(['pack', IR, '--drc', DRC, '--out', out, '--json']);
  assert.equal(p.status, 0, p.stderr);
  const receipt = JSON.parse(p.stdout);
  assert.equal(receipt.out, out);
  assert.equal(receipt.bytes, statSync(out).size);
  const result = run(['verify', out, '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).recomputation.checks.length, 8);
  const missing = join(dir, 'missing.json');
  writeFileSync(missing, JSON.stringify({ format: receipt.format }));
  const bad = run(['verify', missing, '--json']);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).recomputation.executed, false);
});

test('归因、量化、修复、打包都拒绝另一块板的 DRC 以及失败的采集', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-identity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const failed = join(dir, 'failed.json');
  writeFileSync(failed, JSON.stringify({ ok: false, totalCount: 0, violations: [] }));
  const wrong = join(ROOT, 'cases', 'case4-pfc', 'drc.json');
  for (const cmd of ['verdict', 'drcstats', 'repair', 'pack']) {
    const out = join(dir, cmd + '.json');
    for (const [input, reason] of [[failed, /采集失败/], [wrong, /板号不符/]]) {
      const p = run([cmd, IR, '--drc', input, '--out', out, '--json']);
      assert.equal(p.status, 2, cmd + p.stderr);
      assert.match(p.stderr, reason);
      assert.equal(p.stdout, '');
      assert.equal(existsSync(out), false);
    }
  }
});

test('conn：误传 DRC 退出 2，不得输出全零连通报告', () => {
  const p = run(['conn', DRC, '--json']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /IR 校验失败/);
  assert.equal(p.stdout, '');
});

test('regress：单边、错传和空连通报告都退出 2，双通道有效才输出报告', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-regress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [v, c, empty, out] = ['v', 'c', 'null', 'out'].map(name => join(dir, name + '.json'));
  writeFileSync(empty, 'null');
  assert.equal(run(['verdict', IR, '--drc', DRC, '--out', v]).status, 0);
  assert.equal(run(['conn', IR, '--out', c]).status, 1);
  const args = ['regress', '--before', v, '--after', v, '--fail-on', 'introduced', '--json', '--out', out];
  const pair = (b, a) => ['--require-conn', '--conn-before', b, '--conn-after', a];
  for (const flags of [['--conn-after', c], ['--conn-before', c], pair(v, v), pair(c, v), pair(empty, empty)]) {
    const p = run([...args, ...flags]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /--conn-(before|after)/);
    assert.equal(p.stdout, '');
    assert.equal(existsSync(out), false);
  }
  const p = run([...args, ...pair(c, c)]);
  assert.equal(p.status, 0, p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.scope.connectivity, true);
  assert.deepEqual(result.connDiff.shorts, { before: 2, after: 2 });
  assert.ok(existsSync(out));
});

test('同板不同版本的判词和连通报告不能混用，分别核对回归两侧', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-revision-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [v, c, wrong, out] = ['v', 'c', 'wrong', 'out'].map(n => join(dir, n + '.json'));
  const other = join(ROOT, 'cases', 'case1-driver', 'ir.json');
  assert.equal(run(['verdict', IR, '--drc', DRC, '--out', v]).status, 0);
  assert.equal(run(['conn', IR, '--out', c]).status, 1);
  assert.equal(run(['conn', other, '--out', wrong]).status, 1);
  const pair = (before, after) => ['regress', '--before', v, '--after', v,
    '--conn-before', before, '--conn-after', after, '--require-conn', '--fail-on', 'introduced'];
  for (const args of [['report', other, '--verdict', v], ['report', IR, '--conn', wrong],
    pair(wrong, c), pair(c, wrong)]) {
    const p = run([...args, '--out', out]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /IR 指纹不一致/);
    assert.equal(existsSync(out), false);
  }
});

test('旧连通报告缺指纹时标注核验范围，图元数冲突仍拒绝', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-legacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'c.json');
  const out = join(dir, 'page.html');
  const conn = JSON.parse(run(['conn', IR, '--json']).stdout);
  delete conn.inputs;
  writeFileSync(input, JSON.stringify(conn));
  const p = run(['report', IR, '--conn', input, '--out', out]);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stderr, /缺少 IR 指纹/);
  assert.match(readFileSync(out, 'utf8'), /缺少 IR 指纹/);
  conn.summary.prims++;
  writeFileSync(input, JSON.stringify(conn));
  assert.equal(run(['report', IR, '--conn', input, '--out', join(dir, 'other.html')]).status, 2);
});

test('report：显式传入 null 或缺计数的连通报告不能静默出图', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-missing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'input.json');
  const out = join(dir, 'report.html');
  for (const [flag, doc] of [['--verdict', null], ['--conn', null], ['--conn', { summary: {} }]]) {
    writeFileSync(input, JSON.stringify(doc));
    const p = run(['report', IR, flag, input, '--out', out]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.equal(existsSync(out), false);
  }
});

test('report：把 drc.json 当 --verdict 传 → 退出 2（旧行为：TypeError、退出 1，与"不通过"同码）', () => {
  const p = run(['report', IR, '--verdict', DRC, '--out', join(tmpdir(), 'cl-never.html')]);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /不是 verdict 报告/);
  assert.match(p.stderr, /copperledger verdict/);
});

test('report：把 drc.json 当 --conn 传 → 退出 2，并指明该跑哪条命令', () => {
  const p = run(['report', IR, '--conn', DRC, '--out', join(tmpdir(), 'cl-never2.html')]);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /不是 conn 报告/);
  assert.match(p.stderr, /copperledger conn/);
});

test('report：正常输入仍然退出 0 并写出文件（闸门没把正常路径挡掉）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-report-'));
  try {
    const out = join(dir, 'r.html');
    const p = run(['report', IR, '--out', out]);
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /报告已写出/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report：`{"prims":"nope"}` 这种"合法 JSON 但不是板子"的输入退出 2（旧行为：写出一份 5 KB 空报告并退出 0）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-crash-'));
  try {
    const bad = join(dir, 'bad-ir.json');
    writeFileSync(bad, JSON.stringify({ project: 'x', prims: 'nope' }), 'utf8');
    const p = run(['report', bad, '--out', join(dir, 'r.html')]);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /IR 校验失败/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bin：内部异常记退出码 2（不是 1），且明说"这不是检查不通过"', () => {
  const p = spawnSync(process.execPath, [BIN, 'selftest'], {
    encoding: 'utf8',
    cwd: ROOT,
    env: { ...process.env, CL_FAULT_INJECT: '1' },
  });
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /内部错误/);
  assert.match(p.stderr, /不是[\s\S]{0,8}检查不通过/);
});

test('退出码三分：通过 0 / 门禁命中 1 / 没跑起来 2，同一条命令上都能见到', () => {
  const ok = run(['selftest']);
  assert.equal(ok.status, 0, ok.stderr);

  const gate = run(['verdict', IR, '--drc', DRC, '--fail-on', 'real']);
  assert.equal(gate.status, 1, gate.stderr);

  const broken = run(['verdict', join(ROOT, 'test', 'fixtures', '__nope__.json'), '--drc', DRC]);
  assert.equal(broken.status, 2, broken.stderr);
});

test('F181 直接导出有覆铜相交风险，或一条无网铜跨网，conn 不能仅凭零短路返回成功',t=>{
  const {dir,board,report,invoke}=kicadFixture(t);
  const zone=`(zone (net 1) (layer B.Cu)
    (filled_polygon (pts (xy 0 0) (xy 5 0) (xy 5 5) (xy 0 5))))
    (footprint X (layer B.Cu) (at 3 3)
      (pad 1 smd circle (size 0.4 0.4) (at 0 0) (layers B.Cu) (net 2) (uuid pad)))`;
  const graphic=`(footprint X (at 0 0) (layer F.Cu) (property Reference R25)
    (pad 1 smd rect (size 1 1) (at 0 0) (layers F.Cu) (net 1) (uuid first))
    (pad 2 smd rect (size 1 1) (at 3 0) (layers F.Cu) (net 2) (uuid other))
    (fp_line (start 0 0) (end 3 0) (width 0.2) (layer F.Cu) (uuid graphic)))`;
  for (const [body,key,expected] of [[zone,'pendingPourContacts',1],[graphic,'multiNetGraphics',1],
      [graphic.replace('(end 3 0)','(end 0.5 0)'),'multiNetGraphics',0]]) {
    const path=join(dir,board),ir=join(dir,'ir.json');
    writeFileSync(path,`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal)) (net 1 A) (net 2 B) ${body})`);
    assert.equal(run(['kicad',path,'--out',ir]).status,0);
    const conn=run(['conn',ir,'--json','--top','0']);
    assert.equal(conn.status,expected,conn.stderr);
    const data=JSON.parse(conn.stdout);
    assert.equal(data.summary.shorts,0);
    assert.equal(data.summary[key],expected);
    const check=invoke([board,'--report',report,'--fail-on-mismatch']);
    assert.equal(check.status,expected?2:0,check.stderr);
    if (expected) assert.match(check.stderr,/严格检查不完整/);
  }
});

function parityFixture(t) {
  const f = kicadFixture(t);
  const root = '123 demo.kicad_sch', child = 'parts/io.kicad_sch', net = 'net.fixture';
  mkdirSync(join(f.dir,'parts'));
  const put = (file, data) => writeFileSync(join(f.dir,file),data);
  const board = `(kicad_pcb (version 20241229) (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
    (net 1 "NC") (footprint "Header" (layer "F.Cu") (at 10 11) (property "Reference" "J1")
    (pad "6" smd rect (at 1 2) (size 1 1) (layers "F.Cu") (net 1 "NC") (uuid "pad6"))))`;
  put(f.board,board);
  put(root,'(kicad_sch (sheet (property "Sheetfile" "parts/io.kicad_sch"))' +
    ' (sheet (property "Sheet file" "${KIPRJMOD}/parts/io.kicad_sch")))');
  put(child,'(kicad_sch)');
  const source = '(export (components (comp (ref J1))) (nets (net (name GND) (node (ref J1) (pin 6)))))';
  put(net,source);
  const conflict = { type:'net_conflict', severity:'warning', description:'no net names in this text',
    items:[{uuid:'pad6',pos:{x:11,y:13}}] };
  f.setReport({schematic_parity:[conflict]});
  put('sch',`const fs = require('node:fs'), a = process.argv.slice(2);
    if (a.slice(0,5).join(' ') !== 'export netlist --format kicadsexpr --output' ||
       !a.at(-1).endsWith('${root}')) process.exit(3);
    fs.copyFileSync('${net}',a[5]);`);
  put('pcb',`const fs = require('node:fs'), a = process.argv;
    if (a.at(-4) !== '--schematic-parity') process.exit(4);
    fs.copyFileSync('${f.report}',a[a.indexOf('--output')+1]);`);
  return {...f,root,child,net,put,source,
    live: (args=[]) => f.invoke([f.board,'--schematic-parity',...args],process.execPath),
    result: () => JSON.parse(readFileSync(join(f.dir,f.output)))};
}

test('F190 现场采集交叉核对网表，回放绑定主图、重复实例子图和网表原字节', t => {
  const { live, board, output, result, invoke, put, child, root, dir } = parityFixture(t);
  const r = live(['--json',output,'--all-track-errors','--keep-report','--fail-on-mismatch']);
  assert.equal(r.status,2,r.stderr);
  assert.match(r.stderr,/原理图网络冲突/);
  assert.match(r.stdout,/J1\.6 .*板上 NC，网表 GND/);
  const { capture, cmp } = result(), { files, schematic } = capture;
  const folder = dirname(files.receipt);
  assert.ok(folder.startsWith(join(tmpdir(), 'cl-kicad-drc-')));
  t.after(() => rmSync(folder, { recursive:true,force:true }));
  assert.equal(files.netlist,join(folder,'netlist.net'));
  assert.equal(capture.schematicParity,true);
  assert.deepEqual(capture.args.slice(-2),['--all-track-errors','--schematic-parity']);
  assert.deepEqual(schematic.files.map(f=>f.name),[root,child]);
  assert.equal(schematic.components,1);
  assert.equal(schematic.nets,1);
  assert.equal(cmp.schematicParity.rows[0].pad.schematicNet,'GND');
  const replay = [board,'--report',files.report,'--receipt',files.receipt,'--json'];
  const rerun = () => invoke([...replay,output]);
  const check = rerun();
  assert.equal(check.status,0,check.stderr);
  assert.deepEqual(result().cmp,cmp);
  assert.equal(result().capture.schematicParity,true);
  assert.equal(result().capture.mode,'receipt');
  const original = readFileSync(join(dir,output));
  assert.match(invoke([board,'--report',files.report,'--json',files.netlist]).stderr,/输出不能覆盖输入/);
  const alias = join(dir,'child-alias.json');
  linkSync(join(dir,child),alias);
  for (const path of [child,alias,files.netlist,root]) {
    assert.match(invoke([...replay,path]).stderr,/输出不能覆盖输入/);
  }
  const proof = JSON.parse(readFileSync(files.receipt));
  for (const changed of [{...proof,schematic:undefined}, {...proof,args:proof.args.slice(0,-1)},
    {...proof,projectFiles:undefined,captureVersion:undefined}]) {
    writeFileSync(files.receipt,JSON.stringify(changed));
    const invalid = rerun();
    assert.equal(invalid.status,2,invalid.stderr);
    assert.match(invalid.stderr,/原理图/);
  }
  writeFileSync(files.receipt,JSON.stringify(proof));
  for (const name of [child,root]) {
    const old = readFileSync(join(dir,name),'utf8');
    put(name,old+'\n');
    assert.match(rerun().stderr,/子图与采集时不一致/);
    put(name,old);
  }
  const exported = readFileSync(files.netlist,'utf8');
  writeFileSync(files.netlist,exported.replace('GND','VCC'));
  assert.match(rerun().stderr,/配套网表/);
  rmSync(files.netlist);
  assert.match(rerun().stderr,/网表/);
  assert.deepEqual(readFileSync(join(dir,output)),original);
});



test('F190 原理图材料不全、网表为空或漏检一致性时拒绝出具完整结果',t=>{
  const {live,board,report,dir,root,child,net,put,source,output,invoke,setReport,result} = parityFixture(t);
  const args = ['--json',output,'--fail-on-mismatch'];
  assert.match(invoke([board,'--report',report,'--schematic-parity']).stderr,/现场采集/);
  assert.match(invoke([board,'--report',report,'--json',root]).stderr,/输出不能覆盖输入/);
  assert.match(live(['--json',child]).stderr,/输出不能覆盖输入/);
  const check = pattern => {
    const r = live(args);
    assert.equal(r.status,2,r.stdout);
    assert.match(r.stderr,pattern);
    assert.equal(existsSync(join(dir,output)),false);
  };
  for (const bad of ['(export)', '(export (nets))','(export (components (comp (ref A))) (nets (net (name X))))']) {
    put(net,bad);
    check(/网表为空/);
  }
  put(net,source.slice(0,-1));
  check(/未闭合/);
  put(net,source);
  setReport({});
  check(/缺少 schematic_parity/);
  setReport({schematic_parity:[],ignored_checks:[{key:'net_conflict'}]});
  check(/忽略 net_conflict/);
  setReport({schematic_parity:[]});
  const clean = live(args);
  assert.equal(clean.status,0,clean.stderr);
  assert.match(clean.stdout,/本次范围内未返回一致性判词/);
  assert.equal(result().capture.schematicParity,true);
  assert.equal(result().capture.files,undefined);
  rmSync(join(dir,output));
  put(child,'(kicad_sch (sheet (property "Sheetfile" "../123 demo.kicad_sch")))');
  check(/循环引用/);
  put(child,'(kicad_sch (sheet (property "Sheetfile" "${UNKNOWN}/x.kicad_sch")))');
  check(/路径变量/);
  put(child,'(kicad_sch (sheet))');
  check(/Sheetfile/);
  put(child,'(kicad_sch (sheet (property "Sheetfile" "../old.sch")))');
  put('old.sch','(kicad_sch)');
  check(/旧格式/);
  for (const bad of ['(kicad_sch "truncated', '(kicad_sch))','(kicad_sch']) {
    put(child,bad);
    check(/未闭合|多余的右括号/);
  }
  rmSync(join(dir,child));
  check(/找不到声明/);
  rmSync(join(dir,root));
  check(/找不到声明/);
});

test('F190 重复网表节点不能选取首个网络，采集中途改子图也不能通过',t=>{
  const {live,output,put,net,result,source} = parityFixture(t);
  const duplicate = source.slice(0,-2)+' (net (name VCC) (node (ref J1) (pin 6)) (node (ref J1) (pin 1)))))';
  put(net,duplicate);
  const args = ['--json',output];
  const ambiguous = live(args);
  assert.equal(ambiguous.status,0,ambiguous.stderr);
  assert.equal(result().cmp.schematicParity.rows[0].pad.schematicNet,null);
  assert.match(ambiguous.stdout,/网表 无法唯一定位/);
  const previous = result();
  put('pcb',`const fs = require('node:fs');
    fs.appendFileSync('parts/io.kicad_sch',' ');
    fs.copyFileSync('drc.json',process.argv[process.argv.indexOf('--output')+1]);`);
  const drift = live(args);
  assert.equal(drift.status,2,drift.stderr);
  assert.match(drift.stderr,/子图与采集时不一致/);
  assert.deepEqual(result(),previous);
});
