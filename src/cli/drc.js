/**
 * `copperledger drc` —— 只把 DRC 原始判词与规则表取回来（不做解释）。
 *
 * 为什么单独一个命令：判词归因要能离线复算。把"取数"和"判定"分开，
 * 评审就能拿着 drc.json 复核判定过程，不用重跑编辑器。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { listSessions, pickSession, openProject, invoke, closeSession } from '../eda/session.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = resolve(HERE, '..', 'eda', 'drc.entry.js');

const SPEC = {
  bool: ['--json', '--headless', '--close'],
  value: ['--session', '--open', '--pcb', '--project-wait', '--timeout', '--out'],
};
const USAGE = 'copperledger drc (--session S | --open 工程.eprj3) [--pcb UUID] [--headless] [--close] ' +
  '[--timeout 600000] [--out drc.json] [--json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdDrc(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'drc', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const outPath = resolve(String(a.out ?? join(process.cwd(), 'drc.json')));
  if (!canWriteOutputs([a.open], outPath)) return 2;
  if (/\.(epro2|epru)$/i.test(a.open)) {
    console.error('导出包需先导入编辑器。--open 需要 .eprj、.eprj2 或 .eprj3 工程。');
    return 2;
  }

  let sessionId = a.session ? String(a.session) : null;
  let openedHere = null;
  if (a.open) {
    const s = openProject(String(a.open), { headless: !!a.headless });
    sessionId = s.sessionId;
    openedHere = s;
  } else if (!sessionId) {
    sessionId = pickSession(listSessions()).sessionId;
  }

  const value = invoke(sessionId, ENTRY, {
    pcbUuid: a.pcb ? String(a.pcb) : undefined,
    projectWaitMs: a['project-wait'] ? Number(a['project-wait']) : undefined,
  }, Number(a.timeout ?? 600_000));

  // `--close`：把自己开的会话关掉（不关用户自己的窗口），避免留下一堆隐藏会话。
  const finish = (code) => {
    if (a.close && openedHere) {
      try {
        closeSession(sessionId, { destroy: true });
        if (!a.json) console.log(`\n已关闭本命令打开的会话 ${sessionId}`);
      } catch (e) {
        console.error(`关闭会话失败（可手动关）：${e?.message ?? e}`);
      }
    }
    return code;
  };

  if (!value || value.ok !== true) {
    console.error(`DRC 采集失败：${JSON.stringify(value?.error ?? value, null, 2)}`);
    console.error(`  会话 ${sessionId}${openedHere ? '（本命令打开）' : '（复用已有）'}`);
    return finish(3);
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(value, null, 1), 'utf8');

  if (a.json) {
    console.log(JSON.stringify({ out: outPath, totalCount: value.totalCount, byErrorType: value.byErrorType, byRule: value.byRule, byObjTypes: value.byObjTypes, samples: value.samples }, null, 2));
  } else {
    console.log(`DRC 已写出：${outPath}`);
    console.log(`  状态    ${value.drcState}`);
    console.log(`  总数    ${value.totalCount}`);
    console.log(`  判词    ${value.violations.length} 条`);
    console.log('\n按 errorType:');
    for (const [k, v] of Object.entries(value.byErrorType).sort((x, y) => y[1] - x[1])) {
      console.log(`  ${String(k).padEnd(28)} ${v}`);
    }
    console.log('\n按 规则 | errorType:');
    for (const [k, v] of Object.entries(value.byRule).sort((x, y) => y[1] - x[1]).slice(0, 14)) {
      console.log(`  ${String(k).padEnd(52)} ${v}`);
    }
    console.log('\n按 图元对:');
    for (const [k, v] of Object.entries(value.byObjTypes).sort((x, y) => y[1] - x[1]).slice(0, 10)) {
      console.log(`  ${String(k).padEnd(28)} ${v}`);
    }
    console.log('\n前 3 条原始样本:');
    for (const s of (value.samples ?? []).slice(0, 3)) {
      console.log('  ' + JSON.stringify(s));
    }
    for (const w of value.warnings ?? []) console.log('  warn: ' + w);
    if (openedHere && !a.close) {
      console.log(`\n提示：本命令打开的工程会话 ${sessionId} 还在，用完可关：`);
      console.log(`  lceda-pro session close --session ${sessionId} --destroy`);
    }
  }
  return finish(0);
}
