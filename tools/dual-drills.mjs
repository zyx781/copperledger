#!/usr/bin/env node
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {loadReview,hash} from './lib/board-review.mjs';
import {classifyViolations} from '../src/verdict/classify.js';
import {drillFixture,drillResults} from '../src/evidence/drillFixture.js';

const root=resolve(import.meta.dirname,'..');
const {values:opts}=parseArgs({options:{out:{type:'string'},matrix:{type:'string'},refresh:{type:'boolean'}}});
if(!opts.out)throw Error('请指定新的 --out 目录');
const cli=process.env.KICAD_CLI||'kicad-cli';
const version=execFileSync(cli,['version'],{encoding:'utf8'}).trim();
const input=readFileSync(opts.matrix??join(root,'out/wide/matrix.json'));
const out=resolve(opts.out);
mkdirSync(out);
const rows=[],reviews=[],holes=[];
for(const run of JSON.parse(input).runs){
  if(run.reason)continue;
  const {board,drc}=loadReview(root,run,opts.refresh);
  const result=classifyViolations(board,drc);
  const stem=run.id+'-'+run.uuid;
  if(!/^[a-zA-Z0-9_-]+$/.test(stem))throw Error('文件名不符');
  const reasons={};
  const prims=new Map(board.prims.map(p=>[p.uid,p]));
  for(const [i,item] of result.items.entries()){
    if(item.cls==='unexplained'){
      const reason=item.unresolvedReason??'other';
      reasons[reason]=(reasons[reason]??0)+1;
    }
    const v=drc.violations[i];
    if(v.obj1Type!=='Hole'||v.obj2Type!=='Hole')continue;
    if(item.cls!=='hole-spacing')throw Error('仍有未复核的孔对 '+stem+' #'+i);
    holes.push({id:run.id,uuid:run.uuid,index:i,required:item.requiredMm,local:item.measuredMm,jlc:item.engineActualMm,
      a:prims.get(item.primA.uid),b:prims.get(item.primB.uid)});
  }
  reviews.push({id:run.id,uuid:run.uuid,group:run.group,count:run.count,real:result.realCount,counts:result.counts,
    sourceSha256:run.sourceSha256,refreshed:!!opts.refresh,drcSha256:run.drcSha256,reasons,stem});
  writeFileSync(join(out,stem+'.verdict.json'),JSON.stringify(result,null,2));
}
if(!holes.length)throw Error('无可验证孔对');
const receipts=[];
// Node 20 没有 Map.groupBy，按首次出现的规则顺序分组。
const byLimit=new Map();
for(const row of holes){
  if(!byLimit.has(row.required))byLimit.set(row.required,[]);
  byLimit.get(row.required).push(row);
}
if(!byLimit.size)throw Error('没有可复核的孔对，未运行 KiCad');
for(const [i,list] of [...byLimit.values()].entries()){
  const matches=[];
  for(const control of [false,true]){
    const stem='panel-'+i+(control?'-control':''),file=join(out,stem);
    const f=drillFixture(list,control);
    writeFileSync(file+'.kicad_pcb',f.pcb);
    writeFileSync(file+'.kicad_dru',f.rule);
    writeFileSync(file+'.kicad_pro','{}');
    execFileSync(cli,['pcb','drc','--format','json','--units','mm','--severity-all','--output',file+'.json',file+'.kicad_pcb']);
    const bytes=readFileSync(file+'.json'),report=JSON.parse(bytes);
    if(report.kicad_version!==version||report.source!==stem+'.kicad_pcb')throw Error('KiCad 来源不符');
    receipts.push({stem,pcb:hash(f.pcb),rule:hash(f.rule),report:hash(bytes)});
    const check=drillResults(report,list,f.pairs,control);
    check.forEach((result,j)=>{
      if(!control){
        const {a,b,...r}=list[j];
        matches.push({...r,pair:[a.id,b.id],uids:[a.uid,b.uid],sameNet:a.net===b.net,
          uuids:f.pairs[j],stem,probe:result});
      }else matches[j].control=result;
    });
  }
  rows.push(...matches);
}
const stats={version,total:rows.length,coincident:rows.filter(r=>r.probe.type==='holes_co_located').length,
  sameNet:rows.filter(r=>r.sameNet).length,positive:rows.filter(r=>r.probe.ok).length,negative:rows.filter(r=>r.control.ok).length};
writeFileSync(join(out,'summary.json'),JSON.stringify({stats,source:hash(input),receipts,reviews,rows},null,2));
console.log(stats);
if(stats.positive!==rows.length||stats.negative!==rows.length)process.exitCode=3;
