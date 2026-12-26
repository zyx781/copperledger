/**
 * `copperledger ui` —— 启动本地判词工作台。
 *
 * 用法：
 *   copperledger ui [--port 4318] [--open] [--dir cases]
 *
 * 它跟 `site` 的区别：`site` 生成静态网页（只有仓库里那几块板，结论是提前算好的），
 * `ui` 起一个只绑 127.0.0.1 的本地服务，可以现场选案例、上传板文件、改筛选、
 * 点开每一条判词的原始证据，并把结论导出成报告 / JSON / CSV。
 *
 * 退出码：服务启动失败返回 2；正常退出（Ctrl+C）返回 0。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../web/server.js';
import { powerSamples } from '../web/power-samples.js';
import { resolveCasesDir } from './cases.js';
import { clearUploads, usage as uploadUsage } from '../web/uploads.js';
import { readArgs } from './args.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const SPEC = {
  bool: ['--open', '--clean', '--power'],
  value: ['--port', '--dir'],
};
const USAGE = 'copperledger ui [--port 4318] [--open] [--power] [--clean] [--dir cases]';

/** 人类可读的体积 */
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

/** 打开系统默认浏览器（只在本机，不联网） */
function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // 打不开浏览器不影响服务本身，URL 已经打印出来了
  }
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function cmdUi(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'ui', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const port = Number(a.port ?? 4318);
  const casesDir = resolveCasesDir(a.dir);
  if (!existsSync(casesDir)) {
    console.error(`案例目录不存在：${casesDir}（用 --dir 指定案例库）`);
    return 2;
  }

  // `ui --clean`：只清 `.cl-ui/` 下自己创建的会话目录，不动任何别的东西
  if (a.clean) {
    const uploadsDir = join(ROOT, '.cl-ui');
    const before = uploadUsage(uploadsDir);
    const { removed, bytesFreed } = clearUploads(uploadsDir);
    console.log(`已清理上传会话 ${removed.length} 个（${fmtBytes(bytesFreed)}）`);
    console.log(`  之前 ${before.sessions} 个会话 / ${fmtBytes(before.bytes)} → 现在 0 个`);
    return 0;
  }

  let powerId;
  if (a.power) {
    const samples = powerSamples(ROOT);
    if (!samples.length) {
      console.error('没有可用的本地电源样本。请先按 docs/power-review.md 准备样本，或用 copperledger ui 打开内置案例。');
      return 2;
    }
    powerId = (samples.find(s => s.id === 'oshwhub-sw3538-pd') ?? samples[0]).id;
  }

  let started;
  try {
    started = await startServer({ port, casesDir });
  } catch (e) {
    console.error(`工作台起不来：${e?.message ?? e}`);
    return 2;
  }
  const { server, url } = started;

  const landing = powerId ? url + '/?case=power-' + encodeURIComponent(powerId) : url;
  console.log(`CopperLedger 工作台  ${landing}`);
  console.log(`  案例目录  ${casesDir}`);
  console.log('  只读 · 只绑 127.0.0.1 · 上传文件落在 .cl-ui/');
  console.log('  按 Ctrl+C 停止。');
  if (a.open) openBrowser(landing);

  await new Promise((resolvePromise) => {
    const stop = () => {
      server.close(() => resolvePromise(undefined));
      // 有长连接（导出的下载）时 close 不会立刻回调，兜个底
      setTimeout(() => resolvePromise(undefined), 800);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}
