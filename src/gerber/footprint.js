import { pointInPolygon } from '../geom/poly.js';
import { CONTACT_TOL, realizePrim, shapeDist } from '../verdict/shapes.js';
import { footprintContacts, footprintSummary } from '../verdict/kicadContacts.js';


// 只在已按原板层、原点对齐的文件上查找图形。位号不是唯一键。
// KiCad 以纳米保存坐标，先统一到相同的格点，不扩大连通判定的容差。
const nm=n=>Math.round(n*1e6);
const xy=p=>`${nm(p.x)},${nm(p.y)}`;
const key=(...fields)=>JSON.stringify(fields);
const lineKey=(a,b,width)=>key('line',nm(width),...[xy(a),xy(b)].sort());

// 环可从任意顶点起笔、反向输出。拒绝重复顶点，不能按包围盒或无序点集推断同形。
function ringKey(points) {
  const ids=points.map(xy);
  if (ids[0]===ids.at(-1)) ids.pop();
  if (ids.length<3 || new Set(ids).size!==ids.length) return null;
  let first=0;
  for (let i=1;i<ids.length;i++) if (ids[i]<ids[first]) first=i;
  const ordered=ids.slice(first).concat(ids.slice(0,first));
  if (ordered[1]>ordered.at(-1)) return key('ring',ordered[0],ordered.slice(1).reverse());
  return key('ring',ordered[0],ordered.slice(1));
}

function partsOf(g) {
  const ps=g.points;
  if (g.kind==='track') return ps.length===2 ? [lineKey(...ps,g.width)] : [];
  if (g.kind!=='fp_poly') return [];
  const ring=ringKey(ps);
  if (!ring) return [];
  const parts=g.filled ? [ring] : [];
  if (g.width>0) {
    const n=ps.length-Number(xy(ps[0])===xy(ps.at(-1)));
    for (let i=0;i<n;i++) parts.push(lineKey(ps[i],ps[(i+1)%n],g.width));
  }
  return parts;
}

function location(g) {
  const ps=g.points;
  const n=ps.length-Number(xy(ps[0])===xy(ps.at(-1)));
  const center={x:0,y:0};
  for (let i=0;i<n;i++) {
    center.x+=ps[i].x/n;
    center.y+=ps[i].y/n;
  }
  // 凹形平均点可能不在铜内。取一个已知在铜上的顶点供定位。
  const p=g.kind==='track' || (g.filled && pointInPolygon(ps,center)) ? center : ps[0];
  return {x:+p.x.toFixed(6),y:+p.y.toFixed(6)};
}

function unique(map,k,v) {
  map.set(k,map.has(k) ? null : v);
}

// 直接到制造侧找另一个对象。焊盘要求同位号、脚号、层和位置，走线要求同网同宽同端点。
// 触碰的网络还要有对应标注才能用于定位跨网连接。未标网名的焊盘只保留几何证据。
function peerEvidence(gconn,padLabels,byUid,compOf) {
  const pads=new Map(),flashes=new Map(),tracks=new Map(),vias=new Map(),fills=new Map();
  const stack=gconn.meta.copperLayerIds;
  for (const p of gconn.board.prims) {
    const r=p.raw;
    if (r?.flashIndex!==undefined) flashes.set(key(r.plotLayer,r.flashIndex),p);
    if (r?.viaNet) unique(vias,key(r.plotLayer,r.viaNet,xy(p),nm(p.shapeMm[1])),p);
    if (r?.regionIndex!==undefined && !r.component && r.netName) {
      const ring=ringKey(p.poly);
      if (ring) unique(fills,key(p.layerIds[0],r.netName,ring),p);
    }
    if (r?.drawIndex!==undefined && !r.component && r.netName) {
      unique(tracks,key(p.layerIds[0],r.netName,lineKey(...p.points,p.width)),p);
    }
  }
  for (const r of padLabels.rows) {
    if (r.uid===undefined) continue;
    const p=flashes.get(key(r.layer,r.index));
    if (p) unique(pads,key(r.layer,r.uid),{p,net:r.gerberNet});
  }
  return (c,layer,comp,shapes)=>{
    const src=byUid.get(c.uid);
    let p,net;
    if (c.kind==='pad') ({p,net}=pads.get(key(layer,c.uid))??{});
    if (c.kind==='track' && c.net && src?.points?.length===2) {
      p=tracks.get(key(layer,c.net,lineKey(...src.points,src.width)));
      net=p?.raw.netName;
    }
    if (c.kind==='via' && c.net && src?.diameter>src?.hole && src.hole>0) {
      p=vias.get(key(layer,c.net,xy(src),nm(src.diameter)));
      net=p?.raw.viaNet;
    }
    if (c.kind==='pour' && c.net && src?.geometrySource==='filled' && !src.holes?.length) {
      const ring=ringKey(src.poly);
      if (ring) p=fills.get(key(layer,c.net,ring));
      net=p?.raw.netName;
    }
    if (!p || compOf.get(p.uid)!==comp) return null;
    const peer=realizePrim(p,stack);
    // 经其他铜相连不代表两个对象直接接触。
    const reachesCopper=b=>{
      if (c.kind!=='via') return true;
      // 过孔的外圆已相交，还要有图形伸到钻孔外。线帽与单环多边形都是连通的。
      const d=q=>Math.hypot(q.x-src.x,q.y-src.y);
      const hole=src.hole/2+CONTACT_TOL;
      return b.type==='capsule' ? Math.max(d(b.a),d(b.b))+b.r>hole :
        b.type==='poly' && b.pts.some(q=>d(q)>hole);
    };
    if (!peer.shapes.some(a=>shapes.some(b=>shapeDist(a,b)<=CONTACT_TOL && reachesCopper(b)))) return null;
    return {gerberUid:p.uid,index:p.raw.flashIndex??p.raw.drawIndex??p.raw.regionIndex,gerberNet:net??null,
      sameNet:!!net && c.net===net};
  };
}


export function kicadFootprintCopper(ir,gconn,join,prepared,padLabels) {
  const graphics=[...(ir.reviewLines??[]),...(ir.reviewPolygons??[])];
  const rows=[];
  const counts={graphics:0,located:0,ambiguous:0,contacts:0,confirmedContacts:0,linked:0};
  if (!graphics.length) return {counts,rows};
  const summary=footprintSummary(footprintContacts(ir),ir);
  const groups=new Map(summary.graphics.map(g=>[g.uid,g]));
  const files=new Map(prepared.filter(f=>typeof f.layer==='number').map(f=>[f.layer,f.name]));
  const compOf=new Map(),objects=new Map(),owners=new Map();
  for (const c of gconn.conn.components) for (const uid of c.uids) compOf.set(uid,c.id);
  const multi=new Map(join.multiNet.map(m=>[m.comp,m]));
  for (const p of gconn.board.prims) {
    if (!p.raw?.component) continue;
    const part=p.kind==='track' ? lineKey(...p.points,p.width) : p.kind==='pour' ? ringKey(p.poly) : null;
    if (part) unique(objects,key(p.layerIds[0],p.raw.component,part),p);
  }
  const planned=graphics.map(g=>{
    const layer=g.layerIds[0],ref=g.raw?.designator;
    const keys=ref ? partsOf(g).map(part=>key(layer,ref,part)) : [];
    for (const k of keys) unique(owners,k,g);
    return {g,keys,layer,ref};
  });
  const byUid=new Map(ir.prims.map(p=>[p.uid,p]));
  const peer=peerEvidence(gconn,padLabels,byUid,compOf);
  for (const {g,keys,layer,ref} of planned) {
    const group=groups.get(g.uid);
    if (!group) continue;
    const {uid,uuid,value,declaredGroups,multiNetRisk,nets,contacts}=group;
    const row={uid,uuid,ref,value,layer,file:files.get(layer)??null,declaredGroups,multiNetRisk,nets,
      status:'unlocated',expectedParts:keys.length,contacts:contacts.map(c=>({...c,plot:null}))};
    rows.push(row);
    counts.graphics++;
    counts.contacts+=contacts.length;
    if (!row.file || !keys.length) continue;
    const parts=keys.map(k=>objects.get(k));
    if (keys.some(k=>!owners.get(k)) || parts.includes(null)) {
      row.status='ambiguous';
      counts.ambiguous++;
      continue;
    }
    if (parts.includes(undefined)) continue;
    const comps=new Set(parts.map(p=>compOf.get(p.uid)));
    if (comps.has(undefined) || comps.size!==1) continue;
    const [comp]=comps;
    const position=location(g);
    const shapes=parts.flatMap(p=>realizePrim(p,gconn.meta.copperLayerIds).shapes);
    const drawIndices=parts.filter(p=>p.kind==='track').map(p=>p.raw.drawIndex);
    const regionIndex=parts.find(p=>p.kind==='pour')?.raw.regionIndex??null;
    Object.assign(row,{status:'located',comp,position,drawIndices,regionIndex});
    counts.located++;
    const named=new Set();
    for (const c of row.contacts) {
      c.plot=peer(c,layer,comp,shapes);
      if (!c.plot) continue;
      counts.confirmedContacts++;
      if (c.plot.sameNet) named.add(c.net);
    }
    const m=multi.get(comp);
    const confirmedNets=m?.nets.filter(net=>named.has(net))??[];
    if (confirmedNets.length<2) continue;
    // 保留原跨网计数及包围盒中心，补上确实同时碰到两个已标注网络的图形位置。
    (m.graphicLocations??=[]).push({ref,uid,value,layer,position,confirmedNets,declaredGroups,multiNetRisk});
    row.confirmedNets=confirmedNets;
    counts.linked++;
  }
  return {counts,rows};
}
