/**
 * `copperledger cases` —— 跑仓库内的全部案例，并对照 case.json 里的期望值。
 *
 * 这是给评委的"一条命令看全部"：不需要任何 EDA 会话、不需要自备工程，
 * 因为每个案例目录里都放着导出好的 ir.json + drc.json。
 *
 * 用法：
 *   copperledger cases [--dir cases] [--json] [-v]
 *
 * 退出码：任一案例不符合期望即返回 1。
 */

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { classifyViolations } from '../verdict/classify.js';
import { regress } from '../verdict/regress.js';
import { checkIsolation } from '../verdict/elec.js';
import { checkCurrent } from '../verdict/current.js';
import { buildConnectivity } from '../verdict/connect.js';
import { parseGerber } from '../gerber/parse.js';
import { summarizeGerber } from '../gerber/measure.js';
import { reconcile } from '../gerber/reconcile.js';
import { readGerberSource } from './reconcile.js';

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
 * @param {string[]} argv
 * @returns {number}
 */
/**
 * 跑全部案例，返回结构化结果（不打印）。
 *
 * 抽出来是为了让 `site` 命令复用同一份判定——网页上的"断言 88/88"
 * 必须和命令行跑出来的是同一个数，不能在网页里另算一套。
 *
 * @param {{dir?:string}} [opts]
 * @returns {{root:string, results:any[], reports:Record<string,any>, allOk:boolean, passed:number, total:number}}
 */
export function evaluateCases(opts = {}) {
  const a = { dir: opts.dir };
  const root = resolve(String(a.dir ?? 'cases'));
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

  for (const dir of dirs) {
    const meta = readJson(join(dir, 'case.json'));
    const irPath = join(dir, meta.inputs?.ir ?? 'ir.json');
    const drcPath = join(dir, meta.inputs?.drc ?? 'drc.json');
    const checks = [];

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
      report = classifyViolations(ir, drc);
      reports[meta.name] = report;
    }

    const exp = meta.expected ?? {};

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
    if (meta.conn?.expect) {
      const c = buildConnectivity(ir, {});
      for (const [k, want] of Object.entries(meta.conn.expect)) {
        const got = c.summary[k];
        checks.push({
          name: `连通 ${k}`, ok: got === want,
          detail: `期望 ${want}，实际 ${got}`,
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
  for (const dir of dirs) {
    const meta = readJson(join(dir, 'case.json'));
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
    const r = regress(before, after);
    const exp = meta.regressExpect ?? {};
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
    results.push({
      name: `${meta.name} ⇐ regress ⇐ ${meta.regressBefore}`,
      title: '跨案例回归对照（证明修复没引入新问题）',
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
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }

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