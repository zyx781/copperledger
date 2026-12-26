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
