/**
 * 命令行入口。
 *
 * 设计约束（写进 README，也是本项目对"可复现"的承诺）：
 *  - 零运行时依赖、零构建步骤：clone 后 `node bin/copperledger.js` 即可运行
 *  - 所有判定类命令都支持 `--json` 输出，便于 CI 与二次开发
 *  - 判定类命令返回退出码：0 = 无真实违规，1 = 存在真实违规（门禁语义）
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { drcUnitsToMm, mmToDrcUnits, inferDrcBase, fmtMm } from '../ir/units.js';
import { runSelftest } from './selftest.js';
import { cmdIr } from './ir.js';
import { cmdConn } from './conn.js';
import { cmdDrcStats } from './drcstats.js';
import { cmdKeepout } from './keepout.js';
import { cmdDrc } from './drc.js';
import { cmdVerdict } from './verdict.js';
import { cmdRegress } from './regress.js';
import { cmdCases } from './cases.js';
import { cmdElec } from './elec.js';
import { cmdCurrent } from './current.js';
import { cmdReport } from './report.js';
import { cmdImport } from './import.js';
import { cmdReconcile } from './reconcile.js';
import { cmdSite } from './site.js';
import { cmdRepair } from './repair.js';
import { cmdPack, cmdVerify } from './pack.js';
import { cmdKicad } from './kicad.js';
import { cmdUi } from './ui.js';
import { cmdRules } from './rules.js';
import { cmdSchematic } from './schematic.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

/** 读取包版本。 */
function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** 命令表。status: 'ready' | 'planned' */
const COMMANDS = [
  { name: 'ir', status: 'ready', args: '[--session ID] [--open PATH] [--out F] [--project-wait MS]', desc: '导出规范化 IR（图元 + 网络 + 叠层 + 规则）' },
  { name: 'import', status: 'ready', args: '<工程.epro2> [--list] [--out F]', desc: '离线读工程导出包生成 IR（不装编辑器、CI 可跑）' },
  { name: 'drc', status: 'ready', args: '[--session ID] [--open PATH] [--out F] [--project-wait MS]', desc: '采集 DRC 原始判词与规则表（不解释）' },
  { name: 'conn', status: 'ready', args: '<ir.json> [--out F] [--full] [--nc-review F]', desc: '从铜几何独立重建连通性，与声明网表比对' },
  { name: 'keepout', status: 'ready', args: '<ir.json> [--step 0.05] [--out F]', desc: '禁布区检查：铜有没有落在"禁止铺铜"区域里' },
  { name: 'verdict', status: 'ready', args: '<ir.json> --drc drc.json [--fail-on real]', desc: '判词归因与豁免，可作 CI 门禁' },
  { name: 'drcstats', status: 'ready', args: '<ir.json> --drc drc.json [--grid 10] [--top 10]', desc: 'DRC 判词的量化画像：构成 / 余量分档 / 空间热点' },
  { name: 'units', status: 'ready', args: '[--drc N] [--mm N] [--check]', desc: 'DRC 报告值的单位归一化 + 换算回归自检（不检测版本漂移）' },
  { name: 'elec', status: 'ready', args: '<ir.json> --config elec.json', desc: '电源域隔离距离与跨域直连检测' },
  { name: 'current', status: 'ready', args: '<ir.json> --config cur.json', desc: '载流能力（IPC-2221 温升估算）' },
  { name: 'report', status: 'ready', args: '<ir.json> [--verdict V] [--conn C]', desc: '生成单文件 HTML 报告（可直接给评委看）' },
  { name: 'site', status: 'ready', args: '[--dir cases] [--out site]', desc: '把全部案例渲染成静态网页（总览 + 每案例一页）' },
  { name: 'ui', status: 'ready', args: '[--port 4318] [--open] [--clean] [--dir cases]', desc: '启动本地判词工作台（选案例 / 上传板 / 点开证据 / 导出）' },
  { name: 'rules', status: 'ready', args: '<drc.json> [--fail-on unsafe]', desc: '规则自洽：要求间距与铺铜回退量对不上时的"假豁免窗口"' },
  { name: 'schematic', status: 'ready', args: '<工程.epro2> [--doc UUID] [--fail-on mismatch]', desc: '原理图 ↔ PCB 一致性（位号 / 引脚编号 / 引脚网络 / 划分）' },
  { name: 'repair', status: 'ready', args: '<ir.json> --drc drc.json [--apply patched.json]', desc: '对每条真实违规规划最小修复，并验证改完不更差' },
  { name: 'kicad', status: 'ready', args: '<board.kicad_pcb> [--out ir.json]', desc: 'KiCad 板文件转 IR（外部语料通道，拿设计网表当独立真值）' },
  { name: 'pack', status: 'ready', args: '<ir.json> --drc drc.json [--out evidence.json] [--with-repair]', desc: '打包可复算证据（输入 + 参数 + 算法版本 + 结论 + 逐条证据）' },
  { name: 'verify', status: 'ready', args: '<evidence.json> [--no-recompute]', desc: '校验证据包：完整性（SHA-256）与独立复算分开报告' },
  { name: 'cases', status: 'ready', args: '[--dir cases] [-v]', desc: '跑全部案例并对照期望值（不需要 EDA）' },
  { name: 'selftest', status: 'ready', args: '', desc: '几何与单位核心自检（不需要工程文件）' },
  { name: 'regress', status: 'ready', args: '--before A --after B', desc: '两版工程判词对照，证明修复未引入回归' },
  { name: 'reconcile', status: 'ready', args: '<ir.json> --gerber <zip|目录> [--nc-review F] [--bridge-review F] [--handoff F] [--responses F]', desc: '三源对账：声明意图 / 版图实物 / 制造输出' },
];

function pad(s, n) {
  const w = [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  return s + ' '.repeat(Math.max(0, n - w));
}

const STATUS_MARK = { ready: '✔', planned: '·' };

/** @param {string[]} argv */
function printHelp(argv) {
  const v = readVersion();
  console.log(`copperledger v${v} — 硬件工程可信判定与对账系统`);
  console.log('  判定 DRC 判词该信哪一条，并证明修复没有引入回归。\n');
  console.log('用法: copperledger <command> [options]\n');
  console.log('命令:');
  for (const c of COMMANDS) {
    console.log(`  ${STATUS_MARK[c.status]} ${pad(c.name, 12)}${pad(c.args, 40)}${c.desc}`);
  }
  console.log('\n  ✔ 已实现   · 计划中（见 docs/roadmap.md）');
  console.log('\n全局: --help  --version  --json');
  if (argv && argv.length) console.log(`\n未识别命令: ${argv.join(' ')}`);
}

/**
 * units 命令：把 DRC 报告值换算成 mm，并可用实测样本自检基准单位。
 * @param {string[]} argv
 */
function cmdUnits(argv) {
  const asJson = argv.includes('--json');
  const get = (flag) => {
    const i = argv.indexOf(flag);
    if (i < 0 || i + 1 >= argv.length) return null;
    const v = Number(argv[i + 1]);
    return Number.isFinite(v) ? v : null;
  };

  const out = {};
  const drc = get('--drc');
  const mm = get('--mm');
  if (drc !== null) out.drcToMm = Number(drcUnitsToMm(drc).toFixed(6));
  if (mm !== null) out.mmToDrc = Number(mmToDrcUnits(mm).toFixed(6));

  if (argv.includes('--check')) {
    // 四组历史实测数据点（docs/findings.md F1）
    //
    // 说清这个自检的边界（评审意见"单位自检是固定样本回归"）：
    // 它比对的是**硬编码样本**，证明"换算口径没变"，**不读当前客户端版本、也不做实时测量**。
    // 所以它不能兑现"版本变化自动报警"；真正的版本漂移检测需要重新采集样本，见 roadmap。
    const samples = [
      { reported: 0.40157, ruleMm: 0.10199878 },
      { reported: 0.59843, ruleMm: 0.15200122 },
      { reported: 1.0, ruleMm: 0.254 },
      { reported: 1.9685, ruleMm: 0.5 },
    ];
    const inf = inferDrcBase(samples);
    out.baseCheck = {
      kind: 'conversion-regression',
      scope: 'fixed-sample',
      liveCalibration: false,
      baseMm: Number(inf.baseMm.toFixed(9)),
      expectedMm: 0.254,
      maxRelError: Number(inf.maxRelError.toExponential(3)),
      ok: inf.ok,
      samples: samples.length,
    };
  }

  if (!Object.keys(out).length) {
    printHelp([]);
    return 0;
  }

  if (asJson) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    if (out.drcToMm !== undefined) console.log(`DRC 报告值 ${drc} → ${fmtMm(out.drcToMm)}`);
    if (out.mmToDrc !== undefined) console.log(`${mm} mm → DRC 报告值 ${out.mmToDrc}`);
    if (out.baseCheck) {
      const b = out.baseCheck;
      console.log(`\n换算回归自检（固定样本，不做实时测量）：推断 ${b.baseMm} mm（期望 ${b.expectedMm}），最大相对误差 ${b.maxRelError}`);
      console.log(`样本 ${b.samples} 组 → ${b.ok ? 'PASS：换算口径与既有结论一致' : 'FAIL：换算口径已变'}`);
      console.log('注意：本自检不读取当前客户端版本，因此不能替代"版本漂移报警"。');
    }
  }
  return 0;
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>|number} 退出码
 */
export async function main(argv) {
  if (!argv.length) {
    printHelp([]);
    return 0;
  }
  const [cmd, ...rest] = argv;

  switch (cmd) {
    case '-v':
    case '--version':
    case 'version':
      console.log(readVersion());
      return 0;
    case '-h':
    case '--help':
    case 'help':
      printHelp([]);
      return 0;
    case 'units':
      return cmdUnits(rest);
    case 'selftest':
      return runSelftest(rest);
    case 'ir':
      return cmdIr(rest);
    case 'conn':
      return cmdConn(rest);
    case 'keepout':
      return cmdKeepout(rest);
    case 'drc':
      return cmdDrc(rest);
    case 'verdict':
      return cmdVerdict(rest);
    case 'drcstats':
      return cmdDrcStats(rest);
    case 'regress':
      return cmdRegress(rest);
    case 'cases':
      return cmdCases(rest);
    case 'elec':
      return cmdElec(rest);
    case 'current':
      return cmdCurrent(rest);
    case 'report':
      return cmdReport(rest);
    case 'site':
      return cmdSite(rest);
    case 'ui':
      return cmdUi(rest);
    case 'rules':
      return cmdRules(rest);
    case 'schematic':
      return cmdSchematic(rest);
    case 'repair':
      return cmdRepair(rest);
    case 'kicad':
      return cmdKicad(rest);
    case 'pack':
      return cmdPack(rest);
    case 'verify':
      return cmdVerify(rest);
    case 'import':
      return cmdImport(rest);
    case 'reconcile':
      return cmdReconcile(rest);
    default:
      printHelp([cmd]);
      return 2;
  }
}