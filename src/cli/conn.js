/**
 * `copperledger conn` —— 从铜几何独立重建连通性，并与声明网表比对。
 *
 * 只读：输入 ir.json，输出 conn.json。
 * 退出码：0 = 无短路、悬空、未连接或待核铜接触。1 = 发现上述任一项，报告仍可读取。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { applyNcReview, ncReviewNote } from './ncReview.js';
import { contactWarnings } from '../verdict/contactRisks.js';
import { buildConnectivity } from '../verdict/connect.js';
import { validateIR } from '../ir/schema.js';
import { irSource } from '../verdict/inputs.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const SPEC = {
  bool: ['--json', '--full'],
  value: ['--in', '--top', '--out', '--nc-review'],
};
const USAGE = 'copperledger conn <ir.json> [--out conn.json] [--full] [--top N] [--json] [--nc-review file.json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdConn(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'conn', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;

  const inPath = String(a._[0] ?? a.in ?? 'ir.json');
  if (!canWriteOutputs([inPath, a['nc-review']], a.out)) return 2;
  if (!/\.json$/i.test(inPath)) {
    console.error('用法: copperledger conn <ir.json> [--out conn.json] [--full] [--top N]');
    return 2;
  }

  let ir;
  try {
    ir = JSON.parse(readFileSync(resolve(inPath), 'utf8'));
  } catch (e) {
    console.error(`读不到 IR：${inPath}（${e.message}）`);
    return 2;
  }

  const issues = validateIR(ir);
  if (issues.length) {
    console.error('IR 校验失败，无法重建连通性。没进 IR，不是没有。');
    for (const issue of issues.slice(0, 20)) console.error(`  ${issue}`);
    return 2;
  }

  const t0 = Date.now();
  const report = buildConnectivity(ir, {
    topN: Number(a.top ?? 40),
    full: !!a.full,
  });
  const ms = Date.now() - t0;
  report.inputs = { ir: irSource(ir) };
  try {
    applyNcReview(ir,report,a['nc-review']);
  } catch (e) {
    console.error(e.message);
    return 2;
  }

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');
  }

  const risks=contactWarnings(report);
  if (a.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const s = report.summary;
    console.log(`连通重建：${report.project}（${ms} ms）`);
    console.log(`  图元      ${s.prims}（实化 ${s.realized}，未实化 ${s.unrealized}）`);
    console.log(`  连通体    ${s.components}`);
    console.log(`  具名网络  ${s.nets}`);
    console.log('');
    for (const note of risks) console.log('  需复核    '+note);
    console.log(`  短路      ${s.shorts}`);
    if (report.ncReview) console.log('  '+ncReviewNote(report.ncReview));
    const review=report.contactReview?.counts;
    if (review?.total) console.log(`  异网直接接触 ${review.total} 对，桥内 ${review.netTie}，桥外 ${review.tieNeighbor}，同脚号 NC ${review.ncPad}，无充分线索 ${review.unknown}。均未豁免。`);
    console.log(`  未连接网络 ${s.openNets}`);
    console.log(`  悬空图元   ${s.floating}`);
    console.log(`  无名连通体 ${s.unnamedGroups}`);
    if (s.microgaps) {
      console.log(`  同网微缝隙 ${s.microgaps}（≤10µm：网表说连通、铜没连上，见 F52）`);
    }
    if (s.openNets) {
      const g = s.openGaps ?? {};
      const order = ['microgap', 'missing-via', 'pad-unreached', 'near-miss', 'not-routed', 'contact-separated'];
      const label = {
        microgap: '微米级缝隙',
        'missing-via': '缺过孔',
        'pad-unreached': '走线没走到焊盘',
        'near-miss': '可疑间隙',
        'not-routed': '未布线',
        'contact-separated': '已接触却拆开(引擎缺陷)',
      };
      console.log(`  断网分类   ${order.filter((k) => g[k]).map((k) => `${label[k]} ${g[k]}`).join(' / ') || '—'}`);
    }

    if (report.microgaps?.length) {
      console.log('\n同网微缝隙（同一网络的两块铜只差几微米，DRC 不查同网间距 → 会一路绿灯到打样）:');
      for (const m of report.microgaps.slice(0, 12)) {
        console.log(
          `  ${m.net.padEnd(16)} ${String((m.gapMm * 1000).toFixed(3)).padStart(8)} µm  ` +
          `${m.a.kind}#${m.a.id} ↔ ${m.b.kind}#${m.b.id}   @ ${m.at.x},${m.at.y}`,
        );
      }
      if (report.microgaps.length > 12) console.log(`  … 其余 ${report.microgaps.length - 12} 条见输出文件`);
    }

    if (report.shorts.length) {
      console.log('\n短路（同一连通体内出现多个具名网络）:');
      for (const x of report.shorts.slice(0, 12)) {
        console.log(`  ${x.nets.join(' × ')}   @ ${x.position.x},${x.position.y}   图元 ${x.size}  ${JSON.stringify(x.kinds)}`);
      }
    }
    if (report.opens.length) {
      console.log('\n未连接网络（同一网络被拆成多个连通体，按规模排序；每条带断口诊断）:');
      const gapText = (g) => {
        if (!g) return '';
        const d = g.gapMm === null ? '同层无可比形状对' : `${g.gapMm} mm`;
        const x = g.verdict === 'missing-via' ? `（端点重合 ${g.crossLayerEndpointMm ?? '?'} mm，不同层）` : '';
        // 机制（F69）：同样一句"断开"，修法不同（拉端点 / 挪栅格 / 加一段铜 / 根本没布）
        const m = g.mechanism ? `  [${g.mechanism}]` : '';
        return `${String(g.verdict).padEnd(16)} ${d.padEnd(18)}${x}${m}`;
      };
      for (const x of report.opens.slice(0, 12)) {
        const cs = x.components.map((c) => `${c.size}@${c.position.x},${c.position.y}`).join('  ');
        // 修复方向（F71）：几何下界——挪多少、往哪挪。低于工艺可执行尺度的要标出来
        const fx = x.gap?.fix
          ? `  再挪 ${x.gap.fix.mm} mm（${x.gap.fix.from.x},${x.gap.fix.from.y} → ${x.gap.fix.toward.x},${x.gap.fix.toward.y}）`
            + (x.gap.fix.actionable ? '' : '·微缝')
          : '';
        console.log(`  ${x.net.padEnd(14)} ${String(x.parts).padStart(3)} 段 / ${String(x.prims).padStart(4)} 图元   `
          + `${gapText(x.gap)}${x.gap?.where ? `@ ${x.gap.where.x},${x.gap.where.y}  ` : ''}${cs}${fx}`);
        if (x.islandNote) console.log(`    ${x.islandNote}`);
      }
      if (report.opens.length > 12) console.log(`  … 其余 ${report.opens.length - 12} 条见输出文件`);
      console.log('  断口类别：microgap=铜只差几微米（打样即开路）/ missing-via=换层处少了过孔 /');
      console.log('            pad-unreached=走线没走到焊盘 / near-miss=可疑带需人工看 / not-routed=版图上没连');
      const mech = report.summary.openMechanisms ?? {};
      const mechList = Object.entries(mech).sort((a, b) => b[1] - a[1]);
      if (mechList.length) {
        console.log('  断口机制  ' + mechList.map(([k, v]) => `${k} ${v}`).join(' / '));
        console.log('            （track-endpoint=走线端点差一步没够到 / track-interior=走线从旁边路过 /'
          + ' split-pad=自定义焊盘内有分离铜块 /'
          + ' via-standoff=过孔没接触 / no-wire-on-net=整组只有焊盘 /');
        console.log('              route-break=走线中间断了一处 / track-via-gap=走线没够到过孔 /'
          + ' pour-unreached=铜皮没覆盖到（热焊盘辐条/边界被削） /');
        console.log('              pour-split=同网铜皮被切成两岛 / pour-antipad=同网铜皮把焊盘圈在洞里（辐条没连）/');
        console.log('              other:…=未分类且自述两侧种类）');
        console.log('            「再挪 X mm」是几何下界（不是改完就合规）；带 ·微缝 的 X < 0.05 mm，'
          + '低于工艺可执行尺度，更像铜皮数据自身的缝隙。');
      }
    }
    if (report.floating.length) {
      console.log('\n悬空图元（孤立单图元，非焊盘）:');
      for (const f of report.floating.slice(0, 12)) {
        console.log(`  ${String(f.kind).padEnd(6)} ${f.net.padEnd(14)} @ ${f.position.x},${f.position.y}`);
      }
    }
    if (report.unrealized.length) {
      console.log('\n未实化（不参与连通，仅供参考）:');
      for (const u of report.unrealized.slice(0, 8)) {
        console.log(`  uid ${String(u.uid).padEnd(5)} ${String(u.kind).padEnd(6)} ${u.reason}`);
      }
    }
    if (outPath) console.log(`\n输出：${outPath}`);
    console.log('\n假设（必须与结论一起读）:');
    for (const x of report.assumptions) console.log('  - ' + x);
  }

  const bad = report.summary.shorts + report.summary.openNets + report.summary.floating;
  return bad > 0 || risks.length ? 1 : 0;
}
