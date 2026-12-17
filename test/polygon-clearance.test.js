import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { polygonClearance, polyPolyDist, polyEdges, pointInPolygon } from '../src/geom/poly.js'
import { realizePrim, shapeDist } from '../src/verdict/shapes.js'
import { listZipEntries, readZipEntry } from '../src/ir/zip.js'
import { parseGerber } from '../src/gerber/parse.js'
import { gerberConnectivity } from '../src/gerber/connectivity.js'

const load = id => JSON.parse(readFileSync(new URL('../cases/' + id + '/ir.json', import.meta.url)))
const shapes = (ir, uid) => realizePrim(ir.prims.find(p => p.uid === uid), [1, 2]).shapes
const rect = (x, y, w, h) => [{x,y}, {x:x+w,y}, {x:x+w,y:y+h}, {x,y:y+h}]

test('F152：多边形斜向分离按最短边距，十字交叉无须顶点落入对面', () => {
  const a = rect(0, 0, 1, 1), b = rect(4, 5, 1, 1)
  assert.equal(polygonClearance(a, b), 5)
  assert.equal(polygonClearance(rect(-3,-1,6,2), rect(-1,-3,2,6)), 0)
  const dense = []
  for (const [u, v] of polyEdges(a)) {
    for (let i = 0; i < 50; i++) dense.push({ x:u.x+(v.x-u.x)*i/50, y:u.y+(v.y-u.y)*i/50 })
  }
  assert.equal(polygonClearance(dense, b), 5)
  assert.equal(polygonClearance(dense, rect(-1,0.4,3,0.2)), 0)
})

// 用两条直线的交点参数独立验证严格穿越，不复用判定层的线段相交函数。
function crossing(a, b) {
  const shell = s => s.type === 'poly' ? s.pts : s.shells[0]
  for (const [u,v] of polyEdges(shell(a))) for (const [p,q] of polyEdges(shell(b))) {
    const x = v.x-u.x, y = v.y-u.y, dx = q.x-p.x, dy = q.y-p.y
    const det = x*dy-y*dx
    if (det === 0) continue
    const t = ((p.x-u.x)*dy-(p.y-u.y)*dx)/det
    const s = ((p.x-u.x)*y-(p.y-u.y)*x)/det
    if (!(t>0 && t<1 && s>0 && s<1)) continue
    const hit = { x:u.x+t*x, y:u.y+t*y }
    if (![...(a.holes ?? []), ...(b.holes ?? [])].some(h => pointInPolygon(h, hit))) return true
  }
  return false
}

test('F152：SiC 与 PFC 新增的 14 对同网几何接触逐对存在严格交点', () => {
  for (const [id, pairs] of [
    ['case2-sic', [[3629,3632],[3630,4121],[3630,4117],[3630,3854],[3631,3858],
      [3635,4275],[3664,3797],[3664,3795],[3675,3757],[3680,3769]]],
    ['case4-pfc', [[2133,2437],[2212,2442],[2214,2442],[2352,2446]]],
  ]) {
    const ir = load(id)
    for (const [u,v] of pairs) {
      const [a,b] = [u,v].map(uid => ir.prims.find(p => p.uid === uid))
      assert.ok(a.net && a.net === b.net)
      const [first, second] = [a,b].map(p => realizePrim(p,[1,2]))
      assert.ok(first.layers.some(l => second.layers.includes(l)))
      assert.ok(first.shapes.some(x => second.shapes.some(y => crossing(x,y) && shapeDist(x,y)<=0)), id+' '+u+'/'+v)
    }
  }
})

test('F152：SiC 保留旧包围盒下界，并分别锁定原对象对与新最近对象对的实际间距', () => {
  const ir = load('case2-sic')
  const [a,b,c,d] = [3664,3633,3634,4108].map(uid => shapes(ir,uid)[0])
  assert.ok(Math.abs(polyPolyDist(a.pts,b.pts)-0.03987546)<1e-9)
  assert.ok(Math.abs(shapeDist(a,b)-0.51528218)<1e-9)
  assert.ok(Math.abs(shapeDist(c,d)-0.349215536)<1e-9)
})

test('F152：PFC 三个受影响网络的 27 个焊盘与过孔在 Gerber 中各自连通', () => {
  const ir = load('case4-pfc')
  const zip = readFileSync(new URL('../cases/case4-pfc/gerber.zip', import.meta.url))
  const g = gerberConnectivity(listZipEntries(zip).filter(e => /\.(gtl|gbl)$/i.test(e.name))
    .map(e => ({ name:e.name, parsed:parseGerber(readZipEntry(zip,e).toString()) })))
  const comp = new Map(g.conn.components.flatMap(c => c.uids.map(u => [u,c.id])))
  const distinct = new Set()
  for (const [net, expected] of [['IS',4],['P12V',20],['$5N4554',3]]) {
    const pads = ir.prims.filter(p => p.net === net && ['pad','via'].includes(p.kind))
    assert.equal(pads.length,expected)
    const groups = new Set()
    for (const pad of pads) {
      const layers = realizePrim(pad,[1,2]).layers
      const matches = g.board.prims.filter(f => f.kind === 'pad' && f.layerIds.some(l => layers.includes(l)) &&
        Math.hypot(pad.x-f.x,pad.y-f.y)<0.005)
      assert.ok(matches.length>0, net+' '+pad.uid)
      for (const f of matches) {
        assert.ok(comp.has(f.uid))
        groups.add(comp.get(f.uid))
        distinct.add(comp.get(f.uid))
      }
    }
    assert.equal(groups.size,1,net)
  }
  assert.equal(distinct.size,3)
})
