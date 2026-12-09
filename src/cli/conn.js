/**
 * `copperledger conn` —— 从铜几何独立重建连通性，并与声明网表比对。
 *
 * 只读：输入 ir.json，输出 conn.json。
 * 退出码：0 = 无短路、无悬空、无未连接；1 = 存在其中任一类（可用于 CI）。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildConnectivity } from '../verdict/connect.js';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdConn(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[k] = true;
    else { a[k] = next; i++; }
  }

  const inPath = String(a._[0] ?? a.in ?? 'ir.json');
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

  const t0 = Date.now();
  const report = buildConnectivity(ir, {
    topN: Number(a.top ?? 40),
    full: !!a.full,
  });
  const ms = Date.now() - t0;

  const outPath = a.out ? resolve(String(a.out)) : null;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 1), 'utf8');
  }

  if (a.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const s = report.summary;
    console.log(`连通重建：${report.project}（${ms} ms）`);
    console.log(`  图元      ${s.prims}（实化 ${s.realized}，未实化 ${s.unrealized}）`);
    console.log(`  连通体    ${s.components}`);
    console.log(`  具名网络  ${s.nets}`);
    console.log('');
    console.log(`  短路      ${s.shorts}`);
    console.log(`  未连接网络 ${s.openNets}`);
    console.log(`  悬空图元   ${s.floating}`);
    console.log(`  无名连通体 ${s.unnamedGroups}`);
    if (s.microgaps) {
      console.log(`  同网微缝隙 ${s.microgaps}（≤10µm：网表说连通、铜没连上，见 F52）`);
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
      console.log('\n未连接网络（同一网络被拆成多个连通体，按规模排序）:');
      for (const x of report.opens.slice(0, 12)) {
        const cs = x.components.map((c) => `${c.size}@${c.position.x},${c.position.y}`).join('  ');
        console.log(`  ${x.net.padEnd(14)} ${String(x.parts).padStart(3)} 段 / ${String(x.prims).padStart(4)} 图元   ${cs}`);
      }
      if (report.opens.length > 12) console.log(`  … 其余 ${report.opens.length - 12} 条见输出文件`);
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
  return bad > 0 ? 1 : 0;
}