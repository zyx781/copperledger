import { planeRing, localPlaneHoles } from '../geom/plane.js';

import { polyBBox } from '../geom/poly.js';

// F229 文字负片必须与先前全部曝光隔离。G02/G03 按最多 5° 分段，
// 弦高/弦长 <= tan(1.25°)/2，另留 4 个坐标格的圆心/终点误差。
function disjoint(points, hole, radius=0) {
  const bb=polyBBox(points);
  let span=0;
  for(let i=0;i<points.length;i++){
    const a=points[i], b=points[(i+1)%points.length];
    span=Math.max(span,Math.hypot(a.x-b.x,a.y-b.y));
  }
  const pad=radius+0.011*span+0.00004;
  return bb.maxX+pad<hole.minX || bb.maxY+pad<hole.minY ||
         bb.minX-pad>hole.maxX || bb.minY-pad>hole.maxY;
}

function safeTextHoles(masks,plot) {
  const {regions,draws,apertures}=plot;
  for(const {index,holes,drawCount} of masks){
    const poly=planeRing(regions[index].pts);
    if(!poly || !localPlaneHoles([{poly,holes}]))return false;
    for(const h of holes){
      const b=polyBBox(h);
      for(let i=0;i<index;i++)if(!disjoint(regions[i].pts,b))return false;
      for(let i=0;i<drawCount;i++){
        const d=draws[i],ap=apertures.get(d.ap);
        if(ap?.shape!=='C'||ap.params.length!==1||!(ap.diameter>0)||!disjoint([d.a,d.b],b,ap.diameter/2))return false;
      }
    }
  }
  return true;
}

// 内电层只接受开头的一个 PlaneZone 组。外层只接受验证过的文字局部镂空。
// 普通 LPC、跨组擦除或擦除走线不属于这个子集，禁止当作正片送入连通分析。
export function planeExposure() {
  const zones=[],masks=[];
  let textMask=null;
  let active=false,clear=false,invalid=false,seen=false,holeCount=0,prior=0;
  return {
    get active(){return active || !!textMask;},
    get clear(){return clear;},
    comment(s,empty,regionMode){
      if(s==='PlaneZone Start'){
        if(seen || !empty || regionMode || clear)invalid=true;
        seen=active=true;
      }else if(s==='PlaneZone End'){
        if(!active || !zones.length || regionMode || clear)invalid=true;
        active=false;
      }else if(active)invalid=true;
    },
    polarity(isClear,regionMode,graphic,plot){
      if(isClear && graphic?.group==='Text' && !seen && !active && !clear && !regionMode &&
         plot.regions.length>graphic.region && !plot.flashes.length && plot.draws.length===graphic.draw){
        const index=plot.regions.length-1;
        textMask=masks.at(-1);
        if(textMask?.index!==index){
          textMask={index,holes:[],drawCount:plot.draws.length};
          masks.push(textMask);
        }
        prior=holeCount;
        clear=true;
        return;
      }
      if(regionMode || (isClear && (!active || !zones.length || clear)) ||
          (clear && prior===holeCount))invalid=true;
      textMask=null;
      clear=isClear;
      prior=holeCount;
    },
    fail(){invalid=true;},
    region(points,regions){
      if (textMask) {
        const poly=planeRing(points);
        if(!poly || !clear){invalid=true;return;}
        textMask.holes.push(poly);
        holeCount++;
        return;
      }
      if (!active) {invalid=true;return;}
      const poly=planeRing(points);
      if (!poly) {invalid=true;return;}
      if (clear) {
        if (!zones.length) {invalid=true;return;}
        zones.at(-1).holes.push(poly);
        holeCount++;
      } else {
        const r={kind:'region',pts:poly,planeZone:true};
        zones.push({poly,holes:[],r});
        regions.push(r);
      }
    },
    finish(frame,unsupported,stats,textFrame,plot){
      if(masks.length){
        if(textFrame && !active && !seen && !clear && !invalid && !unsupported.length && safeTextHoles(masks,plot)){
          for(const {index,holes} of masks)plot.regions[index].holes=holes;
          stats.textHoles=holeCount;
          return false;
        }
        unsupported.push('文字 LPC 负片未确认局部包含或可能擦除其他铜，实际铜形没进 IR，不是没有。');
        return true;
      }
      if(!seen && !stats.lpcPolarityBlocks)return false;
      if(!frame || active || clear || invalid || unsupported.length || !localPlaneHoles(zones)){
        unsupported.push('LPC 擦除或 PlaneZone 分组超出已验证范围，未核对该文件的实际铜形。');
        return true;
      }
      for(const {r,holes} of zones)r.holes=holes;
      stats.planeZones=zones.length;
      stats.planeHoles=holeCount;
      return false;
    }
  };
}
