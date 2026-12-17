#!/usr/bin/env node
/**
 * DRC 报错的语料级量化（只聚合 classifyViolations 的逐条结果，不引入新判定）。
 *
 * 用法：
 *   node tools/drc-quant.mjs [--dir datasets/engine-drc] [--projects datasets/cache] [--json out/drc-quant.json] [--md docs/drc-quant.md] [--review out/design-review.html [--responses answers.json]]
 *
 * 口径：
 *   - 引擎原始判词数来自每份 <id>.drc.json 的 violations（与 totalCount 对齐）；
 *   - 本地分类来自 classifyViolations(IR, DRC)：真实 / 可豁免 / 待复核 / 非几何四组；
 *   - rootCause 单列（例如 orphan-footprint），它是同一根因产生的多条判词，不是多个独立缺陷；
 *   - 余量分档只统计有 requiredMm 的几何类判词。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { validateIR } from '../src/ir/schema.js'
import { checkEngineResult } from './lib/engine-results.mjs'
import { verifyPendingProject } from './lib/pending-pins.mjs'
import { reviewMarkdown, reviewQuestions, reviewSheet } from './lib/review-questions.mjs'
import { classifyViolations } from '../src/verdict/classify.js'
import { CLASSES, NON_GEOMETRIC, REAL, WAIVABLE, PENDING, CLASS_LABELS } from '../src/verdict/categories.js'
import { MARGIN_BINS } from '../src/verdict/drcstats.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

export function readPair(dir, id) {
  try {
    const read = ext => JSON.parse(fs.readFileSync(path.join(dir, id + ext), 'utf8'))
    const ir = read('.ir.json')
    const issues = validateIR(ir)
    if (issues.length) throw new Error('IR 无效：' + issues.join(' / '))
    const uuid = ir.exportMeta?.docUuid
    if (typeof uuid !== 'string' || !uuid.trim()) throw new Error('IR 缺少 exportMeta.docUuid')
    const drc = read('.drc.json')
    checkEngineResult(drc, uuid)
    return { ir, drc }
  } catch (e) {
    throw new Error(`${id}：${e.message}`)
  }
}

const pct = (n, d) => (d ? +((n / d) * 100).toFixed(2) : 0)
const inc = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n)
const rootCauseKey = (it) => it.rootCause === 'net-tie-footprint'
  ? `net-tie-footprint:${String(it.netTie?.footprint ?? it.netTie?.designator ?? '').toUpperCase()}`
  : it.rootCause === 'footprint-slot-contact'
    ? `footprint-slot-contact:${String(it.footprintSlot?.footprint ?? it.footprintSlot?.designator ?? '').toUpperCase()}`
    : it.rootCause === 'zero-annulus-pad'
      ? 'zero-annulus-pad'
      : `${it.rootCause}:${it.orphan?.designator ?? ''}`
const sorted = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
const groupOf = (cls) => REAL.includes(cls) ? 'real' : WAIVABLE.includes(cls) ? 'waivable'
  : PENDING.includes(cls) ? 'pending' : 'nonGeometric'

function ruleMap() { return { total: 0, real: 0, waivable: 0, pending: 0, nonGeometric: 0 } }
function addRule(m, key, cls) {
  if (!m.has(key)) m.set(key, ruleMap())
  const r = m.get(key)
  r.total++
  r[groupOf(cls)]++
}

function quantize(dir, projects, reviewBoards) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.drc.json')).sort() : []
  if (!files.length) throw new Error(`没有找到 <id>.drc.json：${dir}`)

  const counts = Object.fromEntries([...CLASSES, ...NON_GEOMETRIC].map(c => [c, 0]))
  const byRule = new Map(), byErrorType = new Map(), byObjPair = new Map(), pendingReasons = new Map()
  const rootCauses = new Map(), marginBins = Object.fromEntries(MARGIN_BINS.map(b => [b.id, 0]))
  let marginSamples = 0, marginNoRequirement = 0
  const boards = []
  const pendingItems = []
  const projectionBounds = []
  let total = 0

  for (const f of files) {
    const id = f.slice(0, -'.drc.json'.length)
    const { ir, drc } = readPair(dir, id)
    const raw = drc.violations
    const v = classifyViolations(ir, drc)
    if (v.items.length !== raw.length) throw new Error(`${id}：分类条数与原始判词数不一致`)
    const boardCounts = {}
    for (const c of [...CLASSES, ...NON_GEOMETRIC]) if ((v.counts?.[c] ?? 0) > 0) boardCounts[c] = v.counts[c]
    let bReal = 0, bWaiv = 0, bPending = 0, bNon = 0
    for (let i = 0; i < v.items.length; i++) {
      const it = v.items[i]
      if (!Object.hasOwn(counts, it.cls)) throw new Error(`${id}：未知分类 ${it.cls}`)
      counts[it.cls]++
      total++
      const g = groupOf(it.cls)
      if (g === 'real') bReal++; else if (g === 'waivable') bWaiv++; else if (g === 'pending') bPending++; else bNon++
      const r = raw[i]
      if (it.geometry?.projectionBound) projectionBounds.push({
        board: id, violationIndex: i, measuredMm: it.measuredMm, agree: it.association.agree,
        ...it.geometry.projectionBound,
      })
      addRule(byRule, String(r.ruleName ?? it.rule ?? '(none)'), it.cls)
      inc(byErrorType, String(r.errorType ?? it.errorType ?? '(none)'))
      const pair = [String(r.obj1Type ?? it.primA?.kind ?? '?'), String(r.obj2Type ?? it.primB?.kind ?? '?')].sort().join(' × ')
      inc(byObjPair, pair)
      if (PENDING.includes(it.cls)) {
        const reason = `${it.cls}:${it.unresolvedReason || it.geometry?.reason || 'unknown'}`
        inc(pendingReasons, reason)
        pendingItems.push({ board: id, violationIndex: i, reason, pair,
          sourceIds: [r.obj1 ?? null, r.obj2 ?? null], verdict: it })
      }
      if (it.rootCause) inc(rootCauses, rootCauseKey(it))
      if (CLASSES.includes(it.cls)) {
        const m = it.measuredMm, req = it.requiredMm
        if (Number.isFinite(m) && Number.isFinite(req) && req > 0) {
          marginSamples++
          const ratio = m / req
          const b = MARGIN_BINS.find(b => b.test(ratio))
          if (b) marginBins[b.id]++
        } else marginNoRequirement++
      }
    }
    if (bPending) reviewBoards?.set(id, ir)
    const projectProof = projects && (bPending || projectionBounds.some(b => b.board === id))
      ? verifyPendingProject(projects, id, ir, bPending ? pendingItems.slice(-bPending) : []) : undefined
    boards.push({
      projectProof,
      id, engineViolations: raw.length, totalCount: drc.totalCount ?? null,
      real: bReal, waivable: bWaiv, pending: bPending, nonGeometric: bNon,
      counts: boardCounts,
    })
  }

  const groupTotals = { real: 0, waivable: 0, pending: 0, nonGeometric: 0 }
  for (const [c, n] of Object.entries(counts)) groupTotals[groupOf(c)] += n

  return {
    generatedAt: new Date().toISOString(),
    scope: { reports: files.length, dir: path.basename(dir), note: '本地分类来自 classifyViolations；量化不产生新的判定' },
    total,
    groups: { ...groupTotals, sharesPct: Object.fromEntries(Object.entries(groupTotals).map(([k, v]) => [k, pct(v, total)])) },
    counts,
    classLabels: CLASS_LABELS,
    boards: boards.sort((a, b) => b.engineViolations - a.engineViolations || a.id.localeCompare(b.id)),
    topBoards: [...boards].sort((a, b) => b.engineViolations - a.engineViolations).slice(0, 10),
    byRule: [...byRule.entries()]
      .sort((a, b) => b[1].total - a[1].total || String(a[0]).localeCompare(String(b[0])))
      .map(([rule, v]) => ({ rule, ...v, pendingSharePct: pct(v.pending, v.total) })),
    byErrorType: sorted(byErrorType).map(([errorType, n]) => ({ errorType, count: n, sharePct: pct(n, total) })),
    byObjPair: sorted(byObjPair).slice(0, 30).map(([pair, n]) => ({ pair, count: n, sharePct: pct(n, total) })),
    pendingReasons: sorted(pendingReasons).map(([reason, n]) => ({ reason, count: n, shareOfPendingPct: pct(n, groupTotals.pending) })),
    pendingItems,
    reviewQuestions: reviewQuestions(pendingItems),
    projectionBounds,
    rootCauses: sorted(rootCauses).map(([cause, n]) => ({ cause, count: n })),
    margins: {
      samples: marginSamples, noRequirement: marginNoRequirement,
      bins: MARGIN_BINS.map(b => ({ id: b.id, label: b.label, count: marginBins[b.id], sharePct: pct(marginBins[b.id], marginSamples) })),
    },
  }
}

// 同一块板按引擎原始顺序遍历，只合并连续下标，跳号处必须断开。
function indexRanges(indices) {
  const spans = []
  for (const i of indices) {
    const last = spans.at(-1)
    if (last && last.end + 1 === i) last.end = i
    else spans.push({ start: i, end: i })
  }
  return spans.map(({ start, end }) => start === end ? start : `${start}–${end}`).join(', ')
}

function reviewTable(items) {
  if (!items.length) return []
  const steps = {
    'spacing-review:outline-slot': '核查槽与板框间距及加工图',
    'spacing-review:outline-slot-coincident': '轮廓逐段重合，核对是否重复定义切割路径',
    'spacing-review:outline-slot-diameter': '板边穿过圆心，核对是否设计为半圆缺口',
    'spacing-review:net-identity': '对照原理图与焊盘网表，确认网络归属',
    'spacing-review:precision': '核对原始坐标精度、间距上界与规则限值',
  }
  const groups = new Map()
  for (const { board, reason, violationIndex, verdict } of items) {
    const slotId = verdict.geometry?.outlineSlot?.slotId
    const key = JSON.stringify([board, reason, slotId])
    if (!groups.has(key)) groups.set(key, { board, reason, slotId, indices: [] })
    groups.get(key).indices.push(violationIndex)
  }
  const rows = ['', '### 逐板复核清单', '',
    '下标从 0 开始，对应同名 `<板>.drc.json` 的 `violations` 数组。量化 JSON 的 `pendingItems` 保留对象 ID、位置与逐条判定依据。', '',
    '| 板 | 槽 ID | 原因 | 条数 | 原始下标 | 建议核查 |', '|---|---|---|---:|---|---|']
  for (const { board, reason, slotId, indices } of [...groups.values()].sort((a, b) => b.indices.length - a.indices.length)) {
    rows.push(`| ${board} | ${slotId ?? '—'} | \`${reason}\` | ${indices.length} | ${indexRanges(indices)} | ${steps[reason] ?? '查看逐条判定依据，核对原始对象及规则'} |`)
  }
  return rows
}

function pinTable(q) {
  const proofs = q.boards.filter(b => b.projectProof)
  if (!proofs.length) return []
  const rows = ['', '### 同板工程复核', '',
    `已按清单核对 ${proofs.length} 份涉及待复核项或平面距离上界的工程的 SHA-256、板 UUID、图元和复核几何。可用 \`--projects datasets/cache\` 指定本地工程目录。`,
    '记录流中跳过的行数见各板 JSON 的 `projectProof.skippedLines`。证据仅覆盖成功解析的对象。']
  const pins = q.pendingItems.filter(p => p.reason === 'spacing-review:net-identity')
  if (!pins.length) return rows
  rows.push('', '按 PCB 所属板查找原理图页，用器件、位号、焊盘号和引脚号交叉核对。页内未找到接线不能证明设计者要求悬空。', '',
    '| 板 / 下标 | 页 / 引脚 | 符号来源 | PCB 网名 | 页内重建 | 对侧网络 | 实测 / 要求 (mm) |', '|---|---|---|---|---|---|---|')
  const cell = value => String(value ?? '—').replace(/[\r\n|<>]/g, ' ')
  for (const { board, violationIndex, pinTrace: pin, verdict: v } of pins) {
    const other = [v.primA, v.primB].find(p => p?.net)?.net
    const target = pin ? `${pin.page} / ${pin.designator}.${pin.padNumber} (${pin.pinName})` : '未能唯一匹配'
    const status = pin?.status === 'unattached' ? '未见导线连接' : pin?.schematicNet ?? pin?.status
    const flags = [pin?.checkDisabled && 'Check=false', pin?.uniqueIdMismatch && 'Unique ID 不同'].filter(Boolean)
    rows.push('| ' + [`${board} / ${violationIndex}`, target, pin?.symbolSource, pin ? '显式空串' : '待核对',
      [status, ...flags].filter(Boolean).join('，') || '未知', other,
      `${v.measuredMm?.toFixed(6)} / ${v.requiredMm?.toFixed(6)}`].map(cell).join(' | ') + ' |')
  }
  return rows
}

function markdown(q) {
  const L = []
  L.push('# DRC 报错量化画像', '')
  L.push('> 由 `node tools/drc-quant.mjs` 汇总 `classifyViolations` 的逐条结果。')
  L.push(`> 输入目录 \`${q.scope.dir}\`，共 ${q.scope.reports} 份 \`*.drc.json\` 与同板 \`*.ir.json\`，均已核对板 UUID 和采集完整性。`, '')
  L.push('## 总览', '', '| 项 | 数 | 占比 |', '|---|---:|---:|')
  L.push(`| 引擎判词（${q.scope.reports} 份报告） | ${q.total} | ${q.total ? '100%' : '—'} |`)
  for (const [k, label] of [['real', '本地确认真实（real-* 含 hole/board-edge）'], ['waivable', '可豁免（same-net-contact / engine-noise）'], ['pending', '待复核（spacing-review / unexplained）'], ['nonGeometric', '非几何（connectivity / netlist / constraint）']]) {
    L.push(`| ${label} | ${q.groups[k]} | ${q.groups.sharesPct[k]}% |`)
  }
  L.push('', '## 分类计数（本地）', '', '| 类别 | 中文 | 数 | 占比 |', '|---|---|---:|---:|')
  for (const [c, n] of Object.entries(q.counts)) if (n) L.push(`| \`${c}\` | ${q.classLabels[c] ?? ''} | ${n} | ${pct(n, q.total)}% |`)
  L.push('', '## 按引擎 errorType', '', '| errorType | 数 | 占比 |', '|---|---:|---:|')
  for (const e of q.byErrorType.slice(0, 15)) L.push(`| \`${e.errorType}\` | ${e.count} | ${e.sharePct}% |`)
  L.push('', '## 按规则（Top 20）', '', '| 规则 | 总数 | 真实 | 可豁免 | 待复核 | 非几何 | 待复核率 |', '|---|---:|---:|---:|---:|---:|---:|')
  for (const r of q.byRule.slice(0, 20)) L.push(`| \`${r.rule}\` | ${r.total} | ${r.real} | ${r.waivable} | ${r.pending} | ${r.nonGeometric} | ${r.pendingSharePct}% |`)
  L.push('', '## 按对象类型对（Top 15）', '', '| 对象对 | 数 | 占比 |', '|---|---:|---:|')
  for (const p of q.byObjPair.slice(0, 15)) L.push(`| \`${p.pair}\` | ${p.count} | ${p.sharePct}% |`)
  L.push('', `## 待复核原因（${q.groups.pending} 条）`, '', '| 原因 | 数 | 占待复核 |', '|---|---:|---:|')
  for (const r of q.pendingReasons) L.push(`| \`${r.reason}\` | ${r.count} | ${r.shareOfPendingPct}% |`)
  L.push(...reviewMarkdown(q.reviewQuestions))
  L.push(...reviewTable(q.pendingItems))
  L.push(...pinTable(q))
  if (q.projectionBounds.length) {
    L.push('', '### 异网平面间距上界', '',
      '对导出坐标用整数比较，顶点到对侧直线段上任一点的距离都是最小间距的上界。仅确认导出几何违规，不能据此推断加工精度。JSON 的 `projectionBounds` 保留原始点、垂足和平方比较两侧的整数。', '',
      '| 板 / 下标 | 顶点 → 线段 | 引擎 mm | 本地近似 mm | 上界 mm | 限值 mm | 测距一致 |', '|---|---|---:|---:|---:|---:|---|')
    for (const b of q.projectionBounds) {
      L.push(`| ${b.board} / ${b.violationIndex} | ${b.pointId} → ${b.segmentId} | ${b.reportedMm.toFixed(12)} | ${b.measuredMm.toFixed(12)} | ${b.upperMm.toFixed(12)} | ${b.limitMm} | ${b.agree ? '是' : '否'} |`)
    }
  }
  L.push('', '## 根因（rootCause）', '', '| 根因 | 判词数 |', '|---|---:|')
  for (const r of q.rootCauses) L.push(`| \`${r.cause}\` | ${r.count} |`)
  L.push('', '## 余量分档（实测 ÷ 要求值）', '', '| 档位 | 数 | 占比 |', '|---|---:|---:|')
  for (const b of q.margins.bins) if (b.count) L.push(`| ${b.label} | ${b.count} | ${b.sharePct}% |`)
  L.push(`| 无 requiredMm（不计入） | ${q.margins.noRequirement} | — |`)
  L.push('', '## 板级分布', '', '| 板 | 引擎判词 | 真实 | 可豁免 | 待复核 | 非几何 | 主要类别 |', '|---|---:|---:|---:|---:|---:|---|')
  for (const b of q.boards) {
    const top = Object.entries(b.counts).sort((a, c) => c[1] - a[1]).slice(0, 4).map(([c, n]) => `${c}:${n}`).join(', ')
    L.push(`| ${b.id} | ${b.engineViolations} | ${b.real} | ${b.waivable} | ${b.pending} | ${b.nonGeometric} | ${top} |`)
  }
  L.push('', '## 怎么读 / 限制', '',
    '- 量化不改变判定；real/waivable/pending 是 `classifyViolations` 的逐条结果。',
    '- 同一封装可能触发多条判词。根因表按标签汇总，跨板同名位号可能指向不同器件，不能用判词数推算独立缺陷数。',
    `- 待复核 ${q.groups.pending} 条，需结合设计意图或原始几何确认，不能自动豁免。`,
    '- 非几何类（connectivity / netlist-mismatch / constraint-review）单列，不与间距类混在一起计算余量。')
  return L.join('\n') + '\n'
}

function main(argv) {
  let a
  try {
    const options = Object.fromEntries(['dir', 'projects', 'json', 'md', 'review', 'responses'].map(k => [k, { type: 'string' }]))
    a = parseArgs({ args: argv, options }).values
    for (const [key, value] of Object.entries(a)) if (!value.trim()) throw new Error(`--${key} 缺少取值`)
  } catch (e) { console.error('参数错误：' + e.message); return 2 }
  const dir = path.resolve(ROOT, String(a.dir ?? 'datasets/engine-drc'))
  const jsonOut = path.resolve(ROOT, String(a.json ?? 'out/drc-quant.json'))
  const mdOut = a.md ? path.resolve(ROOT, String(a.md)) : null
  const reviewOut = a.review ? path.resolve(ROOT, a.review) : null
  const responseFile = a.responses ? path.resolve(ROOT, a.responses) : null
  const reviewBoards = reviewOut ? new Map() : null
  let q, sheet
  try {
    if (responseFile && !reviewOut) throw new Error('--responses 需要 --review 指定复核单输出路径')
    const paths = [jsonOut, mdOut, reviewOut, responseFile].filter(Boolean)
    const identities = paths.map(file => {
      if (!fs.existsSync(file)) return process.platform === 'win32' ? file.toLowerCase() : file
      const stat = fs.statSync(file,{bigint:true})
      return [stat.dev,stat.ino].join(':')
    })
    if (new Set(identities).size !== paths.length) throw new Error('复核记录、JSON、Markdown 和复核单需要不同的路径')
    const answers = responseFile ? fs.readFileSync(responseFile,'utf8') : undefined
    q = quantize(dir, a.projects && path.resolve(ROOT, a.projects), reviewBoards)
    if (reviewOut) sheet = reviewSheet(q, reviewBoards, answers)
  } catch (e) { console.error(e.message); return 2 }
  fs.mkdirSync(path.dirname(jsonOut), { recursive: true })
  fs.writeFileSync(jsonOut, JSON.stringify(q, null, 2) + '\n', 'utf8')
  if (mdOut) {
    fs.mkdirSync(path.dirname(mdOut), { recursive: true })
    fs.writeFileSync(mdOut, markdown(q), 'utf8')
  }
  if (reviewOut) {
    fs.mkdirSync(path.dirname(reviewOut), { recursive: true })
    fs.writeFileSync(reviewOut, sheet, 'utf8')
    console.log(`设计复核单（${q.reviewQuestions.length} 个问题） → ${reviewOut}`)
  }
  console.log(`DRC 量化：${q.scope.reports} 份报告 / ${q.total} 条判词；真实 ${q.groups.real}、可豁免 ${q.groups.waivable}、待复核 ${q.groups.pending}、非几何 ${q.groups.nonGeometric}`)
  console.log(`JSON → ${jsonOut}${mdOut ? `\nMD → ${mdOut}` : ''}`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
