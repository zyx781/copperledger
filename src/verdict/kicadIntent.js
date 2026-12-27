import { circle, CONTACT_TOL, primApproxErrMm, realizePrim, shapeDist } from './shapes.js';
import { footprintContacts, footprintSummary, groupOf, graphicShapes } from './kicadContacts.js';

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

// 只输出能复算的正证据。对外部贴片焊盘与桥脚寻找同一内点，
// 且该点必须在本封装同层所有已建模铜图形的填充和描边之外。
// 找不到点不代表被完全覆盖，更不能推断设计许可。过孔和带孔焊盘另查制造铜。
function beyondBridge(pad, other, layer, art, copper) {
  if (![pad,other].every(p=>p.kind==='pad' && p.padType==='smd' &&
      Number.isFinite(p.approxErrMm) && p.approxErrMm>=0)) return null;
  const graphics=art.filter(g=>g.raw?.component===pad.raw.component && g.layerIds?.includes(layer));
  if (!graphics.length || graphics.some(g=>g.layerIds.length!==1 ||
      (g.kind!=='fp_poly' && g.kind!=='track') || !g.points?.length ||
      !Number.isFinite(g.width) || g.width<0)) return null;
  // 大型、多分块图元不做穷举，控制每对的取样成本。
  const parts=[pad,other].map(p=>copper(p).shapes);
  if (parts.some(arr=>arr.length!==1) || graphics.reduce((n,g)=>n+g.points.length,0)>512) return null;
  const [a,b]=parts.map(arr=>arr[0]);
  if (![a,b].every(s=>['circle','poly','capsule'].includes(s.type) && !(s.pts?.length>512))) return null;
  const outline=graphics.flatMap(graphicShapes);
  if (!outline.length) return null;
  const x0=Math.max(a.bbox.minX,b.bbox.minX),x1=Math.min(a.bbox.maxX,b.bbox.maxX);
  const y0=Math.max(a.bbox.minY,b.bbox.minY),y1=Math.min(a.bbox.maxY,b.bbox.maxY);
  if (!(x1>x0 && y1>y0)) return null;
  const da=primApproxErrMm(pad),db=primApproxErrMm(other);
  let best=null;
  for (let i=1;i<18;i++) for (let j=1;j<18;j++) {
    const x=+(x0+(x1-x0)*i/18).toFixed(6), y=+(y0+(y1-y0)*j/18).toFixed(6);
    const point=circle({x,y},0);
    let margin=Math.min(-shapeDist(a,point)-da,-shapeDist(b,point)-db);
    const limit=best?.marginMm ?? CONTACT_TOL;
    if (!(margin>limit)) continue;
    for (const s of outline) {
      margin=Math.min(margin,shapeDist(s,point));
      if (!(margin>limit)) break;
    }
    const marginMm=Math.floor(margin*1e6)/1e6;
    if (marginMm>limit) best={x,y,layer,marginMm};
  }
  return best;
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
    graphics??=footprintSummary(footprintContacts(ir),ir).graphics;
    const common=graphics.filter(g=>{
      const graphic=byUid.get(g.uid);
      return graphic?.raw?.component===pad.raw.component && proof.layers.includes(g.layer) &&
        (!idOf(graphic) || unique(graphic)) &&
        involved.every(p=>g.contacts.some(c=>c.uid===p.uid)) &&
        g.nets.every(net=>group.some(p=>p.net===net));
    });
    // 外部铜既要实际触及同网桥脚，还要与两桥脚接触同一封装铜图形。
    if (!common.length) return null;
    const layers=[...new Set(common.map(g=>g.layer))];
    const witness=!direct && layers.length===1 && beyondBridge(pad,other,layers[0],art,copper);
    return {kind:direct?'netTie':'tieNeighbor',component:pad.raw.component,ref:pad.raw.designator,
      padUid:pad.uid,peerUid:peer.uid,peerNet:peer.net,members:group.map(p=>p.padNumber),
      graphicUids:common.map(g=>g.uid),...proof,layers,...(witness?{outsideGraphic:witness}:{})};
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
export function connectedPairReview(ir,entries,contacts,graphics) {
  const rows=[];
  let review;
  for (const {i,j} of contacts) {
    const a=entries[i],b=entries[j];
    if (!a.net || !b.net || a.net===b.net) continue;
    review??=contactReviewer(ir,graphics);
    const evidence=review(a.uid,b.uid) ?? {kind:'unknown'};
    rows.push({aUid:a.uid,bUid:b.uid,...evidence});
  }
  return {counts:summarizeContactReview(rows),rows};
}

// 按完整连通体找候选，不从截断的 shorts 或单对接触推断整组。
// 接入其他铜、分离锚点、跨网待核填充均需另查。
export function ncTerminalGroups(ir, report, components, graphics, splitPads) {
  const rows=report.contactReview.rows.filter(p=>p.kind==='ncPad');
  if (!rows.length) return [];
  const blocked=new Set(splitPads.map(p=>p.uid));
  for (const g of graphics) for (const c of g.contacts) blocked.add(c.uid);
  for (const p of report.pourInteraction.pendingPairs) {
    blocked.add(p.aUid);
    blocked.add(p.bUid);
  }
  const prims=new Map(ir.prims.map(p=>[p.uid,p]));
  const byUid=new Map();
  for (const c of components) for (const uid of c.uids) {
    byUid.set(uid,byUid.has(uid) ? null : c);
  }
  const candidates=new Map();
  for (const row of rows) {
    const c=byUid.get(row.aUid);
    if (!c || c.size!==row.padUids.length || c.nets.length!==c.size ||
        !row.padUids.every(uid=>byUid.get(uid)===c && !blocked.has(uid))) continue;
    if (!candidates.has(c)) candidates.set(c,[]);
    candidates.get(c).push(row);
  }
  const result=[];
  for (const [c,contacts] of candidates) {
    if (!contacts.every(r=>r.relations.every(t=>t.geometry==='overlap'))) continue;
    const pads=c.uids.map(uid=>prims.get(uid));
    if (pads.some(p=>p?.raw?.from!=='kicad:pad' || !['smd','thru_hole'].includes(p.padType))) continue;
    const ids=new Set(contacts.flatMap(p=>[p.aUid,p.bUid]));
    if (ids.size!==c.size) continue;
    const {ref,pad,pinFunction}=contacts[0];
    result.push({component:c.id,ref,pin:pad,pinFunction,uuids:pads.map(idOf).sort(),
      uids:c.uids,pairs:contacts.length});
  }
  return result;
}
