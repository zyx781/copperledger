import { poly, realizePrim } from '../verdict/shapes.js';

const LABELS = {netTie:'网络桥内',tieNeighbor:'网络桥外',ncPad:'同脚号 NC',unknown:'无充分线索'};
const layer = n => n===1?'F.Cu':n===2?'B.Cu':n>100?'In'+(n-100)+'.Cu':'层 '+n;
const mm = n => Number.isFinite(n) ? +n.toFixed(6) : '—';
const point = p => mm(p.x)+','+mm(p.y);

function draw(s) {
  if (s.type==='outline') return `<polygon points="${s.pts.map(point).join(' ')}" fill="${s.filled?'currentColor':'none'}" fill-rule="evenodd" stroke="currentColor" stroke-width="${mm(s.width)}" stroke-linejoin="round"/>`;
  if (s.type==='circle') return `<circle cx="${mm(s.c.x)}" cy="${mm(s.c.y)}" r="${mm(s.r)}"/>`;
  if (s.type==='capsule') return `<line x1="${mm(s.a.x)}" y1="${mm(s.a.y)}" x2="${mm(s.b.x)}" y2="${mm(s.b.y)}" stroke="currentColor" stroke-width="${mm(2*s.r)}" stroke-linecap="round"/>`;
  const rings=s.type==='poly'?[s.pts]:[...s.shells,...s.holes];
  return '<path fill-rule="evenodd" d="'+rings.map(ps=>'M'+ps.map(point).join('L')+'Z').join('')+'"/>';
}

// 直接使用判定器实化的形状，不能用中心距或包围盒冒充铜。仅画所列对象。
// 大覆铜整片可能有数万点，不能把同一片在几十行内反复铺开。
export function contactSvg(ir, a, b, extra=[], budget=2600) {
  if (!a || !b || !Array.isArray(ir.copperLayers)) return '';
  const groups=[a,b,...extra].map(p=>{
    if (p?.kind!=='fp_poly') return realizePrim(p,ir.copperLayers).shapes;
    // 用 SVG 圆角描边表示同一组线帽，避免把 n 条边重复展开为 n 个胶囊。
    const {points:pts,filled,width}=p;
    if (!Array.isArray(pts) || pts.length<3 || !Number.isFinite(width)) return [];
    const {minX,minY,maxX,maxY}=poly(pts).bbox, d=width/2;
    return [{type:'outline',pts,filled,width,bbox:{minX:minX-d,minY:minY-d,maxX:maxX+d,maxY:maxY+d}}];
  });
  if (groups.some(g=>!g.length)) return '';
  const all=groups.flat();
  let cost=0,x=Infinity,y=Infinity,X=-Infinity,Y=-Infinity;
  for (const s of all) {
    cost+=s.pts?.length ?? (s.shells?[...s.shells,...s.holes].reduce((n,ps)=>n+ps.length,0):2);
    if (cost>budget) return '';
    x=Math.min(x,s.bbox.minX); y=Math.min(y,s.bbox.minY);
    X=Math.max(X,s.bbox.maxX); Y=Math.max(Y,s.bbox.maxY);
  }
  const focus=a.kind==='pour' && b.kind!=='pour' ? groups[1] : b.kind==='pour' && a.kind!=='pour' ? groups[0] : null;
  if (focus) {
    x=Math.min(...focus.map(s=>s.bbox.minX)); X=Math.max(...focus.map(s=>s.bbox.maxX));
    y=Math.min(...focus.map(s=>s.bbox.minY)); Y=Math.max(...focus.map(s=>s.bbox.maxY));
  }
  const pad=Math.max(X-x,Y-y)*(focus?0.42:0.10);
  if (!(pad>0) || !Number.isFinite(pad)) return '';
  const view=[x-pad,y-pad,X-x+2*pad,Y-y+2*pad].map(mm).join(' ');
  const paint=(parts,color,opacity)=>`<g fill="${color}" color="${color}" opacity="${opacity}">${parts.map(draw).join('')}</g>`;
  return `<svg role="img" aria-label="局部铜形对照" xmlns="http://www.w3.org/2000/svg" width="166" height="92" viewBox="${view}" style="background:#f5f8fa;border-radius:8px;height:92px;overflow:hidden;isolation:isolate">
    ${groups.slice(2).map(g=>paint(g,'#886abb',0.45)).join('')}
    ${paint(groups[1],'#db6d19',0.72)}${paint(groups[0],'#087580',0.76)}</svg>`;
}

export function contactPanels(ir,conn,esc) {
  const rows=conn?.contactReview?.rows ?? [];
  const arts=ir.footprintContacts?.graphics ?? [];
  const pending=conn?.pourInteraction?.pendingPairs ?? [];
  if (!rows.length && !arts.length && !pending.length) return '';
  const prims=new Map([...ir.prims,...(ir.reviewLines??[]),...(ir.reviewPolygons??[])].map(p=>[p.uid,p]));
  const name=p=>{
    if (!p) return '对象缺失';
    const ref=[p.raw?.designator,p.padNumber].filter(Boolean).join('.');
    const pos=p.points?.[0]??p.poly?.[0]??p;
    return esc((ref||p.kind)+' #'+p.uid+' · '+(p.net||'无网名'))+
      '<br><span class="mono muted">'+esc(point(pos))+' mm</span>';
  };
  const render=(a,b,title,layers,note,extra=[],budget)=>{
    const svg=contactSvg(ir,a,b,extra,budget);
    return `<tr><td>${svg||'详见 IR'}</td><td>${esc(title)}<br>${esc(layers.map(layer).join(' / '))}</td>
      <td>${name(a)}</td><td>${name(b)}</td><td>${esc(note)}</td></tr>`;
  };
  const section=(label,count,contents,info)=>count?`<section><details open><summary>${label}（${count} 对）</summary>
    <p class="note">${info} ${count>60?'仅列前 60 对，完整明细见 JSON。':''}局部图按原坐标绘制所列铜形，未扣钻孔。坐标为中心或起点。</p>
    <div style="overflow-x:auto"><table><thead><tr><th>局部铜形</th><th>复核线索与层</th>
    <th style="color:#087580">对象 A</th><th style="color:#aa4b0b">对象 B</th><th>核对项</th></tr></thead>
    <tbody>${contents}</tbody></table></div></details></section>`:'';
  const detail=rows.slice(0,60).map(r=>{
    const a=prims.get(r.aUid),b=prims.get(r.bUid);
    const common=r.layers??(ir.copperLayers??[]).filter(l=>[a,b].every(p=>p?.layerIds?.includes(l)||p?.layerIds?.includes(12)));
    const note=r.kind==='ncPad'?'核对 '+r.ref+'.'+r.pad+' 功能 '+r.pinFunction+' 及网表':
      r.kind==='netTie'||r.kind==='tieNeighbor'?'核对 '+r.ref+' 桥脚 '+r.members.join('、')+' 和接触区域':'核对异网相接原因';
    return render(a,b,LABELS[r.kind]??'待核',common,note,(r.graphicUids??[]).map(uid=>prims.get(uid)).filter(Boolean));
  }).join('');
  const priority=[...arts].sort((a,b)=>Number(!!b.multiNetRisk)-Number(!!a.multiNetRisk));
  const graphic=priority.flatMap(g=>g.contacts.map(c=>[g,c])).slice(0,60).map(([g,c])=>
    render(prims.get(g.uid),prims.get(c.uid),g.kind.replace('kicad:',''),[g.layer],
      g.multiNetRisk?'图形接触多个网络，优先复核':g.declaredGroups.length?'有网络桥声明，核对组内范围':'核对封装和制造铜')).join('');
  const fills=pending.slice(0,60).map((p,i)=>render(prims.get(p.aUid),prims.get(p.bUid),
    '填充待核',p.layers,'核对原始填充和重填副本',[],i<8?12000:2600)).join('');
  return section('覆铜待核',pending.length,fills,'图中为原文件的几何接触，未计入短路。接触小图元时局部放大。')+
    section('异网直接接触',rows.length,detail,'一处短路连通体可能含多对接触。紫色为关联的封装铜图形。所有线索均未豁免。')+
    section('无网名封装铜图形',ir.footprintContacts?.pairs,graphic,'独立核对几何，未将图形归网。与异网直接接触可能重合。');
}
