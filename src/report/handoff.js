// 收集设计者意见。回执仅附在报告中，不进入任何判定或豁免逻辑。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonicalJson } from '../verdict/inputs.js';
import { PENDING, CLASS_LABELS } from '../verdict/categories.js';
import { contactLabels, reviewCounts } from '../verdict/contactRisks.js';
import { boardBBox, makeProjector } from './html.js';
import { renderSheet } from './handoffPage.js';

const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const placed = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const xy = p => placed(p) ? [p.x,p.y] : null;

function guidance(name) {
  if (/板框|板边/.test(name)) return '这些开口、分叉或切口是预留结构吗？请对照同版加工图，说明应保留的轮廓。';
  if (/覆铜|电层/.test(name)) return '哪些区域应当填铜，接哪个网络？请核对原工程重铺结果和最终制造层。';
  if (/文字|图片|字形/.test(name)) return '这些铜字或图形是否需要保留？请提供源字形或原图，确认所在层和极性。';
  if (/直线|走线/.test(name)) return '这些线段是否应独立出现在制造层？请对照同版源走线、线宽和导出设置。';
  if (/跨网|短路|接触|焊盘/.test(name)) return '这些连接是否有意保留？请对照原理图、封装和装配版本，指出允许连接的具体对象。';
  return '这项差异是否符合预期？请说明依据、需要修改的位置或缺少的资料。';
}

function questions(ir, report, conn, verdict) {
  const rows = [];
  function add(id,title,detail,points=[],state='待核',ask=guidance(title)) {
    rows.push({id,title,detail,ask,state,points:points.map(xy).filter(Boolean)});
  }
  if (report) {
    const prims = new Map(ir.prims.map(p=>[p.uid,p]));
    const byId = new Map(ir.prims.map(p=>[p.id,p]));
    for (const g of report.crossCheck?.ir?.padBridges ?? []) {
      const label = [g.ref,g.pin].filter(Boolean).join('.') || g.id;
      const neighbors = g.neighbors.map(p=>p.net+' · '+p.id+' · 层 '+p.layers.join('/'));
      add('pad-'+g.uid, label+' · 无网焊盘跨网', [g.id,...neighbors].join('\n'),[g],'跨网接触',
        '此焊盘是否应同时接触所列网络？若只有部分接触符合预期，请在备注中逐项说明。');
    }
    report.checks.forEach(({name,detail,ok},i)=>{
      if (ok===true) return;
      const points=[], lines=[detail];
      if (/直线|走线/.test(name)) {
        for (const t of report.trackLines?.missing ?? []) {
          const p=prims.get(t.uid)?.points?.[0];
          points.push(p);
          lines.push([t.id,t.net,'层 '+t.layer,xy(p)?.join(', ')].filter(Boolean).join(' · '));
        }
      }
      if (/未保存填充/.test(name)) for (const t of report.unfilled ?? []) {
        const p=byId.get(t.id);
        points.push(p?.poly?.[0] ?? p?.points?.[0]);
        lines.push([t.id,t.name,t.net,'层 '+t.layer].filter(Boolean).join(' · '));
      }
      add('check-'+i,name,lines.join('\n'),points,ok===false?'原始差异':'未裁定');
    });
  } else {
    (verdict?.items ?? []).forEach((v,i)=>{
      if (![...PENDING,'constraint-review','netlist-mismatch'].includes(v.cls)) return;
      const objects=[v.primA,v.primB].filter(Boolean).map(p=>[p.kind+' #'+p.uid,p.net].join(' '));
      add('drc-'+i,CLASS_LABELS[v.cls]+' · '+v.errorType,
        [v.rule,objects.join(' ↔ '),v.layers?.length?'层 '+v.layers.join('/'):'',v.evidence].filter(Boolean).join('\n'),
        PENDING.includes(v.cls)?[v.positionMm]:[]);
    });
    for (const [key,count] of Object.entries(reviewCounts(conn))) {
      if (count>0) add(key,contactLabels[key],count+' 项，详见同版连通报告 '+key+'。请注明具体对象编号。');
    }
    const outside=conn.contactReview?.rows?.filter(r=>r.outsideGraphic) ?? [];
    if (outside.length) add('outside','桥接图形外的焊盘接触',outside.length+' 对，详见连通报告 contactReview。');
    if (conn.summary.unrealized) add('unrealized','未参与连通重建的图元',conn.summary.unrealized+' 个图元未参与重建，请提供同版制造输出。');
  }
  return rows;
}

// 同一函数用于浏览器导入和离线回放。禁止串板、漏项、重复或任意决定。
export function validateReplies(data, expected) {
  if (data?.kind!==expected.kind || data.binding!==expected.binding ||
      !Array.isArray(data.answers) || data.answers.length!==expected.answers.length)
    throw Error('板号、版本、证据或问题数量不符，未导入意见。');
  const clean = (v,n) => {
    if (typeof v!=='string' || v.length>n) throw Error('回执文字格式或长度不符。');
    return v;
  };
  const reviewer=clean(data.reviewer,80);
  const answers=expected.answers.map(({id},i)=>{
    const a=data.answers[i];
    if (a?.id!==id || ![null,'intended','change','unsure'].includes(a.decision))
      throw Error('问题编号、顺序或决定无效。');
    return {id,decision:a.decision,note:clean(a.note,2000)};
  });
  return {kind:expected.kind,binding:expected.binding,reviewer,answers};
}

function locator(ir,rows) {
  const {bbox,outlinePolys}=boardBBox(ir);
  for (const {points} of rows) for (const [x,y] of points) {
    bbox.minX=Math.min(bbox.minX,x); bbox.maxX=Math.max(bbox.maxX,x);
    bbox.minY=Math.min(bbox.minY,y); bbox.maxY=Math.max(bbox.maxY,y);
  }
  const P=makeProjector(bbox,640,400,20,[ir.channel,ir.exportMeta?.channel].includes('kicad-offline'));
  function map(p) {
    const {x,y}=P(p);
    return [Math.round(x*10)/10,Math.round(y*10)/10];
  }
  for (const row of rows) row.dots=row.points.map(([x,y])=>map({x,y}));
  return {paths:outlinePolys.map(poly=>poly.filter(placed).map(map)),
    pads:ir.prims.filter(p=>['pad','via'].includes(p.kind)&&placed(p)).map(map)};
}

export function makeHandoff({ir,report,conn,verdict,manufacturingSha256,drc}, response) {
  const rows=questions(ir,report,conn,verdict);
  // 重复导入的采集时间不影响板数据。绑定原始输入与问题，排除人工意见。
  const {exportedAt,...board}=ir;
  const binding=hash({board,manufacturingSha256,drc,rows});
  const blank={kind:'copperledger-handoff-v1',binding,reviewer:'',
    answers:rows.map(({id})=>({id,decision:null,note:''}))};
  const receipt=response===undefined ? blank : validateReplies(response,blank);
  const count=d=>receipt.answers.filter(a=>a.decision===d).length;
  const summary={total:rows.length,pending:count(null),intended:count('intended'),
    change:count('change'),unsure:count('unsure'),receipt};
  const page={project:ir.project,uuid:ir.exportMeta?.docUuid ?? ir.uuid,
    source:report?'制造对账':verdict?'连通性与 DRC':'连通性',rows,receipt,map:locator(ir,rows)};
  return {summary,html:renderSheet(page,validateReplies)};
}

export function writeHandoff(input,path,replyFile) {
  const reply=replyFile ? JSON.parse(readFileSync(replyFile,'utf8').replace(/^\uFEFF/,'')) : undefined;
  const {summary,html}=makeHandoff(input,reply);
  if (path) {
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,html,'utf8');
  }
  return summary;
}
