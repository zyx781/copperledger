import {createHash} from 'node:crypto';
import {kicadPcbToIr} from '../ir/kicadpcb.js';
import {realizePrim,shapeDist} from '../verdict/shapes.js';

const hash=text=>createHash('sha256').update(text).digest('hex');

// 引用文件内已有的 UUID。旧格式装载时临时分配的 UUID 每次可能不同，
// 退回坐标及描述时显式记录，并按多重集合比较，保留重复对象的数量。
export function compareRuns(boardText,reports){
  if(reports.length<2)throw Error('至少需要两次独立采集');
  const ids=new Set(boardText.match(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/ig)??[]);
  const groups=new Map(),signatures=[];
  for(const [i,report] of reports.entries()){
    const rows=[];
    if(!Array.isArray(report.violations)||!Array.isArray(report.unconnected_items))throw Error('报告缺少明细');
    for(const [list,isOpen] of [[report.violations,false],[report.unconnected_items,true]]){
      for(const [index,v] of list.entries()){
        const type=isOpen?'unconnected':v.type;
        if(!type||!Array.isArray(v.items))throw Error('判词缺少类型或对象');
        const refs=v.items.map(obj=>{
          if(obj.uuid && ids.has(obj.uuid))return 'uuid:'+obj.uuid;
          const {x,y}=obj.pos??{};
          if(!Number.isFinite(x)||!Number.isFinite(y)||!obj.description)throw Error('缺少持久 UUID 或位置和描述');
          return JSON.stringify([x,y,obj.description]);
        }).sort();
        // 同一对对象短路和间距交替出现时，归到同一组，保留原类型和每次的报告索引。
        const bucket=['shorting_items','clearance'].includes(type)?'copper-pair':type;
        const key=JSON.stringify([bucket,refs,refs.length?null:v.description,v.severity,!!v.excluded]);
        if(!groups.has(key))groups.set(key,{key,refs,byRun:reports.map(()=>[])});
        groups.get(key).byRun[i].push({index,type});
        rows.push(JSON.stringify([key,type,v.description]));
      }
    }
    signatures.push(hash(JSON.stringify(rows.sort())));
  }
  let common=0,union=0;
  const differences=[],keys=[];
  for(const key of [...groups.keys()].sort()){
    const {refs,byRun}=groups.get(key);
    const lengths=byRun.map(rows=>rows.length);
    const min=Math.min(...lengths),max=Math.max(...lengths);
    common+=min;
    union+=max;
    keys.push([key,max]);
    if(new Set(byRun.map(rows=>JSON.stringify(rows.map(x=>x.type).sort()))).size>1)
      differences.push({key,refs,byRun,min,max});
  }
  return {common,union,unionSha256:hash(JSON.stringify(keys)),identical:new Set(signatures).size===1,
    signatures,differences,positionGroups:[...groups.values()].filter(g=>g.refs.some(x=>!x.startsWith('uuid:'))).length};
}

// 复算两批对照中有分歧的同层对象对。旧格式按位置、器件位号或走线长度唯一匹配。
// 同一坐标有多个候选时停止，绝不依次序任选一个。
export function inspectDifferences(boardText,groups){
  if(!groups.length)return [];
  const {ir}=kicadPcbToIr(boardText,{withReferences:true,reviewLines:true});
  const copper=[...ir.prims,...ir.reviewLines];
  const resolve=ref=>{
    const uuid=ref.startsWith('uuid:')?ref.slice(5):null;
    const [x,y,desc]=uuid?[]:JSON.parse(ref);
    const length=Number(desc?.match(/([0-9]+[.,][0-9]+)\s*mm/)?.[1]?.replace(',','.'));
    const candidates=copper.filter(p=>{
        if(uuid)return p.raw?.uuid===uuid;
        const origin=p.points?.[0]??p;
        if(!(Math.hypot(origin.x-x,origin.y-y)<1e-6))return false;
        const refName=p.raw?.designator;
        if(p.raw?.from==='kicad:fp_line')return !!refName&&desc.includes(refName)&&desc.includes('<no net>');
        // 网名也可能包含器件位号，走线与焊盘可共享起点。
        if(p.kind==='pad')return !!refName&&desc.split('[')[0].includes(refName)&&!!p.net&&desc.includes('['+p.net+']');
        if(p.raw?.from!=='kicad:segment'||(p.net&&!desc.includes('['+p.net+']')))return false;
        const [a,b]=p.points;
        return Math.abs(Math.hypot(a.x-b.x,a.y-b.y)-length)<0.000051;
      });
    return candidates.length===1?candidates[0]:null;
  };
  return groups.map(({refs})=>{
    const [a,b]=refs.map(resolve);
    if(refs.length!==2||!a||!b||a===b||!a.layerIds.some(n=>b.layerIds.includes(n)))return {status:'unresolved'};
    const shapes=p=>realizePrim(p,[1,2]).shapes;
    const other=shapes(b);
    const gap=Math.min(...shapes(a).flatMap(s=>other.map(t=>shapeDist(s,t))));
    if(!Number.isFinite(gap))return {status:'unresolved'};
    const names=[a,b].map(p=>p.raw?.designator?(p.raw.designator+(p.padNumber?'.'+p.padNumber:' 铜线')):p.id);
    return {names,status:Math.abs(gap)<1e-8?'tangent':gap<0?'overlap':'gap',gapMm:gap<1e-8?0:gap,
      tie:[a,b].some(p=>p.raw?.netTieGroups?.length),nets:[a.net??'',b.net??'']};
  });
}
