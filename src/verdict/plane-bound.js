import { MIL } from '../ir/pcbdoc.js'
import { ptPolySignedDist } from '../geom/poly.js'

// 用 0.0001 mil 作整数单位。仅接受可以原样往返的输入，不对坐标取近似。
function integer(value, scale) {
  const n = Math.round(value * scale)
  return Number.isSafeInteger(n) && n / scale === value ? BigInt(n) : null
}

// 严格比较内部垂足到原始顶点的距离。端点、退化段、等于限值均不给证书。
export function projectionBound(p, a, b, clearance) {
  const raw = [p.x, p.y, a.x, a.y, b.x, b.y]
  if (!raw.every(Number.isFinite) || !Number.isFinite(clearance) || clearance <= 0) return null
  const coords = raw.map(v => integer(v, 10000))
  const limit = integer(clearance, 100000) // 引擎规则单位为 10 mil
  if (limit === null || coords.includes(null)) return null
  const [px, py, ax, ay, bx, by] = coords
  const dx = bx - ax, dy = by - ay
  const norm = dx * dx + dy * dy
  const dot = (px - ax) * dx + (py - ay) * dy
  if (dot <= 0n || dot >= norm) return null
  const cross = (px - ax) * dy - (py - ay) * dx
  const lhs = cross * cross, rhs = limit * limit * norm
  if (lhs >= rhs) return null
  const t = Number(dot) / Number(norm)
  return {
    pointMil: p, startMil: a, endMil: b,
    footMil: { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) },
    crossSquared: String(lhs), limitSquaredTimesLengthSquared: String(rhs),
    upperMm: Math.sqrt(Number(lhs) / Number(norm)) * MIL / 10000,
    limitMm: Number(limit) * MIL / 10000,
  }
}

// 原始点和直线段必须在实化后的外环上。避开反焊盘及其离散误差带。
function onShell(geo, point, a, b) {
  const same = (p, q) => p.x === q.x && p.y === q.y
  return geo.shapes.some(s => {
    if (s.type !== 'poly' && s.type !== 'region') return false
    if (s.holes?.some(h => ptPolySignedDist(h, point) <= geo.error + 1e-9)) return false
    const shell = s.type === 'poly' ? s.pts : s.shells[0]
    return shell.some((v, i) => same(v, a) && (!b || same(shell[i + 1] ?? shell[0], b)))
  })
}

export function certifyPlaneWitness(v, parts, geos, witness) {
  const { p, start, end, pointSide } = witness
  if (parts.some(o => !o?.net?.trim() || o.frame || o.scale != null || o.layer === 12) ||
      parts[0].net.trim() === parts[1].net.trim() || parts[0].layer !== parts[1].layer ||
      !v.layerIds.includes(parts[0].layer) || !Number.isFinite(v.minDistance) || v.minDistance <= 0 ||
      v.minDistance >= v.clearance) return null
  // 标记应是引擎最近点对的中点。用未经 6 位小数舍入的报告值核对原始顶点。
  const half = Math.hypot(p.mil.x - v.position.x, p.mil.y - v.position.y)
  const residual = Math.abs(half - 5 * v.minDistance) * MIL
  if (residual > 1e-9) return null
  const bound = projectionBound(p.mil, start.mil, end.mil, v.clearance)
  if (!bound || !onShell(geos[pointSide], p, p)) return null
  const foot = { x: bound.footMil.x * MIL, y: bound.footMil.y * MIL }
  if (!onShell(geos[1 - pointSide], foot, start, end)) return null
  return { ...bound, pointId: parts[pointSide].id, segmentId: parts[1 - pointSide].id,
    markerResidualMm: residual, reportedMm: v.minDistance * 0.254 }
}
