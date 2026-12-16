#!/usr/bin/env node
// 对同板嘉立创实测中的可投影异网间距逐对复算。每个样本另跑移开第二个图元的负对照。
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import {loadReview,hash} from './lib/board-review.mjs';
import {classifyViolations} from '../src/verdict/classify.js';
import {clearanceFixture,clearanceOutcome} from '../src/evidence/clearanceFixture.js';
const {values:opts}=parseArgs({options:{out:{type:'string'},matrix:{type:'string'},'first':{type:'boolean'}}});
const root=resolve(import.meta.dirname,'..');
const cli=process.env.KICAD_CLI||'kicad-cli';
const version=execFileSync(cli,['version'],{encoding:'utf8'}).trim();
const matrix=JSON.parse(readFileSync(opts.matrix??join(root,'out/wide/matrix.json')));
if(!opts.out)throw Error('请指定新的 --out 目录');
const out=resolve(opts.out);
mkdirSync(out);
const rows=[], skipped=[];
outer:for(const run of matrix.runs){
  if(run.reason || !run.count)continue;
  const {board:ir,drc}=loadReview(root,run);
  const seen=new Set(), items=classifyViolations(ir,drc).items;
  for(const [i,v] of items.entries()){
    if(v.cls!=='real-clearance')continue;
    const pair=[v.primA.uid,v.primB.uid].sort((a,b)=>a-b);
    const key=[...pair,v.requiredMm].join('/');
    const info={id:run.id,uuid:run.uuid,index:i,pair,jlcVersion:run.version,drcSha256:run.drcSha256,
      required:v.requiredMm,jlc:v.engineActualMm,local:v.measuredMm,candidates:v.association?.accepted,
      sourceIds:v.association?.sourceIds,basis:v.association?.basis,geometricCandidates:v.association?.geometricCandidates};
    if(seen.has(key)){skipped.push({...info,reason:'重复代表对'});continue;}
    seen.add(key);
    const row={...info,ok:false};
    rows.push(row);
    try{
      if(info.candidates!==1 || !Number.isFinite(info.local))throw Error('候选不唯一或没有可核算的距离');
      const a=ir.prims.find(p=>p.uid===v.primA.uid),b=ir.prims.find(p=>p.uid===v.primB.uid);
      for(const control of [false,true]){
        const stem=run.id+'-'+i+(control?'-control':'');
        const base=join(out,stem);
        const pcb=clearanceFixture(a,b,v.requiredMm,control);
        writeFileSync(base+'.kicad_pcb',pcb);
        writeFileSync(base+'.kicad_pro',JSON.stringify({net_settings:{classes:[{name:'Default',clearance:v.requiredMm}]}}));
        writeFileSync(base+'.kicad_dru','(version 1)\n(rule "CL-gap" (constraint clearance (min '+v.requiredMm+'mm)))\n');
        execFileSync(cli,['pcb','drc','--format','json','--units','mm','--severity-all','--output',base+'.json',base+'.kicad_pcb'],
          {encoding:'utf8',timeout:90000,stdio:['ignore','pipe','pipe']});
        const bytes=readFileSync(base+'.json'), report=JSON.parse(bytes);
        if(report.kicad_version!==version || report.source!==stem+'.kicad_pcb')throw Error('报告来源不符');
        row[control?'control':'probe']={...clearanceOutcome(report,v.requiredMm,control),stem,pcbSha256:hash(pcb),reportSha256:hash(bytes)};
      }
      row.ok=row.probe.consistent && row.control.consistent && Number.isFinite(v.engineActualMm) &&
        Math.abs(row.probe.actual-v.engineActualMm)<=0.0001 && Math.abs(row.probe.actual-v.measuredMm)<=0.0001;
    }catch(e){row.error=e.message.slice(0,450);}
    console.log(run.id,i,row.ok,row.probe?.description,row.error??'');
    if(opts.first)break outer;
  }
}
const stats={version,partial:!!opts.first,unique:rows.length,consistent:rows.filter(r=>r.ok).length,
  uniqueAssociation:rows.filter(r=>r.candidates===1).length,duplicates:skipped.length};
writeFileSync(join(out,'summary.json'),JSON.stringify({stats,rows,skipped},null,2));
console.log(stats);
if(!rows.length || rows.some(r=>!r.ok))process.exitCode=3;
