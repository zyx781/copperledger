import { unnamedPadContact } from '../verdict/kicadContacts.js';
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
export function contactSvg(ir, a, b, extra=[], budget=2600, witness=null) {
  if (!a || !b || !Array.isArray(ir.copperLayers)) return '';
  const groups=[a,b,...extra].map(p=>{
    if (p?.kind!=='fp_poly') return realizePrim(p,ir.copperLayers).shapes;
    // 用 SVG 圆角描边表示同一组线帽，避免把 n 条边重复展开为 n 个胶囊。
    const {points:pts,filled,width}=p;
    if (!Array.isArray(pts) || pts.length<3 || !Number.isFinite(width)) return [];
    const {minX,minY,maxX,maxY}=poly(pts).bbox, d=width/2;
    return [{type:'outline',pts,filled,width,bbox:{minX:minX-d,minY:minY-d,maxX:maxX+d,maxY:maxY+d}}];
  });
  return groupSvg(groups,a,b,budget,witness);
}

function groupSvg(groups,a,b,budget,witness) {
  if (groups.some(g=>!g.length)) return '';
  const all=groups.flat();
  let cost=0,x=Infinity,y=Infinity,X=-Infinity,Y=-Infinity;
  for (const s of all) {
    cost+=s.pts?.length ?? (s.shells?[...s.shells,...s.holes].reduce((n,ps)=>n+ps.length,0):2);
    if (cost>budget) return '';
    x=Math.min(x,s.bbox.minX); y=Math.min(y,s.bbox.minY);
    X=Math.max(X,s.bbox.maxX); Y=Math.max(Y,s.bbox.maxY);
  }
  // 几百毫米的天线与亚毫米焊盘同时入框时，焊盘可能只占 0.3 像素。
  // 只移动取景框，两个对象和桥接图形始终使用同一个坐标变换。
  const bounds=groups.slice(0,2).map(g=>{
    const x=Math.min(...g.map(s=>s.bbox.minX)), X=Math.max(...g.map(s=>s.bbox.maxX));
    const y=Math.min(...g.map(s=>s.bbox.minY)), Y=Math.max(...g.map(s=>s.bbox.maxY));
    return {x,y,X,Y,span:Math.max(X-x,Y-y)};
  });
  const small=bounds[0].span<=bounds[1].span ? 0 : 1;
  const [one,two]=bounds;
  const near=one.x<=two.X && one.y<=two.Y && two.x<=one.X && two.y<=one.Y;
  const marked=Number.isFinite(witness?.x) && Number.isFinite(witness?.y) &&
    bounds.every(b=>witness.x>=b.x && witness.x<=b.X && witness.y>=b.y && witness.y<=b.Y);
  const focus=!near || !a || !b ? -1 : marked ? small : a.kind==='pour' && b.kind!=='pour' ? 1 : b.kind==='pour' && a.kind!=='pour' ? 0 :
    bounds[small].span*6<bounds[1-small].span ? small : -1;
  if (focus>=0) ({x,y,X,Y}=bounds[focus]);
  const pad=Math.max(X-x,Y-y)*(focus>=0?0.42:0.10);
  if (!(pad>0) || !Number.isFinite(pad)) return '';
  // 底部预留 16 px 标尺。按实际 viewBox 换算 mm，1 / 2 / 5 取整。
  const unit=Math.max((X-x+2*pad)/166,(Y-y+2*pad)/76);
  if (!Number.isFinite(unit) || !(unit>0)) return '';
  const left=(X+x)/2-83*unit, top=(Y+y)/2-38*unit;
  const view=[left,top,166*unit,92*unit].join(' ');
  const step=10**Math.floor(Math.log10(48*unit));
  const length=Number((([5,2,1].find(n=>n*step<=48*unit) ?? 1)*step).toPrecision(8));
  const bar=length/unit;
  const zoom=focus<0?'全貌':'局部放大';
  const marker=marked ? `<g aria-label="桥接图形外的公共铜取样点">
    <circle cx="${witness.x}" cy="${witness.y}" r="${unit*2.8}" fill="#c62834" stroke="white" stroke-width="${unit*1.3}"/></g>` : '';
  const ruler=`<g transform="translate(${left} ${top}) scale(${unit})" fill="#31435a">
    <rect y="76" width="166" height="16" fill="#edf2f5"/>
    <path d="M8 81v6m0 -3h${bar}m0 -3v6" stroke="#31435a" stroke-width="1.5" fill="none"/>
    <text x="${13+bar}" y="87.5" font-size="10" font-family="sans-serif">${length} mm</text>
    <text x="159" y="87.5" text-anchor="end" font-size="10" font-family="sans-serif">${zoom}</text></g>`;
  const paint=(parts,color,opacity)=>`<g fill="${color}" color="${color}" opacity="${opacity}">${parts.map(draw).join('')}</g>`;
  return `<svg role="img" aria-label="局部铜形对照" xmlns="http://www.w3.org/2000/svg" width="166" height="92" viewBox="${view}" style="background:#f5f8fa;border-radius:8px;max-width:none;height:92px;overflow:hidden;isolation:isolate">
    ${groups.slice(2).map(g=>paint(g,'#886abb',0.45)).join('')}
    ${paint(groups[1],'#db6d19',0.72)}${paint(groups[0],'#087580',0.76)}${marker}${ruler}</svg>`;
}

export function contactPanels(ir,conn,esc) {
  const rows=conn?.contactReview?.rows ?? [];
  const arts=ir.footprintContacts?.graphics ?? [];
  const pending=conn?.pourInteraction?.pendingPairs ?? [];
  const split=conn?.splitPads??[];
  if (!rows.length && !arts.length && !pending.length && !split.length) return '';
  const prims=new Map([...ir.prims,...(ir.reviewLines??[]),...(ir.reviewPolygons??[])].map(p=>[p.uid,p]));
  const name=p=>{
    if (!p) return '对象缺失';
    const ref=[p.raw?.designator,p.padNumber].filter(Boolean).join('.');
    const pos=p.points?.[0]??p.poly?.[0]??p;
    return esc((ref||p.kind)+' #'+p.uid+' · '+(p.net||'无网名'))+
      '<br><span class="mono muted">'+esc(point(pos))+' mm</span>'+
      (p.raw?.value?'<br><span class="muted">封装值 '+esc(p.raw.value)+'</span>':'');
  };
  const render=(a,b,title,layers,note,extra=[],budget,witness)=>{
    const svg=contactSvg(ir,a,b,extra,budget,witness);
    return `<tr><td>${svg||'详见 IR'}</td><td>${esc(title)}<br>${esc(layers.map(layer).join(' / '))}</td>
      <td>${name(a)}</td><td>${name(b)}</td><td>${esc(note)}</td></tr>`;
  };
  const section=(label,count,contents,info)=>count?`<section><details open><summary>${label}（${count} 对）</summary>
    <p class="note">${info} ${count>60?'仅列前 60 对，完整明细见 JSON。':''}局部图按原坐标绘制所列铜形，未扣钻孔。小图左下角为毫米标尺，局部放大时只显示接触附近的铜形。坐标为中心或起点。</p>
    <div style="overflow-x:auto"><table><thead><tr><th>局部铜形</th><th>复核线索与层</th>
    <th style="color:#087580">对象 A</th><th style="color:#aa4b0b">对象 B</th><th>核对项</th></tr></thead>
    <tbody>${contents}</tbody></table></div></details></section>`:'';

  const pieces=split.slice(0,60).map(p=>{
    const prim=prims.get(p.uid);
    const shapes=prim && Array.isArray(ir.copperLayers)?realizePrim(prim,ir.copperLayers).shapes:[];
    const groups=p.pieces.map(g=>g.indices.map(i=>shapes[i]).filter(Boolean));
    // 锚点存在时包含在第一块，其他铜块同色。按原始实化形状作图，不填补间隙。
    const svg=groups.length>1?groupSvg([groups[0],groups.slice(1).flat()],null,null,2600,null):'';
    const note=p.boardComponents.length>1?`整板仍分成 ${p.boardComponents.length} 块`:'经板上其他铜相连';
    return `<tr><td>${svg||'详见 IR'}</td><td>${name(prim)}</td><td>${esc(p.layers.map(layer).join(' / '))}</td>
      <td>${p.pieces.length} 块，最小间隙 ${mm(p.gapMm)} mm${p.approxErrMm?'（近似）':''}</td><td>${esc(note)}</td></tr>`;
  }).join('');
  const splitSection=split.length?`<section><details open><summary>自定义焊盘内的分离铜块（${split.length} 个焊盘）</summary>
    <p class="note">青色为第一块铜（通常含锚点），橙色为其余铜块。小图只画焊盘自身，右栏另计整板上已建模的连接。请核对封装与制造铜层，不能据此断定器件引脚断路。${split.length>60?'仅列前 60 个，完整明细见 JSON。':''}</p>
    <div style="overflow-x:auto"><table><thead><tr><th>原始铜形</th><th>焊盘</th><th>层</th><th>焊盘内部</th><th>整板铜连接</th></tr></thead>
    <tbody>${pieces}</tbody></table></div></details></section>`:'';

  const confirmed=new Set((conn?.contactReview?.terminals??[])
    .filter(t=>t.decision==='same-terminal').flatMap(t=>t.uids));
  const ordered=[...rows].sort((a,b)=>Number(!!b.outsideGraphic)-Number(!!a.outsideGraphic));
  const detail=ordered.slice(0,60).map(r=>{
    const a=prims.get(r.aUid),b=prims.get(r.bUid);
    const common=r.layers??(ir.copperLayers??[]).filter(l=>[a,b].every(p=>p?.layerIds?.includes(l)||p?.layerIds?.includes(12)));
    const witness=r.outsideGraphic;
    const note=witness ? `${r.ref} 桥接图形外仍有公共铜，取样点 (${point(witness)}) mm。请核对许可范围。` :
      r.kind==='ncPad' && confirmed.has(r.aUid) && confirmed.has(r.bUid) ?
        r.ref+'.'+r.pad+' 已人工确认同一端子，仅限本组铜形。原始接触保留。':
      r.kind==='ncPad'?'核对 '+r.ref+'.'+r.pad+' 功能 '+r.pinFunction+' 及网表':
      r.kind==='netTie'||r.kind==='tieNeighbor'?'核对 '+r.ref+' 桥脚 '+r.members.join('、')+' 和接触区域':'核对异网相接原因';
    return render(a,b,LABELS[r.kind]??'待核',common,note,(r.graphicUids??[]).map(uid=>prims.get(uid)).filter(Boolean),undefined,witness);
  }).join('');
  const rank=g=>g.multiNetRisk?2:g.contacts.some(unnamedPadContact)?1:0;
  const priority=[...arts].sort((a,b)=>rank(b)-rank(a));
  const graphic=priority.flatMap(g=>g.contacts.map(c=>[g,c])).slice(0,60).map(([g,c])=>
    render(prims.get(g.uid),prims.get(c.uid),g.kind.replace('kicad:',''),[g.layer],
      unnamedPadContact(c)?'有脚号的焊盘无网名，请核对网表':g.multiNetRisk?'图形接触多个网络，优先复核':g.declaredGroups.length?'有网络桥声明，核对组内范围':'核对封装和制造铜')).join('');
  const fills=pending.slice(0,60).map((p,i)=>render(prims.get(p.aUid),prims.get(p.bUid),
    '填充待核',p.layers,'核对原始填充和重填副本',[],i<8?12000:2600)).join('');
  return splitSection+section('覆铜待核',pending.length,fills,'图中为原文件的几何接触，未计入短路。接触小图元时局部放大。')+
    section('异网直接接触',rows.length,detail,'一处短路连通体可能含多对接触。紫色为关联的封装铜图形。红点标示在已建模桥接图形外找到的公共铜，未标点不能证明全部位于图形内。所有线索均未豁免。')+
    section('无网名封装铜图形',ir.footprintContacts?.pairs,graphic,'独立核对几何，未将图形归网。与异网直接接触可能重合。');
}
