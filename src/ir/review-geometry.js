// 同板判词用的附加几何。此处的轮廓、槽孔和孤立引用不进入导电图。
import { picks, keyedId } from './epru.js';
import { MIL, footprintFrame, place } from './pcbdoc.js';

export function reviewGeometry(doc, map, transform, missing) {
  const attrs=new Map(), components=new Map(), extra=[];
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
