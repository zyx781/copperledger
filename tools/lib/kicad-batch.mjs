import {readFileSync,writeFileSync,mkdirSync,existsSync,readdirSync,renameSync,rmSync} from 'node:fs';
import {resolve,join,basename} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {reviewKinds} from '../../src/verdict/kicadIntent.js';
import {kicadPcbToIr} from '../../src/ir/kicadpcb.js';
import {KICAD_CLEARANCE_TYPES} from '../../src/evidence/kicadDrc.js';
import {checkProjectSnapshot,drcArgs,projectSnapshot,resolveKicadCli,validateDrcReport} from './kicad-cli.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const read=f=>JSON.parse(readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const save=(f,d)=>writeFileSync(f,JSON.stringify(d,null,2)+'\n',{flag:'wx'});
const tool=resolve(import.meta.dirname,'../kicad-drc.mjs');

function compare(row,board,raw,proof,file) {
  const run=spawnSync(process.execPath,[tool,board,'--report',raw,'--receipt',proof,'--severity','all','--json',file],
    {encoding:'utf8',timeout:300000});
  if(run.error || run.status!==0) {
    if(run.status===2 && !kicadPcbToIr(readFileSync(board,'utf8')).ir.prims.length) {
      row.skip='没有可对照的铜图元。没进 IR，不是没有。';
      return;
    }
    throw Error(run.error?.message || run.stderr || '单板对账失败');
  }
  const {cmp,sweep,requiredMm,stats,conn}=read(file);
  row.requiredMm=requiredMm;
  row.reportLimits=cmp.reportLimits;
  row.pendingPour=cmp.pendingPour.length;
  row.multiNetGraphics=conn.summary.multiNetGraphics;
  row.unnamedPadContacts=conn.summary.unnamedPadContacts;
  row.splitPads=conn.summary.splitPads??0;
  row.padstackLinked=cmp.padstack.linked;
  row.contactReview=cmp.contactReview.counts;
  if(row.schematicNetConflicts!==cmp.schematicParity.netConflicts ||
      row.excludedSchematicNetConflicts!==cmp.schematicParity.excludedRows.length) {
    throw Error('原理图网络冲突数与原报告不符');
  }
  row.excludedContacts=cmp.contactExclusions.reported;
  row.excludedContactsUnlocated=cmp.contactExclusions.unlocated;
  row.bridgePadChecks=cmp.bridgePadChecks.length;
  row.outsideGraphic=cmp.bridgePadChecks.filter(p=>p.outsideGraphic).length;
  row.outsideGraphicMatched=cmp.bridgePadChecks.filter(p=>p.outsideGraphic && p.matched).length;
  row.bridgePadMatched=cmp.bridgePadChecks.filter(p=>p.matched).length;
  const {pairs,contact,clearance,uuid,position,ambiguous}=cmp.footprintCopper;
  row.footprintCopper={pairs,contact,clearance,uuid,position,ambiguous};
  row.unresolved=sweep.counts.unresolved;
  row.coverage={realized:sweep.stats.realized,unrealized:sweep.stats.unrealized,
    pads:stats.pads,padsModeled:stats.padsModeled,unresolvedPrims:sweep.stats.unresolvedPrims};
  row.unmatched=0;
  for(const key of ['contact','clearance']) {
    const {onlyKiCad,onlyOurs,...axis}=cmp[key];
    delete axis.axis;
    row[key]={...axis,onlyKiCad:onlyKiCad.length,onlyOurs:onlyOurs.length};
    row.unmatched+=axis.kicad+axis.ours-2*axis.matched;
  }
  row.compared=true;
}

function summarize(results,collectOnly) {
  const raw=results.filter(r=>r.collected);
  const checked=results.filter(r=>r.compared);
  const sum=key=>raw.reduce((n,r)=>n+r[key],0);
  const stats={selected:results.length,collected:raw.length,completed:results.filter(r=>r.ok).length,
    skipped:results.filter(r=>r.skip).length,failed:results.filter(r=>r.error).length,
    versions:[...new Set(raw.map(r=>r.version))],violations:sum('violations'),errors:sum('errors'),
    warnings:sum('warnings'),exclusions:sum('exclusions'),unconnected:sum('unconnected'),
    schematicNetConflicts:sum('schematicNetConflicts'),excludedSchematicNetConflicts:sum('excludedSchematicNetConflicts')};
  if(!collectOnly) {
    stats.compared=checked.length;
    stats.limited=checked.filter(r=>r.reportLimits.length>0).length;
    stats.pendingPour=checked.reduce((n,r)=>n+r.pendingPour,0);
    stats.multiNetGraphics=checked.reduce((n,r)=>n+r.multiNetGraphics,0);
    stats.unnamedPadContacts=checked.reduce((n,r)=>n+r.unnamedPadContacts,0);
    stats.splitPads=checked.reduce((n,r)=>n+r.splitPads,0);
    stats.padstackInvalid=sum('padstackInvalid');
    stats.padstackLinked=checked.reduce((n,r)=>n+r.padstackLinked,0);
    stats.outsideGraphic=checked.reduce((n,r)=>n+r.outsideGraphic,0);
    stats.outsideGraphicMatched=checked.reduce((n,r)=>n+r.outsideGraphicMatched,0);
    stats.uncomparedWithFindings=results.filter(r=>r.uncomparedInScope>0).length;
    stats.footprintCopper=Object.fromEntries(['pairs','contact','clearance','uuid','position','ambiguous']
      .map(k=>[k,checked.reduce((n,r)=>n+r.footprintCopper[k],0)]));
    stats.excludedContacts=checked.reduce((n,r)=>n+r.excludedContacts,0);
    stats.excludedContactsUnlocated=checked.reduce((n,r)=>n+r.excludedContactsUnlocated,0);
    stats.bridgePadChecks=checked.reduce((n,r)=>n+r.bridgePadChecks,0);
    stats.bridgePadMatched=checked.reduce((n,r)=>n+r.bridgePadMatched,0);
    stats.contactReview=Object.fromEntries(['total',...reviewKinds]
      .map(k=>[k,checked.reduce((n,r)=>n+r.contactReview[k],0)]));
    stats.withDifferences=checked.filter(r=>r.unmatched>0).length;
    for(const key of ['contact','clearance']) {
      stats[key]=Object.fromEntries(['kicad','ours','matched','onlyKiCad','onlyOurs','ourWithoutUuid',
        'kicadUnpaired','rescuedByPos','uuidEvidenceConflicts','repeatedAfterMatch'].map(k=>[k,checked.reduce((n,r)=>n+r[key][k],0)]));
    }
  }
  return stats;
}

export function runBatch({sources,cache,out,subset=false,replay=false,collectOnly=false,allTracks=false,failOnMismatch=false}) {
  if(!sources.length || new Set(sources.map(s=>s.id)).size!==sources.length ||
    sources.some(s=>!/^(?:kicad|ext|probe)-[a-z0-9-]+$/.test(s.id) || !/^[0-9a-f]{64}$/.test(s.sha256))) {
    throw Error('清单无效');
  }
  if(!replay && existsSync(out) && readdirSync(out).length) throw Error('采集需要空目录，复算请指定 --replay');
  if(replay && !existsSync(out)) throw Error('回放目录不存在');
  const cli=replay?null:resolveKicadCli();
  const version=replay?null:execFileSync(cli,['version'],{encoding:'utf8',timeout:30000}).trim();
  const args=drcArgs('all',allTracks);
  const results=[], staged=[], nonce=randomUUID();
  mkdirSync(out,{recursive:true});
  for(const {id,sha256} of sources) {
    const row={id,sha256,ok:false};
    results.push(row);
    const dir=join(out,id),board=join(dir,id+'.kicad_pcb'),raw=join(dir,'drc.json'),proof=join(dir,'receipt.json');
    try {
      // 旧版从未为 ext-hall 保存板或报告。只承认清单中已钉住的空文件哈希。
      if(id==='ext-hall' && replay && !existsSync(dir) &&
        sha256==='3e491cd8085eff0d6c95f0a11a135421cbcfce4c5620e6356c3896e122f1772b') {
        row.skip='空文件对照，旧版未采集'; continue;
      }
      const bytes=readFileSync(replay?board:join(cache,basename(board)));
      if(hash(bytes)!==sha256) throw Error('输入哈希不符');
      if(!replay) {
        mkdirSync(dir);
        writeFileSync(board,bytes,{flag:'wx'});
      }
      if(id==='ext-hall' && /^\(kicad_pcb\s+\(version \d+\)\s+\(generator [^)]+\)\s+\(generator_version [^)]+\)\s*\)$/.test(bytes.toString().trim())) {
        row.skip='空文件对照，无待测图元'; continue;
      }
      if(!replay) {
        const snapshot=projectSnapshot(board);
        const run=spawnSync(cli,[...args,'--output',raw,board],{encoding:'utf8',timeout:120000});
        if(run.error || run.status!==0) throw Error(run.error?.message || run.stderr || run.stdout || 'CLI 失败');
        if(hash(readFileSync(board))!==sha256) throw Error('临时输入变化');
        checkProjectSnapshot(board,snapshot);
        save(proof,{id,sha256,version,...snapshot,at:new Date().toISOString(),args,
          drcSha256:hash(readFileSync(raw)),log:[run.stdout,run.stderr].join('\n').trim()});
      }
      const p=read(proof),drc=read(raw);
      if(p.id!==id || p.sha256!==sha256 || hash(readFileSync(raw))!==p.drcSha256 ||
        !p.version || p.version!==drc.kicad_version || JSON.stringify(p.args)!==JSON.stringify(args)) {
        throw Error('采集凭据与输入、版本、报告哈希或采集参数不符');
      }
      if(p.schematic!==undefined) throw Error('批量归档不接受额外的原理图凭据，需用单板命令回放');
      checkProjectSnapshot(board,p);
      const parsed=validateDrcReport(drc,basename(board));
      if(parsed.units!=='mm' || !parsed.includedSeverities.includes('warning')) throw Error('缺少毫米单位或警告范围');
      const excluded=v=>v.excluded||v.severity==='exclusion';
      // 一致性判词属于原生报告，即使该板没有可比铜图元也要计入。
      row.padstackInvalid=parsed.violations.filter(v=>!excluded(v)&&v.type==='padstack_invalid').length;
      const conflicts=parsed.schematicParity.filter(v=>v.type==='net_conflict');
      row.excludedSchematicNetConflicts=conflicts.filter(excluded).length;
      row.schematicNetConflicts=conflicts.length-row.excludedSchematicNetConflicts;
      Object.assign(row,{collected:true,version:p.version,violations:parsed.violations.length,unconnected:parsed.unconnected.length,
        exclusions:parsed.violations.filter(excluded).length,errors:parsed.violations.filter(v=>v.severity==='error'&&!excluded(v)).length,
        warnings:parsed.violations.filter(v=>v.severity==='warning'&&!excluded(v)).length,drcSha256:p.drcSha256});
      if(!collectOnly) {
        const tmp=join(dir,'.cl-'+nonce+'.json');
        staged.push([tmp,join(dir,'comparison.json')]);
        compare(row,board,raw,proof,tmp);
        if(row.skip) {
          row.uncomparedInScope=parsed.violations.filter(v=>!excluded(v)&&KICAD_CLEARANCE_TYPES.has(v.type)).length;
          if(row.schematicNetConflicts)row.skip+=`原生报告有 ${row.schematicNetConflicts} 条未排除的原理图网络冲突。`;
          if(row.uncomparedInScope)row.skip+=`原生报告有 ${row.uncomparedInScope} 条有效接触或间距判词未对照。`;
        }
      }
      row.ok=!row.skip;
    }catch(e){row.error=e.message.trim().slice(0,600);}
    finally{console.log(id,row.error || row.skip || row.violations+' 条 / 未连接 '+row.unconnected);}
  }
  const stats=summarize(results,collectOnly);
  // 非严格模式仍可查阅部分结果。严格门禁优先报告未完整检查，不以分歧数代替覆盖范围。
  const incomplete=!stats.completed || stats.versions.length!==1 || stats.failed>0 ||
    (failOnMismatch && (stats.limited>0 || stats.uncomparedWithFindings>0 || stats.pendingPour>0 || stats.multiNetGraphics>0 || stats.unnamedPadContacts>0 || stats.splitPads>0 || stats.padstackInvalid>0 || stats.schematicNetConflicts>0));
  // 先完成整批验证。回放失败不覆盖原先的逐板数据或汇总。
  const name=(collectOnly?'collection':'summary')+(subset?'-'+hash(sources.map(s=>s.id).join('/')).slice(0,12):'');
  const failedReplay=replay && incomplete;
  const file=join(out,failedReplay?'failed-'+nonce+'.json':name+'.json');
  for(const [tmp,dest] of staged) {
    if(!existsSync(tmp)) continue;
    if(failedReplay) rmSync(tmp);
    else renameSync(tmp,dest);
  }
  const pending=join(out,'.cl-'+nonce+'.json');
  save(pending,{stats,args,results});
  renameSync(pending,file);
  return {stats,file,exitCode:incomplete?3:failOnMismatch && stats.withDifferences?1:0};
}
