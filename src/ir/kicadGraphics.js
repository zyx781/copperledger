// 封装图形在真实铜层上可能连接多个网络，不能自动采用接触到的焊盘网名。
// 独立存储，不放入有网名的连通并查集。只处理直线、有直边的闭合多边形。
const child = (node, tag) => node?.find(p => Array.isArray(p) && p[0] === tag);

export function footprintCopper(node, toBoard, layer, raw) {
  const tag = node[0], stroke = child(node,'stroke');
  const style = child(stroke,'type')?.[1];
  const widthNode = child(stroke,'width') ?? child(node,'width');
  if (widthNode && (typeof widthNode[1] !== 'string' || !widthNode[1].trim())) return null;
  const width = widthNode ? Number(widthNode[1]) : 0;
  if (!Number.isFinite(width) || width < 0 || (style && !['solid','default'].includes(style))) return null;
  const convert = tuple => {
    if (!Array.isArray(tuple) || tuple.length !== 3 || tuple.slice(1).some(t => typeof t !== 'string' || !t.trim() || !Number.isFinite(Number(t)))) return null;
    const point = toBoard(Number(tuple[1]),Number(tuple[2]));
    return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
  };
  if (tag === 'fp_line') {
    const points = [convert(child(node,'start')),convert(child(node,'end'))];
    return width > 0 && points.every(Boolean)
      ? {kind:'track',layerIds:[layer],points,width,raw} : null;
  }
  if (tag !== 'fp_poly') return null;
  const fill = child(node,'fill')?.[1];
  const filled = ['yes','solid'].includes(fill);
  if (!filled && (!['no','none'].includes(fill) || !(width > 0))) return null;
  const tuples = child(node,'pts')?.slice(1) ?? [];
  const points = tuples.map(pair => pair?.[0] === 'xy' ? convert(pair) : null);
  if (points.length < 3 || !points.every(Boolean)) return null;
  if (points.at(-1).x === points[0].x && points.at(-1).y === points[0].y) points.pop();
  if (new Set(points.map(p=>p.x+','+p.y)).size < 3) return null;
  return {kind:'fp_poly',layerIds:[layer],points,width,filled,raw};
}

// 只接收网名明确的板级矩形。填充与居中描边各自出铜，不能把空心边框当作整块。
// 端点、线型、填充和网名必须能核实，带额外几何的变体继续留在未建模清单。
export function boardCopperRect(node,layer,net,uuid) {
  if (node[0]!=='gr_rect' || !net?.trim() || !Number.isFinite(layer)) return null;
  const fields=new Set(['start','end','stroke','width','fill','layer','net','uuid','tstamp','locked','status']);
  const seen=new Set();
  for (const t of node.slice(1)) {
    if (!Array.isArray(t) || !fields.has(t[0]) || seen.has(t[0])) return null;
    seen.add(t[0]);
  }
  const declaration=child(node,'net'),sourceLayer=child(node,'layer');
  if (sourceLayer?.length!==2 || !declaration || declaration.slice(1).some(v=>typeof v!=='string') ||
      !(declaration.length===2 || (declaration.length===3 && /^\d+$/.test(declaration[1]) && declaration[2]===net))) return null;
  const stroke=child(node,'stroke');
  if (stroke && (child(node,'width') || stroke.slice(1).some(a=>!['width','type'].includes(a[0])) ||
      stroke.filter(a=>a[0]==='width').length!==1 || stroke.filter(a=>a[0]==='type').length>1)) return null;
  const style=child(stroke,'type');
  if (style && (style.length!==2 || !['solid','default'].includes(style[1]))) return null;
  const w=child(stroke??node,'width'),fill=child(node,'fill');
  if (!w || w.length!==2 || !fill || fill.length!==2 || !['yes','solid','no','none'].includes(fill[1])) return null;
  const filled=['yes','solid'].includes(fill[1]);
  const a=child(node,'start'), b=child(node,'end');
  if (a?.length!==3 || b?.length!==3 || [w[1],a[1],a[2],b[1],b[2]].some(
    s=>typeof s!=='string' || !s.trim() || !Number.isFinite(Number(s)))) return null;
  const [width,x,y,u,v]=[w[1],a[1],a[2],b[1],b[2]].map(Number);
  if (x===u || y===v || width<0 || (!width && !filled)) return null;
  return {kind:'copperRect',net,layerIds:[layer],locked:child(node,'locked')?.[1]==='yes',filled,width,
    points:[{x,y},{x:u,y},{x:u,y:v},{x,y:v}],approxErrMm:0,raw:{from:'kicad:gr_rect',uuid,unit:'mm'}};
}
