#!/usr/bin/env node
// 重复采集同源同版本但记录数有变化的板。不在旧采集目录中写入文件。
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import {compareRuns} from '../src/evidence/kicadStability.js';
const {values:opts}=parseArgs({options:{out:{type:'string'},repeat:{type:'string'},projects:{type:'string'},full:{type:'boolean'}}});
const repeat=Number(opts.repeat??3);
if(!opts.out||!Number.isInteger(repeat)||repeat<1)throw Error('请指定 --out 新目录，可选 --repeat 次数');
const root=resolve(import.meta.dirname,'..','out');
const out=resolve(opts.out);
const cli=process.env.KICAD_CLI||'kicad-cli';
const version=execFileSync(cli,['version'],{encoding:'utf8'}).trim();
const digest=b=>createHash('sha256').update(b).digest('hex');
const parse=file=>JSON.parse(readFileSync(file));
const rows=[];
const projects=opts.projects?parse(join(root,'../datasets/repeat-projects.json')):[];
if(opts.full && repeat<2)throw Error('完整复测需要至少两轮');
const args=['pcb','drc','--format','json','--units','mm','--severity-all',...(opts.full?['--all-track-errors']:[])];
function inspect(file,id,expected){
  const raw=readFileSync(file),d=JSON.parse(raw),hash=digest(raw);
  if((expected && hash!==expected)||d.kicad_version!==version||d.source!==id+'.kicad_pcb'||
     d.coordinate_units!=='mm'||!Array.isArray(d.violations)||!Array.isArray(d.unconnected_items)||
     !['error','warning'].every(s=>d.included_severities.includes(s)))throw Error('报告身份或字段不符 '+id);
  const items=d.violations.filter(v=>!v.excluded);
  const count=types=>items.filter(v=>types.includes(v.type)).length;
  return {total:d.violations.length,contact:count(['tracks_crossing','shorting_items']),clearance:count(['clearance']),
    unconnected:d.unconnected_items.length,sha256:hash};
}
const sig=s=>[s.total,s.contact,s.clearance,s.unconnected].join('/');
mkdirSync(out);
for(const dir of ['kicad-10','kicad-topology']){
  const [a,b]=['verify-v2','verify-v3'].map(k=>join(root,k,dir));
  const prev=parse(join(a,'summary.json')).results;
  for(const row of parse(join(b,'summary.json')).results.filter(r=>r.ok)){
    const {id,sha256}=row;
    const old=prev.find(x=>x.id===id&&x.ok);
    if(!/^(?:ext|probe)-[a-z0-9-]+$/.test(id)||!old||old.sha256!==sha256)throw Error('不可比样本 '+id);
    const bytes=readFileSync(join(b,id,id+'.kicad_pcb'));
    if(digest(bytes)!==sha256||digest(readFileSync(join(a,id,id+'.kicad_pcb')))!==sha256)throw Error('板文件变化 '+id);
    const history=[inspect(join(a,id,'drc.json'),id,old.drcSha256),inspect(join(b,id,'drc.json'),id,row.drcSha256)];
    if(sig(history[0])===sig(history[1]))continue;
    const config=projects.find(x=>x.id===id);
    let project=null;
    if(config){
      if(config.pcbSha256!==sha256||!['.pro','.kicad_pro'].includes(config.extension))throw Error('工程与板不匹配');
      project=readFileSync(join(opts.projects,id+config.extension));
      if(digest(project)!==config.sha256)throw Error('项目设置变化 '+id);
    }
    const runs=[],reports=[];
    for(let i=0;i<repeat;i++){
      const path=join(out,id+'-'+(i+1)),board=join(path,id+'.kicad_pcb'),file=join(path,'drc.json');
      mkdirSync(path);
      writeFileSync(board,bytes,{flag:'wx'});
      const settings=project?join(path,id+config.extension):null;
      if(settings)writeFileSync(settings,project,{flag:'wx'});
      execFileSync(cli,[...args,'--output',file,board],{timeout:120000});
      if(settings && digest(readFileSync(settings))!==config.sha256)throw Error('项目文件变化 '+id);
      reports.push(parse(file));
      if(digest(readFileSync(board))!==sha256)throw Error('板文件变化 '+id);
      runs.push(inspect(file,id));
    }
    const review=repeat>1?compareRuns(bytes.toString('utf8'),reports):null;
    rows.push({id,sha256,project:config,history,runs,review});
    console.log(id,...[...history,...runs].map(sig));
  }
}
writeFileSync(join(out,'summary.json'),JSON.stringify({version,repeat,args,rows},null,2)+'\n');
