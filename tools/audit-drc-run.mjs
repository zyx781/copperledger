#!/usr/bin/env node
// 将交接清单、采集日志和逐条判定绑定成只读可核的快照。首次创建时间晚于实际采集时间。
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkEngineResult } from './lib/engine-results.mjs';
import { classifyViolations } from '../src/verdict/classify.js';
import { validateIR } from '../src/ir/schema.js';

const root = resolve(import.meta.dirname,'..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const {values:opts}=parseArgs({options:{dir:{type:'string'},write:{type:'boolean'}}});
if (!opts.dir) {
  console.error('node tools/audit-drc-run.mjs --dir <采集目录> [--write]');
  process.exit(2);
}
const dir=resolve(opts.dir);
const log=readFileSync(join(dir,'_batch-log.jsonl'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
const list=JSON.parse(readFileSync(join(root,'offline-drc-bundle/board-list.json'),'utf8')).boards;
const receipt=join(dir,'receipt.json');
const previous=existsSync(receipt) ? JSON.parse(readFileSync(receipt,'utf8')) : null;
if (!list.length || new Set(list.map(b=>b.id)).size!==list.length) throw new Error('清单为空或含重复项');
const results=[], totals={}, versions=new Set();
for (const {id,epro2Sha256,irSha256} of list) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('无效板号');
  const row=log.findLast(entry=>entry.id===id);
  const result={id,ok:false};
  try {
    const irBytes=readFileSync(join(dir,id+'.ir.json'));
    if (sha(irBytes)!==irSha256 || sha(readFileSync(join(root,'datasets/cache',id+'.epro2')))!==epro2Sha256) throw new Error('工程或 IR 已变化');
    if (row?.status!=='ok' || row.exit!==0 || !row.clientVersion) throw new Error(row?.stderrTail || '没有采集成功日志');
    const ir=JSON.parse(irBytes);
    if (!ir.exportMeta?.docUuid || validateIR(ir).length) throw new Error('无有效 IR 或板号');
    const bytes=readFileSync(join(dir,id+'.drc.json'));
    const drc=JSON.parse(bytes);
    const count=checkEngineResult(drc,ir.exportMeta.docUuid);
    if (count!==row.total) throw new Error('采集日志条数不符');
    const verdict=classifyViolations(ir,drc);
    if (verdict.items.length!==count) throw new Error('归因条数不符');
    const proof={uuid:ir.exportMeta.docUuid,version:row.clientVersion,at:row.at,epro2Sha256,irSha256,drcSha256:sha(bytes)};
    const old=previous?.results.find(x=>x.id===id);
    if (old?.ok && JSON.stringify(old.proof)!==JSON.stringify(proof)) throw new Error('已有凭据与本次输入不符，请使用独立采集目录');
    if (opts.write) writeFileSync(join(dir,id+'.verdict.json'),JSON.stringify(verdict,null,1));
    for(const [key,n] of Object.entries(verdict.counts)) totals[key]=(totals[key]??0)+n;
    versions.add(proof.version);
    Object.assign(result,{ok:true,proof,count,counts:verdict.counts,real:verdict.realCount,unresolved:verdict.counts.unexplained??0});
  } catch(e) {result.reason=e.message;}
  results.push(result);
}
const ready=results.filter(r=>r.ok);
const summary={selected:results.length,complete:ready.length,versions:[...versions],total:ready.reduce((s,r)=>s+r.count,0),totals};
if (opts.write && !results.some(r=>!r.ok && previous?.results.some(x=>x.id===r.id && x.ok))) {
  writeFileSync(receipt,JSON.stringify({createdAt:new Date().toISOString(),...summary,results},null,2));
}
console.log(JSON.stringify({...summary,incomplete:results.filter(r=>!r.ok)},null,2));
if (ready.length!==results.length || versions.size!==1) process.exitCode=3;
