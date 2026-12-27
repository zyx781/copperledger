// 只读取嘉立创专业版 4.1.123 / 生成器 0.3 导出的两种公制钻孔表。
// 按文件名和文件头双重区分，PTH 焊盘、盲埋孔及其他指令均不混入。
function drillTable(text,npth=false) {
  const lines=text.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');
  let i=0;
  if(lines[i++]!==(npth?';TYPE=NON_PLATED':';TYPE=PLATED') ||
     lines[i++]!==(npth?';Layer: NPTH_Through':';Layer: PTH_Through_Via') ||
     !/^;EasyEDA Pro Client v4\.1\.123, \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(lines[i++]) ||
     lines[i++]!==';Gerber Generator version 0.3' || lines[i++]!=='M48' ||
     lines[i++]!=='METRIC,LZ,0000.00000')return null;
  const tools=new Map(),holes=[];
  while(lines[i]?.startsWith(';Hole')){
    const label=/^;Hole size ([1-9]\d?) = (\d{1,4}\.\d{5}) METRIC$/.exec(lines[i++]);
    const tool=/^(T\d\d)C(\d{1,4}\.\d{5})$/.exec(lines[i++]);
    if(!label || !tool || !+label[2] || tool[1]!=='T'+label[1].padStart(2,'0') ||
       tool[2]!==label[2] || tools.has(tool[1]))return null;
    tools.set(tool[1],+tool[2]);
  }
  if(!tools.size || lines[i++]!=='%' || lines[i++]!=='G05' || lines[i++]!=='G90')return null;
  while(i<lines.length-1){
    const t=lines[i++],diameter=tools.get(t);
    if(!diameter || !lines[i]?.startsWith('X'))return null;
    tools.delete(t);
    while(lines[i]?.startsWith('X')){
      const xy=/^X(-?\d{1,4}(?:\.\d{1,5})?)Y(-?\d{1,4}(?:\.\d{1,5})?)$/.exec(lines[i++]);
      if(!xy)return null;
      holes.push({x:+xy[1],y:+xy[2],diameter,line:i});
    }
  }
  return !tools.size && lines[i]==='M30' && holes.length ? holes : null;
}

// 5 位小数，容许最后一位的一半及浮点误差。相同孔位按出现次数一一消耗。
// 正好在两个不同格点中间时，若两者都存在，不能任选一个。
const close=(a,b)=>Math.abs(a-b)<=0.0000050001;
function compareHoles(vias,holes,origin){
  const buckets=new Map(),key=h=>[h.x,h.y,h.diameter].map(n=>Math.round(n*1e5)).join('/');
  for(const h of holes){
    const k=key(h);
    if(!buckets.has(k))buckets.set(k,{...h,lines:[],used:0});
    buckets.get(k).lines.push(h.line);
  }
  const grid=n=>[...new Set([Math.floor(n*1e5),Math.ceil(n*1e5)])].filter(k=>close(n,k/1e5));
  const missing=[],extra=[],matched=[],ambiguous=[];
  for(const v of vias){
    const hits=[];
    for(const x of grid(v.x-origin.x))for(const y of grid(v.y-origin.y))for(const d of grid(v.hole)){
      const b=buckets.get([x,y,d].join('/'));
      if(b)hits.push(b);
    }
    if(hits.length>1){ambiguous.push(v.id);continue;}
    const b=hits[0];
    if(!b || b.used>=b.lines.length){missing.push(v.id);continue;}
    b.used++;
    if(v.mechanical && b.lines.length===1)matched.push({...v,line:b.line});
  }
  let repeated=0;
  for(const b of buckets.values()){
    if(b.lines.length>1)repeated+=b.lines.length;
    for(let i=b.used;i<b.lines.length;i++)extra.push(b.lines[i]);
  }
  return {expected:vias.length,found:holes.length,matched:holes.length-extra.length,
    repeated,missing,extra,ambiguous,mechanical:matched};
}

export function nonPlatedTable(files){
  if(files?.length!==1 || !/^Drill_NPTH_Through\.DRL$/i.test(files[0]?.name) || typeof files[0].text!=='string')return null;
  return drillTable(files[0].text,true);
}

export function nativePlot(g){
  const p=g.parsed,comments=p?.comments??[];
  const versions=comments.filter(s=>s.startsWith('EasyEDA Pro v'));
  return p?.easyEdaFrame && versions.length===1 && /^EasyEDA Pro v4\.1\.123(?:,|$)/.test(versions[0]) &&
    comments.filter(s=>s.startsWith('Gerber Generator version')).join('')==='Gerber Generator version 0.3';
}

// 等径机械孔占用 Via 闪绘次数，但孔内没有可供贴合的实心圆盘。
// 只处理原生分组内的正圆。任一层缺失、重复、错位或存在电气标注时整组不采信。
function mechanicalPlots(layers,ids,holes){
  const copper=layers.filter(g=>Number.isInteger(g.layer));
  if(!ids.length || copper.length!==ids.length || new Set(ids).size!==ids.length)return null;
  const selected=new Set();
  for(const id of ids){
    const files=copper.filter(g=>g.layer===id);
    if(files.length!==1 || files[0].summary.unsupported?.length)return null;
    const p=files[0].parsed;
    for(const v of holes){
      const hits=p.flashes.filter(f=>f.viaGroup && close(f.x,v.x) && close(f.y,v.y));
      const f=hits[0],ap=f && p.apertures.get(f.ap);
      if(hits.length!==1 || selected.has(f) || f.netName || f.pad || f.component ||
         ap?.shape!=='C' || ap.params.length!==1 || !close(ap.diameter,v.hole))return null;
      selected.add(f);
    }
  }
  return selected;
}

export function checkViaDrills(ir,eda,copperLayers,files,checks){
  if(ir.exportMeta?.channel!=='epro2-offline')return null;
  const mounts=(ir.bindingExceptions??[]).filter(t=>t.kind==='mechanical-hole' && t.reason==='zero-annulus' &&
    t.conductive===false && !t.net && t.num===t.padId && t.diameter>0 && [t.x,t.y,t.diameter].every(Number.isFinite))
    .map(t=>({id:t.id+'/'+t.padId,ref:t.ref,x:t.x,y:t.y,hole:t.diameter,mechanical:true}));
  if(!files?.length && !mounts.length)return null;
  const name='嘉立创过孔 ↔ PTH_Through_Via 钻孔';
  const data=files?.length===1 && /^Drill_PTH_Through_Via\.DRL$/i.test(files[0]?.name) &&
    typeof files[0].text==='string' ? drillTable(files[0].text) : null;
  const copper=eda.layers.filter(g=>Number.isInteger(g.layer));
  if(!data || !eda.origin || !copper.length || !copper.every(nativePlot)){
    const detail='没有唯一、可识别且与铜层同坐标系的嘉立创过孔文件，钻孔证据没进 IR，不是没有。';
    checks.push({name,ok:null,detail});
    return {report:{confirmed:false,reason:detail},excluded:new Set()};
  }
  const vias=(ir.prims??[]).filter(p=>p.kind==='via').concat(mounts);
  const r=compareHoles(vias,data,eda.origin);
  const ok=!r.missing.length && !r.extra.length && !r.ambiguous.length;
  checks.push({name,ok:r.ambiguous.length?null:ok,
    detail:'版图 '+r.expected+' 个，钻孔 '+r.found+' 个，按坐标和孔径配对 '+r.matched+' 个。'+
      '同位同径重复记录 '+r.repeated+' 条，仅核对数量。缺 '+r.missing.length+'，多 '+r.extra.length+'，位置歧义 '+r.ambiguous.length+'。'});
  let excluded=new Set();
  if(mounts.length){
    const plots=ok && r.mechanical.length===mounts.length ? mechanicalPlots(eda.layers,copperLayers,mounts) : null;
    if(plots)excluded=plots;
    checks.push({name:'嘉立创等径安装孔 ↔ 各铜层 Via 组',ok:plots?true:null,
      detail:mounts.length+' 个等径孔，已核对 '+excluded.size+' 次闪绘。仅将有同位同径钻孔且逐层唯一的曝光排除出实心铜，不推断孔壁导通。'});
  }
  return {report:{...r,confirmed:ok,excludedFlashes:excluded.size},excluded};
}
