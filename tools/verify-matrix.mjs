#!/usr/bin/env node
// 复核本次独立采集和两份扫描，不改动源工程及历史报告。
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { checkEngineResult } from './lib/engine-results.mjs';
import { classifyViolations } from '../src/verdict/classify.js';
import { validateIR } from '../src/ir/schema.js';

const root=resolve(import.meta.dirname,'..');
const read = file => readFileSync(join(root,file));
const json = file => JSON.parse(read(file));
const hash = file => createHash('sha256').update(read(file)).digest('hex');
const out = file => join(root,'out/wide',file);
const emit = (name,data) => writeFileSync(out(name), JSON.stringify(data,null,2)+'\n');
const latest = '4.1.128.eafc08c8';
const groups = [
  ['原清单','engine-4.1.128',json('offline-drc-bundle/board-list.json').boards.map(x=>x.id)],
  ['跨版本','wide-engine-4.1.128',['jlc-ra6e2','oshwhub-sample5', ...[2,3,5,6,7,13].map(n=>'oshwhub-b'+n)]],
  ['另版','alternate-4.1.128',['oshwhub-sample3','oshwhub-tspi3m']],
];
const alternate = {'oshwhub-sample3':'4021b9e545806a0a','oshwhub-tspi3m':'35086b7d90787675'};
const source = new Map(), digests = new Set(), scans = [], runs = [];
for (const [file,cache,scan] of [['manifest','datasets/cache','scan'],['extended','out/wide/cache','extended']]) {
  const manifest = 'datasets/'+file+'.json';
  const list = json(manifest).sources;
  const result = json('out/wide/'+scan+'.json');
  assert.equal(result.corpus.manifest,manifest);
  assert.deepEqual(result.results.map(x=>x.id),list.map(x=>x.id));
  for (const [i,s] of list.entries()) {
    assert.match(s.id,/^[a-z0-9_-]+$/i);
    assert.ok(!source.has(s.id) && !digests.has(s.sha256),'重复输入 '+s.id);
    assert.equal(hash(cache+'/'+s.id+'.'+s.format),s.sha256,s.id);
    source.set(s.id,s);
    digests.add(s.sha256);
    const r=result.results[i];
    if (r.prims && file==='extended') {
      assert.equal(r.sha256,s.sha256);
      assert.ok(r.power,'缺少电源筛查 '+s.id);
    }
    const status=r.error?'失败':r.notApplicable?'不适用':r.sweepSkip?'跳过间距':'已扫描';
    if (status==='已扫描') {
      assert.ok(r.prims>0 && Number.isFinite(r.geometryContacts.contact));
      assert.ok(r.designIntent.splitsInRouted<=r.designIntent.routedPourFreeNets);
    }
    scans.push({id:s.id,name:s.note?.split('——')[0] || s.id, family:s.family, status,sha256:s.sha256,
      layers:r.copperLayers,prims:r.prims,contacts:r.geometryContacts?.contact,
      routed:r.designIntent?.routedPourFreeNets,split:r.designIntent?.splitsInRouted,
      padCoverage:r.import?.padCoverage,power:r.power?.reviews,reason:r.error||r.notApplicable||r.sweepSkip});
  }
}
const receipt=json('out/engine-4.1.128/receipt.json');
const signatures = drc=>drc.violations.map(v=>JSON.stringify([v.errorType,v.ruleName,v.position?.x,v.position?.y])).sort();
for (const [group,path,ids] of groups) {
  const dir='out/'+path+'/';
  const logs=read(dir+'_batch-log.jsonl').toString().trim().split(/\r?\n/).map(line=>JSON.parse(line));
  for (const id of ids) {
    const entry=logs.findLast(x=>x.id===id);
    const irFile=dir+id+'.ir.json', ir=json(irFile);
    const uuid=ir.exportMeta.docUuid;
    assert.ok(uuid && !validateIR(ir).length,id);
    if (group==='另版') assert.equal(uuid,alternate[id]);
    else assert.equal(hash(irFile),hash('datasets/engine-drc/'+id+'.ir.json'),id);
    const item={group,id,uuid,irSha256:hash(irFile),sourceSha256:source.get(id).sha256,version:entry?.clientVersion};
    runs.push(item);
    if (entry?.status!=='ok' || entry.exit!==0) {
      item.reason=entry?.stderrTail || '未采集';
      continue;
    }
    assert.equal(entry.clientVersion,latest);
    const file=dir+id+'.drc.json',drc=json(file);
    const count=checkEngineResult(drc,uuid);
    assert.equal(count,entry.total);
    const v=classifyViolations(ir,drc);
    assert.equal(v.items.length,count);
    const sha=hash(file);
    if (group==='原清单') {
      const proof=receipt.results.find(x=>x.id===id)?.proof;
      assert.equal(proof?.drcSha256,sha);
      assert.equal(proof.irSha256,item.irSha256);
      assert.equal(proof.epro2Sha256,item.sourceSha256);
    }
    Object.assign(item,{count,counts:v.counts,real:v.realCount,unresolved:v.counts.unexplained,
      state:drc.drcState,drcSha256:sha,at:entry.at,report:'../'+path+'/'+id+'.drc.json'});
    if (group==='跨版本') {
      const old=json('datasets/engine-drc/'+id+'.drc.json');
      item.archiveCount=checkEngineResult(old,uuid);
      item.sameLocations=JSON.stringify(signatures(old))===JSON.stringify(signatures(drc));
    }
    if (group==='跨版本') emit(id+'.verdict.json',v);
  }
}
const total = (rows,key)=>rows.reduce((n,r)=>n+(r[key]??0),0);
const done = scans.filter(x=>x.status==='已扫描');
const stats = {inputs:scans.length,scanned:done.length,notApplicable:scans.filter(s=>s.status==='不适用').length,
  prims:total(done,'prims'),partialPads:done.filter(x=>x.padCoverage!=null && x.padCoverage<1).length,
  routed:total(done,'routed'),split:total(done,'split'),
  groups:groups.map(([group])=>{
    const all=runs.filter(r=>r.group===group),good=all.filter(r=>!r.reason);
    return {group,planned:all.length,done:good.length,count:total(good,'count'),real:total(good,'real'),
      unresolved:total(good,'unresolved'),sameLocations:good.filter(x=>x.sameLocations).length};
  })};
emit('matrix.json',{stats,runs,scans});
console.log(JSON.stringify(stats,null,2));
const esc = x => String(x??'—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const cells = row=>row.map(x=>'<td>'+esc(x)+'</td>').join('');
const table = (head,body)=>'<div class="scroll"><table><thead><tr>'+head.split(' ').map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+body.join('')+'</tbody></table></div>';
const runsTable = table('批次 工程 文档UUID 采集条数 几何违规 未裁定 旧版对照 原始报告', runs.map(r=>'<tr>'+cells([r.group,r.id,r.uuid,r.count,r.real,r.unresolved,
  r.archiveCount==null?'—':r.archiveCount+' 条 / '+(r.sameLocations?'位置一致':'需复核')])+
  (r.reason?'<td class="bad" title="'+esc(r.reason).replaceAll('"','&quot;')+'">未采集</td>':'<td><a href="'+r.report+'">DRC</a></td>')+'</tr>'));
const rows = table('来源 工程 文件ID 状态 铜层 图元 已布通网 分歧 接触对 焊盘覆盖 电源项', scans.slice().reverse().map(s=>
  '<tr>'+cells([s.family,s.name,s.id,s.status,s.layers,s.prims,s.routed,s.split,s.contacts,s.padCoverage==null?null:(s.padCoverage*100).toFixed(2)+'%',s.power])+'</tr>'));
writeFileSync(out('index.html'),`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CopperLedger 跨板验证</title><style>
body{margin:0;background:#f3f6f7;color:#112f40;font:15px/1.65 system-ui,sans-serif}main{max-width:1320px;margin:auto;padding:24px 4vw}
header{background:#102c3e;color:white;padding:24px 30px;border-radius:14px}small,a{color:#04766e}header small{color:#81e0c6;letter-spacing:2px}
h1{margin:8px 0;font-size:28px}h2{margin:32px 0 4px}p{margin:6px 0 14px}input{font:inherit;padding:8px 14px;margin:14px 0;border:1px solid #86a6b1;border-radius:7px;width:min(400px,84%)}
.scroll{overflow:auto;max-height:65vh;border-radius:10px;border:1px solid #d5dfe4}table{width:100%;font-size:14px;border-collapse:collapse;background:white}td,th{text-align:left;padding:9px 11px;border-bottom:1px solid #e2ebee;white-space:nowrap}th{position:sticky;top:0;background:#dae8ec}td:nth-child(2){white-space:normal;min-width:170px;max-width:300px}tr:hover{background:#e5f5ef}.bad{color:#a02f21}
</style><main><header><small>COPPERLEDGER · 2026.12.15</small><h1>跨板验证报告</h1>
${stats.inputs} 份文件　 /　 ${stats.scanned} 份完成扫描　 /　 ${stats.notApplicable} 份不适用　 /　 ${stats.prims.toLocaleString('en')} 个图元</header>
<input type="search" id="q" placeholder="筛选工程、板号、来源或状态" aria-label="筛选工程">　<a href="matrix.json">核验明细</a>　<a href="extended.md">扩展扫描</a>　<a href="scan.md">原集扫描</a>
<h2>嘉立创 EDA 专业版 4.1.128</h2>
<p>${stats.groups.map(g=>g.group+' '+g.done+'/'+g.planned+'，采集 '+g.count+' 条').join('　·　')}。另版单列。旧版对照仅比较规则、类型与坐标的多重集合，包含两版均为零条的情况。</p>
${runsTable}
<p>采集完成仅表示取得同板报告。未裁定需复核，网表和连通类另列在核验明细中。原清单两项的目标 UUID 未出现在客户端，另版不能代替原板。</p>
<h2>优先复查</h2><p>${stats.routed} 个无需覆铜的已布通网络中有 ${stats.split} 个拆分分歧。按工程核对缺失的焊盘、连接方式和原始网表。</p>
${table('文件ID 可比网络 拆分分歧 焊盘覆盖',done.filter(s=>s.split>0).sort((a,b)=>b.split-a.split).map(s=>'<tr>'+cells([s.id,s.routed,s.split,s.padCoverage==null?null:(s.padCoverage*100).toFixed(2)+'%'])+'</tr>'))}
<h2>文件级扫描</h2><p>有 ${stats.partialPads} 份焊盘覆盖不完整。已布通网只统计无需覆铜的网，接触对及电源项均供复核。横线表示未检查或无数据。含同系列设计、演示和边界测试文件。</p>
${rows}<p>来源、提交版本及文件哈希见两个样本清单。新取的 KiCad 板使用 CopperLedger 解析与几何复算，未跑 KiCad 官方 DRC。</p></main>
<script>document.querySelector('#q').oninput=e=>{for(const tr of document.querySelectorAll('tbody tr'))tr.hidden=!tr.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase())}</script></html>`);
if (stats.scanned+stats.notApplicable!==stats.inputs || runs.some(r=>r.reason)) process.exitCode=3;
