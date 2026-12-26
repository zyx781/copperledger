import { CONTACT_TOL, primApproxErrMm, realizePrim, shapeDist } from './shapes.js';
import { footprintContacts, footprintSummary } from './kicadContacts.js';

// 只描述有几何证据的接触场景，不决定豁免，不修改连通体和原始判词。
export const reviewKinds = ['netTie','tieNeighbor','ncPad','pendingPour','graphicUuid','graphicPosition','unknown'];

export function summarizeContactReview(rows) {
  const counts=Object.fromEntries(reviewKinds.map(k=>[k,0]));
  for (const row of rows) counts[row.kind]++;
  return {total:rows.length,...counts};
}

function append(map,key,value) {
  if (!map.has(key)) map.set(key,[]);
  map.get(key).push(value);
}

function idOf(p) {
  const id=p.raw?.uuid;
  return typeof id==='string' && !id.includes('|') && !/^0+(?:-0+)*$/.test(id.trim()) ? id.trim() : '';
}

// 要求组内脚号各对应一个实物焊盘，组间不能重复使用同一脚号。
function groupOf(pad,pads) {
  const fields=pad.raw.netTieGroups;
  if (!Array.isArray(fields) || !fields.length) return null;
  const used=new Set();
  let group;
  for (const field of fields) {
    if (typeof field!=='string') return null;
    const numbers=field.split(',').map(s=>s.trim());
    if (numbers.length<2) return null;
    const members=[];
    for (const n of numbers) {
      if (!n || used.has(n)) return null;
      used.add(n);
      const matches=pads.filter(p=>p.padNumber===n);
      if (matches.length!==1 || !Array.isArray(matches[0].raw.netTieGroups) ||
          matches[0].raw.netTieGroups.length!==fields.length ||
          !fields.every((s,i)=>matches[0].raw.netTieGroups[i]===s)) return null;
      members.push(matches[0]);
    }
    if (members.includes(pad)) group=members;
  }
  return group;
}

// 一个引脚可能有多个独立的 NC 网名。只认同封装、同脚号、同功能且各网仅此一物。
// 同号普通焊盘或仅有 unconnected- 前缀都不足以说明未连接。
function ncGroup(pad,pads,uses) {
  const {designator, pinFunction}=pad.raw;
  if (!designator || !pinFunction || !pad.padNumber) return null;
  const prefix='unconnected-('+designator+'-'+pinFunction+'-Pad'+pad.padNumber+')';
  const group=pads.filter(p=>p.padNumber===pad.padNumber);
  const valid=group.every(p=>p.raw.designator===designator && p.raw.pinFunction===pinFunction &&
    p.raw.pinType==='passive+no_connect' && !p.raw.netTieGroups?.length && uses.get(p.net)===1 &&
    typeof p.net==='string' && p.net.startsWith(prefix) && /^(?:_[1-9]\d*)?$/.test(p.net.slice(prefix.length)));
  return valid && group.length>1 ? group : null;
}

export function contactReviewer(ir, graphics) {
  if (!Array.isArray(ir.copperLayers) || !ir.copperLayers.length) return ()=>null;
  const byUid=new Map(),byComponent=new Map(),uses=new Map(),ids=new Map(),realized=new Map();
  const art=[...(ir.reviewLines??[]),...(ir.reviewPolygons??[])];
  for (const p of [...(ir.prims??[]),...art]) {
    byUid.set(p.uid,byUid.has(p.uid) ? null : p);
    const id=idOf(p);
    if (id) ids.set(id,(ids.get(id)??0)+1);
    if (p.kind==='pad' && p.raw?.component) append(byComponent,p.raw.component,p);
    if (p.net) uses.set(p.net,(uses.get(p.net)??0)+1);
  }
  const unique=p=>!!p && p.uid!=null && byUid.get(p.uid)===p && ids.get(idOf(p))===1;
  function copper(p) {
    if (!realized.has(p)) realized.set(p,realizePrim(p,ir.copperLayers));
    return realized.get(p);
  }
  // 不能由两条接触链推断第三条接触。逐对求交，再取共同铜层。
  function contact(prims) {
    const parts=prims.map(copper);
    const layers=parts[0].layers.filter(l=>parts.every(p=>p.layers.includes(l)));
    if (!layers.length) return null;
    const relations=[];
    for (let i=0;i<parts.length;i++) for (let j=i+1;j<parts.length;j++) {
      let min=Infinity;
      for (const a of parts[i].shapes) for (const b of parts[j].shapes) min=Math.min(min,shapeDist(a,b));
      if (!(min<=CONTACT_TOL)) return null;
      relations.push({aUid:prims[i].uid,bUid:prims[j].uid,geometry:min < -CONTACT_TOL?'overlap':'touch',
        errorMm:primApproxErrMm(prims[i])+primApproxErrMm(prims[j])});
    }
    return {layers,relations};
  }
  function bridge(pad,other) {
    if (pad.kind!=='pad' || !pad.raw?.component || !pad.raw.netTieGroups?.length) return null;
    const group=groupOf(pad,byComponent.get(pad.raw.component));
    if (!group || !group.every(p=>unique(p) && p.net)) return null;
    const direct=group.includes(other);
    if (!direct && (pad.raw.component===other.raw?.component || !['pad','track','via'].includes(other.kind))) return null;
    const peers=group.filter(p=>p.net===other.net);
    if (peers.length!==1) return null;
    const peer=peers[0];
    const involved=direct ? [pad,peer] : [pad,peer,other];
    const proof=contact(involved);
    if (!proof) return null;
    graphics??=footprintSummary(footprintContacts(ir)).graphics;
    const common=graphics.filter(g=>{
      const graphic=byUid.get(g.uid);
      return graphic?.raw?.component===pad.raw.component && proof.layers.includes(g.layer) &&
        (!idOf(graphic) || unique(graphic)) &&
        involved.every(p=>g.contacts.some(c=>c.uid===p.uid)) &&
        g.nets.every(net=>group.some(p=>p.net===net));
    });
    // 外部铜既要实际触及同网桥脚，还要与两桥脚接触同一封装铜图形。
    if (!common.length) return null;
    return {kind:direct?'netTie':'tieNeighbor',component:pad.raw.component,ref:pad.raw.designator,
      padUid:pad.uid,peerUid:peer.uid,peerNet:peer.net,members:group.map(p=>p.padNumber),
      graphicUids:common.map(g=>g.uid),...proof,layers:[...new Set(common.map(g=>g.layer))]};
  }
  return (aUid,bUid)=>{
    const a=byUid.get(aUid),b=byUid.get(bUid);
    if (!unique(a) || !unique(b) || !a.net || !b.net || a.net===b.net) return null;
    if (a.kind==='pad' && b.kind==='pad' && a.raw.component && a.raw.component===b.raw.component &&
        a.padNumber===b.padNumber) {
      const group=ncGroup(a,byComponent.get(a.raw.component),uses);
      if (!group?.includes(b) || !group.every(unique)) return null;
      const proof=contact([a,b]);
      return proof && {kind:'ncPad',component:a.raw.component,ref:a.raw.designator,pad:a.padNumber,
        pinFunction:a.raw.pinFunction,padUids:group.map(p=>p.uid),...proof};
    }
    const first=bridge(a,b);
    if (first?.kind==='netTie') return first;
    const second=bridge(b,a);
    return first && second ? null : first ?? second;
  };
}

// 离线连通报告按物理接触对列线索。与 DRC 的单方判词分母不同。
export function connectedPairReview(ir,entries,contacts) {
  const rows=[];
  let review;
  for (const {i,j} of contacts) {
    const a=entries[i],b=entries[j];
    if (!a.net || !b.net || a.net===b.net) continue;
    review??=contactReviewer(ir);
    const evidence=review(a.uid,b.uid) ?? {kind:'unknown'};
    rows.push({aUid:a.uid,bUid:b.uid,...evidence});
  }
  return {counts:summarizeContactReview(rows),rows};
}
