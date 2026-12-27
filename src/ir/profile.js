import { stitchLoops } from './outline.js';
import { segIntersects } from '../geom/dist.js';
import { polyBBox } from '../geom/poly.js';

// 仅给板框外接尺寸与原点的核验提供证据。不能据此认定孔洞、板边间距或铣刀路径正确。
// 输入必须是单闭环。拼接只看端点，外接框始终取全部原坐标，接缝漂移单列。
export function profileBounds(segs, tolMm=0) {
  if (!segs.length || segs.some(s=>!s || s.length<2)) return null;
  const raw=segs.flat();
  if (raw.length>8192 || raw.some(p=>!Number.isFinite(p.x+p.y))) return null;
  const graph=stitchLoops(segs,{tolMm,minAreaMm2:1e-8});
  if (graph.loops.length!==1 || graph.openChains.length || graph.ambiguous.length ||
      graph.degenerate.length || graph.loops[0].segments!==segs.length) return null;
  const pts=graph.loops[0].pts.slice(0,-1), n=pts.length;
  if (n<3) return null;
  // 排除交叉环和零长边。首尾也相邻，不能把闭合接头算成交叉。
  const edges=pts.map((a,i)=>({a,b:pts[(i+1)%n]}));
  for (let i=0;i<n;i++) {
    const {a,b}=edges[i];
    if (Math.hypot(b.x-a.x,b.y-a.y)<=tolMm) return null;
    for (let j=i+2;j<n;j++) {
      if (i===0 && j===n-1) continue;
      const {a:c,b:d}=edges[j];
      if (Math.max(a.x,b.x)<Math.min(c.x,d.x) || Math.max(c.x,d.x)<Math.min(a.x,b.x) ||
          Math.max(a.y,b.y)<Math.min(c.y,d.y) || Math.max(c.y,d.y)<Math.min(a.y,b.y)) continue;
      if (segIntersects(a,b,c,d)) return null;
    }
  }
  let maxGapMm=0, seams=0;
  if (tolMm) {
    const ends=segs.flatMap(s=>[s[0],s.at(-1)]);
    for (let i=0;i<ends.length;i++) {
      let hits=0;
      for (let j=0;j<ends.length;j++) {
        if (i===j) continue;
        const gap=Math.hypot(ends[i].x-ends[j].x,ends[i].y-ends[j].y);
        if (gap>tolMm) continue;
        hits++;
        if (gap>0 && i<j) {seams++;maxGapMm=Math.max(maxGapMm,gap);}
      }
      if (hits!==1) return null;
    }
  }
  return {bbox:polyBBox(raw),segments:segs.length,tolMm,seams,maxGapMm};
}
