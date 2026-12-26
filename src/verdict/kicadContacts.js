import { capsule, poly, realizePrim, shapeDist, CONTACT_TOL, primApproxErrMm } from './shapes.js';

function shapeParts(graphic) {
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
    const parts=shapeParts(graphic);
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

// “接触到的网络”只陈述位置关系。一个无网图形可以同时碰到不同网络。
export function footprintSummary(hits) {
  const groups = new Map();
  for (const {graphic, prim, layer, geometry, errorMm} of hits) {
    if (!groups.has(graphic)) {
      groups.set(graphic, {uid:graphic.uid, uuid:graphic.raw.uuid, ref:graphic.raw.designator,
        kind:graphic.raw.from, layer, declaredGroups:graphic.raw.netTieGroups ?? [], contacts:[]});
    }
    groups.get(graphic).contacts.push({
      uid:prim.uid, uuid:prim.raw?.uuid, net:prim.net, kind:prim.kind,
      ref:prim.raw?.designator, pad:prim.padNumber, geometry, errorMm,
    });
  }
  const graphics=[...groups.values()];
  for (const g of graphics) {
    g.nets = [...new Set(g.contacts.map(c=>c.net).filter(Boolean))];
  }
  return {pairs:hits.length, graphics};
}

export function footprintWarning(summary) {
  if (!summary.pairs) return '';
  const ordinary = summary.graphics.filter(g=>!g.declaredGroups.length);
  const multi = ordinary.filter(g=>g.nets.length>1);
  const names = [...new Set(multi.map(g=>g.ref || g.uid))].slice(0,8).join('、');
  const extra = multi.length ? `其中 ${multi.length} 个未声明网络桥的图形同时接触多个网络（${names}），请核对封装和制造铜层。` : '';
  return `封装铜图形另查到 ${summary.pairs} 对几何接触，未自动归网。含网络桥声明的封装也须复核。${extra}`;
}
