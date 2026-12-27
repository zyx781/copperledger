/**
 * `copperledger cases` —— 跑仓库内的全部案例，并对照 case.json 里的期望值。
 *
 * 这是给评委的"一条命令看全部"：不需要任何 EDA 会话、不需要自备工程，
 * 仓库自带板级 IR、可用的 DRC 报告和合成工程。
 *
 * 用法：
 *   copperledger cases [--dir cases] [--json] [-v]
 *
 * 退出码：任一案例不符合期望即返回 1。
 */

import { pendingCount } from '../verdict/categories.js';
import { readFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { classifyViolations } from '../verdict/classify.js';
import { validateDrcInput } from '../verdict/inputs.js';
import { regress } from '../verdict/regress.js';
import { checkIsolation } from '../verdict/elec.js';
import { checkCurrent } from '../verdict/current.js';
import { buildConnectivity } from '../verdict/connect.js';
import { mechanismFamily } from '../verdict/gapmech.js';
import { parseGerber } from '../gerber/parse.js';
import { summarizeGerber } from '../gerber/measure.js';
import { reconcile } from '../gerber/reconcile.js';
import { readGerberSource } from './reconcile.js';
import { cmdSchematic } from './schematic.js';
import { readArgs } from './args.js';

/** 本命令认识的参数（`args.js` 白名单） */
const SPEC = {
  bool: ['--json', '-v'],
  value: ['--dir'],
};
const USAGE = 'copperledger cases [--dir cases] [--json] [-v]';

/** @param {string} p */
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/**
 * 在报告里找与给定位点最接近的判词。
 * @param {any[]} items
 * @param {{x:number,y:number}} pos
 */
function nearest(items, pos) {
  let best = null;
  for (const it of items) {
    const p = it.positionMm ?? { x: 0, y: 0 };
    const d = Math.hypot(p.x - pos.x, p.y - pos.y);
    if (!best || d < best.d) best = { d, item: it };
  }
  return best;
}

/**
 * 原理图 ↔ PCB 案例（`inputs.project` + `schematic.expect`）。
 *
 * 走**真的 CLI**（`cmdSchematic --json --out`）而不是直接调内部函数：
 * 案例要守的是"用户敲下去得到什么"，绕过 CLI 就等于放过出口层。
 * 控制台输出临时静音，JSON 从临时文件读回来（免得解析 stdout）。
 *
 * @param {string} dir 案例目录
 * @param {any} meta case.json
 * @returns {{checks:any[], exitCode:number, out:any|null, error:string|null}}
 */
function runSchematicCase(dir, meta) {
  const checks = [];
  const projPath = join(dir, String(meta.inputs.project));
  const outPath = join(tmpdir(), `cl-case-${process.pid}-${meta.name}.json`);
  const log = console.log;
  const err = console.error;
  let exitCode = null;
  let out = null;
  let error = null;
  console.log = () => {};
  console.error = () => {};
  try {
    exitCode = cmdSchematic([projPath, '--out', outPath, '--json']);
    if (existsSync(outPath)) out = readJson(outPath);
  } catch (e) {
    error = String(e?.message ?? e);
  } finally {
    console.log = log;
    console.error = err;
    try { rmSync(outPath, { force: true }); } catch { /* 清理失败不影响判定 */ }
  }
  if (error || !out) {
    checks.push({ name: '原理图通道', ok: false, detail: error ? `抛错：${error}` : '没有产出 JSON' });
    return { checks, exitCode, out, error };
  }

  const exp = meta.schematic?.expect ?? {};
  const eq = (name, want, got) => checks.push({ name, ok: want === got, detail: `期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}` });
  if ('exitCode' in exp) eq('退出码', exp.exitCode, exitCode);
  if ('designators' in exp) eq('位号结论', exp.designators, out.verdict);
  if ('missingInPcb' in exp) eq('原理图有 PCB 无', exp.missingInPcb.join(','), (out.missingInPcb ?? []).join(','));
  if ('missingInSch' in exp) eq('PCB 有原理图无', exp.missingInSch.join(','), (out.missingInSch ?? []).join(','));
  const p = out.pins ?? {};
  if ('pins' in exp) eq('引脚编号结论', exp.pins, p.verdict);
  if ('pinsCompared' in exp) eq('引脚编号比较数', exp.pinsCompared, p.compared);
  const n = out.nets ?? {};
  if ('nets' in exp) eq('引脚网络结论', exp.nets, n.verdict);
  if ('netsCompared' in exp) eq('引脚网络比较数', exp.netsCompared, n.compared);
  if ('netsMismatch' in exp) eq('引脚网络分歧数', exp.netsMismatch, n.mismatch);
  if ('unnamed' in exp) eq('未命名引脚', exp.unnamed, n.unnamed);
  if ('unattached' in exp) eq('未接导线引脚', exp.unattached, n.unattached);
  if ('renamePairs' in exp) eq('改名配对组数', exp.renamePairs, n.renamePairTotal);
  if ('renameOneToOne' in exp) eq('一边倒配对数', exp.renameOneToOne, n.renameOneToOne);
  const c = out.connectivity ?? {};
  if ('conn' in exp) eq('网络划分结论', exp.conn, c.verdict);
  if ('connCompared' in exp) eq('划分比较引脚数', exp.connCompared, c.compared);
  if ('schNets' in exp) eq('原理图网络数', exp.schNets, c.schNets);
  if ('pcbNets' in exp) eq('PCB 网络数', exp.pcbNets, c.pcbNets);
  if ('splitKinds' in exp) {
    for (const [k, want] of Object.entries(exp.splitKinds)) {
      eq(`分裂归因 ${k}`, want, (c.splitKinds ?? {})[k] ?? 0);
    }
  }
  return { checks, exitCode, out, error };
}

/** 点到线段的距离（案例里判断判词是否属于某条植入走线） */
function pointSegDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1; const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * 植入条目对应的线段（`pair` 两条平行线，`collinear` 两段共线，
 * `via` 过孔中心 + 没够到它的那段走线，`netlist` 只是焊盘中心一个点）。
 *
 * `via` 的中心用退化线段（起终点同点）表示：判定"邻域"时按点到线段距离算，
 * 退化段恰好退化成点到点距离——引擎的 No Connection 判词就落在过孔上。
 */
function seedSegments(m) {
  const [xa, xb] = m.xRangeMm ?? [0, 0];
  if (m.kind === 'pair') {
    return [
      { x1: xa, y1: m.yAMm, x2: xb, y2: m.yAMm },
      { x1: xa, y1: m.yBMm, x2: xb, y2: m.yBMm },
    ];
  }
  if (m.kind === 'via') {
    const c = m.centerMm ?? { x: xa, y: m.yAMm };
    return [
      { x1: c.x, y1: c.y, x2: c.x, y2: c.y },
      { x1: c.x + (m.centerGapMm ?? 0), y1: c.y, x2: xb, y2: c.y },
    ];
  }
  if (m.kind === 'netlist') {
    const c = m.centerMm ?? { x: xa, y: m.yAMm };
    return [{ x1: c.x, y1: c.y, x2: c.x, y2: c.y }];
  }
  const gap = m.gapMm ?? 0;
  const len = (xb - xa - gap) / 2;
  return [
    { x1: xa, y1: m.yAMm, x2: xa + len, y2: m.yAMm },
    { x1: xa + len + gap, y1: m.yAMm, x2: xb, y2: m.yAMm },
  ];
}

/**
 * 判词是否"属于"这条植入几何：判词位置到任一线段的距离 ≤ tol。
 * 引擎给的 position 常常落在走线**端点**（不是配对中点），所以必须按线段距离判，
 * 按"中心点 ± tol"会把端点位置算成 4 mm 外（第一版就这么误判了 5 条）。
 */
function nearSeed(item, segs, tolMm) {
  const p = item?.positionMm;
  if (!p) return false;
  return segs.some((s) => pointSegDist(p.x, p.y, s.x1, s.y1, s.x2, s.y2) <= tolMm);
}

/** 用户指定的目录或本地案例库优先。只有未指定且本地不存在时才用随包案例。 */
export function resolveCasesDir(dir) {
  if (dir !== undefined) return resolve(String(dir));
  const local = resolve('cases');
  return existsSync(local) ? local : fileURLToPath(new URL('../../cases', import.meta.url));
}

/**
 * 跑全部案例，返回结构化结果（不打印）。
 *
 * 抽出来是为了让 `site` 命令复用同一份判定——网页上的断言通过数
 * 必须和命令行跑出来的是同一个数，不能在网页里另算一套。
 *
 * @param {{dir?:string}} [opts]
 * @returns {{root:string, results:any[], reports:Record<string,any>, allOk:boolean, passed:number, total:number}}
 */
export function evaluateCases(opts = {}) {
  const root = resolveCasesDir(opts.dir);
  if (!existsSync(root)) throw new Error(`案例目录不存在：${root}`);

  const dirs = readdirSync(root)
    .map((n) => join(root, n))
    .filter((p) => {
      try { return statSync(p).isDirectory() && existsSync(join(p, 'case.json')); } catch { return false; }
    })
    .sort();

  if (!dirs.length) throw new Error(`在 ${root} 下没找到任何 case.json`);

  const results = [];
  /** @type {Record<string, any>} */
  const reports = {};

  const cases = dirs.map(dir => ({ dir, meta: readJson(join(dir, 'case.json')) }));
  // 指定连通预期的跨案例对照需要两块板的报告，独立于各案例自身的断言。
  const connForRegress = new Set();
  for (const { meta } of cases) {
    if (meta.regressBefore && meta.regressExpect?.connectivity) {
      connForRegress.add(meta.regressBefore);
      connForRegress.add(meta.name);
    }
  }

  for (const { dir, meta } of cases) {
    const checks = [];

    // 原理图 ↔ PCB 案例：输入是工程文件（`.epro2`），不经过 IR/DRC 那两条通道
    if (meta.inputs?.project) {
      const sc = runSchematicCase(dir, meta);
      checks.push(...sc.checks);
      results.push({ name: meta.name, title: meta.title, ok: sc.checks.every((c) => c.ok), checks, exitCode: sc.exitCode });
      continue;
    }

    const irPath = join(dir, meta.inputs?.ir ?? 'ir.json');
    const drcPath = join(dir, meta.inputs?.drc ?? 'drc.json');

    if (!existsSync(irPath)) {
      results.push({ name: meta.name, ok: false, checks: [{ name: '输入文件', ok: false, detail: `缺少 ${irPath}` }] });
      continue;
    }

    const ir = readJson(irPath);
    // DRC 通道是可选的：离线通道（copperledger import）不产生 DRC 判词，
    // 这类案例只做连通 / 电气 / 载流 / 结构核对，不能假装有 DRC。
    const hasDrc = existsSync(drcPath) && meta.inputs?.drc !== null;
    let report = null;
    if (hasDrc) {
      const drc = readJson(drcPath);
      const issues = validateDrcInput(drc, ir);
      if (issues.length) throw new Error(`${meta.name} DRC 输入无效，${issues[0]}`);
      report = classifyViolations(ir, drc);
      reports[meta.name] = report;
    }

    const exp = meta.expected ?? {};

    // 受控植入案例（`seed.file` + `seed.expect`）：按植入清单逐条核对
    //   正例：该条附近必须出现**指定类别**的判词；
    //   负例（`cls: 'ok'`）：该条附近必须**没有**几何判词（连通性那类不看，它由 conn 层负责）。
    // 为什么按"邻域 + 类别"而不是按 uid：案例要守的是"判定层认不认得出这类几何"，
    // uid 会随导出顺序变，越界断言会把案例变成脆皮。
    if (meta.seed?.file) {
      const seedPath = join(dir, String(meta.seed.file));
      if (!existsSync(seedPath)) {
        checks.push({ name: '植入清单', ok: false, detail: `缺少 ${seedPath}` });
      } else {
        const seed = readJson(seedPath);
        const expect = meta.seed.expect ?? {};
        for (const m of seed.manifest ?? []) {
          const want = expect[m.name];
          if (!want) continue;
          const tolMm = want.tolMm ?? 1.0;
          const segs = seedSegments(m);
          const near = (report?.items ?? []).filter((i) => nearSeed(i, segs, tolMm));
          const geometric = near.filter((i) => i.cls !== 'connectivity' && i.cls !== 'netlist-mismatch' && i.cls !== 'constraint-review');
          if (want.cls === 'any') {
            // 只要求"邻域里有判词"，不锁定类别（用于"改动本身不产生几何缺陷、但引擎会报一条全局
            // Netlist Error"这类非几何植入：类别由 expected.counts 全局断言，位置断言无意义）。
            const min = want.min ?? 1;
            checks.push({
              name: `植入 ${m.name} 有判词（≥${min}）`,
              ok: near.length >= min,
              detail: near.length ? `命中 ${near.length} 条：${[...new Set(near.map((i) => i.cls))].join(',')}` : '邻域内没有判词',
            });
          } else if (want.cls === 'ok') {
            checks.push({
              name: `植入 ${m.name} 不误报`,
              ok: geometric.length === 0,
              detail: geometric.length ? `误报：${geometric.map((i) => i.cls).join(',')}` : '无几何判词',
            });
          } else {
            const hit = near.filter((i) => i.cls === want.cls);
            checks.push({
              name: `植入 ${m.name} → ${want.cls}`,
              ok: hit.length > 0,
              detail: hit.length
                ? `命中 ${hit.length} 条（实测 ${hit[0].measuredMm ?? '?'} mm）`
                : `邻域内是 ${near.map((i) => i.cls).join(',') || '无判词'}`,
            });
          }
        }
        // 植入案例的硬要求：不许把没解释的东西算进来（除非 expect 显式允许）
        if (Number.isFinite(meta.seed.maxUnexplained)) {
          const got = pendingCount(report?.counts);
          checks.push({
            name: '未裁定条数上限',
            ok: got <= meta.seed.maxUnexplained,
            detail: `期望 ≤${meta.seed.maxUnexplained}，实际 ${got}`,
          });
        }
      }
    }

    // 0) 结构核对：图元构成（离线通道没有 DRC，至少要能核对"读到的东西对不对"）
    for (const [kind, want] of Object.entries(exp.byKind ?? {})) {
      const got = ir.prims.filter((p) => p.kind === kind).length;
      checks.push({ name: `图元 ${kind}`, ok: got === want, detail: `期望 ${want}，实际 ${got}` });
    }
    if (typeof exp.prims === 'number') {
      checks.push({ name: '图元总数', ok: ir.prims.length === exp.prims, detail: `期望 ${exp.prims}，实际 ${ir.prims.length}` });
    }
    for (const [k, want] of Object.entries(exp.exportMeta ?? {})) {
      const got = k.split('.').reduce((o, key) => (o == null ? o : o[key]), ir.exportMeta ?? {});
      checks.push({ name: `导出元数据 ${k}`, ok: got === want, detail: `期望 ${want}，实际 ${got}` });
    }

    // 1) 引擎判词数
    if (hasDrc && typeof exp.engineViolations === 'number') {
      const got = (readJson(drcPath).violations ?? []).length;
      checks.push({
        name: '引擎判词数', ok: got === exp.engineViolations,
        detail: `期望 ${exp.engineViolations}，实际 ${got}`,
      });
    }

    // 2) 各分类计数
    for (const [cls, want] of Object.entries(exp.counts ?? {})) {
      const got = report ? (report.counts[cls] ?? 0) : 0;
      checks.push({ name: `计数 ${cls}`, ok: got === want, detail: `期望 ${want}，实际 ${got}` });
    }

    // 3) 真实违规总数
    if (hasDrc && typeof exp.realCount === 'number') {
      checks.push({
        name: '真实违规数', ok: report.realCount === exp.realCount,
        detail: `期望 ${exp.realCount}，实际 ${report.realCount}`,
      });
    }

    // 4) 必须找到的缺陷
    const tol = exp.toleranceMm ?? 0.05;
    for (const mf of exp.mustFind ?? []) {
      if (!report) {
        checks.push({ name: `应检出 ${mf.id}`, ok: false, detail: '没有 DRC 通道，无法核对' });
        continue;
      }
      const hit = nearest(report.items.filter((i) => i.cls === mf.cls), mf.position);
      const okPos = !!hit && hit.d <= tol;
      const nets = hit ? [hit.item.primA?.net ?? '', hit.item.primB?.net ?? ''] : [];
      const okNets = !mf.nets || mf.nets.every((n) => nets.includes(n));
      checks.push({
        name: `应检出 ${mf.id}`,
        ok: okPos && okNets,
        detail: hit && okPos
          ? `${mf.cls} @${hit.item.positionMm.x},${hit.item.positionMm.y}（偏差 ${hit.d.toFixed(3)}mm）  ${nets.join(' × ')}`
          : `未在 ${mf.position.x},${mf.position.y} 附近找到 ${mf.cls}（最近 ${hit ? hit.d.toFixed(3) + 'mm' : '无'}）`,
      });
    }

    // 5) 不应该报的（负向断言）
    //
    // R15：旧版这里直接 push({ ok: true })——"不应误报"从来没被真的查过，
    // 于是把一条已知违规写进 mustNotReport，案例照样 exit 0，
    // 87 条断言里有几条是空头承诺谁也看不出来。
    // 现在必须给出坐标与类别，然后**真的去报告里找**；规格不全按失败处理（不许糊过去）。
    for (const mn of exp.mustNotReport ?? []) {
      const name = `不应误报 ${mn.id ?? '(未命名)'}`;
      const specIssues = [];
      if (!mn.position || !Number.isFinite(mn.position.x) || !Number.isFinite(mn.position.y)) specIssues.push('缺少 position{x,y}');
      if (!mn.cls) specIssues.push('缺少 cls');
      if (specIssues.length) {
        checks.push({ name, ok: false, detail: `负例规格不完整（${specIssues.join('、')}）：无法核对，按失败处理` });
        continue;
      }
      if (!report) {
        checks.push({ name, ok: false, detail: '没有 DRC 通道，无法核对负向断言' });
        continue;
      }
      const rTol = mn.toleranceMm ?? tol;
      const near = report.items.filter(
        (i) => Math.hypot(i.positionMm.x - mn.position.x, i.positionMm.y - mn.position.y) <= rTol,
      );
      const offending = near.filter((i) => i.cls === mn.cls);
      checks.push({
        name,
        ok: offending.length === 0,
        detail: offending.length
          ? `在 ${mn.position.x},${mn.position.y} ±${rTol}mm 内出现了 ${offending.length} 条 ${mn.cls}` +
            `（最近 ${offending[0].positionMm.x},${offending[0].positionMm.y}）——负向断言不成立`
          : `${mn.why ?? ''}（±${rTol}mm 内 0 条 ${mn.cls}）`,
      });
    }

    // 5b) 电气判词（可选）
    if (meta.elec) {
      const cfgPath = join(dir, meta.elec.config ?? 'elec.json');
      if (!existsSync(cfgPath)) {
        checks.push({ name: '电气配置', ok: false, detail: `缺少 ${cfgPath}` });
      } else {
        const cfg = readJson(cfgPath);
        const e = checkIsolation(ir, cfg);
        for (const pe of meta.elec.expect?.pairs ?? []) {
          const got = e.isolation.find(
            (r) => r.domains[0] === pe.domains[0] && r.domains[1] === pe.domains[1],
          ) ?? e.isolation.find(
            (r) => r.domains[1] === pe.domains[0] && r.domains[0] === pe.domains[1],
          );
          if (!got) {
            checks.push({ name: `电气 ${pe.domains.join('↔')}`, ok: false, detail: '未产出该域对结果' });
            continue;
          }
          const okVerdict = !pe.verdict || got.verdict === pe.verdict;
          checks.push({
            name: `电气 ${pe.domains.join('↔')} 结论`,
            ok: okVerdict,
            detail: `期望 ${pe.verdict}，实际 ${got.verdict}`,
          });
          if (typeof pe.minDistanceMm === 'number' && typeof got.minDistanceMm === 'number') {
            const tol = pe.toleranceMm ?? 0.01;
            const ok = Math.abs(got.minDistanceMm - pe.minDistanceMm) <= tol;
            checks.push({
              name: `电气 ${pe.domains.join('↔')} 距离`,
              ok,
              detail: `期望 ${pe.minDistanceMm}±${tol}，实际 ${got.minDistanceMm}`,
            });
          }
        }
        reports[`${meta.name}::elec`] = e;
      }
    }

    // 5c) 载流（可选）
    if (meta.current) {
      const cfgPath = join(dir, meta.current.config ?? 'current.json');
      if (!existsSync(cfgPath)) {
        checks.push({ name: '载流配置', ok: false, detail: `缺少 ${cfgPath}` });
      } else {
        const cfg = readJson(cfgPath);
        const r = checkCurrent(ir, cfg);
        for (const pe of meta.current.expect ?? []) {
          const got = r.results.find((x) => x.net === pe.net);
          if (!got) {
            checks.push({ name: `载流 ${pe.net}`, ok: false, detail: '未产出该网络结果' });
            continue;
          }
          if (pe.verdict) {
            checks.push({
              name: `载流 ${pe.net} 结论`, ok: got.verdict === pe.verdict,
              detail: `期望 ${pe.verdict}，实际 ${got.verdict}`,
            });
          }
          if (typeof pe.riseC === 'number') {
            const tol = pe.toleranceC ?? 0.01;
            const ok = typeof got.riseC === 'number' && Math.abs(got.riseC - pe.riseC) <= tol;
            checks.push({
              name: `载流 ${pe.net} 温升`, ok,
              detail: `期望 ${pe.riseC}±${tol}℃，实际 ${got.riseC}`,
            });
          }
        }
        reports[`${meta.name}::current`] = r;
      }
    }

    // 5d) 连通重建摘要（可选）
    if (meta.conn?.expect || meta.conn?.expectShortNets || meta.conn?.expectMechanisms || connForRegress.has(meta.name)) {
      const c = buildConnectivity(ir, {topN:Math.max(40,meta.conn?.expectShortNets?.length??0)});
      for (const [k, want] of Object.entries(meta.conn?.expect ?? {})) {
        const got = c.summary[k];
        checks.push({
          name: `连通 ${k}`, ok: got === want,
          detail: `期望 ${want}，实际 ${got}`,
        });
      }

      if (meta.conn?.expectShortNets) {
        // 比较完整集合，不能由另一处同数量的短路顶替受控植入。
        const normalize=sets=>sets.map(names=>JSON.stringify([...names].sort())).sort();
        const want=normalize(meta.conn.expectShortNets);
        const actual=normalize(c.shorts.map(t=>t.nets));
        checks.push({
          name:'连通短路网络',ok:c.summary.shorts===want.length && JSON.stringify(actual)===JSON.stringify(want),
          detail:`期望 ${want.join('、')}，实际 ${actual.join('、')||'无'}`,
        });
      }
      // 断口机制（gapmech）：植入的"过孔没连上"这类几何，只有机制名能说明"断在哪一环"。
      // 断言用 ≥ 而不是 ==：同一块板上本来就可能存在别的同机制断口，== 会把案例变成脆皮。
      // 期望里写**家族名**即可（`pour-unreached` 会把 `pour-unreached:pad` 一起算上）：
      // 子类是把分母切碎，门禁要看的是"这一类还认不认得出来"。
      for (const [k, want] of Object.entries(meta.conn?.expectMechanisms ?? {})) {
        const mech = c.summary.openMechanisms ?? {};
        const got = Object.entries(mech)
          .filter(([name]) => name === k || mechanismFamily(name) === k)
          .reduce((n, [, v]) => n + v, 0);
        checks.push({
          name: `连通机制 ${k}`, ok: got >= want,
          detail: `期望 ≥${want}，实际 ${got}（全部机制：${Object.entries(mech).map(([a, b]) => `${a}=${b}`).join(' ') || '无'}）`,
        });
      }
      reports[`${meta.name}::conn`] = c;
    }

    // 5e) 三源对账（可选）：拿真实 Gerber 与 IR 对
    if (meta.reconcile) {
      const gPath = join(dir, meta.reconcile.gerber ?? 'gerber.zip');
      if (!existsSync(gPath)) {
        checks.push({ name: '对账输入', ok: false, detail: `缺少 ${gPath}` });
      } else {
        const files = readGerberSource(gPath);
        const parsed = files.map((f) => {
          const g = parseGerber(f.text);
          return { name: f.name, summary: summarizeGerber(g), parsed: g };
        });
        const rep = reconcile(ir, parsed, meta.reconcile.opts ?? {});
        const exp2 = meta.reconcile.expect ?? {};
        if (exp2.verdict) {
          checks.push({
            name: '对账结论', ok: rep.verdict === exp2.verdict,
            detail: `期望 ${exp2.verdict}，实际 ${rep.verdict}（未通过 ${rep.failedCount} 项）`,
          });
        }
        if (typeof exp2.checks === 'number') {
          checks.push({
            name: '对账项数', ok: rep.checks.length === exp2.checks,
            detail: `期望 ${exp2.checks}，实际 ${rep.checks.length}`,
          });
        }
        if (typeof exp2.coverageMin === 'number') {
          const cov = rep.crossCheck?.coverage;
          const got = cov?.coverage ?? null;
          checks.push({
            name: '对账覆盖率下限',
            ok: typeof got === 'number' && got >= exp2.coverageMin,
            detail: got === null
              ? '没有覆盖率结果'
              : `期望 ≥${(exp2.coverageMin * 100).toFixed(1)}%，实际 ${(got * 100).toFixed(3)}%（${cov.irPrimsChecked} 图元 / ${cov.samples} 采样点，覆盖不足 ${cov.lowCoveragePrims} 个）`,
          });
        }
        for (const want of exp2.flashCounts ?? []) {
          const got = rep.layers.find((l) => l.layerId === want.layer);
          checks.push({
            name: `对账 flash 数（层 ${want.layer}）`,
            ok: !!got && got.gerber.flashes === want.flashes && got.ir.pads + got.ir.vias === want.flashes,
            detail: got
              ? `期望 Gerber=IR=${want.flashes}；实际 Gerber ${got.gerber.flashes} / IR ${got.ir.pads + got.ir.vias}`
              : `缺层 ${want.layer}`,
          });
        }
        reports[`${meta.name}::reconcile`] = rep;
      }
    }

    results.push({ name: meta.name, title: meta.title, ok: checks.every((c) => c.ok), checks });
  }

  // 6) 跨案例回归：本案例作为 after，regressBefore 指名的案例作为 before
  for (const { meta } of cases) {
    if (!meta.regressBefore) continue;
    const before = reports[meta.regressBefore];
    const after = reports[meta.name];
    if (!before || !after) {
      results.push({
        name: `${meta.name} ⇐ regress ⇐ ${meta.regressBefore}`,
        title: '跨案例回归对照',
        ok: false,
        checks: [{ name: '输入', ok: false, detail: `找不到案例 ${meta.regressBefore} 的判定报告` }],
      });
      continue;
    }
    const exp = meta.regressExpect ?? {};
    const r = exp.connectivity
      ? regress(before, after, reports[`${meta.regressBefore}::conn`], reports[`${meta.name}::conn`], { requireConn: true })
      : regress(before, after);
    const checks = [];
    if (typeof exp.fixed === 'number') {
      checks.push({ name: '回归 修好', ok: r.diff.fixed === exp.fixed, detail: `期望 ${exp.fixed}，实际 ${r.diff.fixed}` });
    }
    if (typeof exp.introduced === 'number') {
      checks.push({ name: '回归 新增', ok: r.diff.introduced === exp.introduced, detail: `期望 ${exp.introduced}，实际 ${r.diff.introduced}` });
    }
    if (typeof exp.unchanged === 'number') {
      checks.push({ name: '回归 未变', ok: r.diff.unchanged === exp.unchanged, detail: `期望 ${exp.unchanged}，实际 ${r.diff.unchanged}` });
    }
    if (exp.verdict) {
      checks.push({ name: '回归 结论', ok: r.verdict === exp.verdict, detail: `期望 ${exp.verdict}，实际 ${r.verdict}` });
    }
    for (const [field, [from, to]] of Object.entries(exp.connectivity ?? {})) {
      const change = r.connDiff?.[field];
      checks.push({
        name: `回归 连通 ${field}`,
        ok: !!change && change.before === from && change.after === to,
        detail: change ? `期望 ${from} → ${to}，实际 ${change.before} → ${change.after}` : '缺少连通对照',
      });
    }
    results.push({
      name: `${meta.name} ⇐ regress ⇐ ${meta.regressBefore}`,
      title: `跨案例回归对照（${r.scope.connectivity ? '判词 + 连通' : '仅判词'}）`,
      ok: checks.every((c) => c.ok),
      checks,
    });
  }

  const allOk = results.every((r) => r.ok);
  const total = results.reduce((n, r) => n + r.checks.length, 0);
  const passed = results.reduce((n, r) => n + r.checks.filter((c) => c.ok).length, 0);

  return { root, results, reports, allOk, passed, total };
}

/**
 * `copperledger cases` —— 打印案例结果，并用退出码表达结论。
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdCases(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'cases', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  let ev;
  try {
    ev = evaluateCases({ dir: a.dir ? String(a.dir) : undefined });
  } catch (e) {
    console.error(e?.message ?? e);
    return 2;
  }
  const { results, allOk, passed, total } = ev;

  if (a.json) {
    console.log(JSON.stringify({ ok: allOk, results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.title ? '  —  ' + r.title : ''}`);
      if (!r.ok || a.v) {
        for (const c of r.checks) {
          console.log(`        ${c.ok ? 'ok  ' : 'FAIL'} ${c.name.padEnd(22)} ${c.detail ?? ''}`);
        }
      }
    }
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 个案例通过；断言 ${passed}/${total}`);
  }

  return allOk ? 0 : 1;
}
