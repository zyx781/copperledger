/**
 * CLI 会话管理：定位/打开 EDA 会话，并在其中执行一段代码。
 *
 * 默认只读：openDocument 会打开 PCB 标签页（这是读图元的前置条件，见 findings F9），
 * 但本模块不提供任何写入/保存动作。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const CLI = 'lceda-pro';

/**
 * 调用 lceda-pro CLI，返回拼接后的输出文本。
 * @param {string[]} argv
 * @param {number} timeoutMs
 * @returns {string}
 */
function cli(argv, timeoutMs = 300_000) {
  const r = spawnSync(CLI, argv, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 512 * 1024 * 1024 });
  if (r.error) throw new Error(`无法执行 ${CLI}：${r.error.message}（CLI 是否在 PATH 上？）`);
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}

/**
 * 从混有日志的输出里抠出第一个完整 JSON 对象。
 * @param {string} text
 */
export function extractJson(text) {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) throw new Error(`输出里找不到 JSON：${text.slice(0, 400)}`);
  return JSON.parse(text.slice(s, e + 1));
}

/**
 * @typedef {Object} SessionInfo
 * @property {string} sessionId
 * @property {string} status
 * @property {boolean} headless
 * @property {'cli'|'user'} origin
 * @property {string|null} path
 * @property {string} title
 */

/** @returns {SessionInfo[]} */
export function listSessions() {
  const env = extractJson(cli(['session', 'list'], 30_000));
  if (!env.ok) throw new Error(`session list 失败：${JSON.stringify(env.error ?? env)}`);
  return env.value ?? [];
}

/**
 * 选一个可用会话：优先 origin=user 的可见窗口（图元/DRC 对可见会话最稳）。
 * @param {SessionInfo[]} sessions
 * @param {string} [explicitId]
 * @returns {SessionInfo}
 */
export function pickSession(sessions, explicitId) {
  const alive = sessions.filter((s) => s.status === 'alive');
  if (explicitId) {
    const hit = alive.find((s) => s.sessionId === explicitId);
    if (!hit) throw new Error(`会话不存在或已结束：${explicitId}`);
    return hit;
  }
  const user = alive.find((s) => s.origin === 'user' && !s.headless);
  const chosen = user ?? alive.find((s) => !s.headless) ?? alive[0];
  if (!chosen) throw new Error('没有可用会话。请先打开嘉立创 EDA 并载入工程，或使用 --open <工程路径>。');
  return chosen;
}

/**
 * 打开一个工程，返回新会话。
 * @param {string} path
 * @param {{headless?: boolean}} [opts]
 * @returns {SessionInfo}
 */
export function openProject(path, opts = {}) {
  // 必须给绝对路径：编辑器进程的工作目录不是我们的 cwd，相对路径会被它解析成别的地方
  // （F86：`--path .cl-proj/probe.eprj2` 会话建起来了，但工程树始终不出现；绝对路径 8 秒就绪）。
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`工程文件不存在：${abs}`);
  const argv = ['open', '--path', abs];
  if (opts.headless) argv.push('--headless', 'true');
  const env = extractJson(cli(argv, 120_000));
  if (!env.ok) throw new Error(`open 失败：${JSON.stringify(env.error ?? env)}`);
  return {
    sessionId: env.value.sessionId,
    status: 'alive',
    headless: !!env.value.headless,
    origin: 'cli',
    path: env.value.path ?? abs,
    title: '',
  };
}

/**
 * 开一个"裸编辑器"会话（不带工程）：导入工程、列工程根这类操作要在没有工程上下文时做。
 * @param {{headless?:boolean}} [opts]
 */
export function openBareEditor(opts = {}) {
  const argv = ['open'];
  if (opts.headless) argv.push('--headless', 'true');
  const env = extractJson(cli(argv, 120_000));
  if (!env.ok) throw new Error(`open（裸编辑器）失败：${JSON.stringify(env.error ?? env)}`);
  return { sessionId: env.value.sessionId, status: 'alive', headless: !!env.value.headless, origin: 'cli', path: null, title: '' };
}

/**
 * 关掉一个会话（只关我们自己开的；用户自己开的窗口不要动）。
 * @param {string} sessionId
 * @param {{destroy?:boolean}} [opts]
 */
export function closeSession(sessionId, opts = {}) {
  const argv = ['session', 'close', '--session', sessionId];
  if (opts.destroy) argv.push('--destroy');
  const env = extractJson(cli(argv, 60_000));
  if (!env.ok) throw new Error(`session close 失败：${JSON.stringify(env.error ?? env)}`);
  return env.value;
}

/**
 * 在会话中执行一段代码文件，返回 envelope.value。
 * @param {string} sessionId
 * @param {string} codeFile
 * @param {Record<string, unknown>} [args]
 * @param {number} [timeoutMs]
 * @returns {any}
 */
export function invoke(sessionId, codeFile, args, timeoutMs = 300_000) {
  if (!existsSync(codeFile)) throw new Error(`代码文件不存在：${codeFile}`);
  const argv = [
    'invoke',
    '--session', sessionId,
    '--ext-uuid', 'eda',
    '--code-file', codeFile,
    '--timeout', String(timeoutMs),
  ];
  if (args && Object.keys(args).length) argv.push('--args', JSON.stringify(args));

  const env = extractJson(cli(argv, timeoutMs + 120_000));
  if (!env.ok) {
    const detail = env.error ? JSON.stringify(env.error) : '(无错误详情)';
    throw new Error(`invoke 失败：${detail}`);
  }
  return env.value;
}