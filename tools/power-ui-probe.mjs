#!/usr/bin/env node
import { findBrowser, launch, sleep } from './lib/browser.mjs';
import { startServer } from '../src/web/server.js';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const browser = findBrowser();
if (!browser.path) { console.error(browser.error); process.exit(2); }
const {server,url} = await startServer({port:0,prune:false});
let session;
try {
  session = await launch({ browser:browser.path, url:url+'/?case=power-oshwhub-sample3', width:1540, height:1060 });
  const cdp = session.cdp;
  const wait = async expr => {
    for(let i=0;i<200;i++){ if(await cdp.eval(expr)) return; await sleep(150); }
    throw new Error(expr + ' 超时 ' + await cdp.eval('document.body.innerText.slice(0,500)') + JSON.stringify(cdp.consoleErrors));
  };
  await wait('window.__cl?.state.powerActive && !window.__cl.state.busy');
  assert.equal(await cdp.eval('document.querySelectorAll("[data-power-sample^=power-oshwhub-]").length'),3);
  assert.equal(await cdp.eval('document.querySelectorAll("[data-stage]").length'),3);
  await cdp.eval('document.querySelector("[data-stage]").click()');
  await wait('window.__cl.state.powerStage===0');
  assert.match(await cdp.eval('document.querySelector("[data-stage]").textContent'),/Buck/);
  await cdp.eval('document.querySelector("#pw-question").value="HGATE1 的走线有多长？";document.querySelector("#pw-form").requestSubmit()');
  await wait('document.querySelector("#pw-answer button")');
  assert.match(await cdp.eval('document.querySelector("#pw-answer").textContent'),/HGATE1/);
  await cdp.eval('document.querySelector("#pw-answer button").click()');
  await wait('window.__cl.state.powerIndex >= 0');
  await cdp.eval('document.querySelector("#pw-fit").click();document.querySelector("#panel-power").scrollTop=0');
  await sleep(350);
  mkdirSync('out/power',{recursive:true});
  const image = await cdp.send('Page.captureScreenshot', {format:'png'});
  writeFileSync('out/power/workbench.png', Buffer.from(image.result.data,'base64'));
  for(const id of ['oshwhub-sample3','oshwhub-sw3538-pd','oshwhub-b9']) {
    await cdp.eval('document.querySelector(\'[data-power-sample="power-'+id+'"]\').click()');
    await wait('window.__cl.state.id==="power-'+id+'" && !window.__cl.state.busy');
    const count=await cdp.eval('document.querySelectorAll("[data-review]").length');
    assert.ok(count>0);
    await sleep(150);
    const pixels = await cdp.eval(`(() => {
      const b=window.__cl.board;
      const data=b.ctx.getImageData(0,0,b.canvas.width,b.canvas.height).data;
      let n=0;
      for(let i=0;i<data.length;i+=4) if(data[i+3]>90 && data[i+2]-data[i]>55) n++;
      return n;
    })()`);
    assert.ok(pixels > 600, id+' 画布未显示足够的铜图元，着色像素 '+pixels);
    const report=await cdp.eval('fetch("/api/export/power-'+id+'/power.html").then(r=>r.text())');
    assert.match(report,/电源布线复核/);
    assert.match(report,/SHA-256/);
    assert.match(report,/功率级候选/);
    if(id==='oshwhub-sw3538-pd')assert.equal(await cdp.eval('document.querySelectorAll("[data-stage]").length'),4);
    if (id === 'oshwhub-sw3538-pd' && await cdp.eval('!!window.__cl.state.model.verdict')) {
      await cdp.eval('document.querySelector("#rows tr").click()');
      await wait('window.__cl.state.selected===0');
      const spacing=await cdp.eval('window.__cl.state.model.verdict.items[0]');
      assert.equal(spacing.cls,'real-clearance');
      assert.equal(spacing.primB.id,'e30797');
      assert.ok(Math.abs(spacing.measuredMm-0.0900341)<0.000001);
      assert.match(await cdp.eval('document.querySelector("#panel-sel").textContent'),/0\.0900341 mm/);
    }
    console.log(id, count, '项，报告导出通过');
  }
  if(await cdp.eval('!!document.querySelector("[data-power-sample=power-probe-4]")')){
    await cdp.eval('document.querySelector("[data-power-sample=power-probe-4]").click()');
    await wait('window.__cl.state.id==="power-probe-4" && !window.__cl.state.busy');
    assert.deepEqual(await cdp.eval('window.__cl.state.model.power.topology.stages.map(s=>s.type).sort()'),['Boost','Buck','Buck-Boost']);
    await cdp.eval('const detail=document.querySelector("[data-stage]").parentElement;detail.open=true;detail.querySelectorAll("button")[1].click()');
    await wait('window.__cl.state.powerStage===1');
    assert.match(await cdp.eval('document.querySelector("[data-stage][aria-pressed=true]").textContent'),/R25/);
    await sleep(400);
    const snap=await cdp.send('Page.captureScreenshot',{format:'png'});
    writeFileSync('out/power/topology.png',Buffer.from(snap.result.data,'base64'));
  }
  const net='out/verify-v2/oshwhub-b9-net.json';
  if(existsSync(net)){
    const upload=async (name,body,id='')=>{
      const response=await fetch(url+'/api/upload?name='+name+'&session='+id,{method:'POST',body});
      assert.ok(response.ok);
      return (await response.json()).uploadId;
    };
    const id=await upload('usb.epro2',readFileSync('datasets/cache/oshwhub-b9.epro2'));
    try{
      const analyze=()=>fetch(url+'/api/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({upload:id})});
      const proof=JSON.parse(readFileSync(net));
      await upload('usb-net.json',JSON.stringify(proof),id);
      const response=await analyze(),result=await response.json();
      assert.ok(response.ok,result.error);
      assert.match(result.model.power.warnings.join(' '),/同板网表确认 359 条/);
      await upload('usb-net.json',JSON.stringify({...proof,sourceSha256:'0'.repeat(64)}),id);
      const invalid=await analyze();
      assert.ok(!invalid.ok);
      assert.match((await invalid.json()).error,/网表来源/);
      console.log('工作台同板网表核对、错误摘要拒绝通过');
    }finally{await server.cleanupUploads([id]);}
  }
  assert.equal(cdp.consoleErrors.length,0,JSON.stringify(cdp.consoleErrors));
  console.log('电源工作台浏览器测试通过');
} finally {
  await session?.close();
  server.closeAllConnections();
  server.close();
}
