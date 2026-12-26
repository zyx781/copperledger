import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/copperledger/scripts/copperledger.mjs', import.meta.url));
const cases = fileURLToPath(new URL('../cases', import.meta.url));
const read = file => readFileSync(file, 'utf8');

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), '铜账 skill-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  return { cwd, run };
}

test('技能：演示生成可查证的报告，不覆盖同名目录，保留原生命令退出码', t => {
  const { cwd, run } = workspace(t);
  mkdirSync(join(cwd, 'cases'));
  assert.equal(run('examples').stdout.trim(), cases);
  const args = ['review', '--demo', '--out', '短路 复核'];
  const demo = run(...args);
  assert.equal(demo.status, 0, demo.stderr);
  const result = JSON.parse(demo.stdout);
  assert.equal(result.judgement.real, 4);
  assert.equal(result.judgement.counts.unexplained, 2);
  assert.equal(result.connectivity.openNets, 91);
  assert.equal(result.connectivity.shorts, 2);
  const html = read(join(cwd, '短路 复核', 'report.html'));
  assert.match(html, /仅附 40 条明细/);
  const markers = [...html.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.]+)"/g)];
  assert.equal(markers.length, 6, '4 个几何违规和 2 个未裁定点');
  for (const marker of markers) {
    const [x, y, r] = marker.slice(1).map(Number);
    assert.ok(x >= r && x + r <= 1100 && y >= r && y + r <= 760, '演示标记不可被板框裁切');
  }
  assert.equal(run(...args).status, 2);
  assert.equal(read(result.report), html);
  const gate = run('verdict', result.ir, '--drc', result.drc, '--fail-on', 'real');
  assert.equal(gate.status, 1, gate.stderr);
});

test('技能：嘉立创工程按板号离线复核，未给 DRC 不读取同目录同名文件', t => {
  const { cwd, run } = workspace(t);
  const project = join(cases, 'case6-sch', 'project.epro2');
  writeFileSync(join(cwd, 'drc.json'), '{}');
  const invalid = run('review', project, '--doc', 'wrong');
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /pcb0000000000001/);
  const p = run('review', project);
  assert.equal(p.status, 0, p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.uuid, 'pcb0000000000001');
  assert.equal(result.judgement, null);
  assert.equal(result.verdict, null);
  assert.match(read(result.report), /未提供 DRC 判词报告/);
});

test('技能：KiCad 板生成 IR、导入记录和连通报告，保留源文件', t => {
  const { cwd, run } = workspace(t);
  const input = '走线 测试.kicad_pcb';
  const board = '(kicad_pcb (version 20171130) (layers (0 F.Cu signal) (31 B.Cu signal)) ' +
    '(net 1 GND) (segment (start 1 1) (end 2 1) (width 0.25) (layer F.Cu) (net 1)))';
  writeFileSync(join(cwd, input), board);
  const p = run('review', input, '--out', '使用结果');
  assert.equal(p.status, 0, p.stderr);
  assert.equal(JSON.parse(p.stdout).connectivity.realized, 1);
  for (const name of ['ir.json', 'import.json', 'summary.json', 'conn.json', 'report.html']) {
    assert.ok(existsSync(join(cwd, '使用结果', name)), name);
  }
  assert.equal(read(join(cwd, input)), board);
});

test('技能：混用不同板号的判词与 IR 时不生成报告，演示数据不能与用户文件混用', t => {
  const { cwd, run } = workspace(t);
  const ir = join(cases, 'case3-seeded', 'ir.json');
  const drc = join(cases, 'case4-pfc', 'drc.json');
  const p = run('review', ir, '--drc', drc, '--out', '混用');
  assert.equal(p.status, 2);
  assert.match(p.stderr, /板号不符/);
  assert.equal(existsSync(join(cwd, '混用', 'report.html')), false);
  assert.equal(run('review', '--demo', '--drc', drc).status, 2);
});
