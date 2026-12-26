// 每个样本独占 20 mm 方格，保留两个圆孔的尺寸、位移和同网关系。通过 UUID 逐对回查。
import {createHash} from 'node:crypto';
const mm=x=>{if(!Number.isFinite(x))throw Error('无效尺寸');return x.toFixed(6);};
const key=ids=>ids.slice().sort().join('/');

// 使用与落盘完全相同的平移、翻转和六位小数。不能直接对原始位移取整。
function fixturePosition(i,a,p,shift){
  return [mm(10+20*(i%10)+(p.x-a.x)+(shift?5:0)),mm(10+20*Math.floor(i/10)-(p.y-a.y))];
}

export function drillFixture(rows,control=false){
  const min=rows[0]?.required;
  if(!Number.isFinite(min)||min<=0||min>1||rows.some(r=>r.required!==min))throw Error('请按钻孔间距规则分组');
  const ids=new Set();
  const pairs=[];
  const lines=['(kicad_pcb (version 20240108) (generator "CopperLedger")',
    '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))',
    '(net 0 "") (net 1 "A") (net 2 "B")',
    '(gr_rect (start 0 0) (end 200 '+Math.ceil(rows.length/10)*20+')(stroke(width 0.05)(type default))(fill none)(layer "Edge.Cuts"))'];
  for(const [i,{a,b}] of rows.entries()){
    if(!a.net || !b.net || a.uid===b.uid || Math.hypot(a.x-b.x,a.y-b.y)>3)throw Error('钻孔对超出夹具范围');
    const pair=[a,b].map((p,j)=>{
      if(p.kind!=='via'||p.raw?.viaType!=='NORMAL'||!(p.hole>0&&p.diameter>p.hole&&p.diameter<2))
        throw Error('非普通圆孔');
      const h=createHash('sha256').update([i,p.uid,j].join('/')).digest('hex');
      const uuid=[h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
      if(ids.has(uuid))throw Error('UUID 冲突');
      ids.add(uuid);
      const [x,y]=fixturePosition(i,a,p,j===1&&control);
      lines.push('(via (at '+x+' '+y+') (size '+mm(p.diameter)+') (drill '+mm(p.hole)+
        ') (layers "F.Cu" "B.Cu") (net '+(p.net===a.net?1:2)+') (uuid "'+uuid+'"))');
      return uuid;
    });
    pairs.push(pair);
  }
  return {pcb:lines.join('\n')+'\n)\n',rule:'(version 1)\n(rule "CL-holes" (constraint hole_to_hole (min '+mm(min)+'mm)))\n',pairs};
}

export function drillResults(report,rows,pairs,control=false){
  if(report?.coordinate_units!=='mm'||!['warning','error'].every(x=>report.included_severities?.includes(x))||
     !Array.isArray(report.violations)||rows.length!==pairs.length||
     report.ignored_checks?.some(c=>['hole_to_hole','holes_co_located'].includes(c.key)))throw Error('孔间距报告不完整');
  const expected=new Map(pairs.map((pair,i)=>[key(pair),i]));
  if(expected.size!==pairs.length)throw Error('重复孔对');
  const results=rows.map(()=>({ok:control,type:null}));
  for(const v of report.violations){
    if(!['hole_to_hole','holes_co_located'].includes(v.type))continue;
    const i=expected.get(key(v.items.map(p=>p.uuid)));
    if(i===undefined || results[i].type || v.excluded || !['warning','error'].includes(v.severity))throw Error('额外、重复或被排除的钻孔对');
    const {a,b,required,jlc,local}=rows[i];
    if(!Number.isFinite(jlc)||!Number.isFinite(local))throw Error('缺少实测距离');
    const sourceCenterDistanceMm=Math.hypot(a.x-b.x,a.y-b.y);
    const first=fixturePosition(i,a,a,false),second=fixturePosition(i,a,b,control);
    const nm=s=>Number(s.replace('.','')); // 固定六位小数的毫米文本精确对应整数纳米
    const fixtureDeltaNm=second.map((s,j)=>nm(s)-nm(first[j]));
    const [dx,dy]=fixtureDeltaNm;
    // 10.0.9 实测 499 nm 报同位、500 nm 报孔距。仅解释引擎类型，不改变源板几何或实测净距。
    const expectCoLocated=report.kicad_version==='10.0.9'
      ? dx*dx+dy*dy<500**2 : sourceCenterDistanceMm<1e-6;
    const [limit,actual]=[...v.description.matchAll(/(\d+[.,]\d+)\s*mm/g)].map(m=>Number(m[1].replace(',','.')));
    const ok=expectCoLocated ? v.type==='holes_co_located' && jlc===0 && local<0 :
      v.type==='hole_to_hole' && v.description.includes('CL-holes') &&
      Math.abs(limit-required)<0.000051 && Math.abs(actual-jlc)<=0.0001 && Math.abs(actual-Math.max(0,local))<=0.0001;
    results[i]={ok:!control && ok,type:v.type,severity:v.severity,description:v.description,actual,
      sourceCenterDistanceMm,fixtureDeltaNm};
  }
  return results;
}
