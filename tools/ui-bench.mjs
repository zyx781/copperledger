#!/usr/bin/env node
/**
 * 工作台性能基线：`node tools/ui-bench.mjs`
 *
 * 量三件会直接影响"能不能用"的事：
 *   1. 首屏：从打开到表格有行（含服务端判定 + 首次绘制）；
 *   2. 交互：画布 fit / 缩放后重绘 / 命中检测的单帧耗时（P50 / P95）；
 *   3. 大板：合成 10 万图元的板，能不能开、单帧多久（记录数字，不承诺 60 fps）。
 *
 * 规则：找到浏览器才跑；找不到**退出 2**（没检查不是通过，与 ui-probe / kicad-drc 一致）。
 * 输出：人读表格，或 `--json`；`--md 文件` 直接写一份 Markdown（docs/perf.md 就是这么来的）。
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/web/server.js';
import { findBrowser, launch, sleep } from './lib/browser.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

const P95 = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * 0.95))];
};
const P50 = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * 0.5))];
};
const r1 = (v) => Math.round(v * 10) / 10;

async function measure({ url, browser }) {
  const { cdp, close } = await launch({ browser, url, profilePrefix: 'cl-ui-bench-' });
  const rows = [];
  try {
    const waitFor = async (expr, ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (await cdp.eval(expr)) return true;
        await sleep(150);
      }
      return false;
    };

    const t0 = Date.now();
    const ready = await waitFor(`document.querySelectorAll('#rows tr').length > 0`, 30000);
    const firstPaintMs = Date.now() - t0;
    if (!ready) throw new Error('首屏 30 s 内没出来（工作台没启动或接口报错）');

    const env = await cdp.eval(`({
      cores: navigator.hardwareConcurrency || null,
      memGB: navigator.deviceMemory || null,
      dpr: window.devicePixelRatio,
      canvas: [document.querySelector('#board').width, document.querySelector('#board').height],
      modelPrims: window.__cl.state.model.stats.prims,
      timing: window.__cl.state.model.timing || null,
    })`);

    // 1) fit + 重绘
    const fitSamples = await cdp.eval(`(()=>{
      const b=window.__cl.board; const out=[];
      for(let i=0;i<20;i++){ const t=performance.now(); b.fit(); b.draw(); out.push(performance.now()-t); }
      return out;
    })()`);

    // 2) 放大 4× 后重绘（更考验描边与路径数量）
    const zoomSamples = await cdp.eval(`(()=>{
      const b=window.__cl.board; b.zoomAt(4, b.w/2, b.h/2);
      const out=[];
      for(let i=0;i<20;i++){ const t=performance.now(); b.draw(); out.push(performance.now()-t); }
      b.fit();
      return out;
    })()`);

    // 3) 命中检测（鼠标移动时会跑）
    const pickSamples = await cdp.eval(`(()=>{
      const b=window.__cl.board; const out=[];
      for(let i=0;i<500;i++){ const t=performance.now(); b.pick((i*7)%b.w, (i*13)%b.h); out.push(performance.now()-t); }
      return out;
    })()`);

    // 4) 换一块更真实的板（case2：4302 图元，8 个板框轮廓）再量一遍 fit
    await cdp.eval(`document.querySelector('.case[data-slug="case2-sic"]').click()`);
    const case2Ready = await waitFor(`window.__cl.state.model && window.__cl.state.model.stats.prims > 4000`, 30000);
    const case2 = case2Ready ? await cdp.eval(`(()=>{
      const b=window.__cl.board;
      const out=[];
      for(let i=0;i<20;i++){ const t=performance.now(); b.fit(); b.draw(); out.push(performance.now()-t); }
      return { prims: window.__cl.state.model.stats.prims,
               analyzeMs: window.__cl.state.model.timing?.totalMs ?? null,
               samples: out };
    })()`) : null;

    // 5) 10 万图元：合成一块板，只测渲染层
    const huge = await cdp.eval(`(()=>{
      const b=window.__cl.board; const old=b.model;
      const prims=[];
      let seed=12345;
      const rnd=()=>{ seed=(seed*1103515245+12345)&0x7fffffff; return seed/0x7fffffff; };
      for(let i=0;i<100000;i++){
        const x=rnd()*200, y=rnd()*200, len=1+rnd()*4, ang=rnd()*Math.PI*2;
        prims.push({u:i+1,t:'track',n:'',l:[1],w:0.2,pts:[[x,y],[x+Math.cos(ang)*len,y+Math.sin(ang)*len]]});
      }
      const model={version:1,project:'synthetic-100k',meta:{},bbox:{minX:0,minY:0,maxX:200,maxY:200},
        outline:[[[0,0],[200,0],[200,200],[0,200]]],
        layers:[{id:1,name:'Top',kind:'copper',color:'#2563eb'}],
        prims, verdict:null, conn:null, warnings:[]};
      b.setModel(model);
      const out=[];
      for(let i=0;i<10;i++){ const t=performance.now(); b.draw(); out.push(performance.now()-t); }
      b.setModel(old);
      return out;
    })()`);

    return {
      ok: true,
      url,
      browser,
      env,
      firstPaintMs,
      analyzeMs: env.timing?.totalMs ?? null,
      fit: { p50: r1(P50(fitSamples)), p95: r1(P95(fitSamples)), max: r1(Math.max(...fitSamples)) },
      zoom4x: { p50: r1(P50(zoomSamples)), p95: r1(P95(zoomSamples)), max: r1(Math.max(...zoomSamples)) },
      pick: { p50: r1(P50(pickSamples) * 1000) / 1000, p95: r1(P95(pickSamples) * 1000) / 1000 },
      case2: case2
        ? {
          prims: case2.prims,
          analyzeMs: case2.analyzeMs,
          fit: { p50: r1(P50(case2.samples)), p95: r1(P95(case2.samples)), max: r1(Math.max(...case2.samples)) },
        }
        : null,
      synthetic100k: { p50: r1(P50(huge)), p95: r1(P95(huge)), max: r1(Math.max(...huge)) },
    };
  } finally {
    await close();
  }
}

function markdown(r) {
  const date = new Date().toISOString().slice(0, 10);
  return `# 工作台性能基线（${date} 实测）

> 由 \`node tools/ui-bench.mjs --md docs/perf.md\` 生成，不手改。
> 口径：headless Chrome/Edge + CDP；数字是**同一台机器同一会话内**的实测值，
> 换机器会变——所以它是一份基线，不是承诺。

## 环境

| 项 | 值 |
|---|---|
| 浏览器 | \`${r.browser}\` |
| 窗口 / 画布 | 1500×950 / ${r.env.canvas?.join("×") ?? "—"}（devicePixelRatio ${r.env.dpr}） |
| 逻辑核 / 内存提示 | ${r.env.cores ?? "—"} / ${r.env.memGB ? r.env.memGB + " GB" : "—"} |
| 案例 | case3-seeded（${r.env.modelPrims} 图元） |
| 服务端判定 | ${r.analyzeMs ?? "—"} ms（判词归因 + 连通重建） |
${r.case2 ? `| 大板样本 | case2-sic（${r.case2.prims} 图元，8 个板框轮廓），服务端判定 ${r.case2.analyzeMs ?? "—"} ms |` : ""}

## 结果

| 场景 | P50 | P95 | 最大 |
|---|---|---|---|
| 首屏（打开 → 表格有行，含判定 + 案例库断言） | ${r.firstPaintMs} ms | — | — |
| fit + 重绘（${r.env.modelPrims} 图元） | ${r.fit.p50} ms | ${r.fit.p95} ms | ${r.fit.max} ms |
| 放大 4× 后重绘 | ${r.zoom4x.p50} ms | ${r.zoom4x.p95} ms | ${r.zoom4x.max} ms |
| 命中检测（单次） | ${r.pick.p50} ms | ${r.pick.p95} ms | — |
${r.case2 ? `| fit + 重绘（${r.case2.prims} 图元） | ${r.case2.fit.p50} ms | ${r.case2.fit.p95} ms | ${r.case2.fit.max} ms |` : ""}
| 合成 10 万图元：单帧重绘 | ${r.synthetic100k.p50} ms | ${r.synthetic100k.p95} ms | ${r.synthetic100k.max} ms |

## 怎么读

- **首屏**里服务端判定只占 ${r.analyzeMs ?? "—"} ms；首次打开还会触发一次 \`/api/library\`
  （服务端要把全部案例跑一遍断言，约 1.3 s，之后命中缓存）。也就是说这 1.7 s 主要是
  "给案例库算断言"，不是画板——想更快就把 library 改成惰性/增量，见 \`docs/next-steps-2026-12.md\` P2；
- **fit 与放大后的重绘**决定"拖动/缩放跟不跟手"。P95 < 50 ms 大致对应 ≥20 fps 的可交互区间；
- **10 万图元**是压力上限测试：只测渲染层（合成数据，不含判定）。它回答"能不能开、会不会假死"，
  **不承诺**这个规模下仍有 60 fps；
- 命中检测是鼠标移动时每帧都会跑的路径，单次微秒级才合理。

## 已知边界

- 只测 Chromium 内核（Chrome/Edge headless）；Firefox/Safari 未测；
- 合成板是均匀随机走线，**没有**覆铜多边形与密集焊盘，真实大板的填充/洞路径会更重；
- 没有测内存峰值（headless 下 \`performance.memory\` 不稳定）。
`;
}

async function main(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }

  const found = a.browser ? { path: String(a.browser) } : findBrowser();
  if (!found.path || !(await import('node:fs')).existsSync(found.path)) {
    const msg = `未检查：${found.error ?? `--browser 不存在：${a.browser}`}。这是"没跑"，不是"通过"。`;
    if (a.json) console.log(JSON.stringify({ ok: false, ran: false, reason: msg }, null, 2));
    else console.error(msg);
    return 2;
  }

  let server = null;
  let url = a.url ? String(a.url).replace(/\/$/, '') : null;
  try {
    if (!url) {
      const started = await startServer({ port: 0, casesDir: join(ROOT, 'cases') });
      server = started.server;
      url = started.url;
    }
    const result = await measure({ url, browser: found.path });
    if (a.md) {
      writeFileSync(resolve(String(a.md)), markdown(result), 'utf8');
      console.log(`已写出 ${resolve(String(a.md))}`);
    }
    if (a.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`首屏 ${result.firstPaintMs} ms（服务端判定 ${result.analyzeMs ?? '—'} ms，${result.env.modelPrims} 图元）`);
      console.log(`fit + 重绘   P50 ${result.fit.p50} ms / P95 ${result.fit.p95} ms / max ${result.fit.max} ms`);
      console.log(`放大 4× 重绘 P50 ${result.zoom4x.p50} ms / P95 ${result.zoom4x.p95} ms / max ${result.zoom4x.max} ms`);
      console.log(`命中检测     P50 ${result.pick.p50} ms / P95 ${result.pick.p95} ms`);
      if (result.case2) console.log(`case2（${result.case2.prims} 图元）P50 ${result.case2.fit.p50} ms / P95 ${result.case2.fit.p95} ms / max ${result.case2.fit.max} ms`);
      console.log(`合成 10 万图元  P50 ${result.synthetic100k.p50} ms / P95 ${result.synthetic100k.p95} ms / max ${result.synthetic100k.max} ms`);
    }
    return 0;
  } finally {
    if (server) await new Promise((r) => server.close(r));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}