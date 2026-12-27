import { primLayers } from '../verdict/shapes.js';
import { polyArea } from './measure.js';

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
