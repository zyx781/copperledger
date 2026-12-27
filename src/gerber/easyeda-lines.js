import { nativePlot } from './easyeda-drill.js';

// 覆盖了同一位置，不代表制造文件真的输出过这条线。只对已知导出格式的 Track 组
// 比较独立直线，不能用泪滴、覆铜、弧线离散段或相邻网络的铜替它作证。
const tick=1e5;
const half=0.50001/tick;
const grid=n=>[...new Set([Math.floor(n*tick),Math.ceil(n*tick)])].filter(k=>Math.abs(n-k/tick)<=half);
const key=(a,b)=>a<b ? a+'/'+b : b+'/'+a;

function plotIndex(layers,origin){
  const index=new Map();
  const xy=p=>Math.round((p.x-origin.x)*tick)+','+Math.round((p.y-origin.y)*tick);
  for(const g of layers){
    const plot=g.parsed;
    for(const d of plot.draws){
      if(!d.trackLine)continue;
      const ap=plot.apertures.get(d.ap);
      if(ap?.shape!=='C' || ap.params.length!==1 || !(ap.diameter>0))continue;
      const k=g.layer+':'+key(xy(d.a),xy(d.b));
      if(!index.has(k))index.set(k,new Map());
      const widths=index.get(k);
      if(!widths.has(ap.diameter))widths.set(ap.diameter,{width:ap.diameter,count:0,used:0});
      widths.get(ap.diameter).count++;
    }
  }
  return index;
}

export function checkTrackLines(ir,eda,checks){
  if(ir.exportMeta?.channel!=='epro2-offline' || !eda.origin)return null;
  const layers=eda.layers.filter(g=>Number.isInteger(g.layer));
  if(!layers.length || !layers.every(nativePlot))return null;
  const lines=(ir.prims??[]).filter(p=>p.kind==='track' && p.raw?.from==='LINE');
  if(!lines.length)return null;
  const name='嘉立创直线 ↔ Gerber Track 独立线段';
  if(!layers.some(g=>g.parsed.comments.some(c=>c.startsWith('Object Configs:')) || g.parsed.hasTrackGroup))return null;
  const trackConfig=g=>{
    const headers=g.parsed.comments.filter(c=>c.startsWith('Object Configs:'));
    return headers.length===1 && headers[0].slice('Object Configs:'.length).split(',').some(t=>t.trim()==='Track');
  };
  if(layers.some(g=>g.parsed.trackError || !trackConfig(g)) || new Set(layers.map(g=>g.layer)).size!==layers.length){
    checks.push({name,ok:null,detail:'铜层重复或 Track 分组与导出对象不完整，直线来源没进 IR，不是没有。'});
    return {expected:lines.length,confirmed:false};
  }
  const origin=eda.origin,index=plotIndex(layers,origin);
  // 恰在两个格点中间时保留两个候选，不能靠四舍五入方向强配。
  const points=p=>grid(p.x-origin.x).flatMap(x=>grid(p.y-origin.y).map(y=>x+','+y));
  const missing=[],widthDifferences=[],ambiguous=[];
  let matched=0,repeated=0;
  for(const p of lines){
    const layer=p.layerIds?.[0],record={uid:p.uid,id:p.id,layer,net:p.net};
    if(p.points?.length!==2 || p.layerIds?.length!==1 || !(p.width>0) || !Number.isFinite(p.width) ||
       p.points.some(t=>!Number.isFinite(t?.x)||!Number.isFinite(t?.y))){
      ambiguous.push(record);continue;
    }
    const a=points(p.points[0]),b=points(p.points[1]);
    const at=new Set();
    for(const x of a)for(const y of b){
      const widths=index.get(layer+':'+key(x,y));
      if(widths)for(const item of widths.values())at.add(item);
    }
    const hits=[...at].filter(t=>Math.abs(t.width-p.width)<=half);
    if(hits.length>1){ambiguous.push(record);continue;}
    if(!hits.length && at.size){
      widthDifferences.push({...record,width:p.width,plotWidths:[...new Set([...at].map(t=>t.width))]});
      continue;
    }
    const item=hits[0];
    if(!item || item.used===item.count){
      const [u,v]=p.points;
      missing.push({...record,lengthMm:Math.hypot(u.x-v.x,u.y-v.y)});
      continue;
    }
    item.used++;
    if(item.count>1)repeated++;
    matched++;
  }
  const confirmed=matched===lines.length;
  checks.push({name,ok:confirmed?true:null,
    detail:'逐条核对 '+matched+'/'+lines.length+'，同位重复 '+repeated+' 条按次数核对。未定位 '+missing.length+
      '，线宽差 '+widthDifferences.length+'，歧义 '+ambiguous.length+'。'+
      (confirmed?'仅核对 LINE 的独立线段。':'同处有其他铜也不能补证，保留原始连通结果，需核对编辑器实际载入的走线。')});
  return {expected:lines.length,confirmed,matched,repeated,missing,widthDifferences,ambiguous};
}
