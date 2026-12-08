/**
 * 电气判词（一）：电源域之间的隔离距离与直连检测。
 *
 * 为什么这一类不能只靠 DRC：
 *   DRC 的间距规则是"全局一个数"（例如走线-走线 0.102 mm）。
 *   但一次侧与二次侧之间的要求可能是 4 mm、甚至要开槽。这个"要求"不来自几何，
 *   而来自**安规与电压**，引擎不知道你的域怎么划分。
 *
 * 本模块的输入是显式的：哪些网络属于哪个域、域间要求多少距离。
 * 这个输入必须由人（或上层 AI 从原理图推断）给出——工具不猜，也不假装知道。
 *
 * 判定：
 *   1) 跨域直连：两个不同域的网络在铜上连成了同一个连通体 → real-short
 *   2) 隔离不足：两个不同域之间的最近铜间距 < 要求值 → real-clearance
 */

import { realizePrim, shapeDist } from './shapes.js';
import { UniformGrid, suggestCellSize } from '../geom/grid.js';

/**
 * @typedef {Object} ElecConfig
 * @property {Record<string, string[]>} domains  域 → 网络名列表（支持末尾 * 通配）
 * @property {{between: [string, string], requiredMm: number, note?: string}[]} isolation
 */

/**
 * 网络是否属于域（支持前缀通配，如 "GND*"）。
 * @param {string} net
 * @param {string[]} patterns
 */
export function netMatches(net, patterns) {
  for (const p of patterns) {
    if (p.endsWith('*')) {
      if (net.startsWith(p.slice(0, -1))) return true;
    } else if (net === p) return true;
  }
  return false;
}

/**
 * @param {any} ir
 * @param {ElecConfig} cfg
 * @param {{domainA?:string, domainB?:string}} [opts]
 */
export function checkIsolation(ir, cfg, opts = {}) {
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  /** @type {Map<string, {prim:any, shapes:any[], layers:number[], bbox:any}[]>} */
  const byDomain = new Map();
  const domainOf = new Map();
  for (const [d, patterns] of Object.entries(cfg.domains ?? {})) {
    domainOf.set(d, patterns);
    byDomain.set(d, []);
  }

  /** 网络 → 域（一个网络只归属第一个匹配的域；多归属会明确报出来） */
  const netDomain = new Map();
  const multiDomain = [];
  for (const p of ir.prims ?? []) {
    const net = p.net ?? '';
    if (!net) continue;
    const hits = [...domainOf.entries()].filter(([, pats]) => netMatches(net, pats)).map(([d]) => d);
    if (!hits.length) continue;
    if (hits.length > 1) {
      if (!multiDomain.some((m) => m.net === net)) multiDomain.push({ net, domains: hits });
    }
    const d = hits[0];
    netDomain.set(net, d);
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) continue;
    let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const s of r.shapes) {
      bb.minX = Math.min(bb.minX, s.bbox.minX); bb.minY = Math.min(bb.minY, s.bbox.minY);
      bb.maxX = Math.max(bb.maxX, s.bbox.maxX); bb.maxY = Math.max(bb.maxY, s.bbox.maxY);
    }
    byDomain.get(d).push({ prim: p, shapes: r.shapes, layers: r.layers, bbox: bb });
  }

  const results = [];
  const wanted = opts.domainA && opts.domainB ? [[opts.domainA, opts.domainB]] : null;
  const pairs = wanted ?? (cfg.isolation ?? []).map((x) => [x.between[0], x.between[1]]);

  for (const [da, db] of pairs) {
    const A = byDomain.get(da) ?? [];
    const B = byDomain.get(db) ?? [];
    const rule = (cfg.isolation ?? []).find(
      (x) => (x.between[0] === da && x.between[1] === db) || (x.between[0] === db && x.between[1] === da),
    );
    const requiredMm = rule?.requiredMm ?? null;

    const res = {
      domains: [da, db],
      countA: A.length,
      countB: B.length,
      requiredMm,
      minDistanceMm: null,
      where: null,
      layers: [],
      breaches: [],
      note: rule?.note ?? '',
    };

    if (!A.length || !B.length) {
      res.error = `域内没有可用铜：${da}=${A.length}, ${db}=${B.length}`;
      results.push(res);
      continue;
    }

    // 用网格查询"当前最优值附近"的候选，逐步收紧
    const boxes = B.map((e) => e.bbox);
    const grid = new UniformGrid(suggestCellSize(boxes, 2));
    B.forEach((e, i) => grid.insert(i, e.bbox));

    let best = { d: Infinity, a: null, b: null, layers: [] };

    for (const a of A) {
      const cand = grid.queryExpand(a.bbox, Math.min(best.d === Infinity ? 50 : best.d, 50));
      for (const bi of cand) {
        const b = B[bi];
        const sharedLayers = a.layers.filter((l) => b.layers.includes(l));
        if (!sharedLayers.length) continue;
        for (const s1 of a.shapes) {
          for (const s2 of b.shapes) {
            const d = shapeDist(s1, s2);
            if (d < best.d) {
              best = { d, a, b, layers: sharedLayers };
              if (d <= 0) break;
            }
          }
          if (best.d <= 0) break;
        }
      }
    }

    if (!Number.isFinite(best.d)) {
      res.error = '两个域之间没有同层铜，无法计算隔离距离';
      results.push(res);
      continue;
    }

    res.minDistanceMm = +best.d.toFixed(4);
    res.where = {
      x: +((best.a.bbox.minX + best.a.bbox.maxX) / 2).toFixed(4),
      y: +((best.a.bbox.minY + best.a.bbox.maxY) / 2).toFixed(4),
    };
    res.layers = best.layers;
    res.primA = { uid: best.a.prim.uid, kind: best.a.prim.kind, net: best.a.prim.net };
    res.primB = { uid: best.b.prim.uid, kind: best.b.prim.kind, net: best.b.prim.net };

    if (best.d <= 0) {
      res.verdict = 'shorted';
      res.evidence = `${res.primA.net} 与 ${res.primB.net} 在层 ${best.layers.join(',')} 上铜已接触（净间距 ${res.minDistanceMm} mm），域隔离失效`;
    } else if (requiredMm !== null && best.d < requiredMm) {
      res.verdict = 'breach';
      res.evidence = `最近铜间距 ${res.minDistanceMm} mm < 要求 ${requiredMm} mm（${res.primA.net} ↔ ${res.primB.net}）`;
    } else if (requiredMm === null) {
      res.verdict = 'unknown';
      res.evidence = `最近铜间距 ${res.minDistanceMm} mm，但未给出该域对的要求值，无法裁定`;
    } else {
      res.verdict = 'pass';
      res.evidence = `最近铜间距 ${res.minDistanceMm} mm ≥ 要求 ${requiredMm} mm`;
    }
    results.push(res);
  }

  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    domains: Object.fromEntries([...byDomain.entries()].map(([d, list]) => [d, list.length])),
    multiDomainNets: multiDomain,
    isolation: results,
    breaches: results.filter((r) => r.verdict === 'shorted' || r.verdict === 'breach').length,
    assumptions: [
      '域划分与域间要求距离由配置显式给出，工具不自动推断',
      '距离按"铜到铜的净间距"计算，未计入开槽（槽宽视为空气间距）',
      '同一网络若匹配多个域，只归入第一个并在 multiDomainNets 里报出来',
    ],
  };
}