import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { readResponses, reviewQuestions, reviewSheet } from '../tools/lib/review-questions.mjs'
import { reviewFigure } from '../tools/lib/review-figure.mjs'

const script = fileURLToPath(new URL('../tools/drc-quant.mjs', import.meta.url))
const ir = {
  irVersion: 1, units: 'mm', layers: [{ id: 1, kind: 'copper' }], nets: [],
  exportMeta: { docUuid: 'pcb', channel: 'epro2-offline', copperLayers: [1] },
  reviewGeometry: [],
  prims: [
    { kind: 'track', uid: 1, id: 't', net: 'X', layerIds: [1], width: 0.1, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
    { kind: 'pad', uid: 2, id: 'c/p', net: '', layerIds: [1], x: 0, y: 0, rotation: 0,
      shapeMm: ['ELLIPSE', 0.2, 0.2, 0], padNumber: '1', raw: { component: 'c', designator: 'P1' } },
  ],
}
const drc = { ok: true, pcb: { uuid: 'pcb' }, drcState: 'passed', totalCount: 0, violations: [] }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cl-quant-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const json = join(dir, 'result.json'), md = join(dir, 'result.md')
  return {
    json, md,
    pair(id, report = drc, board = ir) {
      writeFileSync(join(dir, id + '.ir.json'), JSON.stringify(board))
      writeFileSync(join(dir, id + '.drc.json'), JSON.stringify(report))
    },
    run(...extra) {
      return spawnSync(process.execPath, [script, '--dir', dir, '--json', json, '--md', md, ...extra], { encoding: 'utf8' })
    },
  }
}

test('F149：复核项可回查原始下标、对象与位置，跳过中间的非几何判词', t => {
  const f = fixture(t)
  const spacing = { errorType: 'Safe Spacing', obj1: 't', obj2: 'cp', obj1Type: 'Track', obj2Type: 'SMD Pad',
    layerIds: [1], position: { x: 0, y: 0 }, clearance: 0.5, minDistance: 0 }
  const violations = [spacing, spacing, { errorType: 'No Connection', position: { x: 0, y: 0 } }, spacing]
  f.pair('sample', { ...drc, drcState: 'failed', totalCount: violations.length, violations })
  const run = f.run()
  assert.equal(run.status, 0, run.stderr)
  const q = JSON.parse(readFileSync(f.json, 'utf8'))
  assert.equal(q.groups.nonGeometric, 1)
  assert.equal(q.groups.pending, 3)
  assert.deepEqual(q.pendingItems.map(p => p.violationIndex), [0, 1, 3])
  for (const item of q.pendingItems) {
    assert.equal(item.board, 'sample')
    assert.equal(item.reason, 'spacing-review:net-identity')
    assert.deepEqual(item.sourceIds, ['t', 'cp'])
    assert.deepEqual(item.verdict.positionMm, { x: 0, y: 0 })
    assert.ok(item.verdict.evidence)
  }
  const md = readFileSync(f.md, 'utf8')
  assert.match(md, /引擎判词（1 份报告）/)
  assert.match(md, /0–1, 3/)
  assert.doesNotMatch(md, /U47|ISEN_SHORTNI|35 份/)
})

test('F150：同板同原因按槽 ID 分组，保留所有原始下标', t => {
  const f = fixture(t)
  const reviewGeometry = [
    { type: 'Board Outline', id: 'o', layer: 11, path: [-30, 0, 'L', 30, 0] },
    { type: 'Slot Region', id: 'left', layer: 12, path: ['CIRCLE', -10, 0, 2] },
    { type: 'Slot Region', id: 'right', layer: 12, path: ['CIRCLE', 10, 0, 2] },
  ]
  const violations = ['left', 'right', 'left'].map(id => ({
    errorType: 'Safe Spacing', obj1: 'o', obj1Type: 'Board Outline', obj2: id, obj2Type: 'Slot Region',
    position: { x: id === 'left' ? -10 : 10, y: 0 }, layerIds: [12], minDistance: 0, clearance: 0.5,
  }))
  f.pair('slots', { ...drc, drcState: 'failed', totalCount: 3, violations }, { ...ir, prims: [], reviewGeometry })
  const run = f.run()
  assert.equal(run.status, 0, run.stderr)
  const md = readFileSync(f.md, 'utf8')
  assert.match(md, /slots \| left \| .*outline-slot-diameter.* \| 2 \| 0, 2 \|/)
  assert.match(md, /slots \| right \| .*outline-slot-diameter.* \| 1 \| 1 \|/)
  const q = JSON.parse(readFileSync(f.json, 'utf8'))
  assert.equal(q.groups.pending, 3)
  assert.equal(q.groups.waivable, 0)
})

test('F149：合法零判词报告保留板数，无待复核清单', t => {
  const f = fixture(t)
  f.pair('empty')
  const run = f.run()
  assert.equal(run.status, 0, run.stderr)
  const q = JSON.parse(readFileSync(f.json, 'utf8'))
  assert.equal(q.scope.reports, 1)
  assert.equal(q.total, 0)
  assert.deepEqual(q.pendingItems, [])
  assert.doesNotMatch(readFileSync(f.md, 'utf8'), /逐板复核清单|100%/)
})

test('F149：错板、损坏 IR、未完成或截断的报告一律退出 2，保留上次输出', t => {
  const f = fixture(t)
  f.pair('a')
  writeFileSync(f.json, 'before')
  writeFileSync(f.md, 'before')
  for (const [report, board, reason] of [
    [{ ...drc, pcb: { uuid: 'other' } }, ir, /UUID 不一致/],
    [drc, { ...ir, exportMeta: {} }, /缺少 exportMeta.docUuid/],
    [drc, { ...ir, units: 'mil' }, /IR 无效/],
    [{ ...drc, totalCount: 1 }, ir, /截断/],
    [{ ...drc, drcState: 'running' }, ir, /采集未完成/],
    [{}, ir, /缺少 violations/],
  ]) {
    f.pair('bad', report, board)
    const run = f.run()
    assert.equal(run.status, 2, run.stderr)
    assert.match(run.stderr, /bad：/)
    assert.match(run.stderr, reason)
    for (const path of [f.json, f.md]) assert.equal(readFileSync(path, 'utf8'), 'before')
  }
})

test('F149：量化参数拼错或缺值不会静默执行', t => {
  const f = fixture(t)
  f.pair('a')
  for (const arg of ['--diir', '--md', '--json=']) {
    const run = f.run(arg)
    assert.equal(run.status, 2)
    assert.match(run.stderr, /参数错误/)
  }
})

test('F153：同一工艺问题保留多个槽，板、层或规则不同不可并单', () => {
  const entry = (board, violationIndex, slotId, layer = 12, rule = 'A') => ({
    board, violationIndex, reason: 'spacing-review:outline-slot-diameter',
    verdict: { layers: [layer], rule, geometry: { outlineSlot: { slotId } } },
  })
  const groups = reviewQuestions([
    entry('one', 1, 'right'), entry('one', 4, 'left'), entry('two', 1, 'right'),
    entry('one', 5, 'other', 13), entry('one', 6, 'same', 12, 'B'),
  ])
  assert.equal(groups.length, 4)
  assert.deepEqual(groups[0].indices, [1,4])
  assert.deepEqual(groups[0].objects, ['left','right'])
})

test('F153：屏蔽脚仅在具备同页、同器件与同一对侧证据时合并', () => {
  const make = (n, component, id, pinTrace = true) => ({
    board:'board', violationIndex:n, reason:'spacing-review:net-identity',
    pinTrace: pinTrace ? { pinName:'Shield'+n, page:'P', designator:'J1', padNumber:String(n), status:'unattached' } : null,
    verdict:{ primA:{kind:'pad', component, net:''}, primB:{kind:'Plane Zone', id, net:'GND'} },
  })
  const groups = reviewQuestions([make(1,'a','z'), make(2,'a','z'), make(3,'b','z'), make(4,'a','x'),
    make(5,'a','z',false), make(6,'a','z',false)])
  assert.equal(groups.length, 5)
  assert.deepEqual(groups[0].objects,['J1.1','J1.2'])
  assert.deepEqual(groups.flatMap(g => g.indices), [1,2,3,4,5,6])
})

test('F153：离线记录导出保留原始证据，空白项不冒充确认，特殊文本不插入脚本', async () => {
  const board = '</script><script>throw 1</script>'
  const items = [3,7].map(violationIndex => ({ board, violationIndex, pair:'A × B', sourceIds:['a','b'],
    verdict:{ cls:'unexplained', evidence:'<img src=x>' } }))
  const html = reviewSheet({ boards:[{ id:board, projectProof:{ sha256:'abc' } }],
    pendingItems:items, reviewQuestions:reviewQuestions(items) })
  assert.doesNotMatch(html, /<img|throw 1<\/script>/)
  const data = html.match(/id="data">([\s\S]*?)<\/script>/)[1]
  const scriptBody = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const inputs = [' 对照图纸 A ', '  '].map(value => ({ value, addEventListener() {} }))
  let save, download
  const refs = { data:{textContent:data}, progress:{}, save:{ addEventListener(_, cb) { save = cb } } }
  runInNewContext(scriptBody, {
    document: { getElementById: id => refs[id], querySelectorAll: () => inputs, createElement: () => ({click(){}}) },
    URL:{createObjectURL(blob) { download = blob }}, Blob, setTimeout() {},
  })
  assert.equal(refs.progress.textContent, '已填写 1 / 2')
  save()
  const { questions } = JSON.parse(await download.text())
  assert.deepEqual(questions.map(g => g.response), ['对照图纸 A', null])
  assert.deepEqual(questions.flatMap(g => g.records), items)
  assert.equal(questions[0].source.sha256, 'abc')
})

test('F153：命令行输出复核单，拒绝多个输出覆盖同一路径', t => {
  const f = fixture(t)
  f.pair('sample')
  const sheet = f.json + '.html'
  assert.equal(f.run('--review', sheet).status, 0)
  assert.match(readFileSync(sheet, 'utf8'), /0 个问题 · 0 条原始判词/)
  const before = readFileSync(f.json, 'utf8')
  assert.equal(f.run('--review', f.json).status, 2)
  assert.equal(readFileSync(f.json, 'utf8'), before)
})

const groups = ['a','b'].map(board => ({board, indices:[0], source:{sha256:board},
  records:[{violationIndex:0, sourceIds:['id','pad'], verdict:{measuredMm:0}}]}))
const responses = () => ({ kind:'copperledger-design-review-v1',
  questions:structuredClone(groups).map((g,i) => ({...g,response:i ? null : ' OK '})) })

test('F157：按板名与下标回导，跨板同下标、问题重排和空意见都保留', () => {
  const data = responses()
  data.questions.reverse()
  assert.deepEqual(readResponses('\uFEFF'+JSON.stringify(data),groups),['OK',''])
})

test('F157：错板、重复、遗漏、过期证据或无效意见整份拒绝', () => {
  for (const change of [
    d => d.kind = 'other', d => d.questions.pop(), d => d.questions[1] = d.questions[0],
    d => d.questions[1].board = 'other', d => d.questions[1].indices[0] = 5,
    d => d.questions[1].source.sha256 = 'different', d => d.questions[1].records[0].sourceIds.reverse(),
    d => d.questions[1].records[0].verdict.measuredMm = 1, d => d.questions[1].response = {},
    d => delete d.questions[1].response,
  ]) {
    const data = responses()
    change(data)
    assert.throws(() => readResponses(JSON.stringify(data),groups))
  }
})

test('F157：回填特殊字符不会插入脚本，也不会修改原始判词或问题', () => {
  const items = [{ board:'a', violationIndex:0, sourceIds:['id','pad'], pair:'A × B', verdict:{cls:'unexplained'} }]
  const q = { boards:[{id:'a'}], pendingItems:items, reviewQuestions:reviewQuestions(items) }
  const before = structuredClone(q)
  const data = reviewSheet(q).match(/id="data">([\s\S]*?)<\/script>/)[1]
  const questions = JSON.parse(data)
  questions[0].response = '</textarea><script>throw 1</script>'
  const filled = reviewSheet(q,new Map(),JSON.stringify({kind:'copperledger-design-review-v1',questions}))
  assert.doesNotMatch(filled,/<script>throw 1/)
  assert.match(filled,/&lt;\/textarea&gt;&lt;script&gt;/)
  assert.equal(filled.match(/id="data">([\s\S]*?)<\/script>/)[1],data)
  assert.deepEqual(q,before)
})

test('F157：CLI 在写出前校验复核记录，拒绝覆盖输入或污染量化输出', t => {
  const f = fixture(t)
  const violation = { errorType:'Safe Spacing', obj1:'t', obj2:'cp', obj1Type:'Track', obj2Type:'SMD Pad',
    layerIds:[1], position:{x:0,y:0}, clearance:0.5, minDistance:0 }
  f.pair('sample',{...drc,drcState:'failed',totalCount:1,violations:[violation]})
  const sheet = f.json+'.html', file = f.json+'.answers'
  assert.equal(f.run('--review',sheet).status,0)
  const questions = JSON.parse(readFileSync(sheet,'utf8').match(/id="data">([\s\S]*?)<\/script>/)[1])
  questions[0].response = 'test-private-text'
  const data = JSON.stringify({kind:'copperledger-design-review-v1',questions})
  writeFileSync(file,data)
  assert.equal(f.run('--responses',file).status,2)
  assert.equal(f.run('--responses',file,'--review',file).status,2)
  assert.equal(readFileSync(file,'utf8'),data)
  assert.equal(f.run('--responses',file,'--review',sheet).status,0)
  assert.match(readFileSync(sheet,'utf8'),/>test-private-text<\/textarea>/)
  for (const path of [f.json,f.md]) assert.doesNotMatch(readFileSync(path,'utf8'),/test-private-text/)
  for (const path of [f.json,f.md,sheet]) writeFileSync(path,'keep')
  writeFileSync(file,'{}')
  assert.equal(f.run('--responses',file,'--review',sheet).status,2)
  for (const path of [f.json,f.md,sheet]) assert.equal(readFileSync(path,'utf8'),'keep')
})

test('F154：离线图来自本次复算的铜盘和走线，标记与净距保留原始下标', t => {
  const f = fixture(t)
  const violation = { errorType:'Safe Spacing', obj1:'t', obj2:'cp', obj1Type:'Track', obj2Type:'SMD Pad',
    layerIds:[1], position:{ x:0, y:0 }, clearance:0.5, minDistance:0 }
  f.pair('sample', { ...drc, drcState:'failed', totalCount:1, violations:[violation] })
  const sheet = f.json+'.html'
  const run = f.run('--review',sheet)
  assert.equal(run.status,0,run.stderr)
  const html = readFileSync(sheet,'utf8')
  assert.match(html,/P1\.1 局部图/)
  assert.match(html,/X 走线/)
  // 报告按 10 mil 计，图中统一为 mm。
  assert.match(html,/净距 <strong>0 mm<\/strong>　要求 ≥ 0\.127 mm　<span>#0/)
  assert.match(html,/class="markers"><g transform="translate\(/)
  assert.doesNotMatch(html,/NaN|Infinity|<image|<script src=/)
  assert.doesNotMatch(readFileSync(f.json,'utf8'),/<svg|reviewGeometry/)
})

test('F154：同槽重叠标记合并，分层显示实际板框与圆槽，重复 ID 不猜图', () => {
  const edge = {type:'Board Outline', id:'a', path:[0,-100,'L',0,100]}
  const slot = {type:'Slot Region', id:'b', path:['CIRCLE',0,0,20]}
  const board = { ...ir, reviewGeometry:[edge,slot], outline:{poly:[{x:0,y:-2},{x:2,y:-2},{x:2,y:2},{x:0,y:2}]} }
  const entries = [3,6].map(violationIndex => ({violationIndex, verdict:{
    geometry:{ outlineSlot:{ slotId:'b', outlineIds:['a'] } }, positionMm:{x:0,y:0}, measuredMm:0, requiredMm:0.3,
  }}))
  const fig = reviewFigure(board,entries)
  assert.match(fig,/槽径 1\.016 mm/)
  assert.match(fig,/板内/)
  assert.match(fig,/class="opposite".*M260,.*L260,/)
  assert.match(fig,/class="subject" stroke-dasharray="7 5".*<circle cx="260" cy="132" r="104"/)
  assert.equal(fig.match(/translate\(260 132\)/g).length,1)
  assert.match(fig,/#3 · #6/)
  assert.match(reviewFigure({...board,reviewGeometry:[edge,slot,slot]},entries),/无法绘制/)
})

test('F154：内电层反焊盘保留内环与钻槽，网络文字转义', () => {
  const pad = { ...ir.prims[1], layerIds:[12], shapeMm:['OVAL',2,1,0],
    raw:{...ir.prims[1].raw,unit:'mil',hole:{holeType:'SLOT',width:50,height:20},holeSlotAngleDeg:0} }
  const plane = {type:'Plane Zone', id:'plane', path:[[-200,-200,'L',200,-200,200,200,-200,200,-200,-200],
    [-50,-30,'L',-50,30,50,30,50,-30,-50,-30]]}
  const board = { ...ir, prims:[pad], reviewGeometry:[plane] }
  const verdict = { primA:{id:'plane',kind:'Plane Zone',net:'<svg onload=bad>'},primB:pad,
    measuredMm:0.262,requiredMm:0.3,layers:[15] }
  const fig = reviewFigure(board,[{verdict,violationIndex:1}])
  assert.match(fig,/class="opposite"><path d="M[^"]+ZM[^"]+Z"[^>]+fill-rule="evenodd"/)
  assert.match(fig,/class="subject"[^>]*><path [^>]+\/><path [^>]+\/>/)
  assert.match(fig,/&lt;svg onload=bad&gt;/)
  assert.doesNotMatch(fig,/<svg onload/)
})
