import {emitCopper} from './clearanceFixture.js';

// 实际焊盘仍无网名。只在独立夹具中给接触双方设置不同测试网，令 KiCad 报告接触。
// KiCad 在载入孤立走线和过孔时可能把它们改接到唯一相交的焊盘。
// 测量局部外形时使用固定网络的等形椭圆焊盘和有同样孔径的通孔焊盘。
function fixedNetShape(p,origin,x,y,id){
  if(p.kind==='track'&&p.points?.length===2&&p.width>0){
    const [a,b]=p.points,dx=b.x-a.x,dy=b.y-a.y;
    const shape={...p,kind:'pad',x:(a.x+b.x)/2,y:(a.y+b.y)/2,
      rotation:Math.atan2(dy,dx)*180/Math.PI,shapeMm:['OVAL',Math.hypot(dx,dy)+p.width,p.width]};
    return emitCopper(shape,2,origin,x,y,id);
  }
  if(p.kind==='via' && p.hole>0 && p.diameter>p.hole){
    const at=(x+p.x-origin.x).toFixed(6)+' '+(y-p.y+origin.y).toFixed(6);
    const w=p.diameter.toFixed(6);
    return '(footprint "CL:via" (layer "F.Cu") (at '+at+') (pad "1" thru_hole circle (at 0 0) (size '+w+' '+w+
      ') (drill '+p.hole.toFixed(6)+') (layers "*.Cu") (net 2 "N2") (uuid "'+id+'")))';
  }
  if(p.kind!=='pad')throw Error('无法固定网络的对象');
  return emitCopper(p,2,origin,x,y,id);
}

export function contactFixture(rows,control=false){
  if(!rows.length)throw Error('接触清单为空');
  const pcb=['(kicad_pcb (version 20240108) (generator "CopperLedger")',
    '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))',
    '(net 0 "") (net 1 "N1") (net 2 "N2")',
    '(gr_rect (start 1 1) (end 330 '+(30*Math.ceil(rows.length/10)+10)+') (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts"))'];
  const uuid=i=>'c0000000-0000-4000-8000-'+String(i).padStart(12,'0');
  const pairs=rows.map(({pad,other},i)=>{
    if(pad?.kind!=='pad'||pad.net||!other?.net||!pad.layerIds.some(l=>[1,2].includes(l)&&other.layerIds.includes(l)))
      throw Error('不是同层的空网名焊盘与已命名铜');
    const ids=[uuid(2*i+1),uuid(2*i+2)];
    const x=15+(i%10)*30,y=15+Math.floor(i/10)*30;
    for(const point of other.points??[other])if(Math.hypot(point.x-pad.x,point.y-pad.y)>9)
      throw Error('对象超出隔离范围');
    pcb.push(emitCopper(pad,1,pad,x+(control?12:0),y,ids[0]),fixedNetShape(other,pad,x,y,ids[1]));
    return ids;
  });
  return {pairs,pcb:pcb.join('\n')+'\n)\n'};
}

export function contactResults(report,pairs,control=false){
  if(report.coordinate_units!=='mm'||!report.included_severities?.includes('error')||!Array.isArray(report.violations))
    throw Error('报告字段不全');
  const key=ids=>ids.slice().sort().join('/');
  const pending=new Map(pairs.map((ids,i)=>[key(ids),i]));
  const results=pairs.map(()=>false);
  for(const v of report.violations){
    if(!['shorting_items','tracks_crossing','clearance'].includes(v.type))continue;
    const i=pending.get(key(v.items.map(x=>x.uuid)));
    if(i==null||v.excluded||v.severity!=='error'||v.type==='clearance')throw Error('出现非预期的接触对象或规则');
    pending.delete(key(pairs[i]));
    results[i]=true;
  }
  return results.map(hit=>control?!hit:hit);
}
