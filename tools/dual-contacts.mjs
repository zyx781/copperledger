#!/usr/bin/env node
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {loadReview,hash} from './lib/board-review.mjs';
import {classifyViolations} from '../src/verdict/classify.js';
import {contactFixture,contactResults} from '../src/evidence/contactFixture.js';

const root=resolve(import.meta.dirname,'..');
const {values:opts}=parseArgs({options:{out:{type:'string'},id:{type:'string'}}});
const id=opts.id??'oshwhub-sample9';
if(!opts.out||!/^[-a-z0-9]+$/.test(id))throw Error('需要 --out 新目录和有效板号');
const cli=process.env.KICAD_CLI||'kicad-cli';
const version=execFileSync(cli,['version'],{encoding:'utf8'}).trim();
const run=JSON.parse(readFileSync(join(root,'out/wide/matrix.json'))).runs.find(r=>r.id===id&&r.group==='原清单'&&!r.reason);
const {board,drc}=loadReview(root,run,true);
const refs=new Map(board.prims.map(p=>[p.uid,p]));
const {bridges}=classifyViolations(board,drc);
const rows=bridges.flatMap(b=>b.contacts.map(c=>({index:c.index,pad:refs.get(b.uid),other:refs.get(c.uid)})));
const out=resolve(opts.out);
mkdirSync(out);
const receipts=[],tests=[];
for(const control of [false,true]){
  const stem=control?'control':'contact',base=join(out,stem);
  const {pcb,pairs}=contactFixture(rows,control);
  writeFileSync(base+'.kicad_pcb',pcb);
  execFileSync(cli,['pcb','drc','--all-track-errors','--format','json','--units','mm','--severity-all','--output',base+'.json',base+'.kicad_pcb']);
  const buf=readFileSync(base+'.json'),report=JSON.parse(buf);
  if(report.source!==stem+'.kicad_pcb'||report.kicad_version!==version)throw Error('报告身份不符');
  const ok=contactResults(report,pairs,control);
  receipts.push({stem,pcb:hash(pcb),report:hash(buf),passed:ok.filter(Boolean).length});
  rows.forEach(({index},i)=>{
    if(!control)tests.push({index,pair:pairs[i],positive:ok[i]});
    else tests[i].negative=ok[i];
  });
}
const stats={id,version,pads:bridges.length,contacts:rows.length,positive:receipts[0].passed,negative:receipts[1].passed};
writeFileSync(join(out,'summary.json'),JSON.stringify({stats,source:run.sourceSha256,drc:run.drcSha256,receipts,bridges,tests},null,2));
console.log(stats);
if(tests.some(t=>!t.positive||!t.negative))process.exitCode=3;
