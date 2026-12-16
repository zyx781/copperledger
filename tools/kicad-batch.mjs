#!/usr/bin/env node
// 固定清单采集或原样回放。每份输入复制到独立目录，防止意外读取同名项目规则。
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join,basename} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {parseKiCadDrcReport} from '../src/evidence/kicadDrc.js';

const root=resolve(import.meta.dirname,'..');
const {values:a}=parseArgs({options:{out:{type:'string'},replay:{type:'boolean'},topology:{type:'boolean'},'collect-only':{type:'boolean'}}});
if(!a.out || (a.replay && a['collect-only'])) throw new Error('用法 node tools/kicad-batch.mjs --out DIR [--collect-only | --replay]');
const out=resolve(a.out);
const hash=b=>createHash('sha256').update(b).digest('hex');
const read=f=>JSON.parse(readFileSync(f));
const save=(f,d)=>writeFileSync(f,JSON.stringify(d,null,2)+'\n');
const cli=process.env.KICAD_CLI || 'kicad-cli';
const version=a.replay ? null : execFileSync(cli,['version'],{encoding:'utf8'}).trim();
const sources=read(join(root,a.topology?'datasets/topology.json':'datasets/extended.json')).sources;
if (!sources.length || new Set(sources.map(s=>s.id)).size!==sources.length) throw new Error('扩展清单错误');
mkdirSync(out,{recursive:true});
const results=[];
for(const s of sources) {
  const {id,sha256}=s;
  if(!/^(?:ext|probe)-[a-z0-9-]+$/.test(id)) throw new Error('无效样本 ID');
  const row={id,sha256,ok:false};
  results.push(row);
  try {
    const bytes=readFileSync(join(root,a.topology?'out/verify-v2/topology':'out/wide/cache',id+'.kicad_pcb'));
    if(hash(bytes)!==sha256) throw new Error('输入哈希不符');
    if(id==='ext-hall' && bytes.toString().trim().match(/^\(kicad_pcb\s+\(version \d+\)\s+\(generator [^)]+\)\s+\(generator_version [^)]+\)\s*\)$/)) {
      row.skip='空文件对照，无待测图元'; continue;
    }
    const dir=join(out,id), board=join(dir,id+'.kicad_pcb'), raw=join(dir,'drc.json'), proof=join(dir,'receipt.json');
    if(!a.replay) {
      if(existsSync(dir)) throw new Error('采集目录已存在，选择新目录或 --replay');
      mkdirSync(dir);
      writeFileSync(board,bytes,{flag:'wx'});
      const args=['pcb','drc','--format','json','--units','mm','--severity-all','--output',raw,board];
      const run=spawnSync(cli,args,{encoding:'utf8',timeout:120000});
      if(run.error || run.status!==0) throw new Error(run.error?.message || run.stderr || 'CLI 失败');
      if(hash(readFileSync(board))!==sha256) throw new Error('临时输入变化');
      save(proof,{id,sha256,version,at:new Date().toISOString(),args:args.slice(0,-3),
        drcSha256:hash(readFileSync(raw)),log:[run.stdout,run.stderr].join('\n').trim()});
    }
    const p=read(proof), drc=read(raw), parsed=parseKiCadDrcReport(drc);
    if(p.id!==id || p.sha256!==sha256 || hash(readFileSync(board))!==sha256 || hash(readFileSync(raw))!==p.drcSha256 ||
       !p.version || p.version!==parsed.kicadVersion || basename(parsed.source)!==basename(board) ||
       drc.coordinate_units!=='mm' || !Array.isArray(drc.unconnected_items) ||
       parsed.unknown.some(x=>x!=='缺 type') || !parsed.includedSeverities.includes('error')) throw new Error('引擎报告与输入、版本或字段不符');
    Object.assign(row,{version:p.version,violations:parsed.violations.length,unconnected:parsed.unconnected.length,
      exclusions:parsed.violations.filter(v=>v.excluded).length,errors:parsed.violations.filter(v=>v.severity==='error'&&!v.excluded).length,
      warnings:parsed.violations.filter(v=>v.severity==='warning'&&!v.excluded).length,drcSha256:p.drcSha256});
    if(!a['collect-only']){
      const file=join(dir,'comparison.json');
      execFileSync(process.execPath,[join(root,'tools/kicad-drc.mjs'),board,'--report',raw,'--json',file],
        {encoding:'utf8',timeout:300000,stdio:['ignore','pipe','pipe']});
      const {cmp}=read(file);
      for (const key of ['contact','clearance']) {
        const {kicad,ours,matched,ourWithoutUuid,kicadUnpaired,rescuedByPos}=cmp[key];
        row[key]={kicad,ours,matched,ourWithoutUuid,kicadUnpaired,rescuedByPos};
      }
    }
    row.ok=true;
  }catch(e){row.error=e.message.slice(0,500);}
  console.log(id,row.ok ? row.violations+' 条 / 未连接 '+row.unconnected : row.error);
}
const good=results.filter(r=>r.ok);
const sum=key=>good.reduce((n,r)=>n+r[key],0);
const stats={selected:sources.length,completed:good.length,skipped:results.filter(r=>r.skip).length,versions:[...new Set(good.map(r=>r.version))],
  violations:sum('violations'),errors:sum('errors'),warnings:sum('warnings'),exclusions:sum('exclusions'),unconnected:sum('unconnected')};
save(join(out,a['collect-only']?'collection.json':'summary.json'),{stats,results});
console.log(stats);
if(!good.length || stats.versions.length!==1 || results.some(r=>!r.ok&&!r.skip))process.exitCode=3;
