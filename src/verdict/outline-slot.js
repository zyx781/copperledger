// 仅对原始板级单路径补充复核证据。不能用圆弧离散后的弦、近邻点或
// 几何容差去证明轮廓相同。反向遍历时，圆弧的有符号扫角也必须反号。
function segments(part) {
  if (!part || part.frame || part.owner || part.scale != null || part.angleScale != null) return null;
  const path = part.path;
  if (!Array.isArray(path)) return null;
  const p = path.length === 1 && Array.isArray(path[0]) ? path[0] : path;
  if (![p[0], p[1]].every(Number.isFinite)) return null;
  let x = p[0], y = p[1];
  const edges = [];
  for (let i = 2; i < p.length;) {
    let angle = 0;
    if (p[i] === 'L') i++;
    else if (['ARC', 'CARC', 'A'].includes(p[i])) {
      i++;
      angle = p[i++];
      if (!Number.isFinite(angle) || angle === 0 || Math.abs(angle) >= 360) return null;
    }
    const u = p[i++], v = p[i++];
    if (![u, v].every(Number.isFinite) || (x === u && y === v)) return null;
    const forward = x < u || (x === u && y < v);
    const key = JSON.stringify(forward ? [x, y, u, v, angle] : [u, v, x, y, -angle]);
    edges.push({ x, y, u, v, angle, key });
    x = u;
    y = v;
  }
  return edges.length ? edges : null;
}

// 一个槽的全部原始边必须恰好出现一次，且引用的板框对象不能另带无关边。
function matchingContour(slot, outlines) {
  const edges = segments(slot);
  if (!edges || edges.length < 3 || edges[0].x !== edges.at(-1).u || edges[0].y !== edges.at(-1).v) return null;
  const keys = new Set(edges.map(e => e.key));
  if (keys.size !== edges.length) return null;
  const covered = new Set(), outlineIds = [];
  for (const [id, parts] of outlines) {
    if (!parts.some(e => keys.has(e.key))) continue;
    for (const e of parts) {
      if (!keys.has(e.key) || covered.has(e.key)) return null;
      covered.add(e.key);
    }
    outlineIds.push(id);
  }
  if (covered.size !== keys.size) return null;
  return { slotId: slot.id, outlineIds, edgeCount: edges.length, arcCount: edges.filter(e => e.angle).length };
}

// 两端都要超出圆周，排除相切、短线止于圆心、圆弧的弦恰好经过圆心等情况。
function crossesDiameter(slot, parts) {
  if (slot.frame || slot.owner || slot.scale != null || slot.angleScale != null) return false;
  const p = slot.path.length === 1 && Array.isArray(slot.path[0]) ? slot.path[0] : slot.path;
  const [type, cx, cy, r] = p;
  if (type !== 'CIRCLE' || p.length !== 4 || ![cx, cy, r].every(Number.isFinite) || r <= 0) return false;
  return parts.some(({ x, y, u, v, angle }) => {
    if (angle) return false;
    const dx = u - x, dy = v - y, length = Math.hypot(dx, dy);
    const offset = Math.abs((cx - x) * dy - (cy - y) * dx) / length;
    const along = ((cx - x) * dx + (cy - y) * dy) / length;
    return offset <= 1e-9 && along > r && length - along > r;
  });
}

// 仅在同板 ID、层、标记位置和实测净距已通过 spacingReviewer 检查后调用。
export function outlineSlotReviewer(extra) {
  const outlines = new Map(), contours = new Map();
  for (const obj of extra.values()) {
    if (obj?.type !== 'Board Outline' || obj.layer !== 11 || !obj.id) continue;
    const parts = segments(obj);
    if (parts) outlines.set(obj.id, parts);
  }
  return (slotId, outlineId) => {
    const slot = extra.get('Slot Region|' + slotId);
    const parts = outlines.get(outlineId);
    if (slot?.layer !== 12 || !parts) return null;
    if (!contours.has(slotId)) contours.set(slotId, matchingContour(slot, outlines));
    const contour = contours.get(slotId);
    if (contour?.outlineIds.includes(outlineId)) {
      return { reason: 'outline-slot-coincident', detail: contour,
        explanation: `槽 ${slotId} 的 ${contour.edgeCount} 段轮廓（含 ${contour.arcCount} 段圆弧）与 ${contour.outlineIds.length} 个板框对象逐段重合，请核对加工图是否重复定义切割路径。` };
    }
    if (crossesDiameter(slot, parts)) {
      return { reason: 'outline-slot-diameter', detail: { slotId, outlineIds: [outlineId] },
        explanation: `板框直线穿过圆槽 ${slotId} 的圆心且两端均超出圆周，请核对加工图是否要求板边半圆缺口。` };
    }
    return null;
  };
}
