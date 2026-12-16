// 仅在离线 PCB 与报告的板号一致时使用。引擎的封装内对象名可能省略斜杠。
// ID 不跨版本共享，任何别名碰撞都不能作为唯一对象的证据。
import {circle,capsule,shapeDist} from './shapes.js';

const MIL = 0.0254;

/**
 * 焊盘/过孔的独立钻孔几何（mm）。圆孔 → circle，槽孔 → capsule（长轴胶囊）。
 * 读不到或参数不自洽返回 null，绝不把铜盘外径当孔径。
 */
export function holeGeometry(p) {
  if (!p) return null;
  if (p.kind === 'via') {
    if (p.raw?.viaType !== 'NORMAL' || p.raw.holeInferred ||
        ![p.x, p.y, p.hole, p.diameter].every(Number.isFinite) ||
        !(p.hole > 0 && p.hole < p.diameter) ||
        (p.hole === p.diameter / 2 && p.raw.holeExplicit !== true)) return null;
    const r = p.hole / 2;
    return { type: 'circle', shape: circle({ x: p.x, y: p.y }, r), widthMm: p.hole, heightMm: p.hole, r, center: { x: p.x, y: p.y } };
  }
  if (p.kind === 'pad') {
    const h = p.raw?.hole;
    if (!h || typeof h !== 'object' || p.raw?.unit !== 'mil' || ![p.x, p.y].every(Number.isFinite)) return null;
    const w = Number(h.width), ht = Number(h.height);
    if (!(Number.isFinite(w) && Number.isFinite(ht) && w > 0 && ht > 0)) return null;
    const type = String(h.holeType ?? '').toUpperCase();
    if (type === 'ROUND') {
      if (Math.abs(w - ht) > 1e-9) return null;
      const r = w * MIL / 2;
      return { type: 'circle', shape: circle({ x: p.x, y: p.y }, r), widthMm: w * MIL, heightMm: ht * MIL, r, center: { x: p.x, y: p.y } };
    }
    if (type === 'SLOT') {
      if (w < ht - 1e-9) return null;
      const W = w * MIL, H = ht * MIL, r = H / 2, half = (W - H) / 2;
      if (half <= 1e-12) {
        return { type: 'circle', shape: circle({ x: p.x, y: p.y }, r), widthMm: W, heightMm: H, r, center: { x: p.x, y: p.y } };
      }
      const deg = Number.isFinite(p.raw?.holeSlotAngleDeg) ? p.raw.holeSlotAngleDeg
        : Number.isFinite(p.rotation) ? p.rotation + Number(p.raw?.relativeAngle ?? 0) : NaN;
      if (!Number.isFinite(deg)) return null;
      const rad = deg * Math.PI / 180, dx = half * Math.cos(rad), dy = half * Math.sin(rad);
      const a = { x: p.x - dx, y: p.y - dy }, b = { x: p.x + dx, y: p.y + dy };
      return { type: 'capsule', shape: capsule(a, b, r), widthMm: W, heightMm: H, r, a, b, center: { x: p.x, y: p.y } };
    }
  }
  return null;
}

/** 铜盘外径等于自身圆孔直径：没有环形铜面积，不能作为导电铜参与铜间距裁定。 */
export function isZeroAnnulusPad(p) {
  if (p?.kind !== 'pad' || p.raw?.unit !== 'mil') return false;
  const h = p.raw?.hole, s = p.shapeMm ?? [];
  if (String(h?.holeType ?? '').toUpperCase() !== 'ROUND') return false;
  const d = Number(h.width);
  if (!(d > 0) || Math.abs(d - Number(h.height)) > 1e-9) return false;
  const type = String(s[0] ?? '').toUpperCase();
  return ['ELLIPSE', 'OVAL', 'CIRCLE'].includes(type) && s[1] === s[2] && Math.abs(Number(s[1]) - d * MIL) <= 1e-6;
}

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

// Hole × Hole 使用实际钻孔几何：圆孔、槽孔、封装焊盘孔与普通过孔统一按边界净距复算。
// 铜盘外径和网络名均不能替代孔间净距。
export function drillSpacing(v,source,pos,requiredMm,engineActualMm,tol){
  const a=source?.get(v.obj1),b=source?.get(v.obj2);
  const ha=holeGeometry(a),hb=holeGeometry(b);
  const result={cls:'unexplained',errorType:v.errorType,rule:v.ruleName??'',
    positionMm:{x:+pos.x.toFixed(4),y:+pos.y.toFixed(4)},layers:[...(v.layerIds??[])],
    requiredMm,engineActualMm,measuredMm:null,primA:describePrim(a),primB:describePrim(b),
    unresolvedReason:'unverified-drill',evidence:'缺少同板钻孔定义或孔间距证据，暂不裁定。'};
  if(v.errorType!=='Other Spacing'||!ha||!hb||a===b||!v.position||
     ![v.position.x,v.position.y,requiredMm,engineActualMm,tol].every(Number.isFinite)||requiredMm<=0||tol<0||
     engineActualMm<0|| !v.layerIds?.includes(12) ||
     !(a.layerIds.includes(12)||b.layerIds.includes(12)||a.layerIds.some(l=>b.layerIds.includes(l))))return result;
  const d=shapeDist(ha.shape,hb.shape);
  const marker=circle(pos,0);
  const offsets=[ha.shape,hb.shape].map(s=>Math.max(0,shapeDist(s,marker)));
  const eps=Math.min(tol,0.002);
  result.measuredMm=+d.toFixed(6);
  result.drill={holeTypes:[ha.type,hb.type],dimensionsMm:[[ha.widthMm,ha.heightMm],[hb.widthMm,hb.heightMm]],
    ...(ha.center&&hb.center?{centersMm:[ha.center,hb.center],centerDistanceMm:Math.hypot(ha.center.x-hb.center.x,ha.center.y-hb.center.y)}:{})};
  if(![d,eps,...offsets].every(Number.isFinite)||Math.abs(Math.max(0,d)-engineActualMm)>eps ||
     offsets.some(o=>o>Math.max(0,d)+eps) ||
     d+1e-6>=requiredMm)return result;
  delete result.unresolvedReason;
  result.cls='hole-spacing';
  result.association={pairs:1,accepted:1,agree:true,basis:'drill-id-distance',tolMm:eps};
  const holeLabel=h=>h.type==='capsule'?`槽孔 ${h.widthMm.toFixed(6)}×${h.heightMm.toFixed(6)} mm`:`圆孔 Ø${h.widthMm.toFixed(6)} mm`;
  result.evidence='按钻孔几何复算孔边净距 '+d.toFixed(6)+' mm（'+holeLabel(ha)+' × '+holeLabel(hb)+
    '），低于要求 '+requiredMm+' mm。'+
    (d<0?'两孔重叠，请核对钻孔。':(result.drill.centerDistanceMm!==undefined&&result.drill.centerDistanceMm<1e-6?'孔中心重合，请核对重复过孔。':'同网也需检查孔间距。'));
  return result;
}
