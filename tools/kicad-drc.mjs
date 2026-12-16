#!/usr/bin/env node
/**
 * 拿 KiCad 自己的 DRC 当第二条尺子（`kicad-cli pcb drc`）。
 *
 * 为什么值得做：仓库里"间距规则"那条链一直只有我们自己一个实现。
 * KiCad 的 DRC 是同一份 `.kicad_pcb` 上的独立实现，它给出的判词可以逐对象对账：
 * 谁漏了、谁多了、哪些根本不在同一口径里。详见 src/evidence/drcCompare.js。
 *
 *   node tools/kicad-drc.mjs <board.kicad_pcb> [--required 0.2] [--json out.json]
 *                            [--severity all|error] [--keep-report] [--fail-on-mismatch]
 *
 * 退出码：
 *   0  对账跑完了（**不代表"通过"**，分歧数在输出里）
 *   1  加 --fail-on-mismatch 且存在"只有一方报"的对象对
 *   2  没有 kicad-cli / 没生成报告 —— 这是"**没检查**"，不是"通过"
 *
 * kicad-cli 的定位顺序：`$KICAD_CLI` → PATH → 各平台常见安装位置
 * （KiCad 的 Windows 安装包**不会**把 bin 加进 PATH，所以必须自己找）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { sweepClearance } from '../src/verdict/sweep.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { parseKiCadDrcReport } from '../src/evidence/kicadDrc.js';
import { compareWithKiCadDrc, summarizeComparison, DEFAULT_ASSUMED_CLEARANCE_MM } from '../src/evidence/drcCompare.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const board = args.find((a) => !a.startsWith('--') && !/^\d/.test(a));
const requiredMm = Number(argOf('--required') ?? DEFAULT_ASSUMED_CLEARANCE_MM);
const jsonOut = argOf('--json');
/** 复用别人（或上次）跑出来的报告：不装 KiCad 也能复算对账，评审可离线复核 */
const replayReport = argOf('--report');
const keepReport = args.includes('--keep-report');
const failOnMismatch = args.includes('--fail-on-mismatch');
const severity = argOf('--severity') ?? 'all';
if (!Number.isFinite(requiredMm) || requiredMm <= 0 || !['all','error'].includes(severity)) {
  console.error('要求值应为正数，严重级别仅支持 all 或 error');
  process.exit(2);
}

if (!board || !existsSync(board)) {
  console.error('用法: node tools/kicad-drc.mjs <board.kicad_pcb> [--required 0.2] [--json out.json]');
  console.error('      node tools/kicad-drc.mjs <board.kicad_pcb> --report <drc.json>   # 复用已有报告，不需要 kicad-cli');
  process.exit(2);
}

/* ── 找 kicad-cli ───────────────────────────────────────────── */
function findKiCadCli() {
  const fromEnv = process.env.KICAD_CLI;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : { bad: fromEnv };
  const exe = process.platform === 'win32' ? 'kicad-cli.exe' : 'kicad-cli';
  const known = process.platform === 'win32'
    // Windows：安装包不加 PATH，按年份目录从新到旧猜
    ? ['C:/Program Files/KiCad/10.0/bin', 'C:/Program Files/KiCad/9.0/bin',
      'C:/Program Files/KiCad/8.0/bin', 'C:/Program Files (x86)/KiCad/10.0/bin']
    : process.platform === 'darwin'
      ? ['/Applications/KiCad/KiCad.app/Contents/MacOS', '/usr/local/bin', '/opt/homebrew/bin']
      : ['/usr/bin', '/usr/local/bin', '/opt/kicad/bin'];
  const tried = [];
  for (const dir of known) {
    const p = join(dir, exe);
    tried.push(p);
    if (existsSync(p)) return p;
  }
  // 最后再问一次 PATH（stdout 收下，stderr 丢掉：`where` 找不到时会往 stderr 写噪音）
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [exe], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim().split(/\r?\n/)[0];
    if (out && existsSync(out)) return out;
  } catch { /* 没装就是没装 */ }
  return { notFound: tried };
}

const cli = replayReport ? '(replay)' : findKiCadCli();
if (!replayReport && typeof cli !== 'string') {
  console.error('找不到 kicad-cli。这是"**没检查**"，不是"通过"。');
  if (cli.bad) console.error(`  $KICAD_CLI 指向的路径不存在：${cli.bad}`);
  else console.error('  找过：\n' + cli.notFound.map((p) => `    ${p}`).join('\n'));
  console.error('  装 KiCad 8/9/10 即可（CLI 随安装包提供），或用 $KICAD_CLI 指定路径；');
  console.error('  也可以拿已有的报告离线复算：--report <drc.json>。');
  process.exit(2);
}

/* ── 跑 DRC（或用现成报告） ──────────────────────────────────── */
let cliOk = true;
let reportPath;
let tmp = null;
if (replayReport) {
  if (!existsSync(replayReport)) {
    console.error(`--report 指向的报告不存在：${replayReport}\n这是"**没检查**"，不是"通过"。`);
    process.exit(2);
  }
  reportPath = replayReport;
} else {
  tmp = mkdtempSync(join(tmpdir(), 'cl-kicad-drc-'));
  reportPath = join(tmp, basename(board).replace(/\.kicad_pcb$/, '') + '.drc.json');
  const cliArgs = ['pcb', 'drc', '--format', 'json', '--output', reportPath, '--units', 'mm'];
  if (severity === 'all') cliArgs.push('--severity-all');
  else cliArgs.push('--severity-error');
  cliArgs.push(board);
  try {
    execFileSync(cli, cliArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    // 不加 --exit-code-violations 时正常退出码是 0；非 0 要如实报出来，但先看有没有报告
    cliOk = false;
    console.error(`kicad-cli 退出码非 0：${e.status}`);
    if (e.stderr) console.error(String(e.stderr).trim().split(/\r?\n/).slice(-5).join('\n'));
  }
  if (!existsSync(reportPath)) {
    console.error(`kicad-cli 没有生成报告：${reportPath}\n这是"**没检查**"，不是"通过"。`);
    rmSync(tmp, { recursive: true, force: true });
    process.exit(2);
  }
}

const parsed = parseKiCadDrcReport(JSON.parse(readFileSync(reportPath, 'utf8')));
if (replayReport && (!parsed.source || basename(parsed.source.replaceAll('\\','/')) !== basename(board))) {
  console.error('回放报告的源文件名与当前板不符，不能进行同板对照');
  process.exit(2);
}

/* ── 我方结果 ───────────────────────────────────────────────── */
const { ir, stats } = kicadPcbToIr(readFileSync(board, 'utf8'), { project: basename(board, '.kicad_pcb') });
const sweep = sweepClearance(ir, { requiredByNetPair: new Map() }, { assumedRequiredMm: requiredMm });
const conn = buildConnectivity(ir, { topN: 999 });

const cmp = compareWithKiCadDrc(parsed, { sweep, conn, ir, assumedRequiredMm: requiredMm });

/* ── 输出 ───────────────────────────────────────────────────── */
console.log(`KiCad DRC 对账：${basename(board)}`);
console.log(`  kicad-cli    ${cli}`);
console.log(`  报告         KiCad ${parsed.kicadVersion || '?'}，单位 ${parsed.units}`
  + `，severity ${parsed.includedSeverities.join('/') || '?'}`
  + `，违例 ${parsed.violations.length} 条 / 未连接 ${parsed.unconnected.length} 条`);
console.log(`  我方         IR 图元 ${ir.prims.length}（焊盘 ${stats.padsModeled}/${stats.pads}）`
  + `，间距判词 接触 ${sweep.counts.contact} / 违规 ${sweep.counts.violation} / 未裁定 ${sweep.counts.unresolved}`);
if (parsed.unknown.length) console.log(`  报告里认不出的字段  ${parsed.unknown.join('；')}`);
for (const line of summarizeComparison(cmp)) console.log(`  ${line}`);
if (Object.keys(cmp.outOfScope).length) {
  console.log(`  不在对账口径内的 KiCad 判词  ${Object.entries(cmp.outOfScope).map(([k, n]) => `${k}×${n}`).join(' ')}`);
}
if (cmp.contact.onlyKiCad.length) {
  console.log('  只有 KiCad 报的接触对（我们漏了，**逐条要人看**）：');
  for (const o of cmp.contact.onlyKiCad.slice(0, 8)) console.log(`    ${o.type} ${o.key} ${o.description}`);
}
if (cmp.clearance.onlyOurs.length) {
  console.log(`  只有我们报的间距违规 ${cmp.clearance.onlyOurs.length} 对`
    + `（可能是误报，也可能是 KiCad 按网络类/排除项没查）——按 --required=${requiredMm} 口径`);
}
console.log('  假设：' + cmp.assumptions[0]);
if (cmp.unconnected.onlyKiCad.length) {
  console.log(`  只有 KiCad 判未连接的网络（前 10）：${cmp.unconnected.onlyKiCad.slice(0, 10).join(' ')}`);
}

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify({
    board, cli, requiredMm, stats, sweep: { counts: sweep.counts, stats: sweep.stats },
    conn: { summary: conn.summary }, cmp,
  }, null, 1), 'utf8');
  console.log(`  对账明细已写出：${jsonOut}`);
}

if (tmp && !keepReport) rmSync(tmp, { recursive: true, force: true });
else if (tmp) console.log(`  KiCad 原始报告保留在：${reportPath}`);

const mismatch = [cmp.contact,cmp.clearance].reduce((n,c)=>n+c.onlyKiCad.length+c.onlyOurs.length+
  c.ourWithoutUuid+c.kicadUnpaired,0);
if (!cliOk) process.exit(1);
if (failOnMismatch && mismatch > 0) {
  console.error(`两边的判词有 ${mismatch} 处不一致（--fail-on-mismatch）`);
  process.exit(1);
}
console.log('（对账跑完了。分歧数在上面——**不是"通过"**。）');
