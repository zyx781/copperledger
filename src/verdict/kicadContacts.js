import { capsule, poly, realizePrim, shapeDist, CONTACT_TOL, primApproxErrMm } from './shapes.js';

export function graphicShapes(graphic) {
  if (graphic.kind === 'track') return realizePrim(graphic, graphic.layerIds).shapes;
  const {points, width, filled} = graphic;
  const parts = filled ? [poly(points)] : [];
  if (width > 0) {
    for (let i=0; i<points.length; i++) {
      parts.push(capsule(points[i], points[(i+1) % points.length], width/2));
    }
  }
  return parts;
}

function box(parts) {
  const b = {minX:Infinity, minY:Infinity, maxX:-Infinity, maxY:-Infinity};
  for (const {bbox} of parts) {
    b.minX=Math.min(b.minX,bbox.minX); b.minY=Math.min(b.minY,bbox.minY);
    b.maxX=Math.max(b.maxX,bbox.maxX); b.maxY=Math.max(b.maxY,bbox.maxY);
  }
  return b;
}

const near = (a,b) => a.minX <= b.maxX + CONTACT_TOL && a.maxX + CONTACT_TOL >= b.minX
  && a.minY <= b.maxY + CONTACT_TOL && a.maxY + CONTACT_TOL >= b.minY;

function distance(parts, other) {
  let best=Infinity;
  for (const s of parts) for (const t of other) {
    if (!near(s.bbox,t.bbox)) continue;
    best=Math.min(best,shapeDist(s,t));
    if (best < -CONTACT_TOL) return best;
  }
  return best;
}

// 不把无网络的图形强行归到某个接触到的网络。识别器只读取板文件，
// 另一层再拿原生判词核对。每个图形和图元至多一对，避免描边和填充重复统计。
export function footprintContacts(ir) {
  const art=[...(ir.reviewLines ?? []), ...(ir.reviewPolygons ?? [])];
  const hits=[];
  if (!art.length) return hits;
  const shapes=art.map(graphic=>{
    const parts=graphicShapes(graphic);
    return {graphic, parts, bbox:box(parts)};
  });
  for (const prim of ir.prims) {
    const other=realizePrim(prim,ir.copperLayers);
    if (!other.shapes.length) continue;
    const bounds=box(other.shapes);
    for (const {graphic,parts,bbox} of shapes) {
      const layer=graphic.layerIds[0];
      if (!other.layers.includes(layer) || !near(bbox,bounds)) continue;
      const d=distance(parts,other.shapes);
      if (!(d <= CONTACT_TOL)) continue;
      hits.push({graphic,prim,layer,geometry:d < -CONTACT_TOL?'overlap':'touch',errorMm:primApproxErrMm(prim)});
    }
  }
  return hits;
}

// 逐对定位要求脚号唯一。核对图形接触到的网络集合时，同脚号同网可有多块铜。
export function groupOf(pad,pads,{allowSplit=false}={}) {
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
      if (!matches.length || (!allowSplit && matches.length!==1)) return null;
      for (const p of matches) {
        if (!Array.isArray(p.raw.netTieGroups) || p.raw.netTieGroups.length!==fields.length ||
            !fields.every((s,i)=>p.raw.netTieGroups[i]===s) ||
            (matches.length>1 && (!p.net || p.net!==matches[0].net))) return null;
        members.push(p);
      }
    }
    if (members.includes(pad)) group=members;
  }
  return group;
}

// 未赋网图形同时碰到不同网络时，只能用本封装同一组实际相接的桥脚解释。
// 同一封装另有网络桥声明，不能替一条无关铜线消除警告。
function coversNets(g,pads) {
  const touched=new Set(g.contacts.map(p=>p.uid));
  if (!Array.isArray(g.declaredGroups) || !g.declaredGroups.length) return false;
  for (const pad of pads) {
    if (!touched.has(pad.uid) || pad.raw.netTieGroups?.length!==g.declaredGroups.length ||
        !g.declaredGroups.every((s,i)=>s===pad.raw.netTieGroups[i])) continue;
    const group=groupOf(pad,pads,{allowSplit:true});
    if (group && g.nets.every(net=>group.some(p=>p.net===net && touched.has(p.uid)))) return true;
  }
  return false;
}

// 未赋网封装铜接触有脚号但没有网名的焊盘时，不能由空网络集合推出无需复核。
// 无脚号的机械焊盘仍展示在原始几何表，不计入这一项。
export function unnamedPadContact(c) {
  return c.kind==='pad' && !!String(c.pad??'').trim() && !String(c.net??'').trim();
}

export function footprintSummary(hits,ir) {
  const groups = new Map();
  for (const {graphic, prim, layer, geometry, errorMm} of hits) {
    if (!groups.has(graphic)) {
      groups.set(graphic, {uid:graphic.uid, uuid:graphic.raw.uuid, ref:graphic.raw.designator, value:graphic.raw.value,
        kind:graphic.raw.from, component:graphic.raw.component, layer, declaredGroups:graphic.raw.netTieGroups ?? [], contacts:[]});
    }
    groups.get(graphic).contacts.push({
      uid:prim.uid, uuid:prim.raw?.uuid, net:prim.net, kind:prim.kind,
      ref:prim.raw?.designator, pad:prim.padNumber, geometry, errorMm,
    });
  }
  const graphics=[...groups.values()];
  const components=new Map();
  if (graphics.length) for (const p of ir?.prims ?? []) {
    if (p.kind!=='pad' || !p.raw?.component) continue;
    if (!components.has(p.raw.component)) components.set(p.raw.component,[]);
    components.get(p.raw.component).push(p);
  }
  for (const g of graphics) {
    g.nets = [...new Set(g.contacts.map(c=>c.net).filter(Boolean))];
    g.multiNetRisk=g.nets.length>1 && !coversNets(g,components.get(g.component)??[]);
  }
  return {pairs:hits.length, graphics};
}

export function footprintWarning(summary) {
  if (!summary.pairs) return '';
  const multi = summary.graphics.filter(g=>g.multiNetRisk);
  const unnamed = summary.graphics.reduce((n,g)=>n+g.contacts.filter(unnamedPadContact).length,0);
  const names = [...new Set(multi.map(g=>g.ref || g.uid))].slice(0,8).join('、');
  const extra = multi.length ? `其中 ${multi.length} 个图形同时接触多个网络，不能由同组桥脚解释（${names}），请核对封装和制造铜层。` : '';
  return `封装铜图形另查到 ${summary.pairs} 对几何接触，未自动归网。含网络桥声明的封装也须复核。${extra}${unnamed ? `另查有脚号的无网名焊盘接触 ${unnamed} 对，须核对网络与封装意图。` : ''}`;
}
