import { reviewFigure, figureStyle, figureScript } from './review-figure.mjs'

// 分组只决定向设计者提哪些问题。原下标、每个槽与引脚的证据全部保留。
function topic(item) {
  const { verdict: v, pinTrace: pin, reason, violationIndex } = item
  const slot = v.geometry?.outlineSlot
  if (slot?.slotId && reason === 'spacing-review:outline-slot-coincident') {
    return { key: 'contour', object: slot.slotId, title: '重合的板框与槽是否定义了同一次切割？',
      proof: '每个槽的整圈直线和圆弧都能与板框分段一一对应。请对照加工图或铣槽刀路，注明应保留哪条轮廓。' }
  }
  if (slot?.slotId && reason === 'spacing-review:outline-slot-diameter') {
    return { key: 'notch', object: slot.slotId, title: '板边是否需要这些半圆缺口？',
      proof: '板框直线穿过圆心且两端均在圆外。请核对外形图上的缺口位置与尺寸。' }
  }
  const pair = [v.primA, v.primB]
  const pad = pair.find(p => p?.kind === 'pad' && p.net === '')
  const other = pair.find(p => p?.net?.trim())
  if (pin && pad?.component && other && pin.status === 'unattached' && reason === 'spacing-review:net-identity') {
    const object = pin.designator + '.' + pin.padNumber
    if (/^shield\s*\d*$/i.test(pin.pinName) && !pin.uniqueIdMismatch && !pin.checkDisabled) {
      return { key: ['shield', pad.component, pin.page, other.id, other.net], object,
        title: `${pin.designator} 的屏蔽脚应接 ${other.net}、保持隔离，还是另接其他网络？`,
        proof: `原理图页 ${pin.page} 未见这些引脚接线，PCB 网名显式为空。请核对接口屏蔽接法与间距规则。` }
    }
    if (item.pair === 'SMD Test Point × Track' && v.measuredMm === 0) {
      const flags = [pin.uniqueIdMismatch && '两侧 Unique ID 不同', pin.checkDisabled && '原理图标有 Check=false'].filter(Boolean)
      return { key: ['test', violationIndex], object,
        title: `测试点 ${object} 是否应绑定到 ${other.net}？`,
        proof: [`空网焊盘已接触 ${other.net} 走线，原理图页 ${pin.page} 未见接线`, ...flags,
          '请对照测试点表和器件对应关系'].join('。') + '。' }
    }
  }
  // 没有跨文件证据的同名器件不作合并。
  return { key: ['single', violationIndex], object: '#' + violationIndex,
    title: `${item.pair} 应按哪条规则处理？`, proof: v.evidence ?? '请核查原始对象和设计规则。' }
}

export function reviewQuestions(items) {
  const groups = new Map()
  for (const item of items) {
    const { board, verdict: v, reason, violationIndex } = item
    const { key, object, title, proof } = topic(item)
    const id = JSON.stringify([board, reason, v.rule, v.requiredMm, v.layers, key])
    if (!groups.has(id)) groups.set(id, { board, reason, title, proof, objects: [], indices: [] })
    const group = groups.get(id)
    if (!group.objects.includes(object)) group.objects.push(object)
    group.indices.push(violationIndex)
  }
  const result = [...groups.values()].sort((a, b) => b.indices.length - a.indices.length)
  for (const g of result) g.objects.sort()
  return result
}

export function reviewMarkdown(questions) {
  if (!questions.length) return []
  const clean = value => String(value).replace(/[\r\n<>]/g, ' ').replaceAll('|', '\\|')
  const lines = ['', `### 需要设计者确认的 ${questions.length} 个问题`, '',
    '同组对象可一起核对。若设计意图不同，请按槽或引脚分别说明。分组不会自动豁免判词。', '']
  questions.forEach((g, i) => {
    lines.push(`${i + 1}. **${clean(g.board)} · ${clean(g.title)}**`,
      `   ${clean(g.objects.join('、'))}，共 ${g.indices.length} 条。${clean(g.proof)}`, '')
  })
  return lines.slice(0, -1)
}

const esc = s => String(s ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const mm = x => Number.isFinite(x) ? x.toFixed(6) : '—'

// 同一校验函数同时用于 CLI 和单文件 HTML。只接受对应本次证据的文本意见。
export function readResponses(text, groups) {
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) }
  catch { throw new Error('复核记录不是有效的 JSON') }
  if (data?.kind !== 'copperledger-design-review-v1' || !Array.isArray(data.questions))
    throw new Error('请选择铜账导出的设计复核记录 v1')
  if (data.questions.length !== groups.length) throw new Error('问题数量不一致，请核对复核单版本')
  function same(a,b) {
    if (a === b) return true
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b,k) && same(a[k],b[k]))
  }
  const key = g => JSON.stringify([g.board,g.indices])
  const expected = new Map(groups.map((g,i) => [key(g),i]))
  const answers = []
  for (const entry of data.questions) {
    if (!entry || typeof entry !== 'object') throw new Error('复核问题格式错误')
    const {response,...evidence} = entry
    const id = key(evidence)
    const index = expected.get(id)
    if (index === undefined) throw new Error('板名或判词下标不匹配，或同一问题重复出现')
    if (!same(groups[index],evidence))
      throw new Error('第 ' + (index+1) + ' 项工程来源或证据已变化，请使用配套复核单')
    if (response !== null && typeof response !== 'string') throw new Error('意见必须是文本或 null')
    answers[index] = response?.trim() || ''
    expected.delete(id)
  }
  return answers
}

export function reviewSheet(q, reviewBoards = new Map(), responses) {
  const { pendingItems: items, reviewQuestions: questions } = q
  const lookup = new Map(items.map(i => [JSON.stringify([i.board, i.violationIndex]), i]))
  const proofs = new Map(q.boards.map(b => [b.id, b.projectProof]))
  const payload = questions.map(g => ({ ...g, source: proofs.get(g.board) ?? null,
    records: g.indices.map(n => lookup.get(JSON.stringify([g.board, n]))) }))
  const serialized = JSON.stringify(payload).replaceAll('<', '\\u003c')
  const initial = responses === undefined ? [] : readResponses(responses, JSON.parse(serialized))
  function row(i) {
    const { verdict: v, sourceIds, violationIndex, pinTrace } = i
    const object = v.geometry?.outlineSlot?.slotId ?? (pinTrace ? pinTrace.designator + '.' + pinTrace.padNumber : i.pair)
    const cells = [violationIndex, object, sourceIds.join(' × '), v.layers?.join(', '),
      v.positionMm ? v.positionMm.x + ', ' + v.positionMm.y : '—', mm(v.measuredMm), mm(v.requiredMm)]
    return '<tr>' + cells.map(c => '<td>' + esc(c) + '</td>').join('') + '</tr>'
  }
  const cards = questions.map((g, i) => {
    const entries = g.indices.map(n => lookup.get(JSON.stringify([g.board, n])))
    return `<article><header>${String(i+1).padStart(2,'0')}　${esc(g.board)} <span>${entries.length} 条</span></header>
      <h2>${esc(g.title)}</h2><p>${esc(g.proof)}</p>
      ${reviewFigure(reviewBoards.get(g.board),entries)}
      <details><summary>查看原始下标、对象与测量值</summary><div class="scroll"><table>
      <thead><tr><th>下标</th><th>核对对象</th><th>原始 ID</th><th>层</th><th>坐标 (mm)</th><th>实测 (mm)</th><th>要求 (mm)</th></tr></thead>
      <tbody>${entries.map(row).join('')}</tbody></table></div></details>
      <label>设计意见与依据 <small class="revision"></small><textarea rows="2" placeholder="填写接法、加工要求或图号。不同对象可分行注明。">${esc(initial[i] ?? '')}</textarea></label></article>`
  })
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>铜账 · 设计复核单</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f2f5f4;color:#183531;font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif}
main{width:min(940px,94%);margin:36px auto 72px}h1{font-size:31px;margin:6px 0}
h2{font-size:21px;line-height:1.45;margin:12px 0 4px}p{margin:0 0 12px;color:#45605c}
article,nav{background:white;border:1px solid #cddbd6;border-radius:12px;padding:22px 26px;margin-top:16px}
nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap;position:sticky;top:4px;box-shadow:0 5px 14px #1636320b}
nav strong{margin-right:auto}button{background:#12645b;color:white;border:none;border-radius:7px;padding:8px 16px;font:inherit;cursor:pointer}
nav{z-index:1}#open{background:#e4f2ee;color:#105e54}#notice{flex-basis:100%;font-size:14px}
#notice:empty{display:none}#notice.error{color:#a42e16}.revision{float:right}
${figureStyle}
header,small,summary{color:#07655a;font-weight:650}header span{float:right}b{color:#944417;font:600 15px monospace}
details{margin:14px 0}summary{cursor:pointer}label{font-size:14px;font-weight:bold}
textarea{display:block;width:100%;margin-top:6px;border:1px solid #a5bdb6;border-radius:7px;background:#fafcfb;padding:10px;resize:vertical;font:inherit;font-size:16px;font-weight:400}
table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px;white-space:nowrap;text-align:left}
td,th{border-bottom:1px solid #dae5e1;padding:6px}th{background:#eef4f2}.scroll{overflow-x:auto}
@media(max-width:600px){article,nav{padding:16px}h2{font-size:18px}main{margin-top:16px}}
</style>
<main><small>COPPERLEDGER　/　铜账</small><h1>设计复核单</h1>
<p>${questions.length} 个问题 · ${items.length} 条原始判词 · ${new Set(items.map(i => i.board)).size} 块板</p>
<p>仅记录设计意见，不改动板文件和判定。下标从 0 开始。页面离线运行，离开前请导出，空白项将保留为未填写。</p>
<nav><strong id="progress" aria-live="polite"></strong>
<input id="file" type="file" accept=".json,application/json" hidden>
<button id="open">导入复核记录 JSON</button><button id="save">导出复核记录 JSON</button>
<div id="notice" role="status">${responses === undefined ? '' : '已核对并载入本地意见。填写进度仅表示有记录，不代表问题已解决。'}</div></nav>
${cards.join('')}</main>
<script type="application/json" id="data">${serialized}</script>
<script>
const groups = JSON.parse(document.getElementById('data').textContent)
const inputs = Array.from(document.querySelectorAll('textarea'))
let baseline = inputs.map(el => el.value.trim())
function update() {
  const n = inputs.filter(el => el.value.trim()).length
  document.getElementById('progress').textContent = '已填写 ' + n + ' / ' + groups.length
  inputs.forEach((el,i) => {
    const tag = el.previousElementSibling
    if (tag) tag.textContent = el.value.trim() !== baseline[i] ? '已修改' : baseline[i] ? '已载入' : '未填写'
  })
}
inputs.forEach(el => el.addEventListener('input', update))
update()
document.getElementById('save').addEventListener('click', () => {
  const questions = groups.map((g,i) => ({...g, response: inputs[i].value.trim() || null}))
  const text = JSON.stringify({ kind:'copperledger-design-review-v1', questions }, null, 2)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], {type:'application/json'}))
  a.download = 'copperledger-design-review.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
})
</script><script>
${readResponses.toString()}
const picker = document.getElementById('file')
const openButton = document.getElementById('open')
const notice = document.getElementById('notice')
openButton.addEventListener('click', () => picker.click())
picker.addEventListener('change', async () => {
  const file = picker.files[0]
  if (!file) return
  openButton.disabled = true
  notice.className = ''
  try {
    const answers = readResponses(await file.text(), groups)
    const conflicts = inputs.filter((el,i) => el.value.trim() && el.value.trim() !== answers[i]).length
    if (conflicts && !window.confirm('导入会替换当前 ' + conflicts + ' 项不同的意见，包括清空对应的空白项。继续吗？')) {
      notice.textContent = '已取消，保留当前意见。'
      return
    }
    inputs.forEach((el,i) => el.value = answers[i])
    baseline = answers
    update()
    notice.textContent = '已核对 ' + groups.length + ' 个问题、' + groups.reduce((n,g)=>n+g.records.length,0) +
      ' 条判词。已载入 ' + answers.filter(Boolean).length + ' 条意见，未改动判定。'
  } catch (e) {
    notice.className = 'error'
    notice.textContent = '未导入，原意见已保留。' + e.message
  } finally {
    picker.value = ''
    openButton.disabled = false
  }
})
</script><script>${figureScript}</script></html>\n`
}
