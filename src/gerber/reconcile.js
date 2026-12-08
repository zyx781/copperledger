/**
 * 三源对账：**网表声明 / 版图实物 / 制造输出**。
 *
 * 这是本项目名字里"对账"二字的落点。三份数据来自完全不同的地方：
 *
 *  1. 声明意图：PCB 文档里的焊盘→网络映射（离线通道的 `PAD_NET`，编辑器通道的 net 字段）
 *  2. 版图实物：IR 里的铜几何（走线 / 过孔 / 焊盘 / 覆铜填充）
 *  3. 制造输出：Gerber 里的铜（flash / draw / region）
 *
 * 三者本该是同一块铜的三种写法。任何两方对不上，都说明中间有一层撒了谎——
 * 可能是导出器漏了图元，可能是我的解析错了，也可能是设计里真有"图上没有、厂里会有"的铜。
 *
 * ## 本版能对什么、不能对什么（写清楚，不含糊）
 *
 * | 检查 | 严格程度 |
 * |---|---|
 * | 板框尺寸（Gerber .GKO ↔ IR outline） | 硬约束 |
 * | 每层铜的 bbox 包含关系 | 硬约束 |
 * | 焊盘+过孔数 ↔ Gerber flash 数 | 硬约束（编译器把每个 pad/via 都 flash 一次） |
 * | 走线面积 ↔ Gerber draw 面积 | 软对比（弧走线会被拆段、区域化，面积口径不同） |
 * | 覆铜面积 | **不可比**：编辑器通道的 IR 只有覆铜轮廓，Gerber 里是真实填充 |
 *
 * 软对比只报数、不下结论；硬约束不满足才判 `mismatch`。
 */

import { realizePrim } from '../verdict/shapes.js';
import { polyArea } from './measure.js';

/** Gerber 扩展名 → IR 层号（外层固定，内层用 .G<n>） */
export function layerOfFile(name) {
  const n = name.toUpperCase();
  if (n.endsWith('.GTL')) return 1;
  if (n.endsWith('.GBL')) return 2;
  if (n.endsWith('.GKO')) return 'outline';
  const m = /\.G(\d+)$/.exec(n);
  if (m) {
    const k = Number(m[1]);
    // 行业习惯：G1/G2 = 内层 1/2 → IR 的 15/16（与编辑器一致）
    return k >= 1 && k <= 30 ? 13 + k : null;
  }
  return null;
}

/**
 * IR 侧按层汇总面积与计数（与 Gerber 侧独立实现，互为印证）。
 * @param {any} ir
 */
export function summarizeIr(ir) {
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  /** @type {Map<number, any>} */
  const perLayer = new Map();
  const get = (id) => {
    if (!perLayer.has(id)) {
      perLayer.set(id, {
        pads: 0, vias: 0, tracks: 0, pours: 0,
        areaPadMm2: 0, areaViaMm2: 0, areaTrackMm2: 0, areaPourMm2: 0,
        bbox: null,
      });
    }
    return perLayer.get(id);
  };
  const extend = (box, pts) => {
    for (const p of pts) {
      if (!box.bbox) box.bbox = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
      else {
        if (p.x < box.bbox.minX) box.bbox.minX = p.x;
        if (p.x > box.bbox.maxX) box.bbox.maxX = p.x;
        if (p.y < box.bbox.minY) box.bbox.minY = p.y;
        if (p.y > box.bbox.maxY) box.bbox.maxY = p.y;
      }
    }
  };

  for (const p of ir.prims ?? []) {
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) continue;
    // 多层图元（插件焊盘/过孔）在每个铜层上都出现一次，与 Gerber 的 flash 行为一致
    for (const layerId of r.layers) {
      const box = get(layerId);
      let area = 0;
      const pts = [];
      for (const s of r.shapes) {
        if (s.type === 'circle') { area += Math.PI * s.r ** 2; pts.push(s.c); }
        else if (s.type === 'capsule') {
          const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
          area += s.r * 2 * len + Math.PI * s.r ** 2;
          pts.push(s.a, s.b);
        } else if (s.type === 'poly') { area += polyArea(s.pts); pts.push(...s.pts); }
        else if (s.type === 'region') {
          let a = 0;
          let shellPts = [];
          for (const sh of s.shells) { a += polyArea(sh); shellPts = shellPts.concat(sh); }
          for (const h of s.holes) a -= polyArea(h);
          area += a;
          pts.push(...shellPts);
        }
      }
      extend(box, pts);
      if (p.kind === 'pad') { box.pads++; box.areaPadMm2 += area; }
      else if (p.kind === 'via') { box.vias++; box.areaViaMm2 += area; }
      else if (p.kind === 'track') { box.tracks++; box.areaTrackMm2 += area; }
      else if (p.kind === 'pour') { box.pours++; box.areaPourMm2 += area; }
    }
  }
  for (const box of perLayer.values()) {
    for (const k of ['areaPadMm2', 'areaViaMm2', 'areaTrackMm2', 'areaPourMm2']) {
      box[k] = +box[k].toFixed(4);
    }
  }
  return perLayer;
}

/** 两个 bbox 的相对偏差（取宽高比值里较小的那个），以及"是否被包含" */
export function bboxCompare(inner, outer, tolMm) {
  if (!inner || !outer) return { contained: null, dw: null, dh: null };
  const contained =
    inner.minX >= outer.minX - tolMm && inner.maxX <= outer.maxX + tolMm &&
    inner.minY >= outer.minY - tolMm && inner.maxY <= outer.maxY + tolMm;
  return {
    contained,
    dw: +((inner.maxX - inner.minX) - (outer.maxX - outer.minX)).toFixed(4),
    dh: +((inner.maxY - inner.minY) - (outer.maxY - outer.minY)).toFixed(4),
  };
}

/**
 * 对账主函数。
 *
 * @param {any} ir
 * @param {{name:string, summary:any}[]} gerberLayers 已解析并汇总的 Gerber 层
 * @param {{tolMm?:number, areaTolRatio?:number}} [opts]
 */
export function reconcile(ir, gerberLayers, opts = {}) {
  const tolMm = opts.tolMm ?? 0.5;
  const areaTol = opts.areaTolRatio ?? 0.05;
  const irByLayer = summarizeIr(ir);
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  /** @type {any[]} */
  const layers = [];
  const checks = [];

  const outlineGerber = gerberLayers.find((g) => layerOfFile(g.name) === 'outline');
  const irOutlineBox = ir.outline?.poly?.length
    ? ir.outline.poly.reduce((b, p) => (b
      ? { minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }
      : { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }), null)
    : null;
  if (outlineGerber) {
    const cmp = bboxCompare(outlineGerber.summary.bbox, irOutlineBox, tolMm);
    checks.push({
      name: '板框尺寸（Gerber .GKO ↔ IR outline）',
      ok: cmp.contained !== false,
      detail: `Gerber ${fmtBox(outlineGerber.summary.bbox)} vs IR ${fmtBox(irOutlineBox)}；Δ宽 ${cmp.dw} Δ高 ${cmp.dh} mm`,
    });
  } else {
    checks.push({ name: '板框尺寸', ok: false, detail: 'Gerber 里没有 .GKO 板框文件' });
  }

  for (const g of gerberLayers) {
    const layerId = layerOfFile(g.name);
    if (layerId === null || layerId === 'outline') continue;
    const box = irByLayer.get(layerId) ?? { pads: 0, vias: 0, tracks: 0, pours: 0, areaPadMm2: 0, areaViaMm2: 0, areaTrackMm2: 0, areaPourMm2: 0, bbox: null };
    const s = g.summary;

    const flashWant = box.pads + box.vias;
    const flashDiff = s.flashes - flashWant;
    const flashOk = flashDiff === 0;
    checks.push({
      name: `层 ${layerId}：焊盘+过孔 ↔ Gerber flash`,
      ok: flashOk,
      detail: `IR ${flashWant}（焊盘 ${box.pads} + 过孔 ${box.vias}） vs Gerber ${s.flashes}，差 ${flashDiff}`,
    });

    const irSolid = box.areaPadMm2 + box.areaViaMm2 + box.areaTrackMm2;
    const gSolid = s.areaFlashMm2 + s.areaDrawMm2;

    // 面积只报数，**不判定**。原因是实测出来的：这块板的 Gerber 把覆铜导出成
    // "区域填充 + 细光圈描边"（D10 C0.2032：7526 段、平均段长 0.32 mm、总长 2446 mm，
    // 与 62 个区域的周长 2576 mm 同量级）。那些描边在 IR 里根本没有对应物，
    // 所以"IR 走线面积 ↔ Gerber draw 面积"不是同一个东西（实测比 1.6~2.3）。
    // 硬拿它判定，会得出"导出器漏了一半铜"这种错误结论。

    const cmp = bboxCompare(s.bbox, box.bbox, tolMm);
    checks.push({
      name: `层 ${layerId}：Gerber 铜落在 IR 铜范围内`,
      ok: cmp.contained !== false,
      detail: `Gerber ${fmtBox(s.bbox)} vs IR ${fmtBox(box.bbox)}；Δ宽 ${cmp.dw} Δ高 ${cmp.dh} mm`,
    });

    // 覆铜：只有离线通道的 IR 是**填充结果**，这时面积才与 Gerber 的 region 可比
    const offlineFills = ir.exportMeta?.channel === 'epro2-offline';
    let pourCheck = null;
    if (offlineFills && box.pours > 0) {
      const ratio = box.areaPourMm2 > 0 ? s.areaRegionMm2 / box.areaPourMm2 : null;
      const ok = ratio === null ? null : Math.abs(ratio - 1) <= areaTol;
      pourCheck = { ratio, ok };
      checks.push({
        name: `层 ${layerId}：覆铜填充面积 ↔ Gerber region`,
        ok: ok !== false,
        detail: `IR ${box.areaPourMm2.toFixed(2)} mm²（${box.pours} 块填充）vs Gerber ${s.areaRegionMm2.toFixed(2)} mm²（${s.regions} 块区域），比 ${ratio === null ? 'n/a' : ratio.toFixed(4)}`,
      });
    }

    layers.push({
      layerId,
      file: g.name,
      gerber: {
        flashes: s.flashes, draws: s.draws, regions: s.regions,
        areaFlashMm2: s.areaFlashMm2, areaDrawMm2: s.areaDrawMm2, areaRegionMm2: s.areaRegionMm2,
        areaTotalMm2: s.areaTotalMm2,
        approximated: s.approximated,
        bbox: s.bbox,
        unsupported: s.unsupported,
      },
      ir: {
        pads: box.pads, vias: box.vias, tracks: box.tracks, pours: box.pours,
        areaPadMm2: box.areaPadMm2, areaViaMm2: box.areaViaMm2, areaTrackMm2: box.areaTrackMm2,
        areaPourMm2: box.areaPourMm2,
        bbox: box.bbox,
      },
      areaInfo: {
        irSolidMm2: +irSolid.toFixed(4),
        gerberSolidMm2: +gSolid.toFixed(4),
        ratio: irSolid > 0 ? +(gSolid / irSolid).toFixed(4) : null,
        comparable: false,
        why: 'Gerber 把覆铜导出成"区域 + 细光圈描边"，描边在 IR 里没有对应物；面积只报数不判定',
      },
      pourCheck,
      // 覆铜：编辑器通道的 IR 只有轮廓、Gerber 是真实填充 —— 口径不同，只报数不判定
      pourNote: box.pours
        ? `IR 覆铜 ${box.pours} 块、面积 ${box.areaPourMm2.toFixed(2)} mm²（${offlineFills ? '填充结果' : '只有轮廓，与 Gerber 的填充不可比'}）；Gerber 区域 ${s.regions} 块、面积 ${s.areaRegionMm2.toFixed(2)} mm²`
        : 'IR 里这一层没有覆铜',
    });
  }

  // 期望存在的铜层是否都在 Gerber 里
  const seen = new Set(layers.map((l) => l.layerId));
  for (const id of copperLayers) {
    if (!seen.has(id)) checks.push({ name: `层 ${id} 缺失`, ok: false, detail: 'IR 有这一铜层，Gerber 里没有对应文件' });
  }

  const failed = checks.filter((c) => c.ok === false);
  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    irChannel: ir.exportMeta?.channel ?? 'editor',
    layers,
    checks,
    verdict: failed.length ? 'mismatch' : 'pass',
    failedCount: failed.length,
    assumptions: [
      '面积按"图元面积之和"统计，未做重叠扣除；两边口径一致，所以比值有意义，但绝对值不是真实铜面积',
      '矩形/长圆光圈沿线段扫过的面积是近似（见 approximated.draws）',
      'Gerber 的 %LPC 擦除极性、光圈宏、步进重复本版不支持，出现会在该层的 unsupported 里点名',
      '面积只报数不判定：Gerber 把覆铜导出成"区域 + 细光圈描边"，描边在 IR 里没有对应物',
      '覆铜面积只在离线通道（IR 是填充结果）才与 Gerber 的 region 对比；编辑器通道的 IR 只有轮廓',
      '内层 Gerber（.G<n>）按行业习惯映射到 IR 的 13+n，未做实际校验（本样本没有内层板）',
    ],
  };
}

function fmtBox(b) {
  if (!b) return 'n/a';
  return `${(b.maxX - b.minX).toFixed(2)}×${(b.maxY - b.minY).toFixed(2)}mm @${b.minX.toFixed(1)},${b.minY.toFixed(1)}`;
}