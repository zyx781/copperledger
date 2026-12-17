#!/usr/bin/env node
// 从同板报告中抽取几何试标题。只把引擎读数和对象信息交给评审。
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readPair } from './drc-quant.mjs'
import { buildLabelSheet, irPathOf, sheetRecords } from './label-sheet.mjs'
import { checkLabels } from './label-check.mjs'
import { project } from './lib/review-figure.mjs'
import { classifyViolations } from '../src/verdict/classify.js'
import { normalShapes } from '../src/verdict/spacing-review.js'
import { holeGeometry } from '../src/verdict/source-pairs.js'

const root = fileURLToPath(new URL('../',import.meta.url))
const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex')
const order = (a,b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0
const lines = rows => rows.map(r=>JSON.stringify(r)).join('\n')+'\n'

function geometry(p,ir) {
  const hole = holeGeometry(p)?.shape
  const type = p.kind === 'pad' ? (p.layerIds.includes(12) ? 'TH Pad' : 'SMD Pad') : p.kind === 'via' ? 'Via' : 'Track'
  return { shapes:normalShapes(p,type,ir.exportMeta.copperLayers)?.shapes ?? [], hole }
}

function draw(c,ir) {
  const view = project({...c.positionMm,w:4,h:4},300,300,0)
  const parts = [c.primA,c.primB].map(r=>geometry(ir.prims.find(p=>p.uid===r.uid),ir))
  const copper = parts.map((p,i)=>`<g opacity=".8">${view.draw(p.shapes,i?'#48e3d4':'#ffb95f')}</g>`).join('')
  const holes = parts.filter(p=>p.hole).map(p=>view.draw([p.hole],'#102631')+view.draw([p.hole],'#fff',1)).join('')
  return `<svg viewBox="0 0 300 300" width="300" role="img" aria-label="判词位置与两侧对象">
    <rect width="300" height="300" fill="#102631"/>${copper}${holes}
    <circle cx="150" cy="150" r="6" fill="none" stroke="#fb4b75" stroke-width="2"/>
    <path d="M12 280v5h75v-5" stroke="white" stroke-width="2" fill="none"/><text x="12" y="274" fill="white">1 mm</text></svg>`
}

// 每个类别内轮流取板，最后打散显示。类别只控制抽样，不作为人工标签。
function roundRobin(buckets) {
  const result = []
  const queues = Array.from(buckets.values(), a=>a.slice().reverse())
  while (queues.some(q=>q.length)) for (const q of queues) if (q.length) result.push(q.pop())
  return result
}

export function pilotCandidates() {
  const dir = join(root,'datasets/engine-drc')
  const classes = new Map()
  const cache = new Map()
  for (const file of readdirSync(dir).filter(f=>f.endsWith('.drc.json')).sort()) {
    const board = file.slice(0,-9)
    const {ir,drc} = readPair(dir,board)
    const {items} = classifyViolations(ir,drc)
    const byUid = new Map(ir.prims.map(p=>[p.uid,p]))
    const digest = hash([ir,drc])
    for (const [index,v] of items.entries()) {
      if (!['real-clearance','engine-noise','hole-spacing'].includes(v.cls) || !v.positionMm) continue
      const refs = [v.primA,v.primB]
      if (!refs.every(r=>r?.uid != null && ['via','pad','track'].includes(r.kind) && byUid.has(r.uid))) continue
      const parts = refs.map(r=>byUid.get(r.uid))
      if (parts.some(p=>!geometry(p,ir).shapes.length || (v.cls==='hole-spacing' && !holeGeometry(p)))) continue
      const {x,y} = v.positionMm
      // bench 用 0.05 mm 邻域匹配，邻域多条时不能拿隔壁的命中代替本条。
      if (items.filter(t=>t.positionMm && Math.hypot(t.positionMm.x-x,t.positionMm.y-y)<=0.05).length!==1) continue
      const rank = hash([digest,index])
      const slug = 'corpus/'+board
      const raw = drc.violations[index]
      const desc = parts.map((p,i)=>[i ? raw.obj2Type : raw.obj1Type,p.id,p.raw?.designator].filter(Boolean).join(' · ')).join(' × ')
      if (!classes.has(v.cls)) classes.set(v.cls,new Map())
      const bucket = classes.get(v.cls)
      if (!bucket.has(board)) bucket.set(board,[])
      bucket.get(board).push({rank, id:slug+'#'+index, case:slug, positionMm:v.positionMm,
        measuredMm:v.engineActualMm, requiredMm:v.requiredMm, errorType:v.errorType, rule:v.rule,
        layers:v.layers ?? [], primA:v.primA, primB:v.primB, context:desc,
        provenance:{source:digest,index,boardUuid:ir.exportMeta.docUuid}})
      cache.set(irPathOf(slug),ir)
    }
  }
  const pools = new Map()
  for (const [cls,boards] of classes) {
    for (const rows of boards.values()) rows.sort(order)
    pools.set(cls,roundRobin(boards))
  }
  const candidates = roundRobin(pools).slice(0,50).sort(order)
  if (candidates.length!==50) throw new Error('可定位的独立候选不足 50 条')
  return {candidates,cache}
}

export function compareReviews(expected,first,second) {
  function load(text) {
    const checked = checkLabels(text,{requireLabels:true})
    if (!checked.ok) throw new Error(checked.issues[0])
    const rows = text.trim().split(/\r?\n/).map(line=>JSON.parse(line))
    if (rows.length!==expected.length) throw new Error('试标条数不符')
    const byId = new Map(rows.map(r=>[r.id,r]))
    const people = new Set()
    for (const item of expected) {
      const {reviewers,label,why,split,...source} = byId.get(item.id) ?? {}
      if (!isDeepStrictEqual(source,item) || split!=='dev') throw new Error(item.id+' 来源或判词不匹配')
      const name = reviewers?.[0]?.name?.trim().toLowerCase()
      if (!name || name==='assistant-preaudit' || reviewers.length!==1 || reviewers[0].label!==label ||
          typeof why!=='string' || !why.trim()) throw new Error(item.id+' 需填写一名评审、判断和理由')
      people.add(name)
    }
    if (people.size!==1) throw new Error('每份试标须由同一位评审独立完成')
    return {byId,name:[...people][0]}
  }
  const a=load(first), b=load(second)
  if (a.name===b.name) throw new Error('两份评审不能同名')
  const merged = expected.map(c=>{
    const pair = [a,b].map(r=>r.byId.get(c.id))
    const reviewers = pair.map(r=>({...r.reviewers[0],why:r.why}))
    const label = pair[0].label===pair[1].label ? pair[0].label : null
    return {...c,split:'dev',label,reviewers}
  })
  const total = merged.length
  const agreed = merged.filter(r=>r.label!==null).length
  const count = (i,l) => merged.filter(r=>r.reviewers[i].label===l).length
  const chance = [...new Set(merged.map(r=>r.reviewers[0].label))].reduce((n,l)=>n+count(0,l)*count(1,l),0)
  const kappa = chance===total*total ? null : (agreed*total-chance)/(total*total-chance)
  return {total,agreed,kappa,merged}
}

function main(args) {
  if (args.length && (args.length!==3 || args[0]!=='--compare')) throw new Error('用法：node tools/label-pilot.mjs [--compare A.jsonl B.jsonl]')
  const {candidates,cache} = pilotCandidates()
  const out = join(root,'out','pilot-'+hash(candidates).slice(0,12))
  mkdirSync(out,{recursive:true})
  if (!args.length) {
    for (const slot of ['A','B']) {
      const html = buildLabelSheet(candidates,{half:2,irCache:cache,pilot:{slot,key:hash(candidates)+'-'+slot,draw}})
      writeFileSync(join(out,'review-'+slot+'.html'),html)
    }
    console.log(`试标 50 条，来自 ${new Set(candidates.map(c=>c.case)).size} 块板。独立表单目录 ${out}`)
    return
  }
  const expected = JSON.parse(JSON.stringify(sheetRecords(candidates)))
  const {merged,total,agreed,kappa} = compareReviews(expected,...args.slice(1).map(f=>readFileSync(f,'utf8')))
  const path = join(out,'comparison-'+hash(merged).slice(0,12)+'.jsonl')
  if (!existsSync(path)) writeFileSync(path,lines(merged),{flag:'wx'})
  else if (readFileSync(path,'utf8')!==lines(merged)) throw new Error('已有人工修改，请保留 '+path)
  console.log(`一致 ${agreed}/${total}，Cohen κ = ${kappa?.toFixed(3) ?? '无法计算'}。待裁决 ${total-agreed} 条。\n${path}`)
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exitCode=2 }
}
