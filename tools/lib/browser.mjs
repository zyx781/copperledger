/**
 * 浏览器工具（供 `tools/ui-probe.mjs` / `tools/ui-bench.mjs` 共用）。
 *
 * 只做三件事：找浏览器、起一个 headless 实例、用 CDP 跑 `Runtime.evaluate`。
 * 找不到浏览器时的语义由调用方决定（探针和基准都选"退出 2 = 没检查"）。
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

/** 极简 CDP 客户端：Runtime.evaluate + 页面异常收集 */
export class Cdp {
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

async function waitForTarget(port, timeoutMs) {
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
 * 起一个 headless 浏览器并连上 CDP。
 * @param {{browser:string, url:string, width?:number, height?:number, profilePrefix?:string}} opts
 */
export async function launch({ browser, url, width = 1500, height = 950, profilePrefix = 'cl-cdp-' }) {
  const port = 9400 + Math.floor(Math.random() * 400);
  const profile = mkdtempSync(join(tmpdir(), profilePrefix));
  const child = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    url,
  ], { stdio: 'ignore' });

  const ws = new WebSocket(await waitForTarget(port, 20000));
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败')), { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  return {
    cdp,
    async close() {
      try { ws.close(); } catch { /* ignore */ }
      child.kill();
      await sleep(200);
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* Windows 偶发占用 */ }
    },
  };
}