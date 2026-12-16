const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const levels = ['','优先核对','建议复核','端点检查'];

export function powerReport(name, power, source = {}) {
  const { metrics, rows, priority, warnings, limits, scope } = power;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(name)} · 电源布线复核</title><style>
  *{box-sizing:border-box}body{font:15px/1.65 "Microsoft YaHei",sans-serif;color:#142f41;background:#f3f6f8;margin:0}
  main{max-width:1080px;margin:auto;padding:32px 20px}header{border-top:5px solid #087b72}h1{font-size:26px}
  small,footer{color:#516778;overflow-wrap:anywhere}aside{display:flex;gap:12px;flex-wrap:wrap}aside div{background:white;flex:1;min-width:150px;padding:16px;border-radius:8px}
  b{display:block;font-size:24px;color:#055f58}section{overflow:auto}table{border-collapse:collapse;background:white;width:100%;font-size:13px}
  tr{break-inside:avoid}td,th{text-align:left;padding:10px;border-bottom:1px solid #dae4e9;vertical-align:top;overflow-wrap:anywhere}th{background:#164458;color:white}
  td:first-child{white-space:nowrap} .p1{color:#b42318}.p2{color:#994700}.p3{color:#08655e}h2{font-size:18px;margin-top:28px}
  @media print{body{background:white}main{padding:0}th{color:black}section{overflow:visible}}</style>
  <main><header><p>CopperLedger　/　电源布线复核</p><h1>${esc(name)}</h1></header>
  <aside><div>候选网络<b>${metrics.length}</b></div><div>优先及建议复核<b>${priority}</b></div>
  <div>已比同层网络对<b>${power.measuredPairs}</b></div><div>最小净距<b>${power.closestMm === null ? '未测' : power.closestMm+' mm'}</b></div></aside>
  <p>${esc(scope)}</p><small>本次筛查值　线宽 ${limits.minWidthMm} mm　同层净距 ${limits.gapMm} mm　栅极全网长度 ${limits.gateMm} mm。仅供筛选，非制造限值。</small>
  ${warnings.map(w=>'<p>范围提示　'+esc(w)+'</p>').join('')}
  ${power.topology?`<section><h2>功率级候选 · ${power.topology.stages.length} 路</h2>
  <p>${esc(power.topology.scope)}</p>
  <table><thead><tr><th>电感 / 实例</th><th>候选与节点</th><th>换流路径</th><th>栅极</th></tr></thead><tbody>
  ${power.topology.stages.map(s=>'<tr><td>'+esc(s.ref)+' / '+esc(s.id)+'</td><td>'+esc(s.type)+'<br>'+esc(s.path.join(' → '))+'</td><td>'+
    s.loops.map(l=>esc(l.side+' '+l.text)).join('<br>')+'</td><td>'+esc(s.gates.join(' / ')||'未定位')+'</td></tr>').join('')}
  </tbody></table>${power.topology.pending.map(s=>'<p>待核对　'+esc(s.ref+' '+s.nets.join(' / ')+' · '+s.reason)+'</p>').join('')}</section>`:''}
  <section><h2>复核明细 · ${rows.length} 项</h2><table><thead><tr><th>顺序 / 类型</th><th>网络 / 坐标 mm</th><th>几何证据</th><th>下一步</th></tr></thead>
  <tbody>${rows.map((r,i)=>`<tr><td class="p${r.level}">${i+1}　${levels[r.level]}<br>${esc(r.kind)}</td>
  <td>${esc(r.nets.join(' / '))}<br>${r.x}, ${r.y}</td><td>${esc(r.detail)}<br><small>图元 ${esc(r.uids.join(', '))}</small></td><td>${esc(r.advice)}</td></tr>`).join('')}</tbody></table></section>
  <section><h2>按网汇总</h2><table><thead><tr><th>网络</th><th>候选角色</th><th>走线 mm</th><th>最窄 mm</th><th>过孔</th><th>焊盘</th></tr></thead>
  <tbody>${metrics.map(m=>`<tr><td>${esc(m.net)}</td><td>${esc(m.role)}</td><td>${m.trackMm}</td><td>${m.minWidthMm ?? '未测'}</td><td>${m.vias}</td><td>${m.pads}</td></tr>`).join('')}</tbody></table></section>
  <footer><p>本页仅含离线几何筛查，未计入引擎判词。板号 ${esc(source.uuid || '未提供')}</p>
  ${source.hash ? '输入 SHA-256　'+esc(source.hash) : ''}</footer></main></html>`;
}
