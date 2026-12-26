/**
 * 编辑器的 getSource() 返回扁平路径，长度单位由调用方指定。
 * 与工程导入共用路径指令和弧线离散规则，不能把圆弧角度当作坐标。
 */
import { parsePath } from './epru.js';
import { stitchLoops } from './outline.js';
import { area } from '../geom/poly.js';

/**
 * @param {any} src
 * @param {{scale?:number, outline?:boolean}} [opts]
 */
export function parsePolySrc(src, opts = {}) {
  if (!Array.isArray(src) || !src.length || !(Number.isFinite(opts.scale ?? 1) && (opts.scale ?? 1) > 0)) return null;
  if (src.some(t => typeof t !== 'string' && !Number.isFinite(t))) return null;
  // R 与 CIRCLE 是完整的独立命令，不能忽略尾随的未知参数。
  if (src[0] === 'R' && (src.length > 7 || !src.slice(1).every(Number.isFinite))) return null;
  if (src[0] === 'CIRCLE' && src.length !== 4) return null;
  const end = src.at(-1);
  const explicitClose = end === 'C' || end === 'Z' || end === 'C_END';
  const explicitOpen = end === 'U' || end === 'O';
  const path = explicitClose || explicitOpen ? src.slice(0, -1) : src;
  if (path.length && ['A', 'ARC', 'CARC'].includes(String(path[0]).toUpperCase())) return null;
  const parsed = parsePath(path, {
    scale: opts.scale ?? 1,
    arcSense: 1,
    openPaths: (opts.outline && !explicitClose) || explicitOpen ? 'endpoint' : 'never',
  });
  if (parsed.unparsed.length || parsed.rings.length + parsed.open.length !== 1) return null;
  const points = parsed.rings[0] ?? parsed.open[0];
  if (!opts.outline && points.length < 3) return null;
  if (!points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  return {
    points, closed: !explicitOpen && parsed.rings.length === 1,
    form: src.every(Number.isFinite) ? 'points' : parsed.form,
    approxErrMm: parsed.approxErrMm,
  };
}

// 板框只取第 11 层。独立的开口段须按端点拼合，以免凭空补出斜边。
export function editorOutline(prims, scale) {
  const lines = prims.filter(p => p.kind === 'polyline' && p.layerIds[0] === 11);
  const rings = [];
  const open = [];
  let unparsed = 0;
  let approxErrMm = 0;
  for (const p of lines) {
    const result = parsePolySrc(p.src, {scale, outline:true});
    if (!result) { unparsed++; continue; }
    approxErrMm = Math.max(approxErrMm, result.approxErrMm);
    (result.closed ? rings : open).push(result.points);
  }
  const stitched = stitchLoops(open);
  rings.push(...stitched.loops.map(loop => loop.pts));
  rings.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const incomplete = unparsed > 0 || stitched.openChains.length > 0 ||
    stitched.ambiguous.length > 0 || stitched.degenerate.length > 0;
  const warnings = [];
  if (incomplete || !rings.length) {
    warnings.push(`板框未完整读取。板框层有 ${lines.length} 条折线，${unparsed} 条未解析，${rings.length} 个可用闭环。没进 IR，不是没有。`);
  }
  const first = lines[0];
  const outline = rings.length ? {
    uid: first.uid, id: first.id, kind: 'outline', net: '', layerIds: [11], locked: !!first.locked,
    poly: rings[0], ...(rings.length > 1 && { polys: rings }), approxErrMm,
    raw: { ...first.raw, complete: !incomplete, sources: lines.map(p => ({id:p.id, path:p.src})) },
  } : null;
  return {outline, warnings, unparsed};
}
