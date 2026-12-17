import { ptSegDist } from '../geom/dist.js';
import { parsePath } from '../ir/epru.js';
import { MIL, classifyRings, place } from '../ir/pcbdoc.js';
import { circle, capsule, region, poly, realizePrim, shapeDist } from './shapes.js';
import { describePrim, holeGeometry } from './source-pairs.js';
import { outlineSlotReviewer } from './outline-slot.js';
import { certifyPlaneWitness } from './plane-bound.js';

// LAYER_FILL 圆弧角用 0.1 度，POURED 的坐标用 10 mil。只处理实际结果路径。
function convertAngles(part) {
  if(!part.angleScale)return part.path;
  const convert=path=>path.map((v,i)=>Array.isArray(v)?convert(v):
    ['ARC','CARC'].includes(path[i-1])?v*part.angleScale:v);
  return convert(part.path);
}

export function extraShapes(part,meta) {
  const path=convertAngles(part);
  const one=path.length===1 && Array.isArray(path[0]) ? path[0] : path;
  const position=p=>{
    if(!part.frame)return p;
    const q=place({x:p.x/MIL,y:p.y/MIL},part.frame,meta.transform);
    return {x:q.x*MIL,y:q.y*MIL};
  };
  const scale=MIL*(part.scale??1);
  // 板框只取边界。逐条解析可保留嵌套 R / CIRCLE 简写的闭合语义。
  if(part.type==='Board Outline'){
    const shapes=[];
    let error=0;
    for(const sub of Array.isArray(path[0])?path:[path]){
      if(!Array.isArray(sub))return null;
      const parsed=parsePath(sub,{scale,arcSense:meta.arcSense??1,tolMm:0.00005,openPaths:'endpoint'});
      if(parsed.unparsed.length || (!parsed.open.length&&!parsed.rings.length))return null;
      error=Math.max(error,parsed.approxErrMm);
      for(const chain of [...parsed.open,...parsed.rings]){
        for(let i=1;i<chain.length;i++)shapes.push(capsule(chain[i-1],chain[i],0));
      }
      // parsePath 已去掉重复终点，闭合环还需从末点连回起点。
      for(const ring of parsed.rings)shapes.push(capsule(ring.at(-1),ring[0],0));
    }
    return {shapes,error};
  }
  if(one[0]==='CIRCLE' && one.length===4 && one.slice(1).every(Number.isFinite) && one[3]>0)
    return {shapes:[circle(position({x:one[1]*scale,y:one[2]*scale}),one[3]*scale)],error:0};
  const parsed=parsePath(path,{scale,arcSense:meta.arcSense??1,tolMm:0.00005,openPaths:'never'});
  if(parsed.unparsed.length || parsed.open.length)return null;
  const shapes=[];
  for(const {shell,holes} of classifyRings(parsed.rings.map(r=>r.map(position))))
    shapes.push(holes.length?region([shell],holes):poly(shell));
  if(part.type==='Copper Region(Filled)' && !Number.isFinite(part.finenessMil))return null;
  const radius=part.type==='Copper Region(Filled)'?part.finenessMil*MIL/2:0;
  if(!Number.isFinite(radius)||radius<0)return null;
  return {shapes,error:parsed.approxErrMm,radius};
}

export function normalShapes(p,type,layers) {
  if(type==='Hole'){
    const hg=holeGeometry(p);
    return hg ? {shapes:[hg.shape],error:0} : null;
  }
  const kind={'SMD Pad':'pad','SMD Test Point':'pad','TH Pad':'pad',Track:'track',Via:'via','Fill Region':'pour'}[type];
  if(kind!==p.kind || (kind==='pour'&&p.raw?.from!=='FILL'))return null;
  if(kind==='pad' && (type==='TH Pad')!==p.layerIds.includes(12))return null;
  if(kind==='pad' && p.shapeMm?.[0]==='OVAL'){
    const [,w,h]=p.shapeMm,angle=p.rotation*Math.PI/180;
    const delta=(w-h)/2;
    const dx=delta*(w>h?Math.cos(angle):-Math.sin(angle)),dy=delta*(w>h?Math.sin(angle):Math.cos(angle));
    return {shapes:[capsule({x:p.x-dx,y:p.y-dy},{x:p.x+dx,y:p.y+dy},Math.min(w,h)/2)],error:0};
  }
  const {shapes}=realizePrim(p,layers);
  return {shapes,error:p.approxErrMm??0};
}

function between(a,b){
  let d=Infinity;
  for(const s of a)for(const t of b)d=Math.min(d,shapeDist(s,t));
  return d;
}

// 直接取原始顶点及直线段得到间距上界。弧的离散点不能用来证明临界违规。
function straightWitness(parts,pos,limit){
  const vertices=parts.map(o=>{
    const first=o?.path?.[0];
    if(!Array.isArray(first))return [];
    const pts=[];
    for(let i=0;i<first.length;){
      const arc=['ARC','CARC'].includes(first[i]);
      if(arc)i+=2;
      else if(first[i]==='L')i++;
      if(![first[i],first[i+1]].every(Number.isFinite))return [];
      const mil={x:first[i++],y:first[i++]};
      pts.push({x:mil.x*MIL,y:mil.y*MIL,arc,mil});
    }
    return pts;
  });
  for(const pointSide of [0,1]){
    const a=vertices[pointSide],b=vertices[1-pointSide];
    for(const p of a){
      if(Math.hypot(p.x-pos.x,p.y-pos.y)>limit)continue;
      for(let i=1;i<b.length;i++)if(!b[i].arc){
        const d=ptSegDist(p,b[i-1],b[i]);
        if(d+1e-10<limit)return {p,start:b[i-1],end:b[i],upperMm:d,pointSide};
      }
    }
  }
  return null;
}

// 同板唯一 ID、对象类型、层、实际距离和位置相互约束。空网名不能据此判短路或豁免。
export function spacingReviewer(ir,source){
  if(!source || !Array.isArray(ir.reviewGeometry)||!Array.isArray(ir.exportMeta.copperLayers))return ()=>null;
  const meta=ir.exportMeta, layers=meta.copperLayers, extra=new Map(), cache=new Map();
  let reviewOutlineSlot;
  for(const e of ir.reviewGeometry){
    const k=e.type+'|'+e.id;
    extra.set(k,extra.has(k)?null:e);
  }
  function resolve(id,type){
    const k=type+'|'+id;
    if(cache.has(k))return cache.get(k);
    const special=extra.get(k),p=source.get(id);
    const geo=special?extraShapes(special,meta):p&&normalShapes(p,type,layers);
    if(!geo?.shapes.length || !Number.isFinite(geo.error) || geo.error<0)return null;
    const prim=special?{kind:type,id,net:special.net}:describePrim(p);
    const result={...geo,prim,layers:special?[special.layer]:p.layerIds,owner:special?.owner};
    cache.set(k,result);
    return result;
  }
  return (v,pos,limit,reported)=>{
    if(v.errorType!=='Safe Spacing'||!v.obj1||!v.obj2||v.obj1===v.obj2||!v.position||
       ![v.position.x,v.position.y,reported,limit].every(Number.isFinite)||reported<0||reported>=limit||
       !Array.isArray(v.layerIds)||!v.layerIds.length)return null;
    const one=resolve(v.obj1,v.obj1Type),two=resolve(v.obj2,v.obj2Type);
    if(!one||!two||one.prim.id===two.prim.id)return null;
    if([v.obj1Type,v.obj2Type].includes('Slot Region') && !v.layerIds.includes(12))return null;
    const match=o=>o.layers.includes(12)||o.layers.some(n=>v.layerIds.includes(n)||n===11&&v.layerIds.includes(12));
    if(!match(one)||!match(two)||(!one.layers.includes(12)&&!two.layers.includes(12)&&
       !one.layers.some(n=>two.layers.includes(n)&&v.layerIds.includes(n))))return null;
    const signedGap=between(one.shapes,two.shapes)-(one.radius??0)-(two.radius??0);
    const gap=Math.max(0,signedGap);
    const error=one.error+two.error+0.00001;
    const marker=[circle(pos,0)];
    const offsets=[one,two].map(o=>Math.max(0,between(o.shapes,marker)-(o.radius??0)));
    const planes=v.obj1Type==='Plane Zone'&&v.obj2Type==='Plane Zone';
    const parts=planes && gap+error>=limit ? [extra.get('Plane Zone|'+v.obj1),extra.get('Plane Zone|'+v.obj2)]:null;
    const witness=parts ? straightWitness(parts,pos,limit):null;
    const delta=Math.abs(gap-reported);
    // 零间距时引擎可能标在一个对象的外缘。要求标记落在至少一方的净距范围，
    // 同时约束另一方的位置，拒绝来自远处同名对象的判词。
    const slotIdx=[v.obj1Type,v.obj2Type].indexOf('Slot Region');
    const textPair=[v.obj1Type,v.obj2Type].includes('Text');
    const markerInsideSlot=slotIdx>=0 && offsets[slotIdx]<=reported+error;
    if(![gap,error,...offsets].every(Number.isFinite)||Math.min(...offsets)>reported+error||
       (!markerInsideSlot&&!textPair&&Math.max(...offsets)>gap+Math.max(limit,0.3))||
       (!witness&&(delta>error||gap+error>=limit)))return null;
    const a=one.prim,b=two.prim;
    const edge=[v.obj1Type,v.obj2Type].includes('Board Outline');
    const slot=[v.obj1Type,v.obj2Type].includes('Slot Region');
    const holePair=[v.obj1Type,v.obj2Type].includes('Hole');
    const uncertainNet=!slot && !holePair && !textPair && (!a.net?.trim() || !b.net?.trim());
    let contact=null;
    if(edge && slot && reported===0 && gap<=error && Math.max(...offsets)<=error){
      reviewOutlineSlot ??= outlineSlotReviewer(extra);
      contact=reviewOutlineSlot(slotIdx===0?v.obj1:v.obj2,slotIdx===0?v.obj2:v.obj1);
    }
    // 独立内电层在导出层表中标为 PLANE，不在正片走线层 copperLayers 中。
    const proof=witness && ir.layers?.some(l=>l.id===parts[0]?.layer && l.type==='PLANE') &&
      certifyPlaneWitness(v,parts,[one,two],witness);
    const reason=proof?'plane-projection-bound':contact?.reason ?? (witness?'precision':edge?'outline-slot':uncertainNet?'net-identity':'rule');
    // 板框与槽区的工艺意图不能由网名或零净距推出。
    const confirmed=slot ? !edge : (!edge && holePair) || (!witness && !uncertainNet && a.net!==b.net);
    const cls=confirmed||proof?'real-clearance':'spacing-review';
    const explanation=proof?'原始异网平面顶点至直线段的距离上界 '+proof.upperMm.toFixed(12)+' mm，整数平方比较严格低于规则值。仅确认导出几何间距不足，保留引擎与本地测距差异。':
      witness?'本地计算和原报告存在分歧，原始顶点到直线段的间距上界为 '+witness.upperMm.toFixed(9)+' mm，需核对坐标精度。':
      edge?(contact?.explanation ?? '板框净距低于要求，请核查加工图与间距规则。'):holePair?'铜与钻孔边界按实际孔几何复算，净距低于要求。':textPair?'铜文字按工程 FONT 矢量轮廓复算，与实际铜对象净距低于要求。':uncertainNet?'网络身份不全，不能判定电气短路或自动豁免。':
      cls==='spacing-review'?'请核对该对象对适用的规则。':'已核对同板对象及要求值。';
    const slotOwner=slotIdx===0?one.owner:slotIdx===1?two.owner:undefined;
    return {cls,primA:a,primB:b,measuredMm:gap,epsMm:error,
      geometry:{reason,deltaMm:delta,markerDistancesMm:offsets,matched:delta<=error,witness,
        ...(contact?{outlineSlot:contact.detail}:{}),
        ...(proof?{projectionBound:proof}:{}),
        verifiedBelowLimit:gap+error<limit||!!witness,signedGapMm:signedGap,...(slotOwner?{slotOwner}:{})},
      association:{pairs:1,accepted:1,agree:delta<=error,basis:proof?'exact-projection-bound':witness?'straight-edge-bound':'source-path-distance',
        sourceIds:[v.obj1,v.obj2],tolMm:error},
      evidence:'按同板对象复算净距 '+gap.toFixed(7)+' mm，报告 '+reported.toFixed(7)+' mm，限值 '+limit+' mm。'+explanation};
  };
}
