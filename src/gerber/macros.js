/**
 * 只认 KiCad 和嘉立创实测的正片光圈模板，按 Gerber 4.5.1 的图元构造。
 * 比较整个宏体。文件里的变量、运算符和宏名一律不作为代码执行。
 * 闪绘在局部坐标系中用简单多边形，或中心线/凸多边形外扩半径表示。
 */
import { segIntersects } from '../geom/dist.js';

const templates = new Map([
  ['RoundRect', [
    '4,1,4,$2,$3,$4,$5,$6,$7,$8,$9,$2,$3,0',
    '1,1,$1+$1,$2,$3', '1,1,$1+$1,$4,$5', '1,1,$1+$1,$6,$7', '1,1,$1+$1,$8,$9',
    '20,1,$1+$1,$2,$3,$4,$5,0', '20,1,$1+$1,$4,$5,$6,$7,0',
    '20,1,$1+$1,$6,$7,$8,$9,0', '20,1,$1+$1,$8,$9,$2,$3,0',
  ]],
  ['RotRect', ['21,1,$1,$2,0,0,$3']],
  ['HorizOval', ['20,1,$1,$2,$3,$4,$5,0', '1,1,$1,$2,$3', '1,1,$1,$4,$5']],
]);

// F213 嘉立创的 RoundRect 使用直径和两个角心，不能用 KiCad 的同名参数布局。
const jlcTemplates = new Map([
  ['Rect', ['21,1,$1,$2,0,0,$3']],
  ['Oval', ['1,1,$1,$2,$3', '1,1,$1,$4,$5', '20,1,$1,$2,$3,$4,$5,0']],
  ['RoundRect', [
    '1,1,$1,$2,$3',
    '1,1,$1,$4,$5',
    '1,1,$1,0-$2,0-$3',
    '1,1,$1,0-$4,0-$5',
    '20,1,$1,$2,$3,$4,$5,0',
    '20,1,$1,$4,$5,0-$2,0-$3,0',
    '20,1,$1,0-$2,0-$3,0-$4,0-$5,0',
    '20,1,$1,0-$4,0-$5,$2,$3,0',
    '4,1,4,$2,$3,$4,$5,0-$2,0-$3,0-$4,0-$5,$2,$3,0',
  ]],
]);

export function isMacroFlash(ap) {
  return ap?.shape === 'KICAD_MACRO' || ap?.shape === 'JLC_MACRO';
}

const numeric = s => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s) && Number.isFinite(Number(s));
const same = (a,b) => a.x === b.x && a.y === b.y;
const cross = (a,b,c) => (b.x-a.x)*(c.y-b.y) - (b.y-a.y)*(c.x-b.x);
const turn = (pts,i) => cross(pts[i],pts[(i+1)%pts.length],pts[(i+2)%pts.length]);

function simpleOutline(pts) {
  // 相邻边只许共端点，其余边不相交。限制顶点数以约束两两检查。
  const n = pts.length;
  if (n < 3 || n > 512 || !pts.some((_,i) => Math.abs(turn(pts,i)) > 1e-12)) return false;
  for (let i=0; i<n; i++) {
    const a=pts[i], b=pts[(i+1)%n], c=pts[(i+2)%n];
    if (same(a,b) || (turn(pts,i) === 0 && (b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y) < 0)) return false;
    for (let j=i+2; j<n; j++) {
      if (i===0 && j===n-1) continue;
      if (segIntersects(a,b,pts[j],pts[(j+1)%n])) return false;
    }
  }
  return true;
}

function pairs(values,scale) {
  const pts=[];
  for (let i=0;i<values.length;i+=2) pts.push({x:values[i]*scale,y:values[i+1]*scale});
  return pts;
}

export function readMacro(body) {
  const [head,...cmds] = body.split('*').map(s=>s.trim());
  const name=head.slice(2);
  if (cmds.pop() !== '') return null;
  const ops=cmds.filter(s=>!/^0(?:\s|$)/.test(s));
  const expected=templates.get(name);
  if (expected && ops.length===expected.length && ops.every((s,i)=>s===expected[i])) return {name};
  const jlc=jlcTemplates.get(name);
  if (jlc && ops.length===jlc.length && ops.every((s,i)=>s===jlc[i])) return {name,jlc:true};
  const fixed=/^PolygonMacro\d+$/.test(name);
  if ((!fixed && !/^FreePoly\d+$/.test(name)) || ops.length!==1) return null;
  const fields=ops[0].split(',').map(s=>s.trim());
  const n=Number(fields[2]);
  if (fields[0]!=='4' || fields[1]!=='1' || !/^\d+$/.test(fields[2]) || n<3 || n>513 ||
      fields.length!==2*(n+1)+4 || fields.at(-1)!==(fixed ? '0' : '$1')) return null;
  const raw=fields.slice(3,-1);
  if (!raw.every(numeric)) return null;
  const pts=pairs(raw.map(Number),1);
  if (!same(pts[0],pts.at(-1))) return null;
  pts.pop();
  // 部分 KiCad 宏尾部重复了一次闭合点，不在轮廓中引入零长度边。
  if (same(pts[0],pts.at(-1))) pts.pop();
  // H610 的定值宏在相邻弧段交接处重复写同一个点。只压缩精确重合的连续顶点。
  const ring=fixed ? pts.filter((p,i)=>!i || !same(p,pts[i-1])) : pts;
  return simpleOutline(ring) ? {name,pts:ring,...(fixed ? {fixed:true,jlc:true} : {})} : null;
}

function rotate(pts,degrees,scale) {
  const radians=(degrees%360)*Math.PI/180;
  const c=Math.cos(radians)*scale, s=Math.sin(radians)*scale;
  return pts.map(({x,y})=>({x:x*c-y*s,y:x*s+y*c}));
}

export function macroAperture(macro,modifiers,scale) {
  if (!macro || (macro.fixed ? modifiers!==undefined : !modifiers)) return null;
  const tokens=macro.fixed ? [] : modifiers.split('X');
  if (!tokens.every(numeric)) return null;
  const p=tokens.map(Number);
  let points, radius=0;
  if (macro.fixed) {
    points=rotate(macro.pts,0,scale);
  } else if (macro.jlc && macro.name==='RoundRect') {
    if (p.length!==5 || !(p[0]>0)) return null;
    points=pairs([...p.slice(1),...p.slice(1).map(x=>-x)],scale);
    if (!simpleOutline(points)) return null;
    radius=p[0]*scale/2;
  } else if (macro.name==='RoundRect') {
    if (!(p[0]>0) || !(p.length===9 || (p.length===10 && p[9]===0))) return null;
    points=pairs(p.slice(1,9),scale);
    radius=p[0]*scale;
    // 四个圆心必须顺着凸四边形环绕，避免自交或凹角造成错误面积。
    if (!simpleOutline(points) || points.some((_,i)=>turn(points,i)*turn(points,0)<=0)) return null;
  } else if (macro.name==='HorizOval' || macro.name==='Oval') {
    if (!(p[0]>0) || !(p.length===5 || (!macro.jlc && p.length===6 && p[5]===0))) return null;
    points=pairs(p.slice(1,5),scale);
    if (same(points[0],points[1])) return null;
    radius=p[0]*scale/2;
  } else if (macro.name==='RotRect' || macro.name==='Rect') {
    if (p.length!==3 || !(p[0]>0 && p[1]>0)) return null;
    const x=p[0]/2, y=p[1]/2;
    points=rotate([{x,y},{x:-x,y},{x:-x,y:-y},{x,y:-y}],p[2],scale);
  } else {
    if (!macro.pts || p.length!==1) return null;
    points=rotate(macro.pts,p[0],scale);
  }
  if (!Number.isFinite(radius) || !points.every(q=>Number.isFinite(q.x)&&Number.isFinite(q.y))) return null;
  return {shape:macro.jlc ? 'JLC_MACRO' : 'KICAD_MACRO', name:macro.name, params:[], points, radius};
}
