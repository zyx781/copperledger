// 基于实体器件和已声明焊盘的连接图。位号重复时始终按实例 ID 区分通道。
const leaf = n=>n.split('/').at(-1).toUpperCase().split('_$')[0];
const input = n=>/^(?:VIN|V_IN|VBAT|BAT\+|PV_IN|VINPUT)\d*(?:_|$)/.test(leaf(n));
const output = n=>/^(?:VOUT|V_OUT|VOUTPUT)\d*(?:_|$)/.test(leaf(n));
const numericRail = n=>/^\+?\d+V\d*(?:_|$)/.test(leaf(n));
const tags = /^(?:P?L|P?Q|P?D|P?C|P?U|P?R|IC)\d/i;

export function detectStages(ir,role) {
  const parts=new Map(),adj=new Map(),stages=[],pending=[];
  for(const p of ir.prims) {
    if(p.kind!=='pad')continue;
    const ref=p.raw?.designator??p.designator;
    const id=p.raw?.component??p.component;
    if(!id || !ref || !tags.test(ref))continue;
    if(!parts.has(id))parts.set(id,{id,ref,type:ref.toUpperCase().replace(/^P/,'')[0],pads:[],nets:new Set()});
    const part=parts.get(id);
    part.pads.push(p);
    if(p.net)part.nets.add(p.net);
  }
  for(const p of parts.values())for(const n of p.nets){
    if(!adj.has(n))adj.set(n,[]);
    adj.get(n).push(p);
  }
  const ground=n=>role(n)==='ground';
  const gate=n=>role(n)==='gate';
  const rail=n=>role(n)!=='ignore' && (role(n)==='rail'||numericRail(n)||input(n)||output(n));
  const caps=(n,g)=>(adj.get(n)??[]).filter(c=>c.type==='C'&&c.nets.size===2&&c.nets.has(g));
  // 允许经过一个明确标毫欧值的电阻回地。保留其两端原网络，绝不把它们合并。
  function returns(low,sw){
    const paths=[];
    for(const n of low.nets){
      if(n===sw||gate(n)||role(n)==='ignore')continue;
      if(ground(n))paths.push({g:n});
      else if(low.type==='Q')for(const r of adj.get(n)??[]){
        const m=/^(\d+(?:\.\d+)?)\s*m(?:Ω|R|ohm)?$/.exec(String(r.pads[0].raw?.value??'').trim());
        if(r.type!=='R'||r.nets.size!==2||!m||!(Number(m[1])>0&&Number(m[1])<=100))continue;
        const g=[...r.nets].find(ground);
        if(g)paths.push({g,shunt:r,returnNet:n});
      }
    }
    return paths;
  }
  // 在电感每端寻找通往母线和同一个地网的开关支路，优先看分立器件。
  function leg(sw,other) {
    if (['ignore','ground','rail','gate','sense'].includes(role(sw)))return [];
    const explicit=role(sw)==='switch';
    const near=adj.get(sw)??[];
    const mos=near.filter(p=>p.type==='Q'&&[...p.nets].some(gate));
    const diodes=near.filter(p=>p.type==='D'&&p.nets.size===2);
    const chips=near.filter(p=>['U','I'].includes(p.type)&&p.nets.size>=3);
    if(!explicit&&!mos.length&&!diodes.length)return [];
    const byRail=new Map();
    for(const low of [...mos,...diodes,...chips]) {
      for (const ret of returns(low,sw)) {
        const {g}=ret;
        for(const high of [...mos,...diodes,...chips]) {
          if(low===high && (low.type==='D' || (low.type==='Q'&&[...low.nets].filter(gate).length<2)))continue;
          const boostDiode=chips.includes(low)&&diodes.includes(high)&&low.nets.has(other);
          if(!explicit && !mos.length && !(low.type==='D'&&chips.includes(high))&&!boostDiode)continue;
          if(!explicit && !mos.includes(low) && !mos.includes(high) && !diodes.includes(low) && !boostDiode)continue;
          for(const bus of high.nets) {
            if([sw,other].includes(bus)||ground(bus)||gate(bus)||role(bus)==='ignore')continue;
            if(!rail(bus) && !(high.type==='Q' && high.nets.size===3 && !explicit) && !boostDiode)continue;
            const cs=caps(bus,g);
            if(!cs.length)continue;
            const k=JSON.stringify([bus,g]);
            if(!byRail.has(k))byRail.set(k,{sw,bus,...ret,low,high,cap:cs[0],boostDiode});
          }
        }
      }
    }
    const choices=[...byRail.values()];
    // 若上下开关已有栅极和母线连接证据，控制器上的 VDD 去耦不能替代功率母线。
    const switches=choices.filter(x=>x.high.type==='Q'&&x.low.type==='Q');
    return switches.length ? switches : choices;
  }
  for(const l of parts.values()) {
    if(l.type!=='L')continue;
    const nets=[...l.nets];
    const defer=reason=>pending.push({id:l.id,ref:l.ref,nets,reason});
    if(nets.length!==2 || l.pads.some(p=>!p.net&&p.padNumber!=='')||nets.some(n=>ground(n)||role(n)==='ignore')){
      defer('电感端点不完整、接地或已忽略');continue;
    }
    const [a,b]=nets;
    const left=leg(a,b),right=leg(b,a);
    const matches=[];
    // 有明确 L1/L2、VIN/VOUT 引脚功能时可识别集成方案，不推测芯片内部开关数量。
    for(const chip of adj.get(a)??[]){
      if(!['I','U'].includes(chip.type)||!chip.nets.has(b))continue;
      const named=pattern=>[...new Set(chip.pads.filter(p=>p.net && pattern.test(p.raw.pinFunction??'')).map(p=>p.net))];
      const pins=[/^L1(?:_\d+)?$/i,/^L2(?:_\d+)?$/i,/^VIN$/i,/^VOUT$/i].map(named);
      if(pins.some(x=>x.length!==1))continue;
      const [s1,s2,vin,vout]=pins.map(x=>x[0]);
      if(!nets.includes(s1)||!nets.includes(s2)||new Set([s1,s2,vin,vout]).size!==4 || [vin,vout].some(n=>role(n)==='ignore'))continue;
      for(const g of [...chip.nets].filter(ground)){
        const legs=[[s1,vin],[s2,vout]].map(([sw,bus])=>({sw,bus,g,low:chip,high:chip,cap:caps(bus,g)[0]}));
        if(legs.every(x=>x.cap))matches.push({type:'Buck-Boost',legs,path:[vin,s1,s2,vout],integrated:true});
      }
    }
    for(const x of left)for(const y of right){
      if(x.g!==y.g || x.bus===y.bus)continue;
      const [vin,vout]=input(x.bus)&&output(y.bus)?[x,y]:input(y.bus)&&output(x.bus)?[y,x]:[];
      if(!vin || !vout || [x,y].some(z=>z.low.type!=='Q'||z.high.type!=='Q'))continue;
      if(new Set([x.low,x.high,y.low,y.high]).size!==4)continue;
      matches.push({type:'Buck-Boost',legs:[vin,vout],path:[vin.bus,vin.sw,vout.sw,vout.bus]});
    }
    if(!left.length || !right.length)for(const x of [...left,...right]){
      const end=x.sw===a?b:a;
      if(role(end)==='switch' || gate(end))continue;
      const c=caps(end,x.g)[0];
      if(!c)continue;
      if(((input(end)&&output(x.bus)) || (x.boostDiode&&!input(x.bus)&&!output(end))) && x.low.type!=='D')
        matches.push({type:'Boost',legs:[x],path:[end,x.sw,x.bus],otherCap:c});
      if(!input(end)&&!output(x.bus) && x.high.type!=='D' &&
         (output(end)||numericRail(end)||role(end)==='sense'||(input(x.bus)&&rail(end))))
        matches.push({type:'Buck',legs:[x],path:[x.bus,x.sw,end],otherCap:c});
    }
    if(matches.length!==1){defer(matches.length?'存在多个母线候选':'缺少可定向的开关支路或同地电容');continue;}
    const {type,legs,path,otherCap,integrated}=matches[0];
    const members=new Set([l,...legs.flatMap(x=>[x.high,x.low,x.cap,x.shunt].filter(Boolean))]);
    if(otherCap)members.add(otherCap);
    const loops=legs.map((x,i)=>({
      side:type==='Boost'||i===1?'输出侧':'输入侧',ground:x.g,sw:x.sw,rail:x.bus,cap:x.cap.ref,
      high:x.high.ref,low:x.low.ref,
      shunt:x.shunt?.ref,returnNet:x.returnNet,
      text:x.cap.ref+' → '+(x.high===x.low?x.high.ref+' 内部支路待核对':x.high.ref+' → '+x.low.ref)+
        (x.shunt?' → '+x.shunt.ref:'')+' → '+x.g+' → '+x.cap.ref
    }));
    const pins=[...members].flatMap(p=>p.pads).filter(p=>p.net&&(path.includes(p.net)||p.net===legs[0].g||gate(p.net)||legs.some(x=>x.returnNet===p.net)));
    const x=l.pads.reduce((n,p)=>n+p.x,0)/l.pads.length, y=l.pads.reduce((n,p)=>n+p.y,0)/l.pads.length;
    stages.push({type,integrated:!!integrated,ref:l.ref,id:l.id,path,loops,components:[...members].map(p=>({id:p.id,ref:p.ref})),
      gates:[...new Set(pins.map(p=>p.net).filter(gate))],uids:pins.map(p=>p.uid),x,y});
  }
  return {stages,pending,scope:'仅列出有连接证据的候选。电容为同网代表，需核对容值、器件引脚和实际回流。未确定芯片内部结构、工作模式或环路面积。'};
}
