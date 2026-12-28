import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { picks, keyedId } from './epru.js';
import { reviewGeometry } from './review-geometry.js';
import { docToBoard } from './pcbdoc.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const group = (map,key,item) => {
  if (!map.has(key)) map.set(key,[]);
  map.get(key).push(item);
};
const unique = items => {
  const all = new Set(items.filter(x=>typeof x==='string' && x.trim()));
  return all.size===1 ? [...all][0] : '';
};

const deviceFootprint = (byUuid,device) => unique((byUuid.get(device)??[])
  .filter(d=>d.docType==='DEVICE')
  .flatMap(d=>picks(d,'META').map(m=>m.body.attributes?.Footprint)));

// 只读 Protel 2.0 的 (...) 网络区。[...] 中的属性、空字段和描述不构成引脚绑定。
export function readBindings(proof, uuid, hash) {
  const b=proof?.bindings;
  if (!uuid || !/^[a-f0-9]{64}$/.test(hash??'') || proof?.mode!=='offline' ||
      proof?.pcb?.uuid!==uuid || proof.sourceSha256!==hash || b?.type!=='Protel2' ||
      typeof b.text!=='string' || b.sha256!==sha(b.text)) throw new Error('网表来源、板号、格式或摘要不符');
  const lines=b.text.replace(/^\uFEFF/,'').split(/\r?\n/);
  if(lines.shift()?.trim()!=='PROTEL NETLIST 2.0') throw new Error('缺少 Protel 2.0 网表头');
  const pins=new Map();
  let state='outside', net='';
  for (const line of lines) {
    const v=line.trim();
    if (state==='component') { if(v===']')state='outside'; continue; }
    if (!v) continue;
    if (state==='outside' && v==='[') { state='component'; continue; }
    if (state==='outside' && v==='(') { state='name'; continue; }
    if (state==='name' && !['(',')','[',']'].includes(v)) { net=v; state='pins'; continue; }
    if (state==='pins' && v===')') { state='outside'; continue; }
    const token=v.split(/\s+/)[0];
    if(state!=='pins' || !/^.+-.+$/.test(token)) throw new Error('网表区段异常');
    group(pins,token,net);
  }
  if (state!=='outside' || !pins.size) throw new Error('网表截断或没有可核对的引脚');
  return pins;
}

// 仅针对 PCB 自己保存的局部封装。用库内原 ID 证明编号，用板上唯一现存的
// 同号、同层、同尺寸焊盘提供几何。0.02 mil 只容纳另存时的坐标量化。
function remapPads(doc,part,bindings,byUuid,knownNets,replace,audit) {
  const {id,explicit,device,ref}=part;
  if(!explicit || explicit!==doc.uuid+'_'+id)return;
  const original=deviceFootprint(byUuid,device);
  const defs=key=>(byUuid.get(key)??[]).filter(d=>d.docType==='FOOTPRINT').map(d=>picks(d,'PAD')).filter(x=>x.length);
  const local=defs(explicit),library=defs(original);
  if(local.length!==1||library.length!==1||explicit===original)return;
  const base=library[0],now=local[0],used=new Set(bindings.map(p=>p.id));
  const numbered=(list,n)=>list.filter(r=>String(r.body.num)===n);
  if(used.size!==bindings.length || new Set(bindings.map(p=>p.num)).size!==bindings.length ||
     new Set(now.map(p=>p.hdr.id)).size!==now.length || new Set(base.map(p=>p.hdr.id)).size!==base.length)return;
  for(const p of bindings){
    if(now.some(x=>x.hdr.id===p.id) || !knownNets.has(p.net) || !p.net)continue;
    const old=numbered(base,p.num),next=numbered(now,p.num);
    if(old.length!==1 || next.length!==1 || old[0].hdr.id!==p.id || used.has(next[0].hdr.id))continue;
    const a=old[0].body,b=next[0].body;
    if(![a.centerX,a.centerY,b.centerX,b.centerY].every(Number.isFinite) ||
       Math.hypot(a.centerX-b.centerX,a.centerY-b.centerY)>0.02 || !b.defaultPad ||
       ![1,2].includes(b.layerId) || a.hole || b.hole ||
       !['layerId','padAngle','defaultPad','specialPad','padType','plated'].every(k=>isDeepStrictEqual(a[k],b[k])))continue;
    const key=keyedId(p.r.hdr.id).slice();
    key[3]=next[0].hdr.id;
    audit.remapped.push({id,ref,footprint:explicit,library:original,num:p.num,from:p.id,to:key[3],net:p.net});
    replace.set(p.r,{...p.r,hdr:{...p.r.hdr,id:JSON.stringify(key)}});
    p.id=key[3];
  }
}

// 嘉立创原生读回的两种双引脚旧引用。只在整件编号与网名一一对应时修复副本。
// 拒绝部分命中、两号争用、同号异网、通孔、封装过孔及多份非空库定义。
function alignPinNumbers(part,pads,byUuid,knownNets,pins,replace,omit,audit) {
  const {id,ref,explicit,device,comp}=part;
  if(![2,4].includes(pads.length) || !device || ![1,2].includes(comp.layerId) ||
     pads.some(p=>!p.net.trim() || !knownNets.has(p.net) || p.id===p.num))return pads;
  const defs=(byUuid.get(explicit)??[]).filter(d=>d.docType==='FOOTPRINT' &&
    d.records.some(r=>['PAD','VIA','POLY'].includes(r.hdr.type)));
  if(defs.length!==1 || picks(defs[0],'VIA').length)return pads;
  const actual=picks(defs[0],'PAD');
  if(actual.length!==2 || actual.some(({body:b,hdr:h})=>!h.id || !['1','2'].includes(String(b.num)) ||
     ![1,2].includes(b.layerId) || b.layerId!==actual[0].body.layerId || b.hole ||
     b.defaultPad?.padType!=='RECT' || ![b.centerX,b.centerY,b.defaultPad.width,b.defaultPad.height].every(Number.isFinite) ||
     b.defaultPad.width<=0 || b.defaultPad.height<=0))return pads;
  const ids=new Map(actual.map(r=>[String(r.body.num),String(r.hdr.id)]));
  if(ids.size!==2 || new Set(ids.values()).size!==2)return pads;
  const byNumber=[...ids].map(([n])=>pads.filter(p=>p.num===n));
  if(byNumber.some(rows=>rows.length!==pads.length/2 || !unique(rows.map(p=>p.net))))return pads;
  if(pins && pads.some(p=>(pins.get(ref+'-'+p.num)??[]).some(net=>net!==p.net)))return pads;
  const info=p=>({id,ref,footprint:explicit,num:p.num,net:p.net,from:p.id,to:ids.get(p.num)});
  if(pads.length===4){
    // 完整的正序和反序各一套，原生网络取决于编号，与写入顺序无关。
    if(byNumber.some(rows=>new Set(rows.map(p=>p.id)).size!==2 ||
       ![...ids.values()].every(v=>rows.some(p=>p.id===v))))return pads;
    for(const p of pads)if(p.id!==ids.get(p.num)){
      omit.add(p.r);
      audit.redundant.push(info(p));
    }
    return pads.filter(p=>!omit.has(p.r));
  }
  // 两个旧 ID 都是丝印图形，不能指向另一焊盘或未定义对象。
  const devices=(byUuid.get(device)??[]).filter(d=>d.docType==='DEVICE').flatMap(d=>picks(d,'META'));
  if(comp.footprintPrimitives!==true || devices.length!==1 || devices[0].body.attributes?.Footprint!==explicit ||
     pads[0].id===pads[1].id || pads.some(p=>{
       const old=defs[0].records.filter(r=>r.hdr.id===p.id);
       return old.length!==1 || old[0].hdr.type!=='POLY' || ![3,4].includes(old[0].body.layerId);
     }))return pads;
  for(const p of pads){
    const key=keyedId(p.r.hdr.id).slice();
    audit.byNumber.push(info(p));
    p.id=key[3]=ids.get(p.num);
    replace.set(p.r,{...p.r,hdr:{...p.r.hdr,id:JSON.stringify(key)}});
  }
  return pads;
}

// 嘉立创板内封装换过编号后，旧 PAD_NET 的 ID 可能仍指向一个存在但编号不同的焊盘。
// 仅接受封装内完整的一一置换。空网名随编号保留，不从周围铜反推。
function alignLocalNumbers(part,pads,byUuid,knownNets,pins,replace,audit) {
  const {id,ref,explicit,comp}=part;
  if(pads.length<3 || ![1,2].includes(comp.layerId) ||
     new Set(pads.map(p=>p.num)).size!==pads.length ||
     new Set(pads.map(p=>p.id)).size!==pads.length ||
     pads.some(p=>p.id===p.num || !/^[1-9]\d*$/.test(p.num) || (p.net && !knownNets.has(p.net))))return;
  const defs=(byUuid.get(explicit)??[]).filter(d=>d.docType==='FOOTPRINT');
  if(defs.length!==1 || picks(defs[0],'VIA').length)return;
  const actual=picks(defs[0],'PAD');
  if(actual.length!==pads.length || actual.some(({body:b,hdr:h})=>
    !h.id || b.hole || ![1,2].includes(b.layerId) || b.layerId!==actual[0].body.layerId ||
    b.defaultPad?.padType!=='RECT' || b.specialPad?.length ||
    ![b.centerX,b.centerY,b.defaultPad.width,b.defaultPad.height].every(Number.isFinite) ||
    b.defaultPad.width<=0 || b.defaultPad.height<=0))return;
  const ids=new Map(actual.map(t=>[String(t.body.num),String(t.hdr.id)]));
  const values=new Set(ids.values());
  if(ids.size!==pads.length || values.size!==pads.length ||
     pads.some(p=>!ids.has(p.num) || !values.has(p.id) ||
       (pins?.get(ref+'-'+p.num)??[]).some(net=>p.net && net!==p.net)))return;
  for(const p of pads){
    const to=ids.get(p.num);
    if(p.id===to)continue;
    const key=keyedId(p.r.hdr.id).slice();
    audit.permuted.push({id,ref,footprint:explicit,num:p.num,net:p.net,from:p.id,to});
    p.id=key[3]=to;
    replace.set(p.r,{...p.r,hdr:{...p.r.hdr,id:JSON.stringify(key)}});
  }
}

// 同一 UUID 的空壳可跳过。非空副本的封装引用或焊盘几何冲突则保持缺失。
export function associateBoard(doc, docs, {proof,sourceSha256}={}) {
  const pins=proof ? readBindings(proof,doc.uuid,sourceSha256) : null;
  const byUuid=new Map(), attrs=new Map(), bindings=new Map(), refs=new Map(), blankFp=new Map();
  const knownNets=new Set(picks(doc,'NET').map(r=>keyedId(r.hdr.id)?.[1]).filter(Boolean));
  const audit={byNumber:[],permuted:[],redundant:[],remapped:[],unresolved:[],vias:[],recovered:[],blocked:[],confirmed:0,filled:[],conflicts:[],unbound:[],duplicatePads:[],netlistSha256:proof?.bindings.sha256};
  for (const d of docs) if (d.uuid && ['DEVICE','FOOTPRINT'].includes(d.docType)) group(byUuid,d.uuid,d);
  for (const r of picks(doc,'ATTR')) {
    const id=String(r.body.parentId);
    group(attrs,id,r.body);
    if(r.body.key==='Footprint' && !r.body.value && !blankFp.has(id))blankFp.set(id,r);
  }
  const invalid=new Set(), omit=new Set();
  for (const r of picks(doc,'PAD_NET')) {
    const key=keyedId(r.hdr.id);
    if(!key || key.length!==4 || !key[3] || String(key[2]??'')==='')invalid.add(String(key?.[1]));
    if(!key || key.length<4 || String(key[2]??'')==='') continue;
    group(bindings,String(key[1]),{id:String(key[3]),num:String(key[2]),net:String(r.body.padNet??''),r});
  }
  const parts=picks(doc,'COMPONENT').map(c=>{
    const id=String(c.hdr.id), at=attrs.get(id)??[];
    const get=k=>unique(at.filter(a=>a.key===k).map(a=>a.value));
    const ref=get('Designator');
    if(ref)group(refs,ref,id);
    return {id,ref,comp:c.body,explicit:get('Footprint'),device:get('Device'),hasFp:at.some(a=>a.key==='Footprint' && a.value)};
  });
  const replace=new Map(), append=[], componentVias=[];
  for(const {id,ref,device,hasFp,explicit,comp} of parts) {
    let pads=bindings.get(id)??[];
    if(!pads.length)continue;
    if(ref && refs.get(ref)?.length===1 && !invalid.has(id) && explicit===doc.uuid+'_'+id &&
       attrs.get(id).filter(a=>a.key==='Footprint').length===1)
      alignLocalNumbers({id,ref,explicit,comp},pads,byUuid,knownNets,pins,replace,audit);
    if(explicit && ref && refs.get(ref)?.length===1 && !invalid.has(id) && explicit!==doc.uuid+'_'+id &&
       ['Footprint','Device'].every(k=>attrs.get(id).filter(a=>a.key===k).length===1))
      pads=alignPinNumbers({id,ref,explicit,device,comp},pads,byUuid,knownNets,pins,replace,omit,audit);
    // 部分导出包给封装过孔也写了 PAD_NET，编号是过孔本身的 ID。
    // 只按同一封装内的 VIA 定义识别，不能仅凭 e5 一类编号推测类型。
    if (!hasFp || pads.some(p=>p.id===p.num)) {
      const fp=hasFp?explicit:deviceFootprint(byUuid,device);
      const variants=(byUuid.get(fp)??[]).filter(d=>d.docType==='FOOTPRINT')
        .map(d=>d.records.filter(r=>['PAD','VIA'].includes(r.hdr.type))).filter(a=>a.length);
      const defs=new Map((variants[0]??[]).map(r=>[String(r.hdr.id),r]));
      const valid=variants.length && defs.size===variants[0].length && pads.every(p=>{
        const rec=defs.get(p.id), def=rec?.body;
        if(!def || !Number.isFinite(def.centerX) || !Number.isFinite(def.centerY))return false;
        if(rec.hdr.type==='PAD')return String(def.num)===p.num && def.defaultPad;
        return p.num===p.id && def.viaType==='NORMAL' && Number.isFinite(def.viaDiameter) &&
          Number.isFinite(def.holeDiameter) && def.viaDiameter>def.holeDiameter && def.holeDiameter>0;
      });
      const same=valid && new Set(variants.map(list=>JSON.stringify(list.map(r=>[r.hdr.id,r.hdr.type,r.body])
        .sort((a,b)=>String(a[0]).localeCompare(String(b[0])))))).size===1;
      if(same && new Set(pads.map(p=>p.id)).size===pads.length) {
        const vias=pads.filter(p=>defs.get(p.id).hdr.type==='VIA');
        for(const p of vias){
          const info={id,ref,footprint:fp,viaId:p.id,net:p.net};
          componentVias.push({...info,comp,record:p.r,def:defs.get(p.id).body});
          audit.vias.push(info);
        }
        pads=pads.filter(p=>defs.get(p.id).hdr.type==='PAD');
        if(!hasFp){
          const blank=blankFp.get(id);
          if(blank)replace.set(blank,{...blank,body:{...blank.body,value:fp}});
          else append.push({hdr:{type:'ATTR'},body:{parentId:id,key:'Footprint',value:fp}});
          audit.recovered.push({id,ref,device,footprint:fp,pads:pads.length});
        }
      } else if(!hasFp) audit.blocked.push({id,ref,pads:pads.length,reason:!fp?'device-reference':'pad-identity'});
    }
    remapPads(doc,{id,explicit,device,ref},pads,byUuid,knownNets,replace,audit);
    const byPad=new Map();
    for(const p of pads)group(byPad,p.id,p);
    const duplicates=[...byPad].filter(([,list])=>list.length>1);
    for(const [padId,list] of duplicates) audit.duplicatePads.push({id,ref,padId,bindings:list.map(p=>[p.num,p.net])});
    if(!pins || duplicates.length)continue;
    const pending=[];
    let conflict=false;
    for(const p of pads) {
      const key=ref+'-'+p.num;
      const names=pins.get(key)??[];
      if(!names.length)continue;
      const net=unique(names);
      if(!ref || refs.get(ref)?.length!==1 || ref.includes('-') || !net || !knownNets.has(net) || (p.net && net!==p.net)) {
        conflict=true;
        audit.conflicts.push({id,ref,pad:p.num,original:p.net,candidates:[...new Set(names)]});
      } else pending.push({p,net});
    }
    // 同一器件出现冲突时，其他空引脚也不自动补。
    if(!conflict)for(const {p,net} of pending) {
      if(p.net) { audit.confirmed++; continue; }
      replace.set(p.r,{...(replace.get(p.r)??p.r),body:{...p.r.body,padNet:net}});
      audit.filled.push({id,ref,pad:p.num,padId:p.id,net});
    }
    const empty=pads.filter(p=>!p.net&&!replace.has(p.r));
    if(empty.length) audit.unbound.push({id,ref,count:empty.length,total:pads.length});
  }
  return {doc:{...doc,componentVias,records:[...doc.records.filter(r=>!omit.has(r)).map(r=>replace.get(r)??r),...append]},audit};
}

export function linkedBoard(doc, docs, map, opts={}) {
  const result=associateBoard(doc,docs,opts);
  const {board,meta}=docToBoard(result.doc,map,opts);
  const a=result.audit;
  const expected=a.recovered.reduce((n,c)=>n+c.pads,0);
  meta.associations=a;
  const recovered=new Set(a.recovered.map(r=>r.id));
  const remapped=new Map(a.remapped.map(r=>[r.id+'/'+r.to,r]));
  const byNumber=new Map([...a.byNumber,...a.permuted].map(r=>[r.id+'/'+r.to,r]));
  const filled=new Set(a.filled.map(r=>r.id+'/'+r.padId));
  for(const p of board.prims) if(p.kind==='pad' && p.raw?.component) {
    if(recovered.has(p.raw.component)) p.raw.footprintSource='DEVICE';
    if(filled.has(p.id)) p.raw.netSource='Protel2';
    if(byNumber.has(p.id)){
      p.raw.footprintSource='PIN_NUMBER';
      p.raw.previousPadId=byNumber.get(p.id).from;
    }
    if(remapped.has(p.id)){
      p.raw.footprintSource='LOCAL_RENUMBERED';
      p.raw.previousPadId=remapped.get(p.id).from;
    }
  }
  if(board.prims.filter(p=>p.raw?.footprintSource==='DEVICE').length!==expected)
    throw Error('关联后的焊盘数量与封装声明不符，未解析的焊盘没进 IR，不是没有');
  if(a.permuted.length)meta.warnings.push(a.permuted.length+' 条板内封装焊盘 ID 与编号错位，已按完整编号一一对应恢复，详见 associations.permuted。');
  if(a.byNumber.length)meta.warnings.push(a.byNumber.length+' 条焊盘引用指向丝印，已按唯一编号和封装定义恢复，详见 associations.byNumber。');
  if(a.redundant.length)meta.warnings.push('已在导入副本中去掉 '+a.redundant.length+' 条成对反向的重复绑定，详见 associations.redundant。');
  if(a.remapped.length)meta.warnings.push('板上已有 '+a.remapped.length+' 个焊盘更换了 ID，已用器件库原编号及板上实际几何复核。');
  const missing=[];
  if(meta.instance.padInstances<meta.instance.padBindings) {
    const realized=new Map();
    for(const p of board.prims)if(p.kind==='pad'&&p.raw?.component){
      const key=JSON.stringify([p.id,p.padNumber]);
      realized.set(key,(realized.get(key)??0)+1);
    }
    const viaRecords=new Set(result.doc.componentVias.map(v=>v.record));
    for(const r of picks(result.doc,'PAD_NET')){
      const k=keyedId(r.hdr.id);
      if(!k||k.length<4||String(k[2]??'')===''||viaRecords.has(r))continue;
      const [id,num,padId]=k.slice(1,4).map(String);
      const key=JSON.stringify([id+'/'+padId,num]);
      if(realized.get(key)){realized.set(key,realized.get(key)-1);continue;}
      missing.push({id,num,padId,net:r.body.padNet??''});
    }
    meta.warnings.push(missing.length+' 条绑定没进 IR，不是没有。详见 associations.unresolved。');
  }
  const {extra,unresolved,exceptions}=reviewGeometry(result.doc,map,meta.transform,missing,meta.copperLayers);
  a.unresolved=unresolved;
  board.reviewGeometry=extra;
  board.bindingExceptions=exceptions;
  a.exceptions=exceptions;
  if(exceptions.length)meta.warnings.push('其中 '+exceptions.length+' 条有独立记录，详见 bindingExceptions。缺件和已移除焊盘不补铜，等径安装孔仅保留机械尺寸。');
  if(a.recovered.length) meta.warnings.push('已按器件库引用与逐焊盘编号补全 '+a.recovered.length+' 个封装，仅在导入副本中生效。');
  if(a.duplicatePads.length)meta.warnings.push(a.duplicatePads.length+' 个封装焊盘 ID 对应多条绑定，保留原始记录并暂停相关器件网名补全，需手动核对。');
  if(opts.proof) meta.warnings.push('同板网表已核对 '+a.confirmed+' 个绑定，补全 '+a.filled.length+' 个，冲突 '+a.conflicts.length+' 个。未绑定不能推定为不连接。');
  return {board,meta};
}
