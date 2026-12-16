const colors = ['', '#c52d23', '#c0620a', '#007d74'];
const levels = ['', '优先核对', '建议复核', '端点检查'];

export function drawReview(canvas, state) {
  const { ctx, model, w, h } = canvas;
  const rows = model.power?.rows ?? [];
  ctx.save();
  if (state.heat) for (const r of rows) {
    const [x,y] = canvas.toScreen(r.x,r.y);
    if (x < -26 || x > w+26 || y < -26 || y > h+26) continue;
    const grad = ctx.createRadialGradient(x,y,1,x,y,26);
    grad.addColorStop(0, colors[r.level]+'aa');
    grad.addColorStop(1, colors[r.level]+'00');
    ctx.fillStyle = grad;
    ctx.fillRect(x-26,y-26,52,52);
    ctx.fillStyle = colors[r.level];
    ctx.beginPath(); ctx.arc(x,y,3.2,0,Math.PI*2); ctx.fill();
  }
  const stage = model.power?.topology?.stages?.[state.powerStage];
  const r = stage ?? rows[state.powerIndex];
  if (r) {
    for (const uid of r.uids) {
      const p = canvas.primByUid.get(uid);
      if (!p || !canvas.primVisible(p)) continue;
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 2;
      if (p.t === 'track') {
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath();
        p.pts.forEach(([x,y],i) => {
          const s = canvas.toScreen(x,y);
          if (i) ctx.lineTo(...s); else ctx.moveTo(...s);
        });
        ctx.lineWidth = Math.max(6, p.w * canvas.view.k + 4); ctx.stroke();
        ctx.strokeStyle = '#fbd453'; ctx.lineWidth -= 3; ctx.stroke();
      } else if (p.t === 'pad' && p.g) {
        canvas.padPath(p);
        if(stage){ctx.fillStyle='#ffe44b';ctx.fill();ctx.strokeStyle='#163b45';}
        ctx.stroke();
      }
    }
    const [x,y] = canvas.toScreen(r.x,r.y);
    ctx.strokeStyle = stage ? colors[3] : colors[r.level]; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x,y,13,0,Math.PI*2); ctx.stroke();
    ctx.fillStyle = '#132d41';ctx.fillRect(x+12,y-28,41,19);
    ctx.fillStyle = '#fff';ctx.font='bold 12px sans-serif';ctx.fillText(stage ? stage.ref : '#'+(state.powerIndex+1),x+17,y-14);
  }
  ctx.restore();
}

export function mountReview({ state, board, esc, api, download, renderChips }) {
  const pane = document.getElementById('panel-power');
  const find = s => pane.querySelector(s);
  const model = state.model, p = model.power;
  pane.innerHTML = `
    <div class="pw-heading"><strong>电源布线复核</strong><button class="btn" id="pw-export">报告</button><button class="btn" id="pw-json">JSON</button></div>
    <div class="pw-stats"><span>候选网络<b>${p.metrics.length}</b></span><span>待复核<b>${p.priority}</b></span><span>最小净距 mm<b>${p.closestMm ?? '未测'}</b></span></div>
    <div class="pw-sub">最小净距仅统计开关与采样走线 · ${p.measuredPairs} 对</div>
    <details class="pw-scope"><summary>功率级候选 ${p.topology.stages.length} 路 · 待核对电感 ${p.topology.pending.length} 个</summary>
      ${p.topology.stages.map((s,i)=>`<button class="pw-row" style="--pc:#007d74" data-stage="${i}">
        <strong>${esc(s.type)} · ${esc(s.ref)}　${esc(s.id)}</strong>${esc(s.path.join(' → '))}
        ${s.loops.map(l=>'<small>'+esc(l.side+'换流路径　'+l.text)+'</small>').join('')}
        ${s.gates.length?'<small>栅极　'+esc(s.gates.join(' / '))+'</small>':''}</button>`).join('')}
      ${p.topology.pending.map(s=>'<p>'+esc(s.ref+' '+s.nets.join(' / ')+' · '+s.reason)+'</p>').join('')}
      <p>${esc(p.topology.scope)}</p></details>
    <div class="pw-sub">${model.verdict ? '引擎归因另见下方明细，未裁定 ' + (model.verdict.counts?.unexplained ?? 0) + ' 条。' : '当前未载入同板引擎判词。'}</div>
    ${(model.verdict?.unboundGroups??[]).slice(0,6).map(g=>'<div class="pw-sub">'+esc(g.ref||g.id)+'　'+g.pins+' 个空网名焊盘涉及 '+g.count+' 条待核对报告</div>').join('')}
    ${model.bboxSource === 'drawing' ? '<div class="pw-sub">板框不可用，按图元范围显示。</div>' : ''}
    <details class="pw-scope"><summary>筛查值与范围 · ${p.warnings.length} 条提示</summary>
      线宽 ${p.limits.minWidthMm} mm，净距 ${p.limits.gapMm} mm，栅极全网长度 ${p.limits.gateMm} mm。仅用于排序筛查。<p>${esc(p.scope)}</p>
      ${p.warnings.map(w=>'<p>'+esc(w)+'</p>').join('')}</details>
    <form id="pw-form"><div class="pw-ask"><input id="pw-question" maxlength="300" placeholder="例如，HGATE1 的走线有多长？" aria-label="向当前板提问" required><button class="btn">查询</button></div>
    <label class="pw-sub"><input type="checkbox" id="pw-ai"> 使用本机模型解释 · 默认离线检索</label></form>
    <div id="pw-answer" role="status" hidden></div>
    <div class="pw-toolbar"><select id="pw-filter" aria-label="复核类型"><option value="">全部 ${p.rows.length} 项</option>
      ${[...new Set(p.rows.map(r=>r.kind))].map(k=>'<option>'+esc(k)+'</option>').join('')}</select>
      <label><input id="pw-heat" type="checkbox" ${state.heat?'checked':''}> 热点</label>
      <button class="btn" id="pw-fit">看全板</button></div>
    <div id="pw-rows"></div>`;
  find('#pw-export').onclick = () => download('power.html', 'power.html');
  find('#pw-json').onclick = () => download('power.json', 'power.json');
  const clearSelection=()=>{state.powerIndex=-1;state.powerStage=-1;board.fit();update();};
  find('#pw-fit').onclick = clearSelection;
  find('#pw-heat').onchange = e => { state.heat = e.target.checked; board.schedule(); };
  const filter = find('#pw-filter');
  filter.onchange = clearSelection;
  pane.querySelectorAll('[data-stage]').forEach(b=>b.onclick=()=>{
    state.powerStage=Number(b.dataset.stage);
    state.powerIndex=-1;
    const s=p.topology.stages[state.powerStage];
    for(const uid of s.uids)for(const l of board.primByUid.get(uid)?.l??[])if(l!==12)state.visibleLayers.add(l);
    renderChips();board.focusPoint(s.x,s.y,28);update();
  });
  function select(i) {
    const r = p.rows[i];
    if (!r) return;
    if (filter.value && filter.value !== r.kind) filter.value = '';
    state.powerIndex = i;
    state.powerStage = -1;
    for (const u of r.uids) for (const l of board.primByUid.get(u)?.l ?? []) if (l !== 12) state.visibleLayers.add(l);
    renderChips();
    board.focusPoint(r.x, r.y, 18);
    update();
    find('[data-review="'+i+'"]')?.scrollIntoView({ block: 'nearest' });
  }
  function update() {
    pane.querySelectorAll('[data-stage]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.stage)===state.powerStage)));
    const list = find('#pw-rows');
    list.innerHTML = p.rows.map((r,i) => {
      if (filter.value && filter.value !== r.kind) return '';
      return `<button class="pw-row" data-review="${i}" aria-pressed="${i===state.powerIndex}" style="--pc:${colors[r.level]}">
        <span>#${i+1}　${levels[r.level]} · ${esc(r.kind)}</span><strong>${esc(r.nets.join(' / '))}</strong>
        ${esc(r.detail)}<small>X ${r.x}　Y ${r.y} mm</small>
        ${i===state.powerIndex ? '<em>'+esc(r.advice)+'</em>' : ''}</button>`;
    }).join('') || '<p>未列出复核项。请先核对网络角色和覆盖范围。</p>';
    list.querySelectorAll('[data-review]').forEach(b => b.onclick = () => select(Number(b.dataset.review)));
  }
  find('#pw-form').onsubmit = async e => {
    e.preventDefault();
    const out = find('#pw-answer');
    const submit = find('#pw-form button');
    submit.disabled = true; out.hidden = false; out.textContent = '正在核对当前板…';
    try {
      const answer = await api('/api/power/ask', { id: state.id, question: find('#pw-question').value,
        selected: state.powerIndex, useModel: find('#pw-ai').checked });
      if (model !== state.model) return;
      out.textContent = (answer.warning ?? (answer.mode === 'model' ? '本机模型建议 · 请核对下方证据' : '离线证据检索')) +
        '\n' + answer.text + (answer.evidence ? '\n\n原始证据\n' + answer.evidence : '');
      for (const i of answer.refs) {
        const b = document.createElement('button');
        b.className = 'btn'; b.textContent = '定位 #' + (i+1); b.onclick = () => select(i);
        out.appendChild(b);
      }
    } catch (err) { out.textContent = err.message; }
    finally { submit.disabled = false; }
  };
  update();
  return select;
}
