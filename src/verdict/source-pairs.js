// 仅在离线 PCB 与报告的板号一致时使用。引擎的封装内对象名可能省略斜杠。
// ID 不跨版本共享，任何别名碰撞都不能作为唯一对象的证据。
import {circle,shapeDist} from './shapes.js';

export function sourceIndex(ir,drc){
  if(ir.exportMeta?.channel!=='epro2-offline' || !ir.exportMeta.docUuid ||
     ir.exportMeta.docUuid!==drc.pcb?.uuid)return null;
  const map=new Map();
  const put=(k,p)=>map.set(k,map.has(k)?null:p);
  for(const p of ir.prims){
    if(!p.id || typeof p.id!=='string')continue;
    put(p.id,p);
    const owner=p.raw?.component;
    if(owner && p.id.startsWith(owner+'/') && p.id.split('/').length===2)
      put(owner+p.id.slice(owner.length+1),p);
  }
  return map;
}

export const describePrim=p=>p?{uid:p.uid,kind:p.kind,net:p.net??'',id:p.id,
  designator:p.raw?.designator,padNumber:p.padNumber,component:p.raw?.component}:null;

export function verifySourcePair(v,source,accepted,pos,gap,tol,kindA,kindB){
  if(!source || !kindA || !kindB || !v.obj1 || !v.obj2 || v.errorType!=='Safe Spacing' ||
     !v.position || !v.layerIds?.length || !(gap>=0) || gap===null)return null;
  const a=source.get(v.obj1),b=source.get(v.obj2);
  if(!a||!b||a===b||a.kind!==kindA||b.kind!==kindB)return null;
  const hit=accepted.find(p=>(p.a.prim===a && p.b.prim===b)||(p.a.prim===b && p.b.prim===a));
  const marker=circle(pos,0);
  // 坐标必须在两对象实际外缘之间或落在两者的交叠区，不能靠扩大搜索半径匹配。
  const epsilon=Math.min(0.002,tol);
  if(!hit || !hit.shared.some(l=>v.layerIds.includes(l)||v.layerIds.includes(12)) ||
     Math.abs(Math.max(0,hit.d)-gap)>epsilon ||
     ![hit.a,hit.b].every(x=>x.shapes.some(s=>shapeDist(s,marker)<=gap+epsilon)))return false;
  return hit;
}

// Hole × Hole 使用实际钻孔直径，铜盘直径和网络名均不能替代孔间净距。
export function drillSpacing(v,source,pos,requiredMm,engineActualMm,tol){
  const a=source?.get(v.obj1),b=source?.get(v.obj2);
  const result={cls:'unexplained',errorType:v.errorType,rule:v.ruleName??'',
    positionMm:{x:+pos.x.toFixed(4),y:+pos.y.toFixed(4)},layers:[...(v.layerIds??[])],
    requiredMm,engineActualMm,measuredMm:null,primA:describePrim(a),primB:describePrim(b),
    unresolvedReason:'unverified-drill',evidence:'缺少同板钻孔定义或孔间距证据，暂不裁定。'};
  const valid=p=>p?.kind==='via' && p.raw?.viaType==='NORMAL' && !p.raw.holeInferred &&
    [p.x,p.y,p.hole,p.diameter].every(Number.isFinite) && p.hole>0 && p.hole<p.diameter &&
    (p.hole!==p.diameter/2 || p.raw.holeExplicit===true);
  if(v.errorType!=='Other Spacing'||!valid(a)||!valid(b)||a===b||!v.position||
     ![v.position.x,v.position.y,requiredMm,engineActualMm,tol].every(Number.isFinite)||requiredMm<=0||tol<0||
     engineActualMm<0|| !v.layerIds?.includes(12) || !a.layerIds.some(l=>b.layerIds.includes(l)))return result;
  const distance=Math.hypot(a.x-b.x,a.y-b.y);
  const d=distance-(a.hole+b.hole)/2;
  const eps=Math.min(tol,0.002);
  result.measuredMm=+d.toFixed(6);
  result.drill={centerDistanceMm:distance,diametersMm:[a.hole,b.hole]};
  if(Math.abs(Math.max(0,d)-engineActualMm)>eps ||
     ![a,b].every(p=>Math.hypot(p.x-pos.x,p.y-pos.y)<=p.hole/2+Math.max(d,0)+eps) ||
     d+1e-6>=requiredMm)return result;
  delete result.unresolvedReason;
  result.cls='hole-spacing';
  result.association={pairs:1,accepted:1,agree:true,basis:'drill-id-distance',tolMm:eps};
  result.evidence='孔中心距 '+distance.toFixed(6)+' mm，孔径 '+a.hole.toFixed(6)+' / '+b.hole.toFixed(6)+
    ' mm，孔边净距 '+d.toFixed(6)+' mm，低于要求 '+requiredMm+' mm。'+
    (distance<1e-6?'孔中心重合，请核对重复过孔。':'同网也需检查孔间距。');
  return result;
}
