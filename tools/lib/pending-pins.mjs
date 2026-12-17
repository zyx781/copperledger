// 只给待复核项补充来源证据。不得据此改写铜网名或放行。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readProjectFile, indexDocs } from '../../src/ir/project.js'
import { keyedId } from '../../src/ir/epru.js'
import { linkedBoard } from '../../src/ir/associate.js'
import { extractSymbolPins } from '../../src/ir/schdoc.js'
import { buildSheetNets } from '../../src/ir/schnet.js'

const unique = list => list.length === 1 ? list[0] : null
const records = (d, type) => d.records.filter(r => r.hdr.type === type)
const meta = d => unique(records(d, 'META'))?.body
function attr(d, parentId, key) {
  const list = records(d, 'ATTR').filter(r => r.body.parentId === parentId && r.body.key === key)
  return list.length > 1 ? null : String(list[0]?.body.value ?? '').trim()
}

// 同名位号可能出现在多块板。必须沿 PCB → BOARD ← SCH ← SCH_PAGE 限定页，
// 再逐一校对器件、原始 PAD_NET 的四段键、符号及引脚号。
export function tracePin(docs, pcb, pad) {
  const board = meta(pcb)?.board
  const { component, designator, padNumber } = pad
  if (!board || !component || !designator || !padNumber || pad.net !== '') return null
  const refs = records(pcb, 'ATTR').filter(r => r.body.key === 'Designator' && r.body.value === designator)
  if (unique(refs)?.body.parentId !== component) return null
  const pcbPart = unique(records(pcb, 'COMPONENT').filter(r => r.hdr.id === component))
  if (!pcbPart || attr(pcb, component, 'Designator') !== designator) return null
  const deviceId = attr(pcb, component, 'Device')
  const device = unique(docs.filter(d => d.docType === 'DEVICE' && d.uuid === deviceId))
  if (!deviceId || !device) return null
  const binding = unique(records(pcb, 'PAD_NET').filter(r => {
    const key = keyedId(r.hdr.id)
    return key?.[0] === 'PAD_NET' && key[1] === component && component + '/' + key[3] === pad.id
  }))
  if (!binding || binding.body.padNet !== '') return null
  const key = keyedId(binding.hdr.id)
  if (key.length !== 4 || String(key[2]) !== padNumber) return null

  const schIds = new Set(docs.filter(d => d.docType === 'SCH' && meta(d)?.board === board).map(d => d.uuid))
  const pages = docs.filter(d => d.docType === 'SCH_PAGE' && schIds.has(meta(d)?.schematic))
  const match = unique(pages.flatMap(page => records(page, 'ATTR')
    .filter(r => r.body.key === 'Designator' && r.body.value === designator)
    .map(r => ({ page, id: r.body.parentId }))))
  if (!match || attr(match.page, match.id, 'Device') !== deviceId) return null
  const { page, id } = match
  const part = unique(records(page, 'COMPONENT').filter(r => r.hdr.id === id))
  if (!part || ![part.body.x, part.body.y].every(Number.isFinite)) return null
  const direct = attr(page, id, 'Symbol')
  const fromDevice = meta(device)?.attributes?.Symbol
  if (direct === null || (direct && fromDevice && direct !== fromDevice)) return null
  const symbolId = direct || fromDevice
  const symbol = unique(docs.filter(d => d.docType === 'SYMBOL' && d.uuid === symbolId))
  if (!symbolId || !symbol) return null
  const symbols = extractSymbolPins(docs)
  const pin = unique((symbols.get(symbolId) ?? []).filter(p => p.number === padNumber))
  if (!pin || (pin.partId && part.body.partId && pin.partId !== part.body.partId)) return null
  const pinRecord = unique(records(symbol, 'PIN').filter(r => attr(symbol, r.hdr.id, 'Pin Number') === padNumber))
  if (!pinRecord || ![pinRecord.body.x, pinRecord.body.y].every(Number.isFinite)) return null
  // 部分工程只在 DEVICE 上存 Symbol。在临时页副本补引用，不改原文件。
  const resolved = direct ? page : { ...page, records: [...page.records,
    { hdr: { type: 'ATTR' }, body: { parentId: id, key: 'Symbol', value: symbolId } }] }
  const sheet = buildSheetNets(resolved, symbols, { contacts: 'all' })
  const point = unique(sheet.pins.filter(p => p.designator === designator && p.pinNumber === padNumber))
  if (!point || ![point.point.x, point.point.y].every(Number.isFinite)) return null
  const pcbUid = pcbPart.body.attrs?.['Unique ID']
  const schUid = attr(page, id, 'Unique ID')
  return {
    designator, padNumber, pinName: pin.name, page: meta(page).title, point: point.point,
    symbolSource: direct ? 'COMPONENT' : 'DEVICE', pcbNet: binding.body.padNet,
    schematicNet: point.name, status: point.reason ?? 'named',
    checkDisabled: attr(page, id, 'Check') === 'false',
    uniqueIdMismatch: Boolean(pcbUid && schUid && pcbUid !== schUid),
  }
}

export function verifyPendingProject(dir, id, ir, pending) {
  const manifest = JSON.parse(readFileSync(new URL('../../datasets/manifest.json', import.meta.url), 'utf8'))
  const source = unique(manifest.sources.filter(s => s.id === id && s.format === 'epro2'))
  if (!source?.sha256) throw new Error(`${id}：清单没有唯一的 epro2 来源和 SHA-256`)
  const file = join(dir, source.id + '.epro2')
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
  if (sha256 !== source.sha256) throw new Error(`${id}：工程 SHA-256 与语料清单不一致`)
  const project = readProjectFile(file)
  const { map } = indexDocs(project.docs)
  const pcb = map.get(ir.exportMeta.docUuid)
  if (pcb?.docType !== 'PCB') throw new Error(`${id}：原工程缺少 IR 对应的 PCB`)
  const { board } = linkedBoard(pcb, project.docs, map, { project: project.title, sourceSha256: sha256 })
  for (const key of ['prims', 'reviewGeometry', 'layers']) {
    if (!isDeepStrictEqual(board[key], ir[key])) throw new Error(`${id}：原工程重建的 ${key} 与 IR 不一致`)
  }
  for (const key of ['copperLayers', 'arcSense', 'transform']) {
    if (!isDeepStrictEqual(board.exportMeta[key], ir.exportMeta[key])) throw new Error(`${id}：原工程的 ${key} 与 IR 不一致`)
  }
  for (const item of pending) {
    if (item.reason !== 'spacing-review:net-identity') continue
    const { primA, primB } = item.verdict
    const pad = unique([primA, primB].filter(p => p?.kind === 'pad' && p.net === ''))
    item.pinTrace = pad && tracePin(project.docs, pcb, pad)
  }
  return { sha256, docUuid: pcb.uuid, skippedLines: project.badLines.length }
}
