import { capsule, circle, realizePrim, shapeDist } from '../verdict/shapes.js';

// 走线必须进入钻孔范围。只触到本来可能被移除的外环，不能作为保留铜环的依据。
export function ringDrill(center, drill, radians) {
  const oval = drill?.[1] === 'oval';
  const w = Number(drill?.[oval ? 2 : 1]), h = oval ? Number(drill[3]) : w;
  if (![w,h].every(n => Number.isFinite(n) && n > 0)) return null;
  if (w === h) return circle(center,w/2);
  const x = Math.max(0,w-h)/2, y = Math.max(0,h-w)/2;
  const dx = x*Math.cos(radians)-y*Math.sin(radians);
  const dy = x*Math.sin(radians)+y*Math.cos(radians);
  return capsule({x:center.x-dx,y:center.y-dy}, {x:center.x+dx,y:center.y+dy}, Math.min(w,h)/2);
}

// 以焊盘中心为原点，按 KiCad 的本地坐标（+y 向下）顺时针构造轮廓。
// 同一块焊盘可同时有直切角与圆角。圆角离散段数和误差界与 rotatedRect 一致。
export function chamferOutline(width, height, cutRatio, names, radius) {
  const corners = [
    ['top_right', 1, -1], ['bottom_right', 1, 1],
    ['bottom_left', -1, 1], ['top_left', -1, -1],
  ];
  if (!names.length || names.some(k => !corners.some(([name]) => name === k)) ||
      !(cutRatio > 0 && cutRatio <= 0.5) || !(radius >= 0 && radius <= Math.min(width,height)/2)) {
    return null;
  }
  const cut = Math.min(width, height) * cutRatio;
  const points = [];
  for (const [i,[name, sx, sy]] of corners.entries()) {
    const x = sx * width/2, y = sy * height/2;
    if (names.includes(name)) {
      const horizontal = {x: x - sx*cut, y}, vertical = {x, y: y - sy*cut};
      if (i % 2) points.push(vertical, horizontal);
      else points.push(horizontal, vertical);
    } else if (radius === 0) {
      points.push({x,y});
    } else {
      for (let j=0; j<=8; j++) {
        const t=(i-1+j/8)*Math.PI/2;
        points.push({x:x+radius*(Math.cos(t)-sx), y:y+radius*(Math.sin(t)-sy)});
      }
    }
  }
  return points.filter((p,i) => {
    const prev=points[(i+points.length-1)%points.length];
    return Math.hypot(p.x-prev.x,p.y-prev.y)>1e-12;
  });
}

// 按声明的端层、覆铜连接和同网走线重建每层是否有环。
// 钻孔与孔壁需独立检查，不能拿完整焊盘面积代替孔壁。
export function applyRingLayers(prims, copperLayers, rings) {
  if (!rings.length) return 0;
  const nets = new Map();
  for (const {prim} of rings) if (prim.net) nets.set(prim.net, []);
  for (const p of prims) {
    // 同脚号的叠加焊盘本身不能要求保留环，例如 U201.11 两面的散热铜。
    if (p.kind === 'track' && nets.has(p.net)) nets.get(p.net).push(p);
  }
  const cache = new Map();
  const geom = p => {
    if (!cache.has(p)) cache.set(p, realizePrim(p, copperLayers));
    return cache.get(p);
  };
  let removed = 0;
  // 基于同一份原始几何计算全部环，避免输入顺序影响结果。
  const changes = rings.map(({prim, keepEnds, zones, hole}) => {
    const {layers} = geom(prim);
    const keep = new Set(zones);
    if (keepEnds) {
      keep.add(layers[0]);
      keep.add(layers.at(-1));
    }
    for (const other of nets.get(prim.net) ?? []) {
      if (other === prim || layers.every(l => keep.has(l))) continue;
      const b = geom(other);
      const common = b.layers.filter(l => layers.includes(l) && !keep.has(l));
      if (!common.length) continue;
      if (b.shapes.some(s => shapeDist(hole,s) < -1e-9)) {
        for (const layer of common) keep.add(layer);
      }
    }
    const retained = layers.filter(l => keep.has(l));
    removed += layers.length - retained.length;
    return {prim, layers, retained};
  });
  for (const {prim,layers,retained} of changes) {
    prim.raw.drillLayers = layers;
    prim.layerIds = retained;
  }
  return removed;
}
