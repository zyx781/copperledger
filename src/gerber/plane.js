import { planeRing, localPlaneHoles } from '../geom/plane.js';

// 仅接受文件开头的一个 PlaneZone 组，先画外环、再局部擦除。后续正片可重新加铜。
// 普通 LPC、跨组擦除或擦除走线不属于这个子集，禁止当作正片送入连通分析。
export function planeExposure() {
  const zones=[];
  let active=false,clear=false,invalid=false,seen=false,holeCount=0,prior=0;
  return {
    get active(){return active;},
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
    polarity(isClear,regionMode){
      if(regionMode || (isClear && (!active || !zones.length || clear)) ||
          (clear && prior===holeCount))invalid=true;
      clear=isClear;
      prior=holeCount;
    },
    fail(){invalid=true;},
    region(points,regions){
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
    finish(frame,unsupported,stats){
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
