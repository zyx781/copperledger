import { makeHandoff } from '../src/report/handoff.js';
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
  assert.equal(result.handoff.pending,3);
  assert.match(read(result.handoff.sheet), /设计者复核单/);
  const receipt=result.handoff.receipt;
  receipt.answers[0].decision='intended';
  writeFileSync(join(cwd,'回复.json'),JSON.stringify(receipt));
  const replay=run('review','--demo','--responses','回复.json');
  assert.equal(replay.status,0,replay.stderr);
  const again=JSON.parse(replay.stdout);
  assert.equal(again.handoff.intended,1);
  assert.deepEqual(again.judgement,result.judgement);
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

test('技能：KiCad 原生 DRC 可离线回放，保留对账参数、分歧与错误退出码', t => {
  const { cwd, run } = workspace(t);
  const input = '双线 测试.kicad_pcb';
  const report = '同版 判词.json';
  // 两条异网走线净距 0.18 mm，合成报告没有间距判词。
  writeFileSync(join(cwd, input), [
    '(kicad_pcb (version 20241229) (generator "pcbnew") (layers (0 "F.Cu" signal) (2 "B.Cu" signal))',
    '(net 0 "") (net 1 "GND") (net 2 "VCC")',
    '(segment (start 0 0) (end 2 0) (width 0.2) (layer "F.Cu") (net 1) (uuid "a"))',
    '(segment (start 0 0.38) (end 2 0.38) (width 0.2) (layer "F.Cu") (net 2) (uuid "b")))',
  ].join('\n'));
  const raw = {
    source: input, type: 'drc', kicad_version: '10.0.8', coordinate_units: 'mm',
    included_severities: ['error', 'warning'], violations: [], unconnected_items: [],
  };
  writeFileSync(join(cwd, report), JSON.stringify(raw));
  const args = ['kicad-drc', input, '--report', report, '--fail-on-mismatch'];
  const equal = run(...args, '--required', '0.15', '--json', '一致.json');
  assert.equal(equal.status, 0, equal.stderr);
  assert.equal(JSON.parse(read(join(cwd, '一致.json'))).cmp.clearance.ours, 0);
  const mismatch = run(...args, '--required', '0.2', '--json', '分歧 详情.json');
  assert.equal(mismatch.status, 1, mismatch.stderr);
  const { sweep, cmp } = JSON.parse(read(join(cwd, '分歧 详情.json')));
  assert.equal(sweep.counts.violation, 1);
  assert.equal(cmp.clearance.ours, 1);
  assert.equal(cmp.clearance.onlyOurs.length, 1);

  const mixed = run('review', input, '--drc', report, '--out', '混用');
  assert.equal(mixed.status, 2);
  assert.match(mixed.stderr, /kicad-drc.*--report/);
  assert.equal(existsSync(join(cwd, '混用', 'report.html')), false);
  writeFileSync(join(cwd, report), JSON.stringify({ ...raw, source: '另一板.kicad_pcb' }));
  assert.equal(run(...args, '--json', '错板.json').status, 2);
  assert.equal(existsSync(join(cwd, '错板.json')), false);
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

// 嘉立创导出物中，标题和图元可位于同 UUID 的不同文档。
const record = (type, id, body) => JSON.stringify({ type, ticket: 1, id }) + '||' + JSON.stringify(body) + '|';
const pcb = uuid => record('DOCHEAD', undefined, { docType: 'PCB', uuid });
const track = record('LINE', 't1', { layerId: 1, netName: 'A', width: 10, startX: 0, startY: 0, endX: 50, endY: 0 });
const layer = record('LAYER', '["LAYER",1]', { layerType: 'TOP', layerName: 'Top', use: true });

test('技能：同一板号保留原始清单，按 --doc 选图元并补全唯一标题，多板需明确指定', t => {
  const { cwd, run } = workspace(t);
  const first = [
    pcb('A'), pcb('A'), record('META', 'META', { title: '前板' }),
    record('ATTR', 'a', {}), record('ATTR', 'b', {}), pcb('A'), layer, track,
  ];
  const file = join(cwd, '重复.epru');
  writeFileSync(file, first.join('\n'));
  const list = run('import', file, '--list', '--json');
  assert.equal(list.status, 0, list.stderr);
  const { boards, selectableBoards } = JSON.parse(list.stdout);
  assert.equal(boards.length, 3);
  assert.deepEqual(selectableBoards, [{ ...boards[2], title: '前板', documentCount: 3 }]);
  const inventory = run('import', file, '--all', '--json');
  assert.equal(inventory.status, 0, inventory.stderr);
  const { boards: all } = JSON.parse(inventory.stdout);
  assert.equal(all.length, 1);
  assert.equal(all[0].prims, 1);
  assert.equal(all[0].conn.components, 1);
  const one = run('review', file);
  assert.equal(one.status, 0, one.stderr);
  assert.equal(JSON.parse(one.stdout).connectivity.prims, 1);
  writeFileSync(file, [...first, pcb('B'), layer, track].join('\n'));
  const many = run('review', file);
  assert.equal(many.status, 2);
  assert.match(many.stderr, /前板 \(A\).*\(B\)/);
  assert.equal(many.stderr.split('(A)').length, 2);
  const selected = run('review', file, '--doc', 'B');
  assert.equal(selected.status, 0, selected.stderr);
  assert.equal(JSON.parse(selected.stdout).uuid, 'B');
  writeFileSync(file, [...first, pcb(''), layer, track].join('\n'));
  const unnamed = run('review', file);
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /1 份 PCB 文档缺少板号.*--doc/);
});

test('技能：工程级坏行与选中板未建模项分别提示，复用 IR 后仍有证据', t => {
  const { cwd, run } = workspace(t);
  const file = join(cwd, '覆盖.epru');
  writeFileSync(file, [
    'broken', pcb('A'), layer, track, record('TEARDROP', 'td', {}), record('FILL', 'slot', { layerId: 12 }),
    pcb('B'), layer, track,
  ].join('\n'));
  const list = run('import', file, '--list', '--json');
  assert.equal(JSON.parse(list.stdout).badLines, 1);
  const p = run('review', file, '--doc', 'A');
  assert.equal(p.status, 0, p.stderr);
  const result = JSON.parse(p.stdout);
  const retry = run('review', result.ir);
  assert.equal(retry.status, 0, retry.stderr);
  const other = run('review', file, '--doc', 'B');
  assert.equal(other.status, 0, other.stderr);
  for (const s of [result, JSON.parse(retry.stdout)]) {
    for (const text of [s.warnings.join(' '), read(s.report)]) {
      assert.match(text, /工程记录流有 1 行未解析/);
      assert.match(text, /1 个泪滴未建模/);
      assert.match(text, /1 个槽孔填充未建模/);
    }
  }
  assert.match(other.stdout, /工程记录流有 1 行未解析/);
  assert.doesNotMatch(other.stdout, /泪滴|槽孔填充/);
});

test('技能：KiCad 跳过铜层图形的警告随 IR 传递到 HTML 和复核摘要，且不重复', t => {
  const { cwd, run } = workspace(t);
  const input = '铜图形.kicad_pcb';
  writeFileSync(join(cwd, input), [
    '(kicad_pcb (version 20171130) (layers (0 F.Cu signal) (31 B.Cu signal))',
    '(net 1 GND) (segment (start 1 1) (end 2 1) (width 0.25) (layer F.Cu) (net 1))',
    '(gr_line (start 0 0) (end 10 0) (stroke (width 0.25) (type default)) (layer "B.Cu"))',
    '(zone (net 1) (layer "F.Cu")))',
  ].join('\n'));
  const p = run('review', input);
  assert.equal(p.status, 0, p.stderr);
  const first = JSON.parse(p.stdout);
  const retry = run('review', first.ir);
  assert.equal(retry.status, 0, retry.stderr);
  for (const s of [first, JSON.parse(retry.stdout)]) {
    assert.equal(s.warnings.filter(w => w.includes('铜层图形')).length, 1);
    assert.match(read(s.report), /1 个铜层图形/);
    assert.match(read(s.report), /1 个 zone 未提供 filled_polygon/);
  }
});

test('F184 技能复核无网名焊盘，报告生成成功但需复核，空 DRC 不放行',t=>{
  const {cwd,run}=workspace(t);
  const input='无网名.kicad_pcb';
  writeFileSync(join(cwd,input),`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal))
    (footprint X (layer F.Cu) (at 0 0) (property Reference POLY)
      (fp_line (start 0 0) (end 6 0) (width 0.3) (layer F.Cu) (uuid graphic))
      (pad 1 smd rect (size 1 1) (at 0 0) (layers F.Cu) (uuid a))
      (pad 2 smd rect (size 1 1) (at 6 0) (layers F.Cu) (uuid b))))`);
  const review=run('review',input,'--out','result');
  assert.equal(review.status,0,review.stderr);
  const s=JSON.parse(review.stdout);
  assert.equal(s.connectivity.shorts,0);
  assert.equal(s.connectivity.unnamedPadContacts,2);
  assert.equal(s.copperReviewRequired,true);
  assert.match(read(s.report),/无网名焊盘接触 2 对/);
  assert.equal(run('conn',s.ir,'--top','0').status,1);
  writeFileSync(join(cwd,'drc.json'),JSON.stringify({source:input,type:'drc',kicad_version:'10.0.9',coordinate_units:'mm',
    included_severities:['error','warning'],violations:[],unconnected_items:[]}));
  const strict=run('kicad-drc',input,'--report','drc.json','--json','cmp.json','--fail-on-mismatch');
  assert.equal(strict.status,2);
  assert.match(strict.stderr,/有脚号的无网名焊盘/);
  assert.equal(JSON.parse(read(join(cwd,'cmp.json'))).conn.summary.unnamedPadContacts,2);
});

test('F193 技能复核外部已接通的分离焊盘，空报告也不能放行，反向保留未定位的原生告警',t=>{
  const {cwd,run}=workspace(t);
  const input='焊盘.kicad_pcb';
  const pcb=`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal)) (net 1 A)
  (footprint Header (layer F.Cu) (at 10 10) (property Reference U9)
  (pad 3 smd custom (at 0 0) (size 0.01 0.01) (layers F.Cu) (net 1 A) (uuid island)
    (options (anchor circle))
    (primitives (gr_rect (start 0.02 -0.5)(end 1 0.5)(width 0)(fill yes)))))
  (segment (start 10 10)(end 10.4 10)(width 0.1)(layer F.Cu)(net 1)(uuid tie)))`;
  writeFileSync(join(cwd,input),pcb);
  const s=run('review',input,'--out','res');
  assert.equal(s.status,0,s.stderr);
  const r=JSON.parse(s.stdout);
  assert.deepEqual([r.connectivity.splitPads,r.connectivity.openNets,r.copperReviewRequired],[1,0,true]);
  assert.ok(r.warnings.some(w=>w.includes('分离铜块')));
  assert.match(read(r.report),/经板上其他铜相连/);
  assert.equal(run('conn',r.ir,'--top','0').status,1);
  const strict=violations=>{
    writeFileSync(join(cwd,'drc.json'),JSON.stringify({source:input,type:'drc',kicad_version:'10.0.9',
      coordinate_units:'mm',included_severities:['error','warning'],violations,unconnected_items:[]}));
    return run('kicad-drc',input,'--report','drc.json','--json','cmp.json','--fail-on-mismatch');
  };
  const first=strict([]);
  assert.equal(first.status,2);
  assert.match(first.stderr,/自定义焊盘铜块分离/);
  assert.equal(JSON.parse(read(join(cwd,'cmp.json'))).cmp.padstack.rows.length,1);
  writeFileSync(join(cwd,input),pcb.replace('0.02 ','0.003 '));
  const alert={type:'padstack_invalid',severity:'error',description:'其他形状问题',items:[]};
  assert.equal(strict([alert]).status,2);
  assert.equal(JSON.parse(read(join(cwd,'cmp.json'))).cmp.padstack.unlocated.length,1);
  assert.equal(strict([{...alert,excluded:true}]).status,0);
});

const pcbNc196=`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal))
    (footprint Jack (at 0 0) (layer F.Cu) (property Reference J301)
      (pad 4 thru_hole circle (at 0 0) (size 0.45 0.45) (drill 0.2) (layers *.Cu)
        (net "unconnected-(J301-R2-Pad4)") (pinfunction R2) (pintype passive+no_connect) (uuid ring))
      (pad 4 smd rect (at 0.775 0.5) (size 2.05 2) (layers F.Cu)
        (net "unconnected-(J301-R2-Pad4)_1") (pinfunction R2) (pintype passive+no_connect) (uuid smd))))`;

test('F196 同一端子的决定只适用同板完整 UUID 组，技能、HTML、原生回放保留原始计数',t=>{
  const {cwd,run}=workspace(t);
  const input='nc.kicad_pcb',doc=join(cwd,'端子.json');
  const pcb=pcbNc196;
  writeFileSync(join(cwd,input),pcb);
  const a=run('review',input,'--out','raw');
  assert.equal(a.status,0,a.stderr);
  const first=JSON.parse(a.stdout);
  assert.equal(first.copperReviewRequired,true);
  assert.equal(first.ncReview.confirmedTerminals,0);
  const sheet=first.ncReview.template;
  assert.equal(sheet.terminals[0].decision,null);
  sheet.terminals[0].decision='same-terminal';
  writeFileSync(doc,JSON.stringify(sheet));
  const args=['--nc-review',doc];
  const b=run('review',input,...args,'--out','reviewed');
  assert.equal(b.status,0,b.stderr);
  const done=JSON.parse(b.stdout), x=done.ncReview;
  assert.deepEqual([done.connectivity.shorts,done.contactReview.ncPad,x.confirmedTerminals,x.confirmedPairs,
    x.remainingShorts,done.copperReviewRequired],[1,1,1,1,0,false]);
  assert.match(read(done.report),/J301\.4 已人工确认同一端子/);
  assert.equal(run('conn',first.ir,...args,'--top','0').status,1);
  const native={source:input,type:'drc',kicad_version:'10.0.9',coordinate_units:'mm',
    included_severities:['error','warning'],violations:[],unconnected_items:[]};
  writeFileSync(join(cwd,'native.json'),JSON.stringify(native));
  const replay=run('kicad-drc',input,...args,'--report','native.json','--json','cmp.json','--fail-on-mismatch');
  assert.equal(replay.status,1,replay.stderr);
  const report=JSON.parse(read(join(cwd,'cmp.json')));
  assert.deepEqual(report.conn.ncReview,x);
  assert.deepEqual(report.cmp.contact.onlyOurs,['ring|smd']);
  assert.equal(report.cmp.contactReview.rows[0].decision,'same-terminal');
  assert.equal(run('conn',first.ir,...args,'--out',doc).status,2);
  assert.deepEqual(JSON.parse(read(doc)),sheet);
  const edited=JSON.parse(read(first.ir));
  edited.prims[0].x+=0.01;
  writeFileSync(join(cwd,'edited.json'),JSON.stringify(edited));
  assert.equal(run('conn','edited.json',...args).status,2);
  writeFileSync(join(cwd,input),pcb.replace('drill 0.2','drill 0.22'));
  const stale=run('review',input,...args,'--out','stale');
  assert.equal(stale.status,2);
  assert.match(stale.stderr,/指纹不符/);
  const [item]=sheet.terminals;
  for (const terminals of [[{...item,uuids:['smd']}],[{...item,ref:'J401'}],[item,item],
    [{...item,decision:'accept-all'}],[],[null]]) {
    writeFileSync(doc,JSON.stringify({...sheet,terminals}));
    assert.equal(run('conn',first.ir,...args).status,2);
  }
});

test('F205 技能对账显式读取同版端子确认，原始失败和制造跨网数保留，拒绝旧版和覆盖输入',t=>{
  const {cwd,run}=workspace(t);
  const doc=join(cwd,'复核.json'),input=join(cwd,'board.kicad_pcb'),plots=join(cwd,'plots');
  mkdirSync(plots);
  writeFileSync(input,pcbNc196);
  const file=side=>join(plots,`demo-${side}_Cu.gbr`);
  for (const side of ['F','B']) {
    writeFileSync(file(side),[
      '%TF.GenerationSoftware,KiCad,Pcbnew,10.0.9*%',
      `%TF.FileFunction,Copper,${side==='F'?'L1,Top':'L2,Bot'}*%`,
      '%TF.SameCoordinates,Original*%','%TF.FilePolarity,Positive*%','%FSLAX46Y46*%','%MOMM*%',
      '%ADD10C,0.45*%','%ADD11R,2.05X2*%','D10*','%TO.P,J301,4*%',
      '%TO.N,unconnected-(J301-R2-Pad4)*%','X0Y0D03*',
      ...(side==='F'?['D11*','%TO.N,unconnected-(J301-R2-Pad4)_1*%','X775000Y-500000D03*']:[]),
      'M02*',
    ].join('\n'));
  }
  const first=run('review',input,'--out','raw');
  assert.equal(first.status,0,first.stderr);
  const {ir,ncReview}=JSON.parse(first.stdout),sheet=ncReview.template;
  sheet.terminals[0].decision='same-terminal';
  writeFileSync(doc,JSON.stringify(sheet));
  const cmd=['reconcile',ir,'--gerber',plots];
  const raw=run(...cmd,'--json');
  assert.equal(raw.status,1,raw.stderr);
  assert.equal(JSON.parse(raw.stdout).crossCheck.ncReview,undefined);
  const args=[...cmd,'--nc-review',doc];
  const result=run(...args,'--out','result.json');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stdout,/1\/1 组/);
  const checked=JSON.parse(read(join(cwd,'result.json'))),cross=checked.crossCheck;
  assert.equal(checked.verdict,'mismatch');
  assert.deepEqual(cross.join,JSON.parse(raw.stdout).crossCheck.join);
  assert.deepEqual([cross.ir.shorts,cross.join.multiNetCount,cross.ncReview.confirmedTerminals,
    cross.ncReview.matchedPlots,cross.padCopper.terminals[0].decision],[1,1,1,1,'same-terminal']);
  assert.equal(run(...args,'--out',doc).status,2);
  assert.deepEqual(JSON.parse(read(doc)),sheet);
  writeFileSync(file('F'),read(file('F')).replace('2.05X2','2.15X2'));
  const drift=run(...args,'--json');
  assert.equal(drift.status,1,drift.stderr);
  const cc=JSON.parse(drift.stdout).crossCheck;
  assert.deepEqual([cc.ncReview.confirmedTerminals,cc.ncReview.matchedPlots,cc.padCopper.terminals[0].plotStatus],[1,0,'shape']);
  writeFileSync(doc,JSON.stringify({...sheet,boardSha256:'0'.repeat(64)}));
  const stale=run(...args);
  assert.equal(stale.status,2);
  assert.match(stale.stderr,/指纹不符/);
});

test('F209 原始清单可追溯删除板，技能和批量盘点只选择有效板', t => {
  const { cwd, run } = workspace(t);
  const file = join(cwd, '历史.epru');
  const del = record('DELETE_DOC', 'DELETE_DOC', { isDelete: true });
  const old = [pcb('archived'), layer, track, track, del, pcb(''), del];
  writeFileSync(file, [...old, pcb('live'), layer, track].join('\n'));
  const { boards, selectableBoards } = JSON.parse(run('import', file, '--list', '--json').stdout);
  assert.deepEqual(boards.map(b => b.deleted === true), [true, true, false]);
  assert.deepEqual(selectableBoards.map(b => b.uuid), ['live']);
  assert.deepEqual(JSON.parse(run('import', file, '--all', '--json').stdout).boards.map(b => b.uuid), ['live']);
  assert.equal(JSON.parse(run('review', file).stdout).uuid, 'live');
  assert.equal(run('review', file, '--doc', 'archived').status, 2);
  assert.match(run('import', file, '--doc', 'archived').stderr, /已删除/);
  writeFileSync(file, old.join('\n'));
  assert.equal(run('review', file).status, 2);
  assert.equal(run('import', file).status, 3);
});

function handoffInput() {
  const pad={uid:1,id:'P1',x:0,y:0,nets:['A','B'],neighbors:[{id:'N1',net:'A',layers:[1]}]};
  return {ir:{project:'板一',prims:[{kind:'pad',...pad}],exportMeta:{docUuid:'abc'}},
    manufacturingSha256:'f'.repeat(64),report:{checks:[
      {ok:true,name:'通过'}, {ok:null,name:'板框尺寸',detail:'开口'},
      {ok:false,name:'走线',detail:'缺失'}],crossCheck:{ir:{padBridges:[pad]}}}};
}

test('设计者复核单：未裁定、原始差异和跨网逐项交回，不预选也不豁免',()=>{
  const input=handoffInput(),copy=structuredClone(input);
  const {summary,html}=makeHandoff(input);
  assert.equal(summary.pending,3);
  assert.match(html,/开口/);
  const r=summary.receipt;
  ['intended','change','unsure'].forEach((d,i)=>r.answers[i].decision=d);
  const result=makeHandoff(input,r).summary;
  assert.deepEqual([result.pending,result.intended,result.change,result.unsure],[0,1,1,1]);
  assert.deepEqual(input,copy);
});

test('设计者复核单：换板、换制造输入、证据变化或回执错误均拒绝',()=>{
  const input=handoffInput(),receipt=makeHandoff(input).summary.receipt;
  for (const edit of [
    a=>a.ir.exportMeta.docUuid='other',a=>a.ir.prims[0].x=3,a=>a.manufacturingSha256='changed',
    a=>a.report.checks[1].detail='changed',(_,b)=>b.answers.pop(),
    (_,b)=>b.answers[1]=b.answers[0],(_,b)=>b.answers[0].decision=true,
    (_,b)=>b.answers[0].note='a'.repeat(2001),(_,b)=>b.kind='unknown',
  ]) {
    const a=structuredClone(input),b=structuredClone(receipt);
    edit(a,b);
    assert.throws(()=>makeHandoff(a,b),/不符|无效/);
  }
  input.ir.exportedAt='later';
  assert.equal(makeHandoff(input,receipt).summary.pending,3);
});

test('设计者复核单：只嵌入所需证据，意见和工程名作为纯文本',()=>{
  const input=handoffInput();
  input.ir.project='</script><img src=x>';
  input.ir.source='SECRET_FILE_PATH';
  const r=makeHandoff(input).summary.receipt;
  r.answers[0].note='</script><b>note</b>';
  const {html}=makeHandoff(input,r);
  assert.equal(html.match(/<\/script>/g).length,1);
  assert.doesNotMatch(html,/SECRET_FILE_PATH|<img src=x>|<b>note/);
});

test('设计者复核单：无 DRC 保留待核铜层，非几何判词不标原点',()=>{
  const ir={prims:[]},conn={summary:{pendingPlaneLayers:1,splitPads:2}};
  assert.equal(makeHandoff({ir,conn}).summary.pending,2);
  const verdict={items:[{cls:'netlist-mismatch',positionMm:{x:0,y:0}},{cls:'engine-noise'}]};
  const {html,summary}=makeHandoff({ir,conn,verdict});
  assert.equal(summary.pending,3);
  assert.doesNotMatch(html,/"points":\[\[0,0\]\]/);
  assert.equal(makeHandoff({ir,conn:{summary:{}}}).summary.total,0);
});

test('制造对账 CLI：设计者复核输出防覆盖，回执不改变检查或退出码',t=>{
  const {cwd,run}=workspace(t);
  const args=['reconcile',join(cases,'case4-pfc','ir.json'),'--gerber',join(cases,'case4-pfc','gerber.zip')];
  assert.equal(run(...args,'--out','a.json','--handoff','a.json').status,2);
  assert.ok(!existsSync(join(cwd,'a.json')));
  const a=run(...args,'--out','a.json','--handoff','复核.html');
  assert.ok([0,1].includes(a.status),a.stderr);
  const raw=JSON.parse(read(join(cwd,'a.json')));
  writeFileSync(join(cwd,'reply.json'),JSON.stringify(raw.handoff.receipt));
  const b=run(...args,'--responses','reply.json','--out','b.json');
  assert.equal(b.status,a.status,b.stderr);
  assert.deepEqual(JSON.parse(read(join(cwd,'b.json'))).checks,raw.checks);
  assert.equal(run(...args,'--responses','a.json','--out','bad.json').status,2);
  assert.ok(!existsSync(join(cwd,'bad.json')));
});
