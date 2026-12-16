import test from 'node:test'
import assert from 'node:assert/strict'
import { tracePin, verifyPendingProject } from '../tools/lib/pending-pins.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const rec = (type, id, body) => ({ hdr: { type, id }, body })
const attr = (parentId, key, value) => rec('ATTR', key, { parentId, key, value })
const doc = (docType, uuid, body, ...records) => ({ docType, uuid, records: [rec('META', 'META', body), ...records] })
const pad = { id: 'c/p', component: 'c', designator: 'P1', padNumber: '1', net: '' }
function sample() {
  const pcb = doc('PCB', 'pcb', { board: 'b' }, rec('COMPONENT', 'c', { attrs: { 'Unique ID': 'old' } }),
    attr('c', 'Designator', 'P1'), attr('c', 'Device', 'd'), rec('PAD_NET', '["PAD_NET","c","1","p"]', { padNet: '' }))
  const page = doc('SCH_PAGE', 'pg', { schematic: 'sch', title: 'power' },
    rec('COMPONENT', 'x', { x: 10, y: 0 }), attr('x', 'Designator', 'P1'), attr('x', 'Device', 'd'),
    attr('x', 'Check', 'false'), attr('x', 'Unique ID', 'new'))
  const docs = [pcb, page, doc('SCH', 'sch', { board: 'b' }),
    doc('DEVICE', 'd', { attributes: { Symbol: 'sym' } }),
    doc('SYMBOL', 'sym', {}, rec('PIN', 'pin', { x: 0, y: 0 }), attr('pin', 'Pin Number', '1'), attr('pin', 'Pin Name', 'Shield1'))]
  return { pcb, page, docs, trace: () => tracePin(docs, pcb, pad) }
}

test('F151：DEVICE 补符号仅用于页内复核，保留空网名及身份冲突', () => {
  const { docs, trace } = sample()
  const before = structuredClone(docs)
  const pin = trace()
  assert.equal(pin.symbolSource, 'DEVICE')
  assert.equal(pin.pinName, 'Shield1')
  assert.equal(pin.status, 'unattached')
  assert.equal(pin.pcbNet, '')
  assert.ok(pin.uniqueIdMismatch && pin.checkDisabled)
  assert.deepEqual(docs, before)
})

test('F151：核对引脚在线段中间的 T 接，原理图网名不写回 PCB', () => {
  const { page, trace } = sample()
  page.records.push(attr('x', 'Symbol', 'sym'), attr('wire', 'NET', 'GND'),
    rec('LINE', 'line', { lineGroup: 'wire', startX: 0, startY: 0, endX: 20, endY: 0 }))
  const pin = trace()
  assert.equal(pin.symbolSource, 'COMPONENT')
  assert.equal(pin.schematicNet, 'GND')
  assert.equal(pin.pcbNet, '')
})

test('F151：异板同位号隔离，同板歧义、符号冲突或绑定缺失时不猜', () => {
  const { docs, page, pcb, trace } = sample()
  const clone = structuredClone(page)
  clone.records[0].body.schematic = 'other'
  docs.push(doc('SCH', 'other', { board: 'other-board' }), clone)
  assert.equal(trace().page, 'power')
  clone.records[0].body.schematic = 'sch'
  assert.equal(trace(), null)
  docs.pop()
  page.records.push(attr('x', 'Symbol', 'wrong'))
  assert.equal(trace(), null)
  page.records.pop()
  pcb.records.pop()
  assert.equal(trace(), null)
})

test('F151：未钉来源或工程 SHA-256 不符时拒绝补证据', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-pins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.throws(() => verifyPendingProject(dir, 'missing', {}, []), /清单/)
  writeFileSync(join(dir, 'oshwhub-b2.epro2'), 'changed')
  assert.throws(() => verifyPendingProject(dir, 'oshwhub-b2', {}, []), /SHA-256/)
})
