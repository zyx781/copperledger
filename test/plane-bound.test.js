import test from 'node:test'
import assert from 'node:assert/strict'
import { projectionBound } from '../src/verdict/plane-bound.js'
import { classifyViolations } from '../src/verdict/classify.js'

// 合成斜边。顶点正下方的整数纵距等于限值，但垂足距离严格更小。
const p = { x: 0.03, y: 10 }, a = { x: 0, y: 0 }, b = { x: 100, y: 0.07 }
const plane = (id, net, path) => ({ type: 'Plane Zone', id, layer: 16, net, path: [path], angleScale: 0.1 })
function sample() {
  const top = plane('top', 'GND', [0.03,10,'L',20,20,0,20,0.03,10])
  const bottom = plane('bottom', 'VCC', [0,0,'L',100,0.07,100,-20,0,-20,0,0])
  const ir = { layers: [{ id: 16, kind: 'other', type: 'PLANE' }], prims: [],
    exportMeta: { channel: 'epro2-offline', docUuid: 'pcb', copperLayers: [1,2] }, reviewGeometry: [top,bottom] }
  const v = { errorType: 'Safe Spacing', obj1: 'top', obj2: 'bottom', obj1Type: 'Plane Zone', obj2Type: 'Plane Zone',
    layerIds: [16], position: { x: 0.03, y: 5.02 }, minDistance: 0.996, clearance: 1 }
  const run = () => classifyViolations(ir, { pcb: { uuid: 'pcb' }, violations: [v] }).items[0]
  return { top, bottom, ir, v, run }
}

test('F152：距离上界严格小于限值，整数平方比较可重算，反向线段同结论', () => {
  const proof = projectionBound(p, a, b, 1)
  assert.ok(BigInt(proof.crossSquared) < BigInt(proof.limitSquaredTimesLengthSquared))
  assert.ok(proof.upperMm < 0.254)
  assert.equal(projectionBound(p, b, a, 1).upperMm, proof.upperMm)
  assert.equal(projectionBound(p, a, { x: 100, y: 0 }, 1), null)
  assert.equal(projectionBound(p, a, b, 0.99999), null)
})

test('F152：坐标或规则无法无损整数化、垂足越界、零长度段不出证书', () => {
  assert.equal(projectionBound({ x: 0.03001, y: 10 }, a, b, 1), null)
  assert.equal(projectionBound(p, a, b, 0.999999), null)
  assert.equal(projectionBound({ x: -1, y: 1 }, a, b, 1), null)
  assert.equal(projectionBound(p, a, a, 1), null)
})

test('F152：独立上界确认导出几何违规，同时显式保留测距不一致', () => {
  const { run, v } = sample()
  const forward = run()
  Object.assign(v,{ obj1:'bottom', obj2:'top' })
  for (const item of [forward, run()]) {
    assert.equal(item.cls, 'real-clearance')
    assert.equal(item.geometry.reason, 'plane-projection-bound')
    assert.equal(item.geometry.projectionBound.pointId, 'top')
    assert.equal(item.geometry.projectionBound.segmentId, 'bottom')
    assert.equal(item.association.agree, false)
    assert.equal(item.geometry.matched, false)
    assert.ok(item.geometry.projectionBound.markerResidualMm < 1e-9)
  }
})

test('F152：标记偏离、同网、空网、非内电层、原始规则未能精确恢复均不能升级', () => {
  for (const change of [
    f => { f.v.position.y += 0.01 },
    f => { f.top.net = f.bottom.net },
    f => { f.top.net = '' },
    f => { f.ir.layers[0].type = 'SIGNAL' },
    f => { f.v.clearance = 0.999999 },
  ]) {
    const f = sample()
    change(f)
    const item = f.run()
    assert.equal(item.cls, 'spacing-review')
    assert.equal(item.geometry.projectionBound, undefined)
  }
})
