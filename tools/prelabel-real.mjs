#!/usr/bin/env node
/**
 * 真实板 DRC 判词的**单审预标注**（assistant pre-audit）生成器。
 *
 * 这不是双人人工标注，不能用于对外宣称 M3 准确率。
 * 它做的是：从 `datasets/engine-drc` 的 35 份报告（IR + DRC）里按类别确定性抽样，
 * 用独立写在下面的判据给每条预填 `label` 与 `why`，并把来源、split、reviewer
 * 记为 `assistant-preaudit`，供人工复核/裁决。
 *
 * 用法：
 *   node tools/prelabel-real.mjs [--target 200] [--out bench/labels-reviewed-preliminary.jsonl]
 *
 * 输出格式是 `bench.mjs --labels` 能读的复核集格式（reviewed labels，单审）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyViolations } from '../src/verdict/classify.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

function arg(argv, name, dflt) {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt
}

function loadReports() {
  const dir = path.join(ROOT, 'datasets', 'engine-drc')
  const out = []
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.drc.json')).sort()) {
    const id = f.slice(0, -'.drc.json'.length)
    const irPath = path.join(dir, `${id}.ir.json`)
    if (!fs.existsSync(irPath)) continue
    try {
      const ir = JSON.parse(fs.readFileSync(irPath, 'utf8'))
      const drc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
      out.push({ id, ir, drc, v: classifyViolations(ir, drc) })
    } catch (e) {
      console.warn(`跳过 ${id}：${e.message}`)
    }
  }
  return out
}

/** 对一条 verdict 判词按预审规则给 label 与理由（不清楚则 unclear）。 */
function preaudit(item) {
  const a = item.primA ?? {}
  const b = item.primB ?? {}
  const netsA = String(a.net ?? '').trim()
  const netsB = String(b.net ?? '').trim()
  const gap = item.measuredMm
  const req = item.requiredMm
  const eps = Number.isFinite(item.epsMm) ? item.epsMm : 0
  const below = Number.isFinite(gap) && Number.isFinite(req) && gap + eps < req
  if (item.rootCause === 'orphan-footprint') {
    return { label: 'real-clearance', why: `PCB 独有器件 ${item.orphan?.designator ?? '?'} 无网名焊盘（设计外铜）；净距 ${gap} mm < 要求 ${req} mm` }
  }
  if (item.cls === 'real-clearance' && netsA && netsB && netsA !== netsB && below) {
    return { label: 'real-clearance', why: `异网 ${netsA} × ${netsB}，净距 ${gap} mm < 要求 ${req} mm` }
  }
  if (item.cls === 'real-short' && netsA && netsB && netsA !== netsB && gap <= 0) {
    return { label: 'real-short', why: `异网 ${netsA} × ${netsB}，净距 ${gap} mm ≤ 0` }
  }
  if (item.cls === 'hole-spacing' && below) {
    return { label: 'hole-spacing', why: `孔边净距 ${gap} mm < 要求 ${req} mm` }
  }
  if (item.cls === 'board-edge' && below) {
    return { label: 'board-edge', why: `离板框 ${gap} mm < 要求 ${req} mm` }
  }
  if (item.cls === 'same-net-contact' && netsA && netsA === netsB && gap <= 0) {
    return { label: 'same-net-contact', why: `同网 ${netsA} 接触，净距 ${gap} mm` }
  }
  return { label: 'unclear', why: `未能按预审规则唯一落类（当前 cls=${item.cls}）` }
}

/** 轮转抽样：每个板轮流取一条，避免单板/单类失衡。 */
function roundRobin(pool, take) {
  const byBoard = new Map()
  for (const x of pool) {
    if (!byBoard.has(x.board)) byBoard.set(x.board, [])
    byBoard.get(x.board).push(x)
  }
  for (const arr of byBoard.values()) {
    arr.sort((u, v) => (u.it.positionMm?.y ?? 0) - (v.it.positionMm?.y ?? 0)
      || (u.it.positionMm?.x ?? 0) - (v.it.positionMm?.x ?? 0)
      || (u.it.primA?.uid ?? 0) - (v.it.primA?.uid ?? 0))
  }
  const boards = [...byBoard.keys()].sort()
  const out = []
  for (let round = 0; out.length < take; round++) {
    let progressed = false
    for (const b of boards) {
      if (out.length >= take) break
      const arr = byBoard.get(b)
      if (round < arr.length) { out.push(arr[round]); progressed = true }
    }
    if (!progressed) break
  }
  return out
}

function main(argv) {
  const target = Number(arg(argv, '--target', 200))
  const outPath = path.resolve(ROOT, arg(argv, '--out', 'bench/labels-reviewed-preliminary.jsonl'))
  const reports = loadReports()
  const all = []
  for (const r of reports) for (const it of r.v.items ?? []) all.push({ board: r.id, it, report: r })

  const byCls = (c) => all.filter(x => x.it.cls === c)
  const realClearance = byCls('real-clearance')
  const orphan = realClearance.filter(x => x.it.rootCause === 'orphan-footprint')
  const nonOrphan = realClearance.filter(x => x.it.rootCause !== 'orphan-footprint')
  const hole = byCls('hole-spacing')
  const edge = byCls('board-edge')
  const unexplained = byCls('unexplained')
  const spacingReview = byCls('spacing-review')

  // 200 的配比：正类为主、unclear 占一小部分；全部是同一套判据下可复核的
  const picks = []
  picks.push(...roundRobin(nonOrphan, Math.min(nonOrphan.length, 55)))
  picks.push(...roundRobin(orphan, Math.min(orphan.length, 31)))
  picks.push(...roundRobin(hole, Math.min(hole.length, 52)))
  picks.push(...roundRobin(edge, Math.min(edge.length, 34)))
  picks.push(...roundRobin(unexplained, Math.min(unexplained.length, 15)))
  picks.push(...roundRobin(spacingReview, Math.min(spacingReview.length, 15)))
  // 按 target 截断（默认 sum=200）
  const selected = picks.slice(0, target)
  const rows = selected.map((x, i) => {
    const lab = preaudit(x.it)
    const id = `pre/${x.board}#${String(i + 1).padStart(3, '0')}`
    return {
      id, case: `corpus/${x.board}`, positionMm: x.it.positionMm, toleranceMm: 0.05,
      label: lab.label, why: lab.why,
      reviewers: [{ name: 'assistant-preaudit', label: lab.label }],
      split: 'dev',
      provenance: {
        source: `datasets/engine-drc/${x.board}.{ir,drc}.json`,
        generatedBy: 'tools/prelabel-real.mjs（单审预标注，非人工双审）',
        cls: x.it.cls, rootCause: x.it.rootCause ?? null,
      },
    }
  })
  fs.writeFileSync(outPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  const dist = rows.reduce((m, r) => (m[r.label] = (m[r.label] ?? 0) + 1, m), {})
  console.log(`写入 ${rows.length} 条预标注 → ${outPath}`)
  console.log(JSON.stringify(dist))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
