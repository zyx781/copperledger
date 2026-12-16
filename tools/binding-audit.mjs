#!/usr/bin/env node
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {readProjectFile,indexDocs} from '../src/ir/project.js';
import {pickBoardDoc} from '../src/ir/pcbdoc.js';
import {linkedBoard,associateBoard} from '../src/ir/associate.js';
import {keyedId} from '../src/ir/epru.js';
import {validateIR} from '../src/ir/schema.js';
import {classifyViolations} from '../src/verdict/classify.js';
import {checkEngineResult} from './lib/engine-results.mjs';

const root=resolve(import.meta.dirname,'..');
const read=f=>JSON.parse(readFileSync(f));
const {values:opts}=parseArgs({options:{out:{type:'string'}}});
const dir=opts.out?resolve(opts.out):join(root,'out/verify-v3/bindings');
mkdirSync(dir,{recursive:true});
const rows=[];
const sources=read(join(root,'datasets/manifest.json')).sources.filter(s=>s.format==='epro2');
// 只在内存中遮掉本来有网名的引脚，与真实缺失分栏统计。
function maskedControl(doc,docs,proof,sha256) {
  const expected=new Map();
  const records=doc.records.map((r,i)=>{
    if(r.hdr.type!=='PAD_NET'||!r.body.padNet)return r;
    const k=keyedId(r.hdr.id);
    if(!k || k.length<4 || String(k[2]??'')==='')return r;
    expected.set(i,r.body.padNet);
    return {...r,body:{...r.body,padNet:''}};
  });
  const result=associateBoard({...doc,records},docs,{proof,sourceSha256:sha256});
  let matched=0,wrong=0,vias=0;
  const viaRecords=new Set(result.doc.componentVias.map(v=>v.record));
  for(const [i,name] of expected){
    if(viaRecords.has(records[i])){vias++;continue;}
    const actual=result.doc.records[i].body.padNet;
    if(actual===name)matched++;
    else if(actual)wrong++;
  }
  return {masked:expected.size-vias,matched,wrong,missing:expected.size-vias-matched-wrong,vias};
}
for(const {id,sha256} of sources){
  const r={id,sha256};
  rows.push(r);
  try {
    const file=join(root,'datasets/cache',id+'.epro2');
    if(createHash('sha256').update(readFileSync(file)).digest('hex')!==sha256)throw Error('输入哈希不符');
    const proj=readProjectFile(file);
    const original=read(join(root,'datasets/engine-drc',id+'.ir.json'));
    const uuid=original.exportMeta?.docUuid;
    if(!uuid)throw Error('没有原始板号');
    const doc=pickBoardDoc(proj.docs,uuid);
    if(!doc || doc.uuid!==uuid) throw Error('未找到同一 PCB');
    const proofPath=join(root,'out/verify-v2',id+'-net.json');
    const proof=existsSync(proofPath)?read(proofPath):null;
    if(proof)r.control=maskedControl(doc,proj.docs,proof,sha256);
    const {board,meta}=linkedBoard(doc,proj.docs,indexDocs(proj.docs).map,{project:proj.title,proof,sourceSha256:sha256});
    if(validateIR(board).length)throw Error('关联后 IR 无效');
    const a=meta.associations;
    const before=original.exportMeta.instance.padInstances, after=meta.instance.padInstances;
    const recovered=a.recovered.reduce((s,x)=>s+x.pads,0)+a.remapped.length;
    if(before+recovered!==after || original.exportMeta.instance.padBindings!==meta.instance.padBindings+a.vias.length ||
       board.prims.filter(p=>p.kind==='via'&&p.raw?.component).length!==a.vias.length ||
       board.prims.filter(p=>p.raw?.footprintSource).length!==recovered ||
       a.unresolved.length!==meta.instance.padBindings-after)throw Error('原始与补全后的焊盘数不能对齐');
    // 同一个物理焊盘可能带多行不同编号，按绑定多重集合核对，避免 Map 覆盖同 ID。
    const originalBindings=b=>b.prims.filter(p=>p.kind==='pad'&&p.raw?.component && !p.raw.footprintSource)
      .map(p=>JSON.stringify([p.id,p.padNumber,p.raw.netSource?'':p.net])).sort();
    if(JSON.stringify(originalBindings(original))!==JSON.stringify(originalBindings(board)))throw Error('原绑定多重集合发生变化');
    r.exceptions={};
    for(const x of a.exceptions)r.exceptions[x.kind]=(r.exceptions[x.kind]??0)+1;
    r.unaccounted=a.unresolved.length-a.exceptions.length;
    r.requireReview=a.exceptions.filter(x=>x.requiresReview).length;
    r.duplicatePads=a.duplicatePads.length;
    r.remapped=a.remapped.length;
    r.missingReasons={};
    for(const x of a.unresolved)r.missingReasons[x.reason]=(r.missingReasons[x.reason]??0)+1;
    Object.assign(r,{uuid,before,after,vias:a.vias.length,total:meta.instance.padBindings,components:a.recovered.length,recovered,
      unknown:meta.instance.padInstanceNoNet,missing:meta.instance.padBindings-after,confirmed:a.confirmed,filled:a.filled.length,conflicts:a.conflicts.length});
    if(recovered || proof || a.duplicatePads.length || a.vias.length || r.missing){
      writeFileSync(join(dir,id+'.associations.json'),JSON.stringify(a,null,2));
      const reportFile=join(root,'out/engine-4.1.128',id+'.drc.json');
      if(existsSync(reportFile)){
        const drc=read(reportFile);
        checkEngineResult(drc,uuid);
        r.previous=classifyViolations(original,drc).counts;
        const result=classifyViolations(board,drc);
        r.current=result.counts;
        r.unboundGroups=result.unboundGroups.map(g=>({ref:g.ref,id:g.id,pins:g.pins.length,count:g.count}));
        writeFileSync(join(dir,id+'.verdict.json'),JSON.stringify(result,null,2));
      }
    }
    console.log(id,before,'->',after,'/',r.total);
  }catch(e){r.error=e.message;console.error(id,e.message);}
}
const ok=rows.filter(r=>!r.error);
const stats={selected:rows.length,completed:ok.length,improved:ok.filter(r=>r.recovered).length,
  incomplete:ok.filter(r=>r.missing).length,netlist:ok.filter(r=>r.control).length};
for(const k of ['components','before','after','remapped','vias','total','recovered','missing','confirmed','filled','conflicts','duplicatePads','unaccounted','requireReview'])stats[k]=ok.reduce((n,r)=>n+r[k],0);
stats.control={};
for(const k of ['masked','matched','wrong','missing','vias'])stats.control[k]=ok.reduce((n,r)=>n+(r.control?.[k]??0),0);
writeFileSync(join(dir,'summary.json'),JSON.stringify({stats,rows},null,2));
console.log(stats);
if(!ok.length||ok.length!==sources.length||stats.control.wrong)process.exitCode=3;
