import { area, pointInPolygon, polyBBox, polygonBoundaryDistance, polygonClearance } from './poly.js';
import { segIntersects } from './dist.js';

// 仅接收简单闭环。按最左端排序，跳过不可能相交的边对。
export function planeRing(points) {
  if (!Array.isArray(points) || points.some(p=>!Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return null;
  const pts=points.filter((p,i)=>Math.hypot(p.x-points[(i+1)%points.length].x,p.y-points[(i+1)%points.length].y)>1e-10);
  if (pts.length<3 || !(area(pts)>0) || !Number.isFinite(area(pts))) return null;
  const edges=pts.map((a,i)=>{
    const b=pts[(i+1)%pts.length];
    return {a,b,i,left:Math.min(a.x,b.x),right:Math.max(a.x,b.x),low:Math.min(a.y,b.y),high:Math.max(a.y,b.y)};
  }).sort((a,b)=>a.left-b.left);
  for (let i=0;i<edges.length;i++) {
    const a=edges[i];
    for(let j=i+1;j<edges.length && edges[j].left<=a.right;j++){
      const b=edges[j], gap=Math.abs(b.i-a.i);
      if (gap===1 || gap===pts.length-1 || a.high<b.low || a.low>b.high)continue;
      if (segIntersects(a.a,a.b,b.a,b.b))return null;
    }
  }
  return pts;
}

// Gerber LPC 擦除所有既有曝光。只有孔完全位于最近一块铜内、孔间互不相交，
// 并且不擦除更早的铜时，才能等价地把它们挂在最近的正片区域下。
export function localPlaneHoles(zones) {
  const previous=[];
  for (const {poly,holes} of zones) {
    const boxes=[];
    for(const h of holes) {
      if (!inside(poly,h)) return false;
      const bb=polyBBox(h);
      for (const item of boxes) if (touches(item,h,bb)) return false;
      for (const before of previous) {
        if (touches(before,h,bb) && !before.holes.some(clear=>inside(clear,h))) return false;
      }
      boxes.push({poly:h,bb});
    }
    previous.push({poly,holes,bb:polyBBox(poly)});
  }
  return true;
}
const inside=(r,h)=>pointInPolygon(r,h[0]) && polygonBoundaryDistance(r,h)>0;
function touches(item,h,b) {
  const a=item.bb;
  if(a.maxX<b.minX || a.maxY<b.minY || b.maxX<a.minX || b.maxY<a.minY)return false;
  return polygonClearance(item.poly,h)<=0;
}
