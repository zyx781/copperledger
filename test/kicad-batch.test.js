import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {runBatch} from '../tools/lib/kicad-batch.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
const read=file=>JSON.parse(readFileSync(file));
const write=(file,data)=>writeFileSync(file,JSON.stringify(data));
const sample='(kicad_pcb (version 20241229) (layers (0 F.Cu signal) (2 B.Cu signal)) '+
  '(net 1 GND) (net 2 VCC) (segment (start 1 1) (end 2 1) (width 0.2) (layer F.Cu) (net 1) (uuid "a")) '+
  '(segment (start 1 1.38) (end 2 1.38) (width 0.2) (layer F.Cu) (net 2) (uuid "b")))';
function archive(t,boards=[sample]){
  const out=mkdtempSync(join(tmpdir(),'铜账 batch-'));
  t.after(()=>rmSync(out,{recursive:true,force:true}));
  const sources=boards.map((pcb,i)=>{
    const id='kicad-sample-'+i,sha256=hash(pcb),dir=join(out,id);
    mkdirSync(dir);
    const source=id+'.kicad_pcb',version='10.0.9';
    writeFileSync(join(dir,source),pcb);
    const drc=JSON.stringify({source,kicad_version:version,coordinate_units:'mm',
      included_severities:['error','warning'],unconnected_items:[],violations:[]});
    writeFileSync(join(dir,'drc.json'),drc);
    write(join(dir,'receipt.json'),{id,version,sha256,drcSha256:hash(drc),
      args:['pcb','drc','--format','json','--units','mm','--severity-all']});
    return {id,sha256};
  });
  return {out,sources,replay:true,cache:join(out,'no-cache')};
}

function setViolations(input,i,violations){
  const dir=join(input.out,input.sources[i].id);
  const raw=join(dir,'drc.json'),proof=join(dir,'receipt.json');
  write(raw,{...read(raw),violations});
  write(proof,{...read(proof),drcSha256:hash(readFileSync(raw))});
  return raw;
}
const finding=(type='clearance',a='a',b='b')=>({type,severity:'error',items:[{uuid:a},{uuid:b}]});

test('KiCad 严格回放：不可比较的板含有效接触或间距判词时，其他板完成也不能通过',t=>{
  const input=archive(t,[sample.replaceAll('1.38','1.6'),'(kicad_pcb (version 20241229))']);
  const ignored=[finding('hole_clearance'),{...finding(),excluded:true},{...finding('shorting_items'),severity:'exclusion'}];
  setViolations(input,1,ignored);
  const gate={...input,failOnMismatch:true};
  const clean=runBatch(gate);
  assert.equal(clean.exitCode,0);
  assert.equal(clean.stats.skipped,1);
  for(const type of ['clearance','shorting_items','tracks_crossing']){
    setViolations(input,1,[...ignored,finding(type)]);
    const partial=runBatch(input);
    assert.equal(partial.exitCode,0);
    assert.equal(partial.stats.uncomparedWithFindings,1);
    assert.equal(read(partial.file).results[1].uncomparedInScope,1);
    const strict=runBatch(gate);
    assert.equal(strict.exitCode,3);
    assert.equal(strict.stats.withDifferences,0);
    assert.notEqual(strict.file,partial.file);
  }
});

test('KiCad 批量：受限报告优先于普通分歧，保留原始报告、旧成功明细和两轴重复数',t=>{
  const input=archive(t,[sample,sample.replaceAll('1.38','1.1')]);
  const report=setViolations(input,0,Array(499).fill(finding()));
  setViolations(input,1,Array(3).fill(finding('shorting_items')));
  const raw=readFileSync(report);
  const previous=runBatch(input);
  assert.equal(previous.exitCode,0);
  assert.equal(previous.stats.limited,1);
  assert.equal(previous.stats.clearance.repeatedAfterMatch,498);
  assert.equal(previous.stats.contact.repeatedAfterMatch,2);
  const before=readFileSync(previous.file);
  const file=join(input.out,input.sources[0].id,'comparison.json');
  write(file,{previous:true});
  const strict=runBatch({...input,failOnMismatch:true});
  assert.equal(strict.exitCode,3);
  assert.notEqual(strict.file,previous.file);
  assert.equal(read(strict.file).results[0].reportLimits[0].observed,499);
  assert.deepEqual(readFileSync(previous.file),before);
  assert.deepEqual(readFileSync(report),raw);
  assert.deepEqual(read(file),{previous:true});
});

test('KiCad 批量：499 对全部匹配也不能把可能截断的原生报告判成通过',t=>{
  const segments=[],violations=[];
  for(let i=0;i<499;i++){
    for(const [net,id,y] of [[1,'a'+i,2*i+1],[2,'b'+i,2*i+1.38]]){
      segments.push(`(segment (start 1 ${y}) (end 2 ${y}) (width 0.2) (layer F.Cu) (net ${net}) (uuid "${id}"))`);
    }
    violations.push(finding('clearance','a'+i,'b'+i));
  }
  const board=sample.slice(0,sample.indexOf('(segment'))+segments.join(' ')+')';
  const input=archive(t,[board]);
  setViolations(input,0,violations);
  const strict=runBatch({...input,failOnMismatch:true});
  assert.equal(strict.stats.clearance.matched,499);
  assert.equal(strict.stats.withDifferences,0);
  assert.equal(strict.stats.limited,1);
  assert.equal(strict.exitCode,3);
});

test('KiCad 批量回放只依赖归档，区分采集、可比板、空板和单方报告',t=>{
  const input=archive(t,[sample,'(kicad_pcb (version 20241229))']);
  const run=runBatch(input);
  assert.equal(run.exitCode,0);
  assert.deepEqual([run.stats.collected,run.stats.compared,run.stats.skipped,run.stats.withDifferences],[2,1,1,1]);
  assert.equal(run.stats.clearance.onlyOurs,1);
  assert.match(read(run.file).results[1].skip,/没进 IR/);
  assert.equal(runBatch({...input,failOnMismatch:true}).exitCode,1);
  assert.throws(()=>runBatch({...input,replay:false}),/空目录/);
});

test('F187 批量旧凭据保留未知提示，新凭据连只采集模式也不能遗漏新增的工程设置', t => {
  const input=archive(t);
  const dir=join(input.out,input.sources[0].id),file=join(dir,'receipt.json');
  const proof=read(file);
  assert.equal(runBatch(input).exitCode,0);
  const result=read(join(dir,'comparison.json'));
  assert.match(result.warnings.join(' '),/旧凭据未记录/);
  write(file,{...proof,captureVersion:2,projectFiles:[]});
  assert.equal(runBatch(input).exitCode,0);
  const previous=read(join(dir,'comparison.json'));
  assert.deepEqual(previous.capture.projectFiles,[]);
  assert.doesNotMatch(previous.warnings.join(' '),/旧凭据未记录/);
  write(join(dir,proof.id+'.kicad_pro'),{});
  for (const collectOnly of [true,false]) {
    const run=runBatch({...input,collectOnly});
    assert.equal(run.exitCode,3);
    assert.equal(run.stats.collected,0);
    assert.match(read(run.file).results[0].error,/工程或规则文件/);
    assert.deepEqual(read(join(dir,'comparison.json')),previous);
  }
});

test('KiCad 批量凭据绑定参数、板、版本、原文哈希和报告范围',t=>{
  const input=archive(t);
  const dir=join(input.out,input.sources[0].id),p=join(dir,'receipt.json'),d=join(dir,'drc.json');
  const report=read(d),proof=read(p);
  for(const [change,fields] of [
    [{args:undefined},{}],[{args:[...proof.args.slice(0,-1),'--severity-error']},{}],
    [{version:'10.0.7'},{}],[{drcSha256:'0'.repeat(64)},{}],[{id:'kicad-other'},{}],
    [{},{source:'another.kicad_pcb'}],[{},{included_severities:['error']}],
    [{},{violations:[{items:[],severity:'error'}]}],[{},{unconnected_items:[null]}],
  ]){
    write(d,{...report,...fields});
    write(p,{...proof,drcSha256:hash(readFileSync(d)),...change});
    const run=runBatch(input);
    assert.equal(run.exitCode,3);
    assert.equal(run.stats.collected,0);
    assert.equal(run.stats.completed,0);
  }
  write(p,proof);
  write(d,report);
  assert.equal(runBatch({...input,allTracks:true}).exitCode,3);
  writeFileSync(join(dir,input.sources[0].id+'.kicad_pcb'),sample+'\n');
  assert.match(read(runBatch(input).file).results[0].error,/输入哈希/);
});

test('F186 批量回放向单板对账传递原凭据，走线参数与归档保持一致', t => {
  const input=archive(t);
  const dir=join(input.out,input.sources[0].id),proof=join(dir,'receipt.json');
  const p=read(proof);
  for(const allTracks of [false,true]) {
    const args=allTracks?[...p.args,'--all-track-errors']:p.args;
    write(proof,{...p,args});
    const run=runBatch({...input,allTracks});
    assert.equal(run.exitCode,0);
    const {capture}=read(join(dir,'comparison.json'));
    assert.deepEqual(capture,{...p,args,mode:'receipt',allTrackErrors:allTracks,schematicParity:false,exclusionSource:'unknown'});
    assert.deepEqual(read(run.file).args,args);
  }
});

test('KiCad 批量回放半途失败保留旧汇总和已有各板明细，另写错误记录',t=>{
  const input=archive(t,[sample,sample]);
  const previous=runBatch(input);
  assert.equal(previous.stats.completed,2);
  const file=join(input.out,input.sources[0].id,'comparison.json');
  const before=readFileSync(previous.file);
  write(file,{previous:true});
  rmSync(join(input.out,input.sources[1].id,'receipt.json'));
  const next=runBatch(input);
  assert.equal(next.exitCode,3);
  assert.notEqual(previous.file,next.file);
  assert.ok(existsSync(next.file));
  assert.equal(read(next.file).stats.failed,1);
  assert.deepEqual(readFileSync(previous.file),before);
  assert.deepEqual(read(file),{previous:true});
});

test('F177 覆铜几何接触即使与报告的对象完全相符，填充未确认仍阻止严格放行',t=>{
  const input=archive(t,[`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal))
    (net 1 A) (net 2 B)
    (zone (layer F.Cu) (net 1) (uuid a)
      (filled_polygon (pts (xy 0 0) (xy 3 0) (xy 3 2) (xy 0 2))))
    (footprint X (layer F.Cu) (at 1 1)
      (pad 1 smd rect (at 0 0) (size 1 1) (layers F.Cu) (net 2 B) (uuid b))))`]);
  setViolations(input,0,[finding('shorting_items')]);
  const plain=runBatch(input);
  assert.equal(plain.stats.contact.matched,1);
  assert.equal(plain.stats.withDifferences,0);
  assert.equal(plain.stats.pendingPour,1);
  const {cmp,sweep}=read(join(input.out,input.sources[0].id,'comparison.json'));
  assert.equal(cmp.pendingPour[0].key,'a|b');
  assert.equal(sweep.counts.contact,0);
  assert.equal(sweep.counts.unresolved,1);
  assert.equal(runBatch({...input,failOnMismatch:true}).exitCode,3);
});

test('F189 批量对照单列已排除的接触和无法定位的记录，保留单方接触数', t => {
  const input=archive(t,[sample.replace('1.38','1.1')]);
  setViolations(input,0,[
    {...finding('shorting_items'),excluded:true},
    {...finding('tracks_crossing','a','missing'),severity:'exclusion'},
    {...finding('clearance'),excluded:true},
  ]);
  const run=runBatch({...input,failOnMismatch:true});
  assert.equal(run.exitCode,1);
  assert.equal(run.stats.excludedContacts,2);
  assert.equal(run.stats.excludedContactsUnlocated,1);
  assert.equal(run.stats.contact.onlyOurs,1);
  assert.equal(run.stats.contact.matched,0);
  assert.equal(read(run.file).results[0].excludedContacts,2);
});

test('F190 批量严格门禁保留几何一致的原理图网络冲突，已有有效汇总不被覆盖',t=>{
  const input=archive(t,[sample.replaceAll('1.38','1.6')]);
  const dir=join(input.out,input.sources[0].id),file=join(dir,'drc.json'),receipt=join(dir,'receipt.json');
  const conflict={type:'net_conflict',severity:'warning',items:[{uuid:'unknown'}]};
  write(file,{...read(file),schematic_parity:[conflict]});
  write(receipt,{...read(receipt),drcSha256:hash(readFileSync(file))});
  const plain=runBatch(input);
  assert.equal(plain.exitCode,0);
  assert.equal(plain.stats.schematicNetConflicts,1);
  assert.equal(plain.stats.withDifferences,0);
  const before=readFileSync(plain.file);
  const strict=runBatch({...input,failOnMismatch:true});
  assert.equal(strict.exitCode,3);
  assert.equal(read(strict.file).results[0].schematicNetConflicts,1);
  assert.deepEqual(readFileSync(plain.file),before);
});

test('F190 批量跳过缺少可比图元的板时，原理图网络冲突仍有效且和排除项分开',t=>{
  const input=archive(t,[sample.replaceAll('1.38','1.6'),'(kicad_pcb (version 20241229))']);
  const dir=join(input.out,input.sources[1].id),file=join(dir,'drc.json'),receipt=join(dir,'receipt.json');
  const conflict={type:'net_conflict',severity:'warning',items:[{uuid:'footprint'}]};
  const save=records=>{
    write(file,{...read(file),schematic_parity:records});
    write(receipt,{...read(receipt),drcSha256:hash(readFileSync(file))});
  };
  const excluded=[{...conflict,excluded:true},{...conflict,severity:'exclusion'}];
  save(excluded);
  const gate={...input,failOnMismatch:true};
  const ok=runBatch(gate);
  assert.equal(ok.exitCode,0);
  assert.equal(ok.stats.schematicNetConflicts,0);
  assert.equal(ok.stats.excludedSchematicNetConflicts,2);
  save([...excluded,conflict]);
  const strict=runBatch(gate);
  assert.equal(strict.exitCode,3);
  assert.equal(strict.stats.schematicNetConflicts,1);
  assert.equal(strict.stats.excludedSchematicNetConflicts,2);
  assert.equal(strict.stats.withDifferences,0);
  assert.match(read(strict.file).results[1].skip,/1 条未排除的原理图网络冲突/);
  const collected=runBatch({...input,collectOnly:true});
  assert.equal(collected.stats.schematicNetConflicts,1);
  assert.equal(collected.stats.excludedSchematicNetConflicts,2);
  write(receipt,{...read(receipt),schematic:{}});
  assert.equal(runBatch({...input,collectOnly:true}).exitCode,3);
});
