// 同板判词用的附加几何。此处的轮廓、槽孔和孤立引用不进入导电图。
import { picks, keyedId, parsePath } from './epru.js';
import { MIL, footprintFrame, place } from './pcbdoc.js';

function fontDocsFrom(map) {
  const out = [];
  for (const d of map?.values?.() ?? []) if (d?.docType === 'FONT') out.push(d);
  return out;
}

function fontBody(fontDocs, text, fontSize, reverse) {
  for (const d of fontDocs) for (const r of d.records ?? []) {
    if (r?.hdr?.type !== 'FONT' || !Array.isArray(r.body?.path)) continue;
    let key = r.hdr.id;
    if (typeof key === 'string') { try { key = JSON.parse(key); } catch { continue; } }
    if (!Array.isArray(key) || key[0] !== text) continue;
    if (Number.isFinite(Number(key[2])) && Math.abs(Number(key[2]) - fontSize / 10) > 1e-6) continue;
    if (Number.isFinite(Number(key[6])) && Boolean(Number(key[6])) !== Boolean(reverse)) continue;
    return r.body;
  }
  return null;
}

// EDA 工程里 FONT 文档保存了每个字符串的实际矢量轮廓。只处理无旋转/无镜像/无字距扩展
// 的铜文字（其余方向无法从当前缓存逐位确认，宁可保留未建模，不猜）。
function copperTextRings(s, fontDocs) {
  if (!s || s.angle && Number(s.angle) !== 0 || s.mirror || s.reverse || Number(s.expansion ?? 0) !== 0) return null;
  const text = String(s.text ?? ''), fontSize = Number(s.fontSize);
  if (!text || !(fontSize > 0)) return null;
  const body = fontBody(fontDocs, text, fontSize, false);
  const width = Number(body?.width), height = Number(body?.height);
  if (!body || !(width >= 0 && height >= 0)) return null;
  const origin = String(s.origin ?? 'LEFT_BOTTOM').toUpperCase();
  const ox = origin.includes('CENTER') ? width / 2 : origin.includes('RIGHT') ? width : 0;
  const oy = origin.includes('TOP') ? height : origin.includes('MIDDLE') ? height / 2 : 0;
  const rings = [];
  for (const sub of body.path) {
    if (!Array.isArray(sub)) return null;
    // FONT 路径单位换算到 mil 的系数为 10（与 body.width 对同一轮廓的比值一致）。
    const parsed = parsePath([sub], { scale: 10, arcSense: 1 });
    if (parsed.unparsed.length || parsed.open.length) return null;
    for (const ring of parsed.rings) {
      if (ring.length >= 3) rings.push(ring.map(p => ({ x: p.x - ox, y: p.y - oy })));
    }
  }
  return rings.length ? rings : null;
}

const flatRing = (ring) => ring.flatMap(q => [q.x, q.y]);

export function reviewGeometry(doc, map, transform, missing, copperLayers = []) {
  const attrs=new Map(), components=new Map(), extra=[];
  const fontDocs = fontDocsFrom(map);
  const copperSet = new Set(copperLayers);
  for(const r of picks(doc,'ATTR')){
    const {key,value}=r.body, id=String(r.body.parentId);
    if(!attrs.has(id))attrs.set(id,new Map());
    const at=attrs.get(id);
    // 空属性可由有效引用补齐，互相冲突的引用不用于恢复几何。
    if(value)at.set(key,at.has(key)&&at.get(key)!==value?null:value);
  }
  const add=(type,id,layer,path,net='',more={})=>{
    if(id && Number.isInteger(layer) && Array.isArray(path) && path.length)
      extra.push({type,id,layer,path,net,...more});
  };
  const frames=new Map();
  for(const c of picks(doc,'COMPONENT')){
    const id=String(c.hdr.id);
    if(components.has(id)){ components.set(id,null); continue; }
    components.set(id,c);
    const fp=map.get(attrs.get(id)?.get('Footprint'));
    if(!fp)continue;
    const frame=footprintFrame(c.body,fp);
    frames.set(id,frame);
    for(const s of picks(fp,'FILL')){
      const b=s.body;
      if(b.layerId===12 && b.fillStyle==='SOLID')
        add('Slot Region',id+s.hdr.id,12,b.path,'',{frame:{x:frame.x,y:frame.y,angle:frame.angle,layerId:frame.layerId,originMil:frame.originMil},owner:id});
    }
    for (const s of picks(fp, 'STRING')) {
      const rings = copperTextRings(s.body, fontDocs);
      if (!rings) continue;
      let layer = Number(s.body.layerId ?? 0);
      if (c.body.layerId === 2) { if (layer === 1) layer = 2; else if (layer === 2) layer = 1; }
      if (!copperSet.has(layer)) continue;
      const path = rings.map(ring => flatRing(ring.map(q => {
        const r = place({ x: Number(s.body.x ?? 0) + q.x, y: Number(s.body.y ?? 0) + q.y }, frame, transform);
        return { x: r.x, y: r.y };
      })));
      add('Text', id + s.hdr.id, layer, path, '');
    }
  }
  for (const r of picks(doc, 'STRING')) {
    const s = r.body, rings = copperTextRings(s, fontDocs);
    if (!rings) continue;
    const layer = Number(s.layerId ?? 0);
    if (!copperSet.has(layer)) continue;
    const path = rings.map(ring => flatRing(ring.map(q => ({ x: Number(s.x ?? 0) + q.x, y: Number(s.y ?? 0) + q.y }))));
    add('Text', r.hdr.id, layer, path, '');
  }
  for(const r of doc.records){
    const b=r.body, id=r.hdr.id;
    switch(r.hdr.type){
      case 'TEARDROP': add('TearDrop',id,b.layerId,b.path,b.netName); break;
      case 'POLY': if(b.layerId===11 && b.polyType==='BOARD_OUTLINE')add('Board Outline',id,11,b.path);break;
      case 'FILL': if(b.layerId===12 && b.fillStyle==='SOLID')add('Slot Region',id,12,b.path);break;
      case 'LAYER_FILL':
        for(const part of b.fill??[])if(part.width===0)
          add('Plane Zone',part.id,keyedId(id)?.[1],part.path,part.netName,{angleScale:0.1});
        break;
    }
  }
  const pours=new Map(picks(doc,'POUR').map(p=>[p.hdr.id,p.body]));
  for(const r of picks(doc,'POURED')){
    const owner=keyedId(r.hdr.id)?.[1],p=pours.get(owner);
    if(!p)continue;
    for(const part of r.body.pourFill??[])if(part.fill && part.strokeWidth===0)
      add('Copper Region(Filled)',part.id,p.layerId,part.path,p.netName,{scale:10,owner,finenessMil:p.pourType?.fineness});
  }
  // 有孔径而无环宽的安装孔有机械几何，没有可供连接检查使用的铜环。
  const exceptions=[],unresolved=[];
  for(const {id,padId,num,net} of missing){
    const at=attrs.get(id),fp=at?.get('Footprint'),footprint=map.get(fp);
    const c=components.get(id);
    const holes=footprint?picks(footprint,'VIA').filter(x=>x.hdr.id===padId):[];
    const def=holes.length===1?holes[0].body:null;
    const reason=!components.has(id)?'missing-component':
      def && def.viaDiameter>0 && def.viaDiameter===def.holeDiameter?'zero-annulus':
      fp===doc.uuid+'_'+id?'absent-local-pad':'unresolved-pad';
    const row={id,ref:at?.get('Designator'),num,padId,net,reason};
    unresolved.push(row);
    const record={...row,conductive:false};
    if(reason==='missing-component'){
      exceptions.push({...record,kind:'orphan-binding',requiresReview:true});
    }else if(reason==='zero-annulus' && c && !net && num===padId){
      if(def.viaType!=='NORMAL'||
        ![def.centerX,def.centerY,def.holeDiameter,c.body.x,c.body.y].every(Number.isFinite)||def.holeDiameter<=0)continue;
      const pos=place({x:def.centerX,y:def.centerY},frames.get(id),transform);
      if(![pos.x,pos.y].every(Number.isFinite))continue;
      exceptions.push({...record,kind:'mechanical-hole',footprint:fp,x:pos.x*MIL,y:pos.y*MIL,diameter:def.holeDiameter*MIL});
    }else if(reason==='absent-local-pad' && c && footprint){
      const device=map.get(at.get('Device'));
      const library=device && picks(device,'META')[0]?.body.attributes?.Footprint;
      const def=map.get(library);
      if(!def || library===fp || picks(footprint,'PAD').some(p=>p.hdr.id===padId||String(p.body.num)===num))continue;
      const original=picks(def,'PAD').filter(p=>p.hdr.id===padId||String(p.body.num)===num);
      if(original.length!==1||original[0].hdr.id!==padId||String(original[0].body.num)!==num)continue;
      exceptions.push({...record,kind:'library-only',library,footprint:fp,requiresReview:!!net});
    }
  }
  return {extra,unresolved,exceptions};
}
