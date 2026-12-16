#!/usr/bin/env node
// 在 F135 存档上核验逐条增量，任何源记录、板号或 KiCad 复测明细变化都必须重新对照。
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {hash} from './lib/board-review.mjs';
import {compareRuns,inspectDifferences} from '../src/evidence/kicadStability.js';

const root=resolve(import.meta.dirname,'../out/verify-v4');
const bytes=p=>readFileSync(join(root,p));
const read=p=>JSON.parse(bytes(p));
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const link=(p,label)=>{
  if(!/^[\w./-]+$/.test(p)||p.includes('..')||p.startsWith('/')||!existsSync(join(root,p)))throw Error('缺少文件 '+p);
  return '<a href="'+p+'">'+esc(label)+'</a>';
};
const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.map(h=>'<th>'+h+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const old=read('../verify-v3/drills-final/summary.json'),now=read('verified/summary.json');
const binding=read('bindings/summary.json'),contacts=read('contact-final/summary.json');
const clearance=read('clearance/summary.json');
const native=['repeat-a','repeat-b'].map(dir=>({dir,...read(dir+'/summary.json')}));
assert.equal(old.source,now.source);
assert.equal(now.source,hash(bytes('../wide/matrix.json')));
const stems=set=>set.reviews.map(x=>x.stem).sort();
assert.deepEqual(stems(now),stems(old));
assert.equal(new Set(stems(now)).size,now.reviews.length);
assert.equal(contacts.stats.version,now.stats.version);
assert.equal(clearance.stats.version,now.stats.version);
assert.equal(clearance.stats.partial,false);
assert.ok(clearance.rows.length>0 && clearance.rows.every(row=>row.ok));
for(const row of clearance.rows){
  for(const test of [row.probe,row.control]){
    assert.equal(hash(bytes('clearance/'+test.stem+'.json')),test.reportSha256);
    assert.equal(hash(bytes('clearance/'+test.stem+'.kicad_pcb')),test.pcbSha256);
  }
}
assert.ok(now.rows.length>0 && now.rows.every(r=>r.probe.ok && r.control.ok));
assert.ok(now.reviews.some(r=>r.id===contacts.stats.id && r.drcSha256===contacts.drc && r.sourceSha256===contacts.source));
assert.ok(now.reviews.length>0 && binding.stats.completed===binding.stats.selected && binding.stats.completed>0);
const changes=[], reasons={}, detail=[], exceptions=[];
let total=0, reviewed=0, matching=0, pending=0;
for(const row of now.reviews){
  assert.ok(row.refreshed && old.reviews.some(x=>x.stem===row.stem && x.drcSha256===row.drcSha256));
  const previous=read('../verify-v3/drills-final/'+row.stem+'.verdict.json').items;
  const path='verified/'+row.stem+'.verdict.json';
  const result=read(path),items=result.items;
  assert.deepEqual(result.counts,row.counts);
  assert.equal(previous.length,items.length);
  assert.equal(items.length,row.count);
  assert.equal(items.length,Object.values(result.counts).reduce((a,b)=>a+b,0));
  total+=items.length;
  const prior=reviewed;
  for(const [i,item] of items.entries()){
    if(previous[i].cls!=='unexplained'){
      assert.equal(item.cls,previous[i].cls,'旧判词变化 '+row.id+' #'+i);
      continue;
    }
    const g=item.geometry;
    assert.ok(g?.verifiedBelowLimit && Number.isFinite(item.measuredMm),'缺少复核 '+row.id+' #'+i);
    assert.ok(item.cls==='real-clearance'||item.cls==='spacing-review');
    if(g.matched)matching++;
    reasons[g.reason]=(reasons[g.reason]??0)+1;
    reviewed++;
    if(item.cls==='spacing-review')pending++;
    if(item.cls==='real-clearance'||!g.matched)
      changes.push([link(path,row.id+' #'+i),esc(item.primA.id+' × '+item.primB.id),item.requiredMm,item.measuredMm.toFixed(7),
        item.engineActualMm,esc(item.evidence)]);
  }
  if(row.id===contacts.stats.id)assert.deepEqual(result.bridges,contacts.bridges);
  if(prior<reviewed)detail.push([link(path,row.id),reviewed-prior,result.counts['spacing-review'],result.bridges.length]);
}
for(const row of binding.rows.filter(r=>r.missing)){
  const path='bindings/'+row.id+'.associations.json',a=read(path);
  assert.equal(a.exceptions.length,row.missing);
  for(const e of a.exceptions)exceptions.push([link(path,row.id),esc(e.ref||e.id),esc(e.num),esc(e.net||'—'),
    esc({'orphan-binding':'缺器件实例','library-only':'仅原库有此焊盘','mechanical-hole':'机械孔 Ø '+e.diameter?.toFixed(4)+' mm'}[e.kind]),
    e.requiresReview?'需要原始设计确认':'不生成导电图元']);
}
assert.equal(exceptions.length,binding.stats.missing);
for(const [dir,set] of [['verified',now],['contact-final',contacts]]){
  for(const f of set.receipts){
    const path=dir+'/'+f.stem;
    assert.equal(hash(bytes(path+'.json')),f.report);
    assert.equal(hash(bytes(path+'.kicad_pcb')),f.pcb);
    if(f.rule)assert.equal(hash(bytes(path+'.kicad_dru')),f.rule);
  }
}
assert.ok(contacts.tests.length>0 && contacts.tests.every(t=>t.positive&&t.negative));
assert.equal(contacts.tests.length,contacts.stats.contacts);
const groups=contacts.bridges.map(b=>[esc(b.ref),esc(b.pad),esc(b.nets.join(' · ')),b.contacts.length,
  esc(b.contacts.map(c=>'#'+c.index+' '+c.id).join(' / '))]);
const [left,right]=native;
assert.equal(left.version,right.version);
assert.deepEqual(left.args,right.args);
assert.ok(left.args.includes('--all-track-errors'));
assert.equal(left.rows.length,right.rows.length);
assert.ok(left.rows.length>0 && left.repeat>=2 && right.repeat>=2);
assert.equal(left.version,now.stats.version);
const repeats=left.rows.map(r=>{
  let board;
  const all=[];
  const copies=native.map(set=>{
    const row=set.rows.find(x=>x.id===r.id);
    assert.equal(row.sha256,r.sha256);
    assert.deepEqual(row.project,r.project);
    assert.equal(row.runs.length,set.repeat);
    const reports=row.runs.map((run,i)=>{
      const stem=set.dir+'/'+row.id+'-'+(i+1)+'/';
      board=bytes(stem+row.id+'.kicad_pcb');
      assert.equal(hash(board),r.sha256);
      if(r.project)assert.equal(hash(bytes(stem+row.id+r.project.extension)),r.project.sha256);
      const raw=bytes(stem+'drc.json');
      assert.equal(hash(raw),run.sha256);
      const report=JSON.parse(raw);
      assert.equal(report.violations.length,run.total);
      assert.equal(report.unconnected_items.length,run.unconnected);
      assert.equal(report.source,row.id+'.kicad_pcb');
      assert.equal(report.kicad_version,set.version);
      return report;
    });
    assert.deepEqual(compareRuns(board.toString('utf8'),reports),row.review);
    all.push(...reports);
    return row;
  });
  const raw=copies.flatMap(q=>q.runs.map(x=>x.total));
  const unionSame=copies.every(x=>x.review.unionSha256===r.review.unionSha256);
  // 两批内部都稳定、批与批之间类型不同的对象也要纳入差异。
  const text=board.toString('utf8'),combined=compareRuns(text,all);
  const geometry=inspectDifferences(text,combined.differences).map((g,i)=>{
    const {refs,byRun}=combined.differences[i];
    return {...g,refs,observed:byRun.filter(list=>list.length).length,types:[...new Set(byRun.flat().map(x=>x.type))]};
  });
  return {id:r.id,geometry,range:[Math.min(...raw),Math.max(...raw)],common:combined.common,
    union:combined.union,unionSha256:combined.unionSha256,unionSame,same:combined.identical,
    perBatch:copies.map(c=>c.review.differences.length),positionGroups:r.review.positionGroups};
});
const batch=repeats.map(r=>[esc(r.id),r.range.join('–'),r.common,r.union,r.unionSame?'一致':'不一致',r.same? '一致':'有波动',
  r.perBatch.join(' / '),r.positionGroups]);
const geometryRows=repeats.flatMap(r=>r.geometry.map(g=>{
  const label={overlap:'铜面重叠',tangent:'边界相切',gap:'间隔 '+g.gapMm+' mm',unresolved:'无法唯一定位'}[g.status];
  const note=g.tie?'，涉及网络桥，需核对连接意图':'';
  return '<li>'+esc([r.id,...(g.names??[]),label+note,g.observed+' 轮检出',g.types.join(' / ')].join(' · '))+'</li>';
}));
const summary={total,reviewed,matching,reasons,pending,
  boards:now.reviews.length,confirmed:now.reviews.reduce((n,r)=>n+r.real,0),drills:now.stats,clearance:clearance.stats,
  bindings:binding.stats,contacts:contacts.stats,repeats,version:now.stats.version,repeatCount:native.reduce((n,s)=>n+s.repeat,0)};
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CopperLedger · 逐板复查</title><style>
body{background:#eff4f6;color:#183544;max-width:1190px;margin:auto;padding:3vw;font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif}
section,details{background:white;border:1px solid #d1dfe4;border-radius:12px;margin:20px 0;padding:18px 24px}
h1,h2{line-height:1.4;margin:8px 0}h2{font-size:21px}a,strong,small{color:#00665e}a{text-underline-offset:4px}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:8px 10px;text-align:left;border-bottom:1px solid #e2eaed}th{background:#e9f3f5}
td:not(:last-child),th{white-space:nowrap}.scroll{overflow:auto}summary{font-weight:bold;cursor:pointer}nav{display:flex;flex-wrap:wrap;gap:18px}
</style><small>COPPERLEDGER　/　F136–F139</small><h1>封装、净距与重复检测</h1>
<nav><a href="#pairs">间距复核</a><a href="#runs">KiCad 复测</a><a href="#bridges">多网接触</a><a href="#pins">绑定例外</a></nav>
<section id="pairs"><h2>复算 ${reviewed} 条，${matching} 条距离与归档报告吻合</h2>
<p>共 ${summary.boards} 份同板报告、${total} 条记录，已确认 ${summary.confirmed} 条几何违规。新确认 ${reasons.rule} 条铜到槽孔间距不足。仍有 <strong>${summary.pending} 条需人工复核</strong>，含网络身份 ${reasons['net-identity']+reasons['multiple-nets']} 条、板框与开槽 ${reasons['outline-slot']} 条、精度分歧 ${reasons.precision} 条。明细索引从 0 开始，单位 mm。</p>
${table(['板与记录','对象编号','限值','本地净距','引擎净距','证据'],changes)}
<details><summary>查看 ${detail.length} 张板的原始判词索引</summary>${table(['工程','复算','待复核','多网焊盘'],detail)}</details></section>
<section id="runs"><h2>KiCad ${left.version} · 每板 ${summary.repeatCount} 轮</h2>
<p>两批按对象和规则组对照。旧板的临时 UUID 由坐标和描述辅助匹配。间距与短路互换按同一对象对分组，原类型仍保留在差异表。并集相同不代表每轮原始判词一致。</p>
${table(['工程','单次条数','每轮均有','全部并集','两批并集','逐条判词','波动组 A / B','位置辅助组'],batch)}
<p>${link('repeat-a/summary.json','A 批逐轮索引')}　${link('repeat-b/summary.json','B 批逐轮索引')}　ext-r5 使用配套工程规则。ext-evb 使用旧版文件，KiCad 报告填充策略转换警告。</p>
<details id="geometry"><summary>核对 ${geometryRows.length} 组波动对象的同层几何</summary>
<p>按两批差异的并集列出。封装铜线仅用于测距，不据此分配网络。相切以 0.00000001 mm 为计算容差。</p>
<ul>${geometryRows.join('')}</ul></details></section>
<section id="bridges"><h2>${groups.length} 个空网名焊盘接触多个已命名网络</h2>
<p>${link('contact-final/summary.json','KiCad 局部接触复核')} · 固定测试网后复现 ${contacts.stats.positive} 处，移开焊盘后 ${contacts.stats.negative} 处对应告警消失。只核实几何接触，未据此回填引脚网络。</p>
${table(['器件','脚号','接触网络','处数','原始判词及对象'],groups)}</section>
<details id="pins"><summary>${exceptions.length} 条绑定例外，其中 ${binding.stats.requireReview} 条需原设计确认</summary>
<p>无器件记录时无法恢复位姿。定制封装缺失焊盘时保留原库编号。孔径等于外径时仅保留孔位和孔径。</p>
${table(['工程','器件或 ID','引脚','网名','证据','处理'],exceptions)}</details></html>`;
writeFileSync(join(root,'summary.json'),JSON.stringify(summary,null,2)+'\n');
writeFileSync(join(root,'index.html'),html);
console.log(total,reviewed,matching,pending,repeats.map(x=>x.id+' '+x.unionSame));
if(repeats.some(x=>!x.unionSame))process.exitCode=3;
