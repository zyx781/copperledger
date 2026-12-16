export function emitCopper(p,n,origin,dx,dy,uuid){
  const key=uuid?' (uuid "'+uuid+'")':'';
  const mm=x=>{if(!Number.isFinite(x))throw Error('无效坐标');return x.toFixed(6);};
  const xy=q=>mm(q.x-origin.x+dx)+' '+mm(dy-(q.y-origin.y));
  if(p.kind==='track' && p.points?.length===2 && p.width>0)
    return '(segment (start '+xy(p.points[0])+') (end '+xy(p.points[1])+') (width '+mm(p.width)+') (layer "F.Cu") (net '+n+')'+key+')';
  if(p.kind==='via' && p.diameter>p.hole && p.hole>0)
    return '(via (at '+xy(p)+') (size '+mm(p.diameter)+') (drill '+mm(p.hole)+') (layers "F.Cu" "B.Cu") (net '+n+')'+key+')';
  if(p.kind==='pad' && !p.raw?.hole && !p.polyAbsoluteMm && (p.rotation%90===0||p.shapeMm?.[0]==='OVAL'&&Number.isFinite(p.rotation))){
    const [type,w,h,r]=p.shapeMm??[];
    const shape=type==='OVAL'?'oval':type==='ELLIPSE'&&w===h?'circle':type==='RECT'&&!r?'rect':null;
    if(shape&&w>0&&h>0)return '(footprint "CL:local" (layer "F.Cu") (at '+xy(p)+') (pad "1" smd '+shape+
      ' (at 0 0 '+p.rotation+') (size '+mm(w)+' '+mm(h)+') (layers "F.Cu") (net '+n+' "N'+n+'")'+key+'))';
  }
  throw Error('不能无损投影的图元 '+p.uid);
}

// 只重建同层的一对铜，不翻译整份设计。保留原尺寸，平移到正坐标并将局部铜面统一放在 F.Cu。
export function clearanceFixture(a,b,required,control=false) {
  if(!Number.isFinite(required) || required<=0 || !a.net || !b.net || a.net===b.net ||
    !a.layerIds.some(l=>[1,2].includes(l)&&b.layerIds.includes(l)))throw Error('要求同层异网铜和有效间距');
  const origin=a.points?.[0]??a;
  const emit=(p,n)=>emitCopper(p,n,origin,50+(control&&n===2?10:0),50);
  return '(kicad_pcb (version 20240108) (generator "CopperLedger")\n'+
    '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))\n'+
    '(net 0 "") (net 1 "N1") (net 2 "N2")\n'+
    '(gr_rect (start 10 10) (end 90 90) (stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts"))\n'+
    emit(a,1)+'\n'+emit(b,2)+'\n)\n';
}
export function clearanceOutcome(report,required,control=false){
  if(report.coordinate_units!=='mm' || !Array.isArray(report.violations) || !report.included_severities?.includes('error'))throw Error('KiCad 报告缺失或单位不符');
  const related=report.violations.filter(v=>['clearance','shorting_items','tracks_crossing'].includes(v.type));
  if(control)return {consistent:related.length===0,related:related.length};
  const v=related[0];
  const numbers=[...(v?.description??'').matchAll(/(\d+[.,]\d+)\s*mm/g)].map(m=>Number(m[1].replace(',','.')));
  const [limit,actual]=numbers;
  return {consistent:related.length===1 && v.type==='clearance' && !v.excluded && v.severity==='error' &&
    Math.abs(limit-required)<0.000051 && actual<limit,related:related.length,limit,actual,description:v?.description};
}
