import { picks, keyedId, parsePath } from './epru.js';
import { planeRing, localPlaneHoles } from '../geom/plane.js';

// 层号在 LAYER_FILL 键中。与 POURED 不同，平面坐标是 mil，ARC 角度是 0.1 度。
function planeFill(part,layer,arcSense,scale) {
  if (!part?.id || part.width!==0 || !Array.isArray(part.path) || !part.path.length) return null;
  const rings=[];
  let approxErrMm=0;
  for(const raw of part.path) {
    if (!Array.isArray(raw) || !Number.isFinite(raw[0]) || !Number.isFinite(raw[1])) return null;
    const path=raw.slice();
    for(let i=2;i<path.length;) {
      if(path[i]==='ARC') {
        const angle=path[i+1];
        if(!Number.isFinite(angle) || Math.abs(angle)>=3600 || !angle)return null;
        path[i+1]=angle/10;
        i+=2;
      } else if(path[i]==='L') i++;
      if (!Number.isFinite(path[i]) || !Number.isFinite(path[i+1]))return null;
      i+=2;
    }
    const p=parsePath(path,{scale,arcSense,openPaths:'endpoint',tolMm:0.0002});
    if (p.unparsed.length || p.open.length || p.rings.length!==1) return null;
    const ring=planeRing(p.rings[0]);
    if(!ring)return null;
    rings.push(ring);
    approxErrMm=Math.max(approxErrMm,p.approxErrMm);
  }
  const [poly,...holes]=rings;
  return {id:String(part.id),kind:'pour',geometrySource:'filled',net:String(part.netName??''),
    layerIds:[layer.id],locked:!!part.locked,name:layer.name,priority:0,poly,holes,approxErrMm,
    raw:{from:'LAYER_FILL',unit:'mil',angleScale:0.1,holes:holes.length}};
}

export function savedPlanes(doc,layers,arcSense,scale) {
  const enabled=layers.filter(l=>l.type==='PLANE');
  const result={modeled:0,holes:0,pendingLayers:[]},prims=[];
  if(!enabled.length)return {prims};
  const data=picks(doc,'LAYER_FILL');
  for(const layer of enabled) {
    const rows=data.filter(t=>keyedId(t.hdr.id)?.[1]===layer.id);
    const items=rows.length===1 && rows[0].body?.fill;
    const zones=Array.isArray(items)?items.map(p=>planeFill(p,layer,arcSense,scale)):[];
    if(layers.filter(l=>l.id===layer.id).length!==1 || !zones.length || zones.some(p=>!p) ||
        new Set(zones.map(p=>p.id)).size!==zones.length || !localPlaneHoles(zones)) {
      result.pendingLayers.push(layer.id);
      continue;
    }
    result.modeled+=zones.length;
    for(const z of zones){result.holes+=z.holes.length;prims.push(z);}
  }
  return {prims,meta:result};
}
