import { primLayers } from '../verdict/shapes.js';
import { polyArea } from './measure.js';
import { nonPlatedTable, nativePlot } from './easyeda-drill.js';
import { gerberBounds } from './parse.js';

// 嘉立创 CANVAS 在板文件中用 mil 表示。原生 Gerber 已减去它，恢复板坐标时只加回一次。
// 不动光圈局部坐标，不从铜形估计偏移。所有参与比较的层必须使用同一导出约定。
export function easyEdaLayers(ir, layers, checks) {
  const origin = ir.exportMeta?.canvasOriginMm;
  if (ir.exportMeta?.channel !== 'epro2-offline' || (!origin && !ir.exportMeta.canvasOriginInvalid)) return {layers};
  const relevant = layers.filter(g => g.layer !== null);
  const native = relevant.some(g => g.parsed?.comments?.some(s => /^EasyEDA Pro v\d+\./.test(s)));
  if (!native) return {layers};
  if (!origin || ![origin.x,origin.y].every(Number.isFinite) || !relevant.every(g=>g.parsed?.easyEdaFrame)) {
    if (!origin || origin.x!==0 || origin.y!==0) {
      checks.push({name:'嘉立创画布原点',ok:null,detail:'原点或各层坐标声明不完整，未拟合偏移，不能据此推断跨网连接。'});
      return {layers,unconfirmed:true};
    }
    return {layers};
  }
  const {x,y}=origin;
  if (!x && !y) return {layers,origin};
  const move = p => ({...p, x:p.x+x, y:p.y+y});
  return {origin,layers:layers.map(g=>{
    if (g.layer===null) return g;
    const p=g.parsed, b=p.bbox;
    const bbox=b && {minX:b.minX+x,maxX:b.maxX+x,minY:b.minY+y,maxY:b.maxY+y};
    const parsed={...p,bbox,flashes:p.flashes.map(move),
      draws:p.draws.map(d=>({...d,a:move(d.a),b:move(d.b)})),
      regions:p.regions.map(r=>({...r,pts:r.pts.map(move),...(r.holes?{holes:r.holes.map(h=>h.map(move))}:{})}))};
    return {...g,parsed,summary:{...g.summary,bbox}};
  })};
}

const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const clean=ps=>ps.filter((p,i)=>distance(p,ps[(i+ps.length-1)%ps.length])>1e-10);

// 长弧由不同精度的弦组成，逐段长度误差会累积。在两个折线端点之间沿对方的边
// 单调投影。每次推进至少一个顶点，配对位置在各自边内线性前进，整段偏差都受限。
function walkTogether(a,b,limit) {
  const project=(p,x,y)=>{
    const dx=y.x-x.x,dy=y.y-x.y,den=dx*dx+dy*dy;
    if(!(den>0))return null;
    const t=((p.x-x.x)*dx+(p.y-x.y)*dy)/den;
    // 光圈坐标取整后，下一顶点可能略靠后。停在已走到的端点，不能倒退。
    return t<0 ? x : t<1 ? {x:x.x+t*dx,y:x.y+t*dy} : null;
  };
  let i=0,j=0,u=a[0],v=b[0];
  while(i<a.length && j<b.length){
    const x=a[(i+1)%a.length],y=b[(j+1)%b.length];
    if(distance(x,y)<=limit){i++;j++;u=x;v=y;continue;}
    const fy=project(x,v,y),fx=project(y,u,x);
    const d1=fy ? distance(x,fy) : Infinity, d2=fx ? distance(fx,y) : Infinity;
    if(Math.min(d1,d2)>limit)return false;
    if(d1<=d2){i++;u=x;v=fy;}
    else{j++;u=fx;v=y;}
  }
  return i===a.length && j===b.length;
}

// 两条折线按归一化弧长同时遍历。在合并后的每个断点比较位置，断点之间线性插值，
// 两点距离的最大值必在区间端点。允许改变起点和方向，不接受只对包围盒或面积的近似。
function sameOutline(a,b,limit) {
  if (a.length<3 || b.length<3 || !(polyArea(a)>0 && polyArea(b)>0)) return false;
  const lengths=points=>{
    const d=[0];
    for(let i=0;i<points.length;i++) d.push(d[i]+distance(points[i],points[(i+1)%points.length]));
    return d.map(n=>n/d.at(-1));
  };
  const at=(r,d,i,t)=>{
    const a=r[i],b=r[(i+1)%r.length],u=(t-d[i])/(d[i+1]-d[i]);
    return {x:a.x+(b.x-a.x)*u,y:a.y+(b.y-a.y)*u};
  };
  for(let first=0;first<a.length;first++){
    if(distance(a[first],b[0])>limit)continue;
    const db=lengths(b);
    for(const sign of [1,-1]){
      const r=a.map((_,k)=>a[(first+sign*k+a.length)%a.length]);
      const dr=lengths(r);
      let i=0,j=0;
      while(i<r.length && j<b.length){
        const t=Math.min(dr[i+1],db[j+1]);
        if(!(distance(at(r,dr,i,t),at(b,db,j,t))<=limit)) break;
        if(t===dr[i+1]) i++;
        if(t===db[j+1]) j++;
      }
      if((i===r.length && j===b.length) || walkTogether(r,b,limit)) return true;
    }
  }
  return false;
}

// 明确的 Pad 分组只提供候选。区域和 IR 焊盘都必须有唯一对方，不能复用同一处制版铜。
export function easyEdaRegionPads(ir,g,copperLayers) {
  if(ir.exportMeta?.channel!=='epro2-offline')return null;
  const regions=g.parsed?.regions?.filter(r=>r.padRegion)??[];
  if(!regions.length)return null;
  const pads=(ir.prims??[]).filter(p=>p.kind==='pad' && p.shapeMm?.[0]==='POLYGON' &&
    p.polyAbsoluteMm?.length>=3 && primLayers(p,copperLayers).includes(g.layer));
  const used=new Map();
  const candidates=regions.map(r=>{
    const b=clean(r.pts);
    const match=pads.filter(p=>{
      // 5 位小数取整及分段长度误差。弧的折线误差另计，上限 0.003 mm。
      const limit=Math.min(0.003,0.00005+(p.approxErrMm??0)+(r.arcApprox?0.00015:0));
      return sameOutline(clean(p.polyAbsoluteMm),b,limit);
    });
    for(const p of match) used.set(p,(used.get(p)??0)+1);
    return match;
  });
  const matched=[];
  for(let i=0;i<regions.length;i++){
    const [p,...more]=candidates[i];
    if(p && !more.length && used.get(p)===1)matched.push({index:i,uid:p.uid,id:p.id,areaMm2:polyArea(regions[i].pts)});
  }
  return {count:regions.length,matched,areaMm2:matched.reduce((n,p)=>n+p.areaMm2,0)};
}

// 只认源文件明确的独立实心圆。导入后的多边形若被改动，旧注释不能再作证据。
function isOriginalCircle(p, layer) {
  const c = p.raw?.circleMm;
  if (p.kind !== 'pour' || p.raw?.from !== 'FILL' || p.raw.fillStyle !== 'SOLID' ||
      p.layerIds?.length !== 1 || p.layerIds[0] !== layer || !c ||
      ![c.x, c.y, c.r].every(Number.isFinite) || !(c.r > 0) || p.stroke || p.edgeWidth ||
      p.holes?.length || !Array.isArray(p.poly) || p.poly.length < 8) return false;
  return p.poly.every((point, i) => {
    const angle = 2 * Math.PI * i / p.poly.length;
    return Math.hypot(point.x - c.x - c.r * Math.cos(angle), point.y - c.y - c.r * Math.sin(angle)) < 1e-8;
  });
}

export function easyEdaCircleFills(ir, g) {
  if (ir.exportMeta?.channel !== 'epro2-offline' || !g.parsed?.easyEdaFrame) return null;
  const flashes = g.parsed.flashes.filter(f => f.circleFill);
  const fills = (ir.prims ?? []).filter(p => isOriginalCircle(p, g.layer));
  if (!flashes.length && !fills.length) return null;
  // F220 专业版 4.1.123 / Gerber 0.3 的 D03 外径为路径直径加固定 0.2 mil。
  // 独立控制样本把源宽度从 0.1 改至 4 mil，外径增量未变。其他版本不套用。
  const version = g.parsed.comments.filter(t => t.startsWith('EasyEDA Pro v'));
  const generator = g.parsed.comments.filter(t => t.startsWith('Gerber Generator version'));
  const verified = version.length === 1 && /^EasyEDA Pro v4\.1\.123(?:,|$)/.test(version[0]) &&
    generator.length === 1 && generator[0] === 'Gerber Generator version 0.3';
  const diameterExtraMm = verified ? 0.00508 : 0;
  // 坐标和直径均保留 5 位小数。缺失、重复、错层或带孔光圈均不抵扣。
  const used = new Map();
  const candidates = flashes.map(f => {
    const ap = g.parsed.apertures.get(f.ap);
    if (ap?.shape !== 'C' || ap.params.length !== 1 || !(ap.diameter > 0)) return [];
    const parts = fills.filter(p => {
      const c = p.raw.circleMm;
      return distance(c, f) <= 0.00001 && Math.abs(2*c.r + diameterExtraMm - ap.diameter) <= 0.00001;
    });
    for (const p of parts) used.set(p, (used.get(p) ?? 0) + 1);
    return parts;
  });
  const matched = [];
  candidates.forEach(([p, ...rest], i) => {
    if (!p || rest.length || used.get(p) !== 1) return;
    const f = flashes[i], diameter = g.parsed.apertures.get(f.ap).diameter;
    matched.push({ uid: p.uid, id: p.id, ap: f.ap, x: f.x, y: f.y, diameter,
      irAreaMm2: polyArea(p.poly), plotAreaMm2: Math.PI*diameter*diameter/4 });
  });
  return { expected: fills.length, found: flashes.length, diameterExtraMm, matched,
    irAreaMm2: matched.reduce((s, m) => s + m.irAreaMm2, 0),
    plotAreaMm2: matched.reduce((s, m) => s + m.plotAreaMm2, 0) };
}

// 平面孔归其所在正片。删除、移位或复用等面积的孔不能由全层面积抵消。
export function checkPlaneZones(ir,g) {
  if(ir.exportMeta?.channel!=='epro2-offline')return null;
  const layers=ir.layers.filter(l=>l.id===g.layer && l.type==='PLANE');
  const zones=(ir.prims??[]).filter(p=>p.raw?.from==='LAYER_FILL' && p.layerIds?.includes(g.layer));
  const plots=g.parsed?.regions?.filter(r=>r.planeZone)??[];
  if(!plots.length && !zones.length && !layers.length)return null;
  const countHoles=zs=>zs.reduce((n,z)=>n+(z.holes?.length??0),0);
  const report={expected:zones.length,found:plots.length,matched:0,irHoles:countHoles(zones),plotHoles:countHoles(plots)};
  const pending=ir.exportMeta.planes?.pendingLayers?.includes(g.layer);
  if(pending || !g.parsed || g.parsed.unconfirmedErasures)return {...report,ok:null};
  const header=g.parsed.comments?.includes('Layer: InnerLayer'+(g.layer-14));
  if(!header || layers.length!==1 || !zones.length || !plots.length)return {...report,ok:false};
  const available=new Set(plots);
  // 两侧圆弧的离散误差及坐标取整。只允许改变绘制顺序、环的方向和起始顶点。
  const match=(a,b)=>sameOutline(a,b,0.00055);
  for(const z of zones) {
    const candidates=plots.filter(r=>r.holes?.length===z.holes.length && match(z.poly,r.pts));
    if(candidates.length!==1 || !available.delete(candidates[0]))continue;
    const holes=new Set(candidates[0].holes);
    let ok=true;
    for(const h of z.holes) {
      const matches=candidates[0].holes.filter(p=>match(h,p));
      if(matches.length!==1 || !holes.delete(matches[0])){ok=false;break;}
    }
    if(ok && !holes.size)report.matched++;
  }
  return {...report,ok:report.matched===zones.length && report.matched===plots.length};
}

// 原生 GKO 把 BoardCutout 和 BoardOutline 放在一起。按 D02 分开走刀路径，
// 只拿唯一、闭合、逐点相符的轮廓核对槽孔，不用“较小”或“在板外”代替来源。
function fabricationPaths(plot){
  const starts=plot.profileStarts;
  if(!starts?.length || starts[0]!==0 || plot.flashes.length || plot.regions.length)return null;
  return starts.map((start,i)=>{
    const draws=plot.draws.slice(start,starts[i+1]);
    if(!draws.length)return {draws};
    const a=plot.apertures.get(draws[0].ap);
    if(a?.shape!=='C' || a.params.length!==1 || !draws.every((t,k)=>
      t.ap===draws[0].ap && distance(t.b,draws[(k+1)%draws.length].a)<1e-8))return {draws};
    return {draws,points:clean(draws.map(t=>t.a)),width:a.diameter,index:i};
  });
}

function circularCutout(path,c){
  if(path.points.length<8 || !path.draws.every(t=>t.profileArc))return false;
  let angle=0;
  for(const {a,b} of path.draws){
    if(Math.abs(distance(a,c)-c.diameter/2)>0.00004)return false;
    const u=Math.atan2(a.y-c.y,a.x-c.x),v=Math.atan2(b.y-c.y,b.x-c.x);
    angle+=Math.abs(Math.atan2(Math.sin(v-u),Math.cos(v-u)));
  }
  return Math.abs(angle-2*Math.PI)<1e-6;
}

export function checkCutouts(ir,eda,outline,npth,checks){
  const meta=ir.exportMeta,expected=meta?.slotFillsSkipped;
  if(meta?.channel!=='epro2-offline' || !expected)return null;
  const name='嘉立创槽孔 ↔ 板框路径及非金属化钻孔';
  const pending=detail=>{
    checks.push({name,ok:null,detail});
    return {expected,matched:[],confirmed:false};
  };
  const slots=meta.cutouts;
  if(!Array.isArray(slots) || slots.length!==expected || new Set(slots.map(s=>s.id)).size!==expected)
    return pending('有槽孔轮廓没进 IR，不是没有。请核对源文件并重新导入。');
  if(!eda.origin || !outline || eda.layers.filter(g=>g.layer==='outline').length!==1 ||
      !nativePlot(outline) || outline.summary.unsupported?.length ||
      outline.parsed.comments.filter(t=>t.startsWith('Layer:')).join('')!=='Layer: BoardOutlineLayer')
    return pending('板框文件、画布原点或生成器未确认，无法分离槽孔。');
  const paths=fabricationPaths(outline.parsed);
  if(!paths)return pending('无法逐条定位板框文件的走刀路径。');
  const holes=nonPlatedTable(npth);
  const uses=new Map(),matched=[],missing=[],ambiguous=[];
  const candidates=slots.map(s=>{
    const hits=paths.filter(p=>{
      if(!p.points || !(s.widthMm>0) || !(Math.abs(p.width-s.widthMm)<=0.0000050001))return false;
      if(s.circle)return [s.circle.x,s.circle.y,s.circle.diameter].every(Number.isFinite) && s.circle.diameter>0 && circularCutout(p,s.circle);
      const limit=Math.min(0.003,0.00015+s.approxErrMm);
      return !!s.points && sameOutline(clean(s.points),p.points,limit);
    });
    const c=s.circle;
    if(c && holes)for(const h of holes){
      if(Math.abs(h.x+eda.origin.x-c.x)<=0.0000050001 && Math.abs(h.y+eda.origin.y-c.y)<=0.0000050001 &&
         Math.abs(h.diameter-c.diameter)<=0.0000050001)hits.push(h);
    }
    for(const h of hits)uses.set(h,(uses.get(h)??0)+1);
    return hits;
  });
  const taken=new Set();
  for(const [i,hits] of candidates.entries()){
    const {id}=slots[i],item=hits[0];
    if(!hits.length)missing.push(id);
    else if(hits.length>1 || uses.get(item)!==1)ambiguous.push(id);
    else if(item.draws){
      taken.add(item);
      matched.push({id,source:'GKO',pathIndex:item.index});
    }else matched.push({id,source:'NPTH',line:item.line});
  }
  const confirmed=matched.length===expected;
  const box=confirmed ? gerberBounds({draws:paths.filter(p=>!taken.has(p)).flatMap(p=>p.draws),flashes:[],regions:[]}) : null;
  const unknown=ambiguous.length || slots.some(s=>s.circle && !holes && missing.includes(s.id));
  checks.push({name,ok:confirmed ? !!box : unknown ? null : false,
    detail:'槽孔 '+expected+' 个，板框文件独立路径 '+taken.size+' 条，NPTH 圆孔 '+(matched.length-taken.size)+
      ' 个。缺 '+missing.length+'，歧义 '+ambiguous.length+'。'+(box?'只在外框尺寸比较中分离已确认的槽孔。':'未分离槽孔，不能据此判定外框完整。')});
  return {expected,confirmed:!!box,matched,missing,ambiguous,box};
}
