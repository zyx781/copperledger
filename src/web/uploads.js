/**
 * 工作台上传目录的生命周期（`.cl-ui/`）。
 *
 * 为什么单独成模块：上传的板文件是**用户的设计资料**，清理逻辑写错就是删别人的东西。
 * 所以这里只有三条规则，且都能被单测直接喂临时目录：
 *   1. 只处理 `uploadsDir` **直接子目录**，从不递归删根、从不碰散落文件；
 *   2. 目录名只认我们自己生成的形状（`[0-9a-f]{12}` 或客户端 session 串），别的名字一律不碰；
 *   3. 清理只按"最后修改时间"判断，超过保留期才删。
 */

import { readdirSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** 我们生成/接受的会话目录名：12 位十六进制，或客户端传来的字母数字串（≤32） */
const SESSION_NAME = /^[0-9a-z][0-9a-z_-]{3,31}$/i;

/** 默认保留 7 天 */
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/** 递归算一个目录占多少字节（读不到的条目按 0 算，不中断） */
export function dirBytes(dir) {
  let total = 0;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(p);
    else {
      try { total += statSync(p).size; } catch { /* 被删了/没权限，忽略 */ }
    }
  }
  return total;
}

/**
 * 当前上传目录的用量。
 * @param {string} uploadsDir
 * @returns {{sessions:number, bytes:number, names:string[]}}
 */
export function usage(uploadsDir) {
  const names = [];
  let bytes = 0;
  let entries;
  try { entries = readdirSync(uploadsDir, { withFileTypes: true }); } catch { return { sessions: 0, bytes: 0, names }; }
  for (const e of entries) {
    if (!e.isDirectory() || !SESSION_NAME.test(e.name)) continue;
    names.push(e.name);
    bytes += dirBytes(join(uploadsDir, e.name));
  }
  return { sessions: names.length, bytes, names };
}

/**
 * 删掉超过保留期的会话目录。
 * @param {string} uploadsDir
 * @param {{maxAgeMs?:number, now?:number}} [opts]
 * @returns {{removed:string[], bytesFreed:number}}
 */
export function pruneUploads(uploadsDir, opts = {}) {
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const now = opts.now ?? Date.now();
  const removed = [];
  let bytesFreed = 0;
  let entries;
  try { entries = readdirSync(uploadsDir, { withFileTypes: true }); } catch { return { removed, bytesFreed }; }
  for (const e of entries) {
    if (!e.isDirectory() || !SESSION_NAME.test(e.name)) continue;
    const p = join(uploadsDir, e.name);
    let mtime = 0;
    try { mtime = statSync(p).mtimeMs; } catch { continue; }
    if (now - mtime <= maxAgeMs) continue;
    const size = dirBytes(p);
    try {
      rmSync(p, { recursive: true, force: true });
      removed.push(e.name);
      bytesFreed += size;
    } catch { /* 占用中（比如浏览器还在下载）就留到下次 */ }
  }
  return { removed, bytesFreed };
}

/**
 * 清空全部会话目录（`ui --clean`）。
 * @param {string} uploadsDir
 * @returns {{removed:string[], bytesFreed:number}}
 */
export function clearUploads(uploadsDir) {
  const removed = [];
  let bytesFreed = 0;
  let entries;
  try { entries = readdirSync(uploadsDir, { withFileTypes: true }); } catch { return { removed, bytesFreed }; }
  for (const e of entries) {
    if (!e.isDirectory() || !SESSION_NAME.test(e.name)) continue;
    const p = join(uploadsDir, e.name);
    const size = dirBytes(p);
    try {
      rmSync(p, { recursive: true, force: true });
      removed.push(e.name);
      bytesFreed += size;
    } catch { /* 占用中，下次再来 */ }
  }
  return { removed, bytesFreed };
}

/**
 * 单个会话目录的规模（给界面显示"本次上传 N 个文件 / X MB"）。
 * @param {string} uploadsDir
 * @param {string} id
 */
export function sessionUsage(uploadsDir, id) {
  const dir = join(uploadsDir, id);
  let files = 0;
  try {
    files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).length;
  } catch { return { files: 0, bytes: 0 }; }
  return { files, bytes: dirBytes(dir) };
}