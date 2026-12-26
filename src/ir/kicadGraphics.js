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
