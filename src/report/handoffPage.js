// 单文件离线页面。工程字段与回执只能进入 textContent 或控件值。
function desk(page, validate) {
  const $=id=>document.getElementById(id);
  const {rows,map}=page;
  let receipt=page.receipt, current=0, dirty=false;
  const labels={'null':'待确认',intended:'符合设计意图',change:'需要修改',unsure:'资料不足'};
  const svg=(tag,attrs)=>{
    const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v);
    return el;
  };
  $('project').textContent=page.project || '未命名工程';
  $('source').textContent=[page.source,page.uuid,'证据 '+receipt.binding.slice(0,12)].filter(Boolean).join('  /  ');
  for (const path of map.paths) $('board').append(svg('polyline',{points:path.join(' '),fill:'none',stroke:'#277265','stroke-width':2}));
  $('board').append(svg('path',{d:map.pads.map(p=>'M'+p+'h.1').join(''),stroke:'#839f9c','stroke-width':2.5,'stroke-linecap':'round'}));
  const marks=svg('g',{});
  $('board').append(marks);
  function list() {
    $('items').replaceChildren();
    const q=$('query').value.trim().toLowerCase();
    let shown=0;
    rows.forEach((r,i)=>{
      const state=receipt.answers[i].decision;
      if ($('filter').value && String(state)!==$('filter').value) return;
      if (q && !(r.title+' '+r.detail+' '+r.id).toLowerCase().includes(q)) return;
      const b=document.createElement('button');
      b.className=i===current?'selected':'';
      b.setAttribute('aria-current',String(i===current));
      const tag=document.createElement('small');
      tag.textContent='#'+(i+1)+'   '+labels[state];
      b.append(tag,document.createTextNode(r.title));
      b.onclick=()=>{current=i; show();};
      $('items').append(b); shown++;
    });
    if (!shown) $('items').textContent='此筛选下没有问题';
    const count=d=>receipt.answers.filter(a=>a.decision===d).length;
    $('counts').textContent=rows.length+' 项  ·  待确认 '+count(null)+'  /  符合 '+count('intended')+'  /  需改 '+count('change')+'  /  资料不足 '+count('unsure');
  }
  function show() {
    list();
    const r=rows[current],a=receipt.answers[current];
    if (!r) return;
    $('title').textContent=r.title;
    $('tag').textContent='#'+(current+1)+' / '+rows.length+'　'+r.state;
    $('ask').textContent=r.ask;
    $('detail').textContent=r.detail;
    $('detail').scrollTop=0;
    $('note').value=a.note;
    $('reviewer').value=receipt.reviewer;
    $('decision').value=a.decision ?? '';
    $('where').textContent=r.points.length ?
      '红点为定位参考 · '+r.points.length+' 处 · 首点 '+r.points[0].map(n=>n.toFixed(4)).join(', ')+' mm' :
      '无单点定位，请结合原工程核对。';
    marks.replaceChildren(...r.dots.map(([cx,cy])=>svg('circle',{cx,cy,r:6,fill:'#d54431',stroke:'white','stroke-width':1.5})));
    $('prev').disabled=current===0;
    $('next').disabled=current===rows.length-1;
  }
  if (!rows.length) {
    $('desk').hidden=true; $('actions').hidden=true;
    $('counts').textContent='没有生成待确认问题。请仍以原始检查报告为准。';
    return;
  }
  $('query').oninput=list; $('filter').onchange=list;
  $('prev').onclick=()=>{current--;show();};
  $('next').onclick=()=>{current++;show();};
  $('pending').onclick=()=>{
    const i=rows.findIndex((_,k)=>receipt.answers[(current+k+1)%rows.length].decision===null);
    if (i<0) { $('msg').textContent='没有未填写项。资料不足的问题仍需补证。';return; }
    current=(current+i+1)%rows.length;show();
  };
  function edited() {dirty=true;$('msg').textContent='有未导出的改动';}
  $('decision').onchange=()=>{receipt.answers[current].decision=$('decision').value||null;edited();list();};
  $('note').oninput=()=>{receipt.answers[current].note=$('note').value;edited();};
  $('reviewer').oninput=()=>{receipt.reviewer=$('reviewer').value;edited();};
  $('save').onclick=()=>{
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(receipt,null,2)],{type:'application/json'}));
    a.download='copperledger-reply-'+receipt.binding.slice(0,12)+'.json';
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    dirty=false;$('msg').textContent='请将下载的 JSON 回传给送审人。';
  };
  $('load').onchange=async e=>{
    const file=e.target.files[0]; if (!file) return;
    try {
      const next=validate(JSON.parse((await file.text()).replace(/^\uFEFF/,'')),receipt);
      if (dirty && !confirm('导入会替换未导出的填写内容，是否继续？')) return;
      receipt=next;dirty=false;show();$('msg').textContent='已载入同版回执，填写人身份未经验证。';
    } catch (err) { $('msg').textContent='导入失败，原意见保留。'+err.message; }
    finally { e.target.value=''; }
  };
  window.onbeforeunload=e=>{if(dirty){e.preventDefault();e.returnValue='';}};
  show();
}

export function renderSheet(page,validate) {
  const data=JSON.stringify(page).replaceAll('<','\\u003c');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>铜账 · 设计者复核单</title><style>
*{box-sizing:border-box}body{margin:auto;padding:24px;max-width:1260px;background:#f1f5f3;color:#173633;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
header,section,aside{background:white;padding:20px;border:1px solid #dbe5e0;border-radius:15px}
header{border-top:4px solid #13765f}small,#source,#where,#msg{color:#44675f;font-size:13px;display:block}b,#tag{color:#09715d}
h1,h2,p{margin:6px 0}h1{font-size:25px}h2{font-size:21px}#desk:not([hidden]){display:grid;grid-template-columns:minmax(220px,26%) minmax(0,1fr);gap:16px;margin:16px 0}
.row,.bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.bar{justify-content:space-between}
button,input,textarea,select,.file{font:inherit;color:inherit;border:1px solid #bccdc8;background:white;border-radius:8px;padding:8px 12px;max-width:100%}
button,select,.file{cursor:pointer}button:disabled{opacity:.45;cursor:default}button:hover,.selected,.file:hover{background:#e6f5ee;border-color:#168569}
#save{color:white;background:#096952}#items{max-height:63vh;overflow:auto;margin-top:12px}#items button{width:100%;text-align:left;margin-bottom:7px;overflow-wrap:anywhere}
#query,#filter,textarea{width:100%;margin-top:6px}textarea{resize:vertical;display:block}
#ask{padding:12px 16px;background:#fff6e4;color:#744b0b;border-radius:8px;margin:14px 0;font-weight:600}
.evidence{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
svg{width:100%;background:#f0f6f4;border-radius:10px}#detail{white-space:pre-wrap;max-height:240px;overflow:auto;font-size:14px}
#counts{font-weight:600;padding-top:8px}#actions{margin-top:10px}#msg{color:#8e4813}
@media(max-width:760px){body{padding:9px}header,section,aside{padding:13px}#desk:not([hidden]),.evidence{grid-template-columns:minmax(0,1fr)}#items{max-height:140px}#desk:not([hidden]){gap:8px}h1,h2{font-size:19px}}
</style><header><b>铜账　/　设计者复核单</b><h1 id="project"></h1><div id="source"></div>
<p>请原设计者或了解用途的提交人逐项判断。不了解设计意图时请选择“资料不足”或留空。回执仅记录意见，原始告警与检查结论保持不变。</p>
<div id="counts"></div><div id="actions"><div class="row"><label>填写人 <input id="reviewer" maxlength="80" placeholder="姓名或角色（选填）"></label>
<button id="save">导出回执</button><label class="file">导入回执<input id="load" type="file" accept=".json" hidden></label><span role="status" id="msg">离线填写，请导出保存并回传 JSON。</span></div></div></header>
<main id="desk"><aside><b>问题清单</b><input id="query" placeholder="搜索位号、网络、问题" aria-label="搜索">
<select id="filter" aria-label="筛选清单"><option value="">全部状态</option><option value="null">待确认</option><option value="intended">符合设计意图</option><option value="change">需要修改</option><option value="unsure">资料不足</option></select><div id="items"></div></aside>
<section><div class="bar"><b id="tag"></b><div class="row"><button id="prev">上一项</button><button id="next">下一项</button><button id="pending">下一条待确认</button></div></div>
<h2 id="title"></h2><p id="ask"></p><div class="evidence"><div><svg id="board" viewBox="0 0 640 400" aria-label="版图位置示意"></svg><div id="where"></div><small>仅示意轮廓与焊盘、过孔中心，不能据此确定实际铜形。</small></div>
<div><b>检查依据</b><div id="detail"></div></div></div>
<label>你的判断　<select id="decision"><option value="">待确认</option><option value="intended">符合设计意图</option><option value="change">需要修改</option><option value="unsure">资料不足</option></select></label>
<label><textarea id="note" aria-label="依据与备注" rows="3" maxlength="2000" placeholder="说明依据、涉及的对象或还需要哪些资料"></textarea></label></section></main>
<script>(${desk})(${data},${validate})</script></html>`;
}
