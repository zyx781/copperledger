// 两个视图共用间距复算的图元，坐标为 mm。仅在投影到 SVG 时反转 Y 轴。
import { extraShapes, normalShapes } from '../../src/verdict/spacing-review.js'
import { realizePrim } from '../../src/verdict/shapes.js'
import { holeGeometry } from '../../src/verdict/source-pairs.js'
import { polyBBox, pointInPolygon } from '../../src/geom/poly.js'

const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const round = x => +x.toFixed(3)
const unique = list => list.length === 1 ? list[0] : null
const colors = { target:'#ffb95f', other:'#48e3d4', context:'#476670', hole:'#102631', mark:'#ff6388' }

function bounds(shapes) {
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity
  for (const { bbox: b } of shapes) {
    left = Math.min(left,b.minX)
    right = Math.max(right,b.maxX)
    bottom = Math.min(bottom,b.minY)
    top = Math.max(top,b.maxY)
  }
  return { x:(left+right)/2, y:(bottom+top)/2, w:right-left, h:top-bottom }
}

export function project(box, width, height, margin) {
  const scale = Math.min((width-2*margin)/box.w, (height-2*margin)/box.h)
  const x = p => round(width/2 + (p.x-box.x)*scale)
  const y = p => round(height/2 - (p.y-box.y)*scale)
  const xy = p => x(p)+','+y(p)
  function visible(ring) {
    const b = polyBBox(ring)
    return b.minX <= box.x+width/(2*scale) && b.maxX >= box.x-width/(2*scale) &&
      b.minY <= box.y+height/(2*scale) && b.maxY >= box.y-height/(2*scale)
  }
  function draw(shapes, color, lineWidth = 0) {
    const style = lineWidth ? `fill="none" stroke="${color}" stroke-width="${lineWidth}"` : `fill="${color}"`
    return shapes.map(s => {
      if (s.type === 'capsule') {
        return `<path d="M${xy(s.a)}L${xy(s.b)}" stroke="${color}" stroke-width="${lineWidth || round(2*s.r*scale)}" stroke-linecap="round"/>`
      }
      if (s.type === 'circle') return `<circle cx="${x(s.c)}" cy="${y(s.c)}" r="${round(s.r*scale)}" ${style}/>`
      // 保留所有与视窗相交的内环，整个位于窗外的反焊盘无需写入 HTML。
      const rings = s.type === 'region' ? [...s.shells,...s.holes.filter(visible)] : [s.pts]
      const d = rings.map(r => 'M'+r.map(xy).join('L')+'Z').join('')
      return `<path d="${d}" ${style} fill-rule="evenodd"/>`
    }).join('')
  }
  return { x, y, draw, scale }
}

// 仅在同一块板上按复算已确认的对象身份取图，避免封装别名或重复 ID 误配。
function resolve(ir, records) {
  const { verdict:v } = records[0]
  const extra = (id,type) => {
    const part = unique(ir.reviewGeometry?.filter(p => p.id === id && p.type === type) ?? [])
    return part && extraShapes(part,ir.exportMeta)?.shapes
  }
  const prim = ref => unique(ir.prims.filter(p => p.uid === ref.uid && p.id === ref.id))
  const slot = v.geometry?.outlineSlot
  if (slot) {
    const target = extra(slot.slotId,'Slot Region')
    const edges = slot.outlineIds.map(id => extra(id,'Board Outline'))
    if (!target?.length || !edges.length || edges.some(e => !e?.length)) return null
    return { name:slot.slotId, target, other:edges.flat(), bbox:bounds(target), records, slot:true, outline:ir.outline?.poly,
      legend:['槽轮廓','板框'], holes:[] }
  }
  const pair = [v.primA,v.primB]
  const padRef = pair.find(p => p?.kind === 'pad' && p.net === '')
  const ref = pair.find(p => p?.net?.trim())
  if (!padRef || !ref || !['track','Plane Zone'].includes(ref.kind)) return null
  const pad = prim(padRef)
  const layers = ir.exportMeta.copperLayers
  if (!pad) return null
  const target = normalShapes(pad,pad.layerIds.includes(12) ? 'TH Pad' : 'SMD Pad',layers)?.shapes
  const track = ref.kind === 'track' && prim(ref)
  const other = track ? normalShapes(track,'Track',layers)?.shapes : extra(ref.id,ref.kind)
  if (!target?.length || !other?.length) return null
  const hole = holeGeometry(pad)
  return { name:padRef.designator ? padRef.designator+'.'+padRef.padNumber : pad.id, bbox:bounds(target),
    target, other, pad, track, records, holes:hole ? [hole.shape] : [],
    legend:['空网焊盘',ref.net+(track ? ' 走线':' 铜面')] }
}

function overview(ir, objects) {
  const first = objects[0]
  const focus = bounds(objects.flatMap(o => o.target))
  const layers = ir.exportMeta.copperLayers
  let box = focus, background = '', title = '位置'
  const { target, other, context } = colors
  const width = 294, height = 264
  if (first.slot) {
    title = '板框定位'
    const edges = ir.reviewGeometry.filter(p => p.type === 'Board Outline')
      .flatMap(p => extraShapes(p,ir.exportMeta)?.shapes ?? [])
    box = bounds([...edges,...objects.flatMap(o => o.target)])
    if (box.w > box.h) box = { ...box, w:box.w*1.22 }
    const view = project(box,width,height,25)
    background = view.draw(edges,context,1.6)
  } else if (first.track) {
    title = '周边布线'
    box = { ...focus, w:Math.max(6,focus.w*6), h:Math.max(6,focus.h*6) }
    const view = project(box,width,height,25)
    const nearby = ir.prims.filter(p => ['track','pad','via'].includes(p.kind) && p.uid !== first.track.uid &&
      p.uid !== first.pad.uid && p.layerIds.some(id => id === 12 || first.track.layerIds.includes(id)))
      .flatMap(p => realizePrim(p,layers).shapes).filter(({bbox:b}) => b.maxX >= box.x-box.w && b.minX <= box.x+box.w &&
        b.maxY >= box.y-box.h && b.minY <= box.y+box.h)
    background = view.draw(nearby,context) + view.draw(first.other,other)
  } else {
    title = '封装焊盘定位'
    const pads = ir.prims.filter(p => p.kind === 'pad' && first.pad.raw?.component &&
      p.raw?.component === first.pad.raw.component && !objects.some(o => o.pad.uid === p.uid))
      .flatMap(p => realizePrim(p,layers).shapes)
    box = bounds([...pads,...objects.flatMap(o => o.target)])
    background = project(box,width,height,25).draw(pads,context)
  }
  const view = project(box,width,height,25)
  const spots = objects.map((o,i) => {
    const x = view.x(o.bbox), y = view.y(o.bbox)
    const end = x < width/2 ? 18 : width-18
    const ink = view.draw(o.target,target,o.slot ? 2 : 0) + view.draw(o.holes,colors.hole)
    return `<g data-pick="${i}" class="spot"><title>${esc(o.name)}</title>${ink}
      <path d="M${x},${y}H${end}" stroke="currentColor" stroke-dasharray="3 2"/>
      <circle cx="${end}" cy="${y}" r="11" fill="currentColor"/>
      <text x="${end}" y="${y+4}" text-anchor="middle" font-size="13" font-weight="700" fill="#102631">${i+1}</text></g>`
  }).join('')
  return `<div class="overview"><div class="cap">${title} · +Y ↑</div><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">${background}${spots}</svg></div>`
}

function detail(o,i) {
  const { bbox, records, slot } = o
  const v = records[0].verdict
  const circle = slot && o.target[0].type === 'circle'
  const frame = o.track ? bounds([...o.target,...o.other]) : bbox
  const view = project(frame,520,264,slot ? 28 : 47)
  const { draw, x, y, scale } = view
  let interior = ''
  if (circle && o.outline?.length >= 3) {
    const inside = [-1,1].filter(d => pointInPolygon(o.outline,{x:bbox.x+d*bbox.w/3,y:bbox.y}))
    if (inside.length === 1) {
      interior = draw([{type:'poly',pts:o.outline}],'#244553') +
        `<text x="${260+inside[0]*171}" y="137" text-anchor="middle" fill="#bbd6df" font-size="16">板内</text>`
    }
  }
  const opposite = interior + draw(o.other,colors.other,slot ? 5 : 0)
  const subject = draw(o.target,colors.target,slot ? 2.6 : 0)
  const seen = new Set()
  const markers = records.map(({verdict:{positionMm:p}}) => {
    if (!p || seen.has(x(p)+','+y(p))) return ''
    seen.add(x(p)+','+y(p))
    return `<g transform="translate(${x(p)} ${y(p)})"><circle r="5.2" fill="none" stroke="#102631" stroke-width="4"/>
      <circle r="5.2" fill="none" stroke="${colors.mark}" stroke-width="2.5"/></g>`
  }).join('')
  const size = circle ? '槽径 '+round(bbox.w)+' mm' : (slot ? '槽外接尺寸 ' : '焊盘外接尺寸 ')+round(bbox.w)+' × '+round(bbox.h)+' mm'
  const bar = [0.001,0.005,0.01,0.05,0.1,0.2,0.5,1,2,5,10,20,50,100].filter(n => n*scale <= 82).at(-1)
  const barSvg = bar ? `<g transform="translate(16 240)" fill="#fff">
    <rect x="-7" y="-28" rx="4" width="${Math.max(66,round(bar*scale)+14)}" height="36" fill="#102631"/>
    <path d="M0 -5V0H${round(bar*scale)}V-5" fill="none" stroke="#fff" stroke-width="2"/><text y="-10" font-size="14">${bar} mm</text></g>` : ''
  const indices = records.map(r => '#'+r.violationIndex).join(' · ')
  return `<section class="focus" ${i ? 'hidden':''}>
    <div class="cap"><strong>${esc(o.name)}</strong>　${size}</div>
    <svg viewBox="0 0 520 264" role="img" aria-label="${esc(o.name).replaceAll('"','&quot;')} 局部图">
      <g class="opposite">${opposite}</g>
      <g class="subject" ${slot ? 'stroke-dasharray="7 5"' : ''} opacity="${o.track ? 0.78 : 1}">${subject}${draw(o.holes,colors.hole)}</g>
      <g class="markers">${markers}</g>${barSvg}
    </svg>
    <div class="readout">净距 <strong>${+v.measuredMm.toFixed(6)} mm</strong>　要求 ≥ ${v.requiredMm} mm　<span>${indices}</span></div>
  </section>`
}

export function reviewFigure(ir, entries) {
  const grouped = new Map()
  for (const item of entries) {
    const key = item.verdict.geometry?.outlineSlot?.slotId ?? item.violationIndex
    if (!grouped.has(key)) grouped.set(key,[])
    grouped.get(key).push(item)
  }
  const objects = ir && [...grouped.values()].map(rows => resolve(ir,rows))
  if (!objects?.length || objects.some(o => !o || !(o.bbox.w > 0 && o.bbox.h > 0) ||
    o.records.some(r => !Number.isFinite(r.verdict.measuredMm) || !Number.isFinite(r.verdict.requiredMm)))) {
    return '<p class="no-plot">缺少可唯一匹配的图元，无法绘制局部图。请按原始 ID 核查，没进 IR，不是没有。</p>'
  }
  objects.sort((a,b) => a.name.localeCompare(b.name,'en',{numeric:true}))
  const first = objects[0]
  const tabs = objects.map((o,i) =>
    `<button type="button" data-pick="${i}" aria-pressed="${i===0}">${i+1} · ${esc(o.name)}</button>`).join('')
  const controls = [...first.legend,'DRC 位置'].map((title,i) =>
    `<label><input type="checkbox" class="show-${i}" checked><i style="background:${[colors.target,colors.other,colors.mark][i]}"></i>${esc(title)}</label>`).join('')
  const layers = first.slot ? '板框 / 槽层' : first.records[0].verdict.layers.map(id =>
    ir.layers.find(l => l.id === id)?.name ?? 'L'+id).join(' / ')
  const hint = first.slot ? '实线是板框，虚线是槽。' : first.track ? '半透明焊盘下可见走线。' : '深色内孔为焊盘钻槽。'
  return `<figure class="pcb"><div class="picks">${tabs}</div>
    <div class="plots">${overview(ir,objects)}<div class="details">${objects.map(detail).join('')}</div></div>
    <div class="layers"><span>${esc(layers)}</span>${controls}</div>
    <figcaption>${hint}勾选项控制局部图，点击局部图放大或还原。重叠标记合并显示。</figcaption></figure>`
}

export const figureStyle = `
.pcb{margin:12px 0;color:#dceef0;background:#102631;border-radius:10px;overflow:hidden;font-size:14px}
.picks,.layers{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:12px 16px;background:#193642}
.picks button{color:#d1e6ec;background:transparent;border:1px solid #52727a;padding:4px 11px;font-size:14px}
.picks button[aria-pressed=true]{color:#162d35;background:#ffbf70;border-color:#ffbf70;font-weight:700}
.picks button:hover{border-color:white}
.plots{display:grid;grid-template-columns:36% 64%;align-items:center}
.pcb svg{display:block;width:100%;overflow:hidden}.details{border-left:1px solid #33505b;min-width:0}
.pcb .cap,.readout{padding:8px 16px;font-size:14px}.cap,.readout span{color:#b6cdd2}
.pcb strong{color:#ffd194}.overview{align-self:start}.spot{color:#b2cbd3;cursor:pointer}
.spot.active,.spot:hover{color:#ffbf70}.spot:not(.active)>path:first-of-type{opacity:.62}
.focus svg{cursor:zoom-in}.focus svg.zoomed{cursor:zoom-out}
.layers{gap:8px 20px;padding:9px 16px}.layers span{margin-right:auto}.layers label{display:flex;align-items:center;gap:5px;font-weight:500;cursor:pointer}
.layers i{display:inline-block;width:10px;height:10px;border-radius:50%}.layers input{accent-color:#46d9c2;width:16px;height:16px}
.pcb figcaption{padding:7px 16px;font-size:13px;color:#c0d7dd}
.pcb:has(.show-0:not(:checked)) .subject,.pcb:has(.show-1:not(:checked)) .opposite,.pcb:has(.show-2:not(:checked)) .markers{display:none}
@media(max-width:670px){nav{position:static}.plots{display:block}.overview{max-width:230px;margin:auto}.details{border:0;border-top:1px solid #33505b}.layers span{width:100%}.layers{gap:6px 10px}.picks button{padding:4px 7px}.pcb .cap,.readout{font-size:13px;padding:7px 10px}}
@media print{.focus[hidden]{display:block}.pcb{print-color-adjust:exact}.focus{break-inside:avoid}}
`

export const figureScript = `
for (const fig of document.querySelectorAll('figure.pcb')) {
  const panels = fig.querySelectorAll('.focus')
  function select(index) {
    panels.forEach((el,i) => el.hidden = i !== index)
    fig.querySelectorAll('.spot').forEach((el,i) => el.classList.toggle('active', i === index))
    fig.querySelectorAll('button').forEach((el,i) => el.setAttribute('aria-pressed', String(i === index)))
  }
  select(0)
  fig.querySelectorAll('[data-pick]').forEach(el => el.addEventListener('click', () => select(Number(el.dataset.pick))))
  fig.querySelectorAll('.focus svg').forEach(svg => {
    const initial = svg.getAttribute('viewBox')
    svg.addEventListener('click', e => {
      if (!svg.classList.toggle('zoomed')) return svg.setAttribute('viewBox', initial)
      const p = new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse())
      const {width:w,height:h} = svg.viewBox.baseVal
      const x = Math.min(w/2,Math.max(0,p.x-w/4))
      const y = Math.min(h/2,Math.max(0,p.y-h/4))
      svg.setAttribute('viewBox',[x,y,w/2,h/2].join(' '))
    })
  })
}
`
