#!/usr/bin/env node
/**
 * 工作台浏览器冒烟：`node tools/ui-probe.mjs`
 *
 * 为什么需要它：工作台里最贵的一类 bug 是"截图看不出来、只有交互时才暴露"的
 * （例如 POLYGON 焊盘绝对坐标被平移两遍，表现为**跟着缩放漂移**）。纯 Node 单测
 * 碰不到 Canvas，静态 HTML 快照也抓不住。所以这里用 headless Chrome/Edge + CDP
 * 真实打开页面、点表格、切筛选、量像素。
 *
 * 规则（与 tools/kicad-drc.mjs 一致）：
 *   · 找到浏览器 → 跑 18 项断言，全过退出 0，有失败退出 1；
 *   · 找不到浏览器 → **退出 2**，并明确打印"未检查"——不是"通过"。
 *
 * 用法：
 *   node tools/ui-probe.mjs                 # 自起临时服务（随机端口），跑完自动关
 *   node tools/ui-probe.mjs --json          # 机器读
 *   node tools/ui-probe.mjs --url http://127.0.0.1:4318   # 用已经在跑的工作台
 *   node tools/ui-probe.mjs --browser "C:\...\chrome.exe" # 指定浏览器
 *
 * 环境变量：CL_CHROME 指定浏览器路径（优先于自动探测）。
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/web/server.js';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

/** 常见安装位置（Windows / macOS / Linux） */
const ABSOLUTE_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const PATH_NAMES = ['chrome', 'google-chrome', 'chromium', 'msedge', 'microsoft-edge'];

/**
 * 找浏览器。`env.CL_CHROME` 指向不存在的路径时**不静默回落**——
 * 用户明确指定了却找不到，属于配置错误，应当报出来。
 * @param {Record<string,string|undefined>} [env]
 * @returns {{path:string}|{error:string}}
 */
export function findBrowser(env = process.env) {
  const explicit = env.CL_CHROME;
  if (explicit) {
    return existsSync(explicit) ? { path: explicit } : { error: `CL_CHROME 指向的文件不存在：${explicit}` };
  }
  for (const p of ABSOLUTE_CANDIDATES) {
    if (existsSync(p)) return { path: p };
  }
  const which = process.platform === 'win32' ? 'where' : 'which';
  for (const name of PATH_NAMES) {
    const r = spawnSync(which, [name], { encoding: 'utf8' });
    if (r.status === 0) {
      const line = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (line && existsSync(line)) return { path: line };
    }
  }
  return { error: '没有找到 Chrome/Edge（可用 --browser 或 CL_CHROME 指定）' };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 极简 CDP 客户端（只用到 Runtime.evaluate / Page.navigate） */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg);
        this.pending.delete(msg.id);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.consoleErrors.push(msg.params?.exceptionDetails?.exception?.description ?? 'exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push((msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((res) => {
      this.pending.set(id, res);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) {
      throw new Error(`页面脚本抛错：${r.result.exceptionDetails.exception?.description ?? 'unknown'}`);
    }
    return r.result?.result?.value;
  }
}

async function connect(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 浏览器还没起来 */ }
    await sleep(200);
  }
  throw new Error(`${timeoutMs} ms 内没连上浏览器 DevTools（端口 ${port}）`);
}

/**
 * 跑一轮冒烟。
 * @param {{url:string, browser:string, timeoutMs?:number}} opts
 */
export async function probe({ url, browser, timeoutMs = 60000 }) {
  const port = 9400 + Math.floor(Math.random() * 200);
  const profile = mkdtempSync(join(tmpdir(), 'cl-ui-probe-'));
  const chrome = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--window-size=1500,950',
    url,
  ], { stdio: 'ignore' });

  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
  let cdp;

  try {
    const ws = new WebSocket(await connect(port, 20000));
    await new Promise((r, j) => {
      ws.addEventListener('open', r, { once: true });
      ws.addEventListener('error', () => j(new Error('WebSocket 连接失败')), { once: true });
    });
    cdp = new Cdp(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    /** 等条件成立（轮询页面里的表达式） */
    const waitFor = async (expr, ms = 15000) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (await cdp.eval(expr)) return true;
        await sleep(150);
      }
      return false;
    };

    const ready = await waitFor(`document.querySelectorAll('#rows tr').length > 0`);
    check('首屏表格有行（案例自动载入）', ready);
    check('KPI 真实违规 = 4', (await cdp.eval(`document.querySelector('#kpis .kpi:nth-child(3) .v').textContent.trim()`)) === '4');
    check('案例库 4 例', (await cdp.eval(`document.querySelectorAll('.case').length`)) === 4);

    // 表格行 → 检查器
    await cdp.eval(`document.querySelector('#rows tr').click()`);
    await sleep(200);
    const panel = await cdp.eval(`document.querySelector('#panel-sel').textContent`);
    check('点行后给出实测间距与图元', panel.includes('实测净间距') && panel.includes('track#'));
    check('选中态同步到表格', await cdp.eval(`!!document.querySelector('#rows tr.sel')`));

    // 搜索
    await cdp.eval(`(()=>{const el=document.querySelector('#search');el.value='VCC_3.3V';el.dispatchEvent(new Event('input'))})()`);
    await sleep(150);
    const searched = await cdp.eval(`document.querySelectorAll('#rows tr').length`);
    check('搜索收窄结果', searched > 0 && searched < 100, `剩 ${searched} 行`);
    await cdp.eval(`(()=>{const el=document.querySelector('#search');el.value='';el.dispatchEvent(new Event('input'))})()`);

    // 类别筛选
    const before = await cdp.eval(`document.querySelectorAll('#rows tr').length`);
    await cdp.eval(`[...document.querySelectorAll('#class-chips [data-cls]')].find(b=>b.dataset.cls==='connectivity').click()`);
    await sleep(150);
    const after = await cdp.eval(`document.querySelectorAll('#rows tr').length`);
    check('关掉"连通性"后表格行数变少', after < before, `${before} → ${after}`);

    // 断口页
    await cdp.eval(`[...document.querySelectorAll('.tab')].find(t=>t.dataset.tab==='opens').click()`);
    await sleep(150);
    check('断口页列出未连接网络', (await cdp.eval(`document.querySelectorAll('#panel-opens .row-btn').length`)) > 0);

    // 断言页
    await cdp.eval(`[...document.querySelectorAll('.tab')].find(t=>t.dataset.tab==='checks').click()`);
    await sleep(150);
    check('断言页 16/16', (await cdp.eval(`document.querySelector('#panel-checks').textContent`)).includes('16/16'));

    // 对照页（声明配对 case3 → case1 应为 PASS）
    await cdp.eval(`[...document.querySelectorAll('.tab')].find(t=>t.dataset.tab==='regress').click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector('#rg-run').click()`);
    const gotRegress = await waitFor(`/PASS|FAIL|INCOMPLETE/.test(document.querySelector('#rg-result').textContent)`, 20000);
    check('对照跑出结论', gotRegress);
    check('对照结论为 PASS', (await cdp.eval(`document.querySelector('#rg-result').textContent`)).includes('PASS'));

    const jump = await cdp.eval(`(async()=>{
      const b=document.querySelector('#rg-result [data-ref-id]');
      if(!b) return 'no-row';
      b.click(); await new Promise(r=>setTimeout(r,1500));
      return document.querySelector('.subject-name').textContent + '|' + !!document.querySelector('#rows tr.sel');
    })()`);
    check('对照结果可跳到对应板并选中', /\|true$/.test(jump), jump);

    check('导出按钮已启用', await cdp.eval(`!document.querySelector('#btn-report').disabled && !document.querySelector('#btn-verdict').disabled`));

    // 键盘缩放
    const z1 = await cdp.eval(`document.querySelector('#zoom-level').textContent`);
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'f'}))`);
    await sleep(250);
    const z2 = await cdp.eval(`document.querySelector('#zoom-level').textContent`);
    check('按键 F 改变缩放', z1 !== z2, `${z1} → ${z2}`);

    // 自定义焊盘必须钉在原位（曾经跟随缩放漂移的回归）
    const padProbe = `(()=>{
      const b=window.__cl.board, m=window.__cl.state.model;
      const pads=m.prims.filter(p=>p.t==='pad'&&p.g&&p.g.s==='poly');
      const c=b.canvas.getContext('2d');
      const hit=(p)=>{
        const xs=p.g.ring.map(q=>q[0]), ys=p.g.ring.map(q=>q[1]);
        const cx=(Math.min(...xs)+Math.max(...xs))/2, cy=(Math.min(...ys)+Math.max(...ys))/2;
        const [sx,sy]=b.toScreen(cx,cy);
        const d=b.dpr;
        const px=c.getImageData(Math.round(sx*d), Math.round(sy*d),1,1).data;
        return px[0]<248||px[1]<248||px[2]<248;
      };
      return { n: pads.length, hits: pads.filter(hit).length };
    })()`;
    const probeFit = await cdp.eval(padProbe);
    await cdp.eval(`window.__cl.board.zoomAt(2, window.__cl.board.w/2, window.__cl.board.h/2)`);
    await sleep(300);
    const probeZoom = await cdp.eval(padProbe);
    await cdp.eval(`window.__cl.board.fit()`);
    await sleep(300);
    const probeBack = await cdp.eval(padProbe);
    check('自定义焊盘钉在原位（适配）', probeFit.n > 0 && probeFit.hits === probeFit.n, JSON.stringify(probeFit));
    check('自定义焊盘钉在原位（放大 2×）', probeZoom.hits === probeZoom.n, JSON.stringify(probeZoom));
    check('自定义焊盘钉在原位（回适配）', probeBack.hits === probeBack.n, JSON.stringify(probeBack));

    // 无 DRC 案例：不许伪造判词
    await cdp.eval(`document.querySelector('.case[data-slug="case2-sic"]').click()`);
    const case2 = await waitFor(`document.querySelector('.subject-name').textContent.includes('case2-sic')`, 20000);
    check('切到无 DRC 案例', case2);
    check('无 DRC 时表格说明"没有判词通道"', (await cdp.eval(`document.querySelector('#table-empty').textContent`)).includes('没有 DRC 判词'));

    // 关掉 Top 层：标记应该清零（case3 的判词都在第 1 层）
    await cdp.eval(`document.querySelector('.case[data-slug="case3-seeded"]').click()`);
    await waitFor(`document.querySelectorAll('#rows tr').length > 0`, 20000);
    await cdp.eval(`document.querySelector('#layer-chips [data-layer="1"]').click()`);
    await sleep(250);
    const status = await cdp.eval(`document.querySelector('#status-visible').textContent`);
    check('关掉 Top 后标记清零', /标记 0\b/.test(status), status);
    await cdp.eval(`document.querySelector('#layer-chips [data-layer="1"]').click()`);
    await sleep(150);

    // 上传两版对照：把案例文件当"用户上传"，走界面路径跑一次
    const upSession = async (id, caseName) => {
      for (const n of ['ir.json', 'drc.json']) {
        const buf = readFileSync(join(ROOT, 'cases', caseName, n));
        const r = await fetch(`${url}/api/upload?name=${encodeURIComponent(n)}&session=${id}`, { method: 'POST', body: buf });
        if (!r.ok) throw new Error(`上传失败：${caseName}/${n}`);
      }
    };
    await upSession('probe00000001', 'case3-seeded');
    await upSession('probe00000002', 'case1-driver');
    await cdp.eval(`(()=>{const c=window.__cl;
      c.state.regress=null;
      c.state.uploadSides={before:{session:'probe00000001',files:['ir.json','drc.json']},
                           after:{session:'probe00000002',files:['ir.json','drc.json']}};
      c.state.regressMode='upload'; c.renderRegress(); c.setTab('regress');})()`);
    await sleep(300);
    await cdp.eval(`document.querySelector('#rg-run-upload').click()`);
    const uploadDone = await waitFor(`/PASS|FAIL|INCOMPLETE/.test(document.querySelector('#rg-result').textContent)`, 20000);
    check('上传两版对照跑出结论', uploadDone);
    const uploadText = await cdp.eval(`document.querySelector('#rg-result').textContent`);
    check('上传两版对照为 PASS 且标出来源', uploadText.includes('PASS') && uploadText.includes('上传'), uploadText.trim().slice(0, 60));

    const uploadJump = await cdp.eval(`(async()=>{
      const b=document.querySelector('#rg-result [data-ref-id]');
      if(!b) return 'no-row';
      b.click(); await new Promise(r=>setTimeout(r,1500));
      return !!document.querySelector('#rows tr.sel');
    })()`);
    check('上传对照结果可跳转并选中', uploadJump === true, String(uploadJump));

    return { checks, consoleErrors: cdp.consoleErrors };
  } finally {
    try { cdp?.ws?.close(); } catch { /* ignore */ }
    chrome.kill();
    await sleep(200);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Windows 上偶尔占用，忽略 */ }
    for (const id of ['probe00000001', 'probe00000002']) {
      try { rmSync(join(ROOT, '.cl-ui', id), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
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
  const asJson = !!a.json;

  const found = a.browser ? (existsSync(String(a.browser)) ? { path: String(a.browser) } : { error: `--browser 不存在：${a.browser}` }) : findBrowser();
  if (!found.path) {
    const msg = `未检查：${found.error}。这是"没跑"，不是"通过"。`;
    if (asJson) console.log(JSON.stringify({ ok: false, ran: false, reason: msg }, null, 2));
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
    const { checks, consoleErrors } = await probe({
      url,
      browser: found.path,
      timeoutMs: Number(a.timeout ?? 60000),
    });
    const failed = checks.filter((c) => !c.ok);
    const result = {
      ok: failed.length === 0,
      ran: true,
      url,
      browser: found.path,
      total: checks.length,
      passed: checks.length - failed.length,
      checks,
      consoleErrors,
    };
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const c of checks) console.log(`${c.ok ? '  ok  ' : ' FAIL '} ${c.name}${c.detail ? '  — ' + c.detail : ''}`);
      if (consoleErrors.length) {
        console.log('\n页面控制台报错：');
        for (const e of consoleErrors.slice(0, 10)) console.log('  ' + e);
      }
      console.log(`\n${result.passed}/${result.total} 通过${result.ok ? '' : '（有失败项）'}`);
    }
    return result.ok ? 0 : 1;
  } finally {
    if (server) await new Promise((r) => server.close(r));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}