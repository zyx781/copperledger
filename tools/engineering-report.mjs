#!/usr/bin/env node
// 只汇总已验证的本地批次。缺失章节或输入不一致时保留旧报告。
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {powerSamples} from '../src/web/power-samples.js';
const root=resolve(import.meta.dirname,'..');
const base=join(root,'out/verify-v3');
const read=file=>JSON.parse(readFileSync(join(base,file)));
const b=read('bindings/summary.json'), d=read('dual/summary.json'),h=read('drills-final/summary.json');
function verify(path,sha){
  if(!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)?$/.test(path)||path.includes('..')||
     createHash('sha256').update(readFileSync(join(base,path))).digest('hex')!==sha)throw Error('证据摘要不符 '+path);
}
for(const row of d.rows)for(const f of [row.probe,row.control])if(f){
  verify('dual/'+f.stem+'.json',f.reportSha256);
  verify('dual/'+f.stem+'.kicad_pcb',f.pcbSha256);
}
for(const f of h.receipts){
  verify('drills-final/'+f.stem+'.json',f.report);
  verify('drills-final/'+f.stem+'.kicad_dru',f.rule);
  verify('drills-final/'+f.stem+'.kicad_pcb',f.pcb);
}
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function link(path,name){
  if(!/^[a-zA-Z0-9_./-]+$/.test(path)||path.startsWith('/')||path.includes('..')||!existsSync(join(base,path)))throw Error('缺少证据 '+path);
  return '<a href="'+path+'">'+esc(name)+'</a>';
}
const sheets=['kicad-10','kicad-topology'].flatMap(dir=>read(dir+'/summary.json').results.map(r=>({...r,dir})));
const k=sheets.filter(r=>r.ok);
if(!b.rows.length || b.rows.some(r=>r.error) || !d.rows.length || d.stats.partial ||
   !k.length || sheets.some(r=>!r.ok&&!r.skip))throw Error('采集不完整，请先复核批次');
const sources=['manifest','extended','topology'].flatMap(file=>JSON.parse(readFileSync(join(root,'datasets',file+'.json'))).sources);
const check=(id,hash)=>{if(!hash||sources.find(s=>s.id===id)?.sha256!==hash)throw Error('来源不一致 '+id);};
for(const r of [...sheets,...b.rows])check(r.id,r.sha256);
if(!h.rows.length||!h.reviews.length||h.stats.total!==h.rows.length||h.stats.version!==d.stats.version||
   h.rows.some(r=>!r.probe?.ok||!r.control?.ok)||h.stats.positive!==h.rows.length||h.stats.negative!==h.rows.length)
  throw Error('缺少孔间距报告或引擎版本不同');
for(const r of k){
  verify(r.dir+'/'+r.id+'/drc.json',r.drcSha256);
  verify(r.dir+'/'+r.id+'/'+r.id+'.kicad_pcb',r.sha256);
}
const drifts=[];
for(const dir of ['kicad-10','kicad-topology']){
  const old=join(root,'out/verify-v2',dir,'summary.json');
  if(!existsSync(old))continue;
  const previous=JSON.parse(readFileSync(old)).results;
  for(const row of k.filter(r=>r.dir===dir)){
    const v=previous.find(x=>x.id===row.id&&x.ok&&x.version===row.version&&x.sha256===row.sha256);
    if(!v)continue;
    const changes=['violations','unconnected','contact','clearance'].map((key,i)=>{
      const from=i<2?v[key]:v[key].kicad,to=i<2?row[key]:row[key].kicad;
      return from===to?'':['总数','未连接','接触','间距'][i]+' '+from+' → '+to;
    }).filter(Boolean);
    if(changes.length)drifts.push(row.id+'　'+changes.join('，'));
  }
}
const power=powerSamples(root).map(({id})=>{
  const r=read('power/'+id+'-power.json');
  if(r.source.id!==id)throw Error('功率级报告混入其他板');
  check(id,r.source.hash);
  return r;
});
if(!power.length)throw Error('缺少电源样本');
const sum=(rows,fn)=>rows.reduce((n,r)=>n+fn(r),0);
const nf=n=>n.toLocaleString('en-US');
const s=b.stats;
const changed=b.rows.filter(r=>r.current);
const stages=power.flatMap(p=>p.topology.stages);
const byType=['Buck','Boost','Buck-Boost'].map(t=>t+' '+stages.filter(z=>z.type===t).length).join('　');
function table(headers,rows){
  return '<div class="scroll"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
const flag=n=>n?'<b>'+nf(n)+'</b>':'0';
const pair=p=>[p.kicad,p.ours,p.matched].join(' / ');
const bindings=table(['原始工程','原焊盘','现焊盘','增加','封装过孔','未建模','空网名','重复 ID','遮挡后恢复','未裁定前 → 后'],
  b.rows.toSorted((a,b)=>b.recovered-a.recovered).map(r=>[
    r.recovered||r.duplicatePads||r.control||r.vias||r.current||r.missing?link('bindings/'+r.id+'.associations.json',r.id):esc(r.id),
    r.before,r.after,r.recovered,r.vias,flag(r.missing),flag(r.unknown),flag(r.duplicatePads),r.control?r.control.matched+' / '+r.control.masked:'—',
    r.current?r.previous.unexplained+' → '+r.current.unexplained:'—']));
const topo=table(['工程与报告','功率级候选','待核对','关键支路举例'],
  power.map(({source:p,topology:t})=>[link('power/'+p.id+'-power.html',p.name),
    t.stages.map(z=>esc(z.ref+' · '+z.type+(t.stages.filter(x=>x.ref===z.ref).length>1?' · '+z.id:''))).join('<br>')||'—',flag(t.pending.length),
    t.stages.flatMap(z=>z.loops.map(l=>esc(z.ref+'　'+l.text))).join('<br>')||esc(t.pending[0]?.reason??'—')]));
const local=table(['嘉立创判词序号（从 0 起）','要求 mm','嘉立创 mm','本地 mm','KiCad mm','几何候选 → 复核后','对照相关项','结果'],
  d.rows.map(r=>[esc(r.id+' #'+r.index),r.required,r.jlc,r.local,
    r.probe?link('dual/'+r.probe.stem+'.json',r.probe.actual):'—',(r.geometricCandidates??r.candidates)+' → '+r.candidates,
    r.control?link('dual/'+r.control.stem+'.json',r.control.related):'—',r.ok?'复现':'待查']));
const native=table(['KiCad 原报表','错误','警告','未连接','接触','间距','对账'],
  k.map(r=>[link(r.dir+'/'+r.id+'/drc.json',r.id),r.errors,r.warnings,flag(r.unconnected),pair(r.contact),pair(r.clearance),
    link(r.dir+'/'+r.id+'/comparison.json','明细')]));
const jlc=table(['同板原始 IR','批次','记录','确认违规','孔间距','未裁定','差分 / 长度','网表'],
  h.reviews.map(r=>[link('drills-final/'+r.stem+'.verdict.json',r.id),esc(r.group),r.count,r.real,
    r.counts['hole-spacing'],flag(r.counts.unexplained),flag(r.counts['constraint-review']),flag(r.counts['netlist-mismatch'])]));
const pins=changed.flatMap(r=>r.unboundGroups.map(g=>({idBoard:r.id,...g}))).sort((a,b)=>b.count-a.count);
const groups=table(['工程','器件 / 实例','空网名焊盘','涉及的判词数'],pins.map(g=>[
  link('bindings/'+g.idBoard+'.verdict.json',g.idBoard),esc(g.ref+' / '+g.id),g.pins,g.count]));
const repeats=existsSync(join(base,'repeat/summary.json'))?read('repeat/summary.json'):null;
let repeatHtml='';
if(repeats){
  const lines=[];
  for(const row of repeats.rows){
    const current=k.find(v=>v.id===row.id && v.sha256===row.sha256 && v.version===repeats.version);
    if(!current || current.drcSha256!==row.history[1].sha256 || row.runs.length!==repeats.repeat)
      throw Error('复测来源与本轮不一致 '+row.id);
    const values=row.runs.map((r,i)=>{
      const stem='repeat/'+row.id+'-'+(i+1)+'/';
      verify(stem+row.id+'.kicad_pcb',row.sha256);
      verify(stem+'drc.json',r.sha256);
      return link(stem+'drc.json',[r.total,r.contact,r.clearance,r.unconnected].join('/'));
    });
    lines.push(esc(row.id)+'　'+values.join('　'));
  }
  repeatHtml='<p>'+link('repeat/summary.json','追加复测 '+repeats.repeat+' 轮')+
    '　每轮按总数 / 接触 / 间距 / 未连接列出，点击数字可读原始报告。<br>'+lines.join('<br>')+'</p>';
}
const body=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CopperLedger · 多板复核</title>
<style>
*{box-sizing:border-box}body{max-width:1180px;margin:auto;color:#183248;background:#f3f6f8;font:15px/1.7 "Segoe UI","Microsoft YaHei",sans-serif;padding:30px 3% 60px}
h1{font-size:clamp(26px,4vw,38px);line-height:1.3;margin:10px 0 20px}h2{font-size:21px;line-height:1.5;margin:6px 0}
nav{display:flex;gap:10px;flex-wrap:wrap}nav a{padding:7px 14px;border:1px solid #c7d7e1;border-radius:8px;background:#fff}
section{background:white;border-radius:14px;margin-top:24px;padding:clamp(14px,2vw,26px);border:1px solid #dbe4eb}p{color:#43596a}
.scroll{overflow:auto}table{width:100%;font-size:14px;border-collapse:collapse;white-space:nowrap;font-variant-numeric:tabular-nums}
td,th{padding:10px;text-align:left;border-bottom:1px solid #e3eaed}th{background:#e9f2f5}tr:hover{background:#f2fafa}b{color:#994c11}
a,strong{color:#006b66}a{text-underline-offset:4px}small{font-weight:bold;letter-spacing:.12em;color:#577282}
@media print{body{padding:0;background:white}nav{display:none}table{white-space:normal;font-size:10px}td,th{padding:3px}tr{break-inside:avoid}}
</style>
<small>COPPERLEDGER　 /　 ENGINEERING REVIEW</small><h1>多板复核与证据对照</h1>
<nav><a href="#holes">钻孔 · ${h.rows.length} 对</a><a href="#issues">未决问题</a><a href="#power">功率级 · ${power.length} 板</a><a href="#dual">局部间距 · ${d.rows.length} 对</a><a href="#native">KiCad · ${k.length} 板</a><a href="#binding">封装关联 · ${s.completed} 项</a></nav>
<p>各组样本有重叠。点击工程名查看逐板报告或原始记录。数值仅对应本次文件与规则。</p>
<section id="power"><h2>${stages.length} 个功率级候选　·　${byType}</h2>
<p>按电感实例区分通道，位号可重复。同网电容只举一个代表。另有 ${sum(power,p=>p.topology.pending.length)} 个电感待核对。推断来自焊盘网名，尚未证明走线实际闭合、器件方向或开关时序。</p>${topo}</section>
<section id="dual"><h2>局部间距复现 ${d.stats.consistent} / ${d.rows.length}　·　唯一定位 ${d.stats.uniqueAssociation} 对</h2>
<p>嘉立创 DRC 与 KiCad ${esc(d.stats.version)}。同一层上的代表图元按原尺寸投影，平移 10 mm 另跑对照。已去除 ${d.stats.duplicates} 条重复代表对。多个候选时，距离复现仍无法确认原始对象身份。此处只核对局部几何。${link('dual/summary.json','查看详细记录')}</p>${local}</section>
<section id="holes"><h2>钻孔复现 ${h.stats.positive} / ${h.stats.total}　·　负对照 ${h.stats.negative} / ${h.stats.total}</h2>
<p>用原孔径、位移和同网关系重建。其中 ${h.stats.sameNet} 对同网，${h.stats.coincident} 对中心重合。KiCad 按警告记录，按两个过孔的 UUID 对照，孔距与铜间距分别计数。负对照平移 5 mm。${link('drills-final/summary.json','逐对数据')}　${h.receipts.map(r=>link('drills-final/'+r.stem+'.json',r.stem)).join('　')}</p>${jlc}</section>
<section id="issues"><h2>待核查　·　${sum(h.reviews,r=>r.counts.unexplained)} 条几何判词，${s.missing} 条未建模绑定</h2>
<p>上表按嘉立创已采集的 ${h.reviews.length} 份报告统计。差分对、长度限制和网表单列。下表列出补全封装后，有原始对象编号可追溯的空网名焊盘。多器件涉及同一记录时有重叠，点击工程查看 unboundGroups 中的引脚与判词索引。</p>${groups}
<p>${b.rows.filter(r=>r.missing).map(r=>link('bindings/'+r.id+'.associations.json',r.id)+'　'+Object.entries(r.missingReasons).map(([key,count])=>esc(({'missing-component':'缺器件实例','zero-annulus':'孔径等于外径','absent-local-pad':'定制封装缺少焊盘'}[key]??key)+' '+count+' 条')).join('，')).join('<br>')}</p></section>
<section id="native"><h2>KiCad 原生检查　·　${nf(sum(k,r=>r.violations))} 条报告记录，另有 ${sum(k,r=>r.unconnected)} 条未连接</h2>
<p>只加载单个 PCB 文件，缺少项目规则与原库。错误、警告可能包括环境差异。跳过 ${sheets.length-k.length} 个空白对照。接触和间距均按「KiCad / 本地 / UUID 精确配对」显示，本地间距假设为 0.2 mm。分歧需按规则、图元覆盖和版本继续核查。</p>${drifts.length?'<p>相同文件及 KiCad 版本在两批采集中的计数变化<br>'+drifts.map(esc).join('<br>')+'</p>':''}${repeatHtml}${native}</section>
<section id="binding"><h2>补回 ${nf(s.recovered)} 个焊盘　·　${s.missing} 条绑定待核</h2>
<p>${s.improved} 个工程补齐了部分或全部封装，实例化焊盘从 ${nf(s.before)} 增至 ${nf(s.after)}。${nf(s.total+s.vias)} 条绑定中，另有 ${s.vias} 个封装过孔按通孔建模。空网名仅统计已建模的焊盘。
${s.netlist?s.netlist+' 份同板网表确认 '+s.confirmed+' 条，新增网名 '+s.filled+' 条。遮挡试验将 '+s.control.vias+' 个封装过孔单列，在内存中隐藏 '+s.control.masked+' 条已知网名，恢复 '+s.control.matched+' 条，错误 '+s.control.wrong+' 条，未补 '+s.control.missing+' 条。':'本批没有附带网表。'}
${changed.length} 份同板 DRC 用本版规则核对，关联封装前后未裁定总数为 ${sum(changed,r=>r.previous.unexplained)} → ${sum(changed,r=>r.current.unexplained)}。破折号表示未复算。${link('bindings/summary.json','查看批次摘要')}</p>${bindings}</section></html>`;
writeFileSync(join(base,'index.html'),body);
console.log('out/verify-v3/index.html',power.length,d.rows.length,k.length,b.rows.length);
