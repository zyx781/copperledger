/**
 * 判词归因：把引擎给的每一条违规，翻译成"几何上到底发生了什么"。
 *
 * 输入：IR（几何真相）+ DRC 原始判词。输出：每条判词一个分类 + 可核验的证据。
 *
 * 几何分类：
 *   real-short        异网图元几何接触（净间距 ≤ 0）
 *   real-clearance    异网净间距或铜到槽孔的净距不足
 *   spacing-review    间距已复算，网络身份、开槽或精度仍需核查
 *   hole-spacing      同板普通过孔的钻孔边缘间距不足，忽略同网豁免
 *   board-edge        铜/孔离板框太近或已越出板框（要求值是**板边安全间距**，与异网间距不同规则，F94）
 *   same-net-contact  同网接触或包含（工艺允许，可豁免）
 *   engine-noise      几何上找不到能解释该判词的关系，或实测间距已满足要求
 *   unexplained       证据不足以裁定（必须保持为未裁定，不许当成豁免）
 *
 * 单位：引擎报告的 clearance / minDistance 以 0.254 mm 为单位（findings F1）。
 * 这里统一换算成 mm 再比较，且**用独立几何测量复核**，不复用引擎的数字下结论。
 *
 * ## 对象关联（R01 / R02 之后的规则）
 *
 * 旧版直接在坐标邻域里挑"净间距最小的一对"。这条规则有一个致命后果：
 * 只要附近有一条**更近的同网**走线，异网的间距违规就会被归到同网对上，
 * 于是被当作"工艺允许"**自动豁免**——判词还在，结论从"真实违规"变成"没关系"。
 *
 * 现在的做法是"用引擎的话缩小候选，用自己的几何下结论"：
 *   1. 候选对必须**类型匹配**（obj1Type/obj2Type 的无序对）且**共享铜层**（R02）
 *   2. 引擎给了 minDistance 时，只保留实测值与之相差 ≤ assocTol 的对
 *      —— 这不是相信引擎，而是用它的数字确认"它说的是哪一对"
 *   3. 保留下来的对如果**给出不同分类**，一律 unexplained，绝不挑一个好看的
 *
 * 分类永远由本地几何测量决定（measuredMm），引擎数字只参与"选对象"。
 */

import { drcUnitsToMm } from '../ir/units.js';
import { realizePrim, shapeDist, primApproxErrMm, capsule, region, regionContainsPoint } from './shapes.js';
import { decideClearance, decisionToClass, pairEpsMm, legacyApproxErrMm } from './decision.js';
import {spacingReviewer} from './spacing-review.js';
import {sourceIndex,verifySourcePair,describePrim,drillSpacing,isZeroAnnulusPad} from './source-pairs.js';
import { supportMatrix } from './support.js';

export { LEGACY_ARC_SAG_MM, LEGACY_IR_APPROX_MM } from './decision.js';

/** DRC 图元类型 → IR kind */
const TYPE_TO_KIND = {
  Track: 'track',
  Via: 'via',
  'SMD Pad': 'pad',
  'TH Pad': 'pad',
  Pad: 'pad',
  Region: 'pour',
  Pour: 'pour',
  Fill: 'pour',
  'Copper Region': 'pour',
  'Copper Region(Filled)': 'pour',
};
// 注意：**不要**把 `Hole` 加进这张表。引擎的 `Hole` 是与 `Via`/`TH Pad` 并行的钻孔对象，
// IR 里没有独立的孔图元；一旦把它映射成 `via`，`Hole × Track` 这类判词就会去找 via 而找不到，
// 结果是一条真实短路被降级成 unexplained（jlc-full-objects 实测：real-short 2 → 1）。
// 钻孔只在"板边"分支里按位置就近取图元（见该分支的 pool 回退）。

import { CLASSES, NON_GEOMETRIC, realCount } from './categories.js';
export { CLASSES, NON_GEOMETRIC };

/**
 * "引擎报的间距"与"本地实测间距"相差多少以内，才承认两者指同一对图元。
 * 实测依据（cases/case3-seeded）：引擎 minDistance 与本地测量的差 < 1e-3 mm，
 * 取 0.01 mm 已覆盖两端四舍五入，同时不会把 -0.254 与 -0.001 混为一谈。
 */
export const DEFAULT_ASSOC_TOL_MM = 0.01;

/**
 * @typedef {Object} VerdictItem
 * @property {string} cls
 * @property {string} errorType
 * @property {string} rule
 * @property {{x:number,y:number}} positionMm
 * @property {number|null} requiredMm
 * @property {number|null} engineActualMm
 * @property {number|null} measuredMm
 * @property {string} evidence
 * @property {{uid:number,kind:string,net:string}|null} primA
 * @property {{uid:number,kind:string,net:string}|null} primB
 * @property {{pairs:number, accepted:number, agree:boolean, tolMm:number, basis:string, identityAmbiguous?:boolean}} [association]
 * @property {string[]} [alternatives]
 */

/**
 * @param {any} ir
 * @param {any} drc
 * @param {{tolMm?:number, assocTolMm?:number, searchRadiusMm?:number}} [opts]
 */
export function classifyViolations(ir, drc, opts = {}) {
  const source=sourceIndex(ir,drc);
  const review=spacingReviewer(ir,source);
  const tol = opts.tolMm ?? 0.002;
  const assocTol = opts.assocTolMm ?? DEFAULT_ASSOC_TOL_MM;
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  /** IR 级近似误差（新 IR 由生成器写入；旧 IR 没有 → 用历史常数，见 F41） */
  const irApprox = typeof ir.approx?.errMm === 'number' ? ir.approx.errMm : null;
  const approxSource = typeof ir.approx?.source === 'string' ? ir.approx.source : 'legacy-default';

  /**
   * 单图元的误差上界。优先级：图元自带 > IR 级 > 历史常数（按图元来源区分）。
   * @param {any} prim
   */
  const errOf = (prim) => {
    if (typeof prim?.approxErrMm === 'number' && Number.isFinite(prim.approxErrMm)) {
      // 图元自带弦高：再补上椭圆/圆角多边形的解析项
      return primApproxErrMm(prim, 0);
    }
    if (irApprox !== null) return primApproxErrMm(prim, irApprox);
    // 旧 IR：按"它当年怎么生成的"逐类推断，未知类型返回 null → unresolved
    const legacy = legacyApproxErrMm(prim);
    if (legacy === null) return null;
    return primApproxErrMm({ ...prim, approxErrMm: legacy }, 0);
  };

  // 预实化所有图元（一次）
  const realized = [];
  for (const p of ir.prims ?? []) {
    const r = realizePrim(p, copperLayers);
    if (!r.shapes.length) continue;
    let bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const s of r.shapes) {
      bb.minX = Math.min(bb.minX, s.bbox.minX); bb.minY = Math.min(bb.minY, s.bbox.minY);
      bb.maxX = Math.max(bb.maxX, s.bbox.maxX); bb.maxY = Math.max(bb.maxY, s.bbox.maxY);
    }
    realized.push({ prim: p, shapes: r.shapes, layers: r.layers, bbox: bb });
  }

  /**
   * 空间索引（均匀网格）。
   *
   * 为什么要有：原来 `candidates()` 对每条判词都扫一遍全部图元，于是
   * `判词数 × 图元数` 是乘法关系——10 万图元 / 2500 条判词实测 5.6 s（tools/bench-scale.mjs）。
   * 现在按 bbox 分桶，只查"判词坐标 ± 半径"覆盖到的那几格。
   *
   * 语义必须与暴力版**逐条等价**（否则判定会悄悄变），所以：
   *   · 桶只用来缩小候选，真正判定仍是 bbox + 层号（见下面 candidates 的三道过滤）；
   *   · 跨很多格的大图元（覆铜）单独放进 `big`，每次查询都带上——它本来就可能在任何位置命中。
   */
  const CELL_MM = 5;
  const big = [];
  /** @type {Map<string, number[]>} 桶里存**下标**（不是对象）：这样查询结果能按下标升序还原成"图元原顺序" */
  const grid = new Map();
  const keyOf = (cx, cy) => `${cx},${cy}`;
  for (let i = 0; i < realized.length; i++) {
    const e = realized[i];
    const b = e.bbox;
    const cx0 = Math.floor(b.minX / CELL_MM); const cx1 = Math.floor(b.maxX / CELL_MM);
    const cy0 = Math.floor(b.minY / CELL_MM); const cy1 = Math.floor(b.maxY / CELL_MM);
    const cells = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
    if (cells > 64) { big.push(i); continue; } // 大图元：跨 64 格以上就不逐格登记
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const k = keyOf(cx, cy);
        const arr = grid.get(k);
        if (arr) arr.push(i); else grid.set(k, [i]);
      }
    }
  }

  /** 取位置附近、层匹配的候选（结果与"扫全部图元"版**逐条等价**，含顺序） */
  const candidates = (pos, layers, radius) => {
    const cx0 = Math.floor((pos.x - radius) / CELL_MM);
    const cx1 = Math.floor((pos.x + radius) / CELL_MM);
    const cy0 = Math.floor((pos.y - radius) / CELL_MM);
    const cy1 = Math.floor((pos.y + radius) / CELL_MM);
    const idx = new Set(big);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const arr = grid.get(keyOf(cx, cy));
        if (arr) for (const i of arr) idx.add(i);
      }
    }
    // 按下标升序 = 图元在原 IR 里的顺序：下游"取第一个满足条件的对"这类逻辑因此不会因为
    // 换了索引顺序而换答案（tests 里 case3 的 worst[0].netA 就是被这个顺序决定的，F100）。
    const out = [];
    for (const i of [...idx].sort((x, y) => x - y)) {
      const e = realized[i];
      if (layers.length && !e.layers.some((l) => layers.includes(l))) continue;
      const b = e.bbox;
      if (pos.x < b.minX - radius || pos.x > b.maxX + radius) continue;
      if (pos.y < b.minY - radius || pos.y > b.maxY + radius) continue;
      out.push(e);
    }
    return out;
  };

  const dist = (a, b) => {
    let d = Infinity;
    for (const s1 of a.shapes) for (const s2 of b.shapes) {
      const dd = shapeDist(s1, s2);
      if (dd < d) d = dd;
    }
    return d;
  };

  /** 分类：只看本地测量值与要求值，不看引擎结论（三段决策，见 decision.js） */
  const classOf = (d, netA, netB, epsMm = 0) => {
    const named = Boolean(String(netA).trim() && String(netB).trim());
    const sameNet = named && netA === netB;
    if (sameNet) {
      return {
        cls: 'same-net-contact',
        epsMm,
        evidence: `同属网络 ${netA}，实测净间距 ${d.toFixed(4)} mm（同网接触属工艺允许）`,
      };
    }
    const dec = decideClearance({ dHatMm: d, epsMm, requiredMm: requiredMmRef });
    const cls = decisionToClass(dec);
    // 未分配网络或导入缺失时只能证明几何关系，不能由空字符串推出异网短路。
    if (!named && (cls === 'real-short' || cls === 'real-clearance')) {
      return { cls:'unexplained', epsMm, decision:dec, unresolvedReason:'missing-net-identity',
        evidence:`实测净间距 ${d.toFixed(4)} mm，至少一侧没有网络名，无法证明异网关系。请核对焊盘网络与原理图，保留复核。` };
    }
    if(dec.lowerMm===null||dec.upperMm===null)return {cls:'unexplained',epsMm,decision:dec,unresolvedReason:dec.reason,evidence:'缺少有效几何或误差界，保留未裁定。'};
    const interval = `真实距离区间 [${dec.lowerMm.toFixed(4)}, ${dec.upperMm.toFixed(4)}]（ε=${epsMm.toExponential(2)} mm）`;
    if (cls === 'real-short') {
      return {
        cls, epsMm, decision: dec,
        evidence: `异网接触：${netA || '(无网)'} × ${netB || '(无网)'}，实测净间距 ${d.toFixed(4)} mm，${interval}`,
      };
    }
    if (cls === 'real-clearance') {
      return {
        cls, epsMm, decision: dec,
        evidence: `异网间距不足：实测 ${d.toFixed(4)} mm < 要求 ${requiredMmRef.toFixed(4)} mm，` +
          `${interval} 全部低于要求（${netA || '?'} × ${netB || '?'}）`,
      };
    }
    if (cls === 'engine-noise') {
      return {
        cls, epsMm, decision: dec,
        evidence: `实测净间距 ${d.toFixed(4)} mm，${interval} 下界已达要求 ${requiredMmRef.toFixed(4)} mm，判词与几何不符`,
      };
    }
    return {
      cls: 'unexplained',
      epsMm, decision: dec,
      unresolvedReason: dec.reason,
      evidence: dec.reason === 'interval-straddles-threshold'
        ? `实测 ${d.toFixed(4)} mm 与要求 ${requiredMmRef.toFixed(4)} mm 的差落在误差界内：${interval} 跨越阈值，` +
          '证据不足以判"满足"也不足以判"违规"——保持未裁定'
        : `实测 ${d.toFixed(4)} mm，但无法建立误差界或判词未给出要求值（${dec.reason}），不做断言`,
    };
  };
  /** 循环内由每条判词赋值的当前要求值（供 classOf 使用） */
  let requiredMmRef = null;

  const items = [];
  for (const v of drc.violations ?? []) {
    const posRaw = v.position ?? { x: 0, y: 0 };
    // position 与图元同单位（mil → mm）。用原始坐标即可与 IR 对齐。
    const pos = { x: posRaw.x * 0.0254, y: posRaw.y * 0.0254 };
    const requiredMm = typeof v.clearance === 'number' ? +drcUnitsToMm(v.clearance).toFixed(6) : null;
    const engineActualMm = typeof v.minDistance === 'number' ? +drcUnitsToMm(v.minDistance).toFixed(6) : null;
    requiredMmRef = requiredMm;
    const layers = v.layerIds ?? [];
    const kindOf=type=>source && type==='SMD Test Point'?'pad':TYPE_TO_KIND[type??'']??null;
    const kindA=kindOf(v.obj1Type),kindB=kindOf(v.obj2Type);
    if(v.obj1Type==='Hole' && v.obj2Type==='Hole'){
      items.push(drillSpacing(v,source,pos,requiredMm,engineActualMm,assocTol));
      continue;
    }

    if (v.errorType === 'No Connection') {
      items.push({
        cls: 'connectivity', errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
        requiredMm: null, engineActualMm: null, measuredMm: null,
        primA: null, primB: null,
        evidence: `未连接类判词（${v.obj1Type ?? '?'}），需由连通重建裁决`,
      });
      continue;
    }

    // 非几何类判词（原理图网表与 PCB 网表不一致等）：没有几何可核验
    if (/netlist/i.test(String(v.errorType ?? '')) || String(v.obj1Type ?? '').includes('Netlist')) {
      items.push({
        cls: 'netlist-mismatch', errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
        requiredMm: null, engineActualMm: null, measuredMm: null,
        primA: null, primB: null,
        evidence: '原理图网表与 PCB 网表不一致，属非几何类判词，需人工比对',
      });
      continue;
    }

    // Slot Region 没有独立铜图元，只能按同板 reviewGeometry 的原始边界复算。
    // 必须在通用间距匹配与板框分支之前处理，否则会被误配到附近的覆铜/焊盘。
    if (v.errorType === 'Safe Spacing' && (v.obj1Type === 'Slot Region' || v.obj2Type === 'Slot Region')) {
      const checked = review(v, pos, requiredMm, engineActualMm);
      const base = {
        errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
        requiredMm, engineActualMm, measuredMm: null,
        primA: describePrim(source?.get(v.obj1)), primB: describePrim(source?.get(v.obj2)),
      };
      items.push(checked ? { ...base, ...checked } : { ...base, cls: 'unexplained',
        unresolvedReason: 'unsupported-geometry',
        evidence: 'Slot Region 的独立边界未能按同板原始几何复核（路径缺失、编号冲突或报告距离/位置不符），保留原始判词；没进 IR 或不能确认，不是没有。' });
      continue;
    }

    // 铜/覆铜/平面层对钻孔边界的判词：按实际孔几何复算；Board Outline 对 Hole 留给板边分支。
    if (v.errorType === 'Safe Spacing' && (v.obj1Type === 'Hole' || v.obj2Type === 'Hole') &&
        v.obj1Type !== 'Board Outline' && v.obj2Type !== 'Board Outline') {
      const checked = review(v, pos, requiredMm, engineActualMm);
      const base = {
        errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
        requiredMm, engineActualMm, measuredMm: null,
        primA: describePrim(source?.get(v.obj1)), primB: describePrim(source?.get(v.obj2)),
      };
      items.push(checked ? { ...base, ...checked } : { ...base, cls: 'unexplained',
        unresolvedReason: 'unverified-drill',
        evidence: '缺少同板钻孔定义或孔边界与报告距离/位置不符，保留未裁定。' });
      continue;
    }

    // 铜文字只有工程 FONT 文档里的矢量轮廓能作为真实几何；先走同板专属复核，
    // 不能把 Text 当作“附近某个焊盘/走线”的别名。没建模的方向/缺失轮廓保持 unsupported。
    if (v.errorType === 'Safe Spacing' && (v.obj1Type === 'Text' || v.obj2Type === 'Text')) {
      const checked = review(v, pos, requiredMm, engineActualMm);
      const base = {
        errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
        requiredMm, engineActualMm, measuredMm: null,
        primA: describePrim(source?.get(v.obj1)), primB: describePrim(source?.get(v.obj2)),
      };
      items.push(checked ? { ...base, ...checked } : { ...base, cls: 'unexplained',
        unresolvedReason: 'unsupported-geometry',
        evidence: 'Text 的独立矢量轮廓没进 IR（缺 FONT 缓存或方向/字距尚未建模），保留原始判词，不用邻近铜替代。' });
      continue;
    }

    // 这些类型没有对应的独立铜几何。就近选一块铜会产生错误的同网豁免。
    const unsupported=['Plane Zone','TearDrop','Text'];
    if((source && (unsupported.includes(v.obj1Type)||unsupported.includes(v.obj2Type))) ||
        ['Differential Pair Error','Net Length Range'].includes(v.errorType)) {
      const reason=unsupported.find(t=>t===v.obj1Type||t===v.obj2Type);
      items.push({cls:reason?'unexplained':'constraint-review',errorType:v.errorType,rule:v.ruleName??'',layers:[...layers],
        positionMm:{x:+pos.x.toFixed(4),y:+pos.y.toFixed(4)},requiredMm,engineActualMm,measuredMm:null,
        primA:describePrim(source?.get(v.obj1)),primB:describePrim(source?.get(v.obj2)),
        unresolvedReason:reason?'unsupported-geometry':'unsupported-rule',
        evidence:reason?reason+' 的独立边界没进 IR，不是没有。保留原始判词。':
          v.errorType+' 需要专门的长度或差分对规则，无法用铜间距裁定。'});
      continue;
    }

    // 板框类判词（"板框外焊盘"/离板边太近）：对象对里有一侧是 `Board Outline`。
    //
    // 为什么必须单独成类：这一类的要求值是**板边安全间距**（本机实测 b1 前板 1.18 单位
    // = 0.2997 mm），跟异网间距不是同一条规则；归到 unexplained 等于把
    // "这一类我们还没建模"写成"证据不足"——两件性质不同的事（F94）。
    // 判据仍然是本地几何：用 IR 的 `outline` 轮廓算"该图元离板框多远"，以及它到底在框内还是框外。
    if (v.obj1Type === 'Board Outline' || v.obj2Type === 'Board Outline') {
      const otherType = String((v.obj1Type === 'Board Outline' ? v.obj2Type : v.obj1Type) ?? '');
      const kindOther = TYPE_TO_KIND[otherType] ?? null;
      const ringPolys = ir.outline?.polys ?? (ir.outline?.poly ? [ir.outline.poly] : []);
      /** @type {any[]} 板框边（零半径胶囊 = 线段） */
      const edges = [];
      for (const ring of ringPolys) {
        for (let i = 0; i < ring.length; i++) {
          const q = ring[i]; const r = ring[(i + 1) % ring.length];
          edges.push(capsule(q, r, 0));
        }
      }
      const base = {
        errorType: v.errorType, rule: v.ruleName ?? '',
        positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
        requiredMm, engineActualMm, measuredMm: null,
        primA: null, primB: { kind: 'outline', boundary: 'Board Outline', net: '' },
      };
      if (!edges.length) {
        items.push({
          ...base, cls: 'unexplained', unresolvedReason: 'no-outline-in-ir',
          evidence: '引擎说它离板边太近，但这份 IR 里没有板框轮廓可核验——**没进 IR，不是没有**',
        });
        continue;
      }
      const rad = Math.max((requiredMm ?? 0.3) * 4, 2);
      let cands = candidates(pos, layers, rad);
      if (!cands.length) cands = candidates(pos, [], rad);
      // 类型收窄：`Hole` 在 IR 里没有对应图元（孔属于过孔/通孔焊盘），所以类型匹配不上时
      // 退回"位置最近的图元"，而不是判成未裁定——"板边 + 钻孔"这两件事必须都能落到图上。
      const typed = kindOther ? cands.filter((e) => e.prim.kind === kindOther) : cands;
      const pool = typed.length ? typed : cands;
      let pick = null;
      for (const e of pool) {
        let d = Infinity;
        for (const s of e.shapes) for (const o of edges) { const dd = shapeDist(s, o); if (dd < d) d = dd; }
        if (!pick || d < pick.d) pick = { e, d };
      }
      if (!pick) {
        items.push({
          ...base, cls: 'unexplained', unresolvedReason: 'no-prim-near-board-edge',
          evidence: `引擎报「${otherType} 离板框太近」，但邻域半径 ${rad.toFixed(2)} mm 内找不到 ${otherType} 图元——保持未裁定`,
        });
        continue;
      }
      const prim = pick.e.prim;
      const eps = errOf(prim) ?? 0;
      const inside = ringPolys.some((p) => regionContainsPoint(region([p]), { x: prim.x ?? prim.points?.[0]?.x ?? pos.x, y: prim.y ?? prim.points?.[0]?.y ?? pos.y }));
      const where = inside ? 'edge-too-close' : 'outside-outline';
      const dHat = pick.d;
      let cls;
      // 板框外是**定义上**违规：跟"离框多远"无关（离得远也是在外），不能按距离判成 engine-noise。
      if (!inside) cls = 'board-edge';
      else if (dHat + eps < (requiredMm ?? 0)) cls = 'board-edge';
      else if (requiredMm !== null && dHat - eps >= requiredMm) cls = 'engine-noise';
      else cls = 'unexplained';
      items.push({
        ...base,
        cls,
        subkind: where,
        measuredMm: +dHat.toFixed(6),
        epsMm: eps,
        primA: { uid: prim.uid, kind: prim.kind, net: prim.net ?? '' },
        evidence: cls === 'board-edge'
          ? (inside
            ? `板边安全间距 ${requiredMm} mm：${prim.kind}#${prim.uid}(${prim.net || '-'}) 离板框 ${dHat.toFixed(4)} mm（在板框内但太近）`
            : `板边安全间距 ${requiredMm} mm：${prim.kind}#${prim.uid}(${prim.net || '-'}) **在板框外**（离板框 ${dHat.toFixed(4)} mm，位置 ${(prim.x ?? pos.x).toFixed(2)},${(prim.y ?? pos.y).toFixed(2)} mm）`)
          : cls === 'engine-noise'
            ? `实测离板框 ${dHat.toFixed(4)} mm ≥ 要求 ${requiredMm} mm（含近似误差 ${eps.toExponential(1)} mm），引擎这条不成立`
            : `实测离板框 ${dHat.toFixed(4)} mm，误差界跨过要求值 ${requiredMm} mm，保持未裁定`,
        ...(cls === 'unexplained' ? { unresolvedReason: 'interval-crosses-required' } : {}),
      });
      continue;
    }

    // 间距类：先收窄候选（类型 + 共享铜层），再用引擎的 minDistance 确认对象对
    const radius = Math.max((requiredMm ?? 0.1) * 3, 1.5);
    const cands = candidates(pos, layers, radius);

    /** 类型匹配：obj1Type/obj2Type 视为无序对 */
    const typeOk = (a, b) => {
      const ka = a.prim.kind;
      const kb = b.prim.kind;
      if (kindA && kindB) return (ka === kindA && kb === kindB) || (ka === kindB && kb === kindA);
      if (kindA) return ka === kindA || kb === kindA;
      if (kindB) return ka === kindB || kb === kindB;
      return true;
    };

    /** @type {{a:any,b:any,d:number,shared:number[]}[]} */
    const pairs = [];
    for (let i = 0; i < cands.length; i++) {
      for (let j = i + 1; j < cands.length; j++) {
        const a = cands[i];
        const b = cands[j];
        if (!typeOk(a, b)) continue;
        // R02：两个对象必须有共同铜层，否则"上下层重合"会被误报为同层短路
        const shared = a.layers.filter((l) => b.layers.includes(l));
        if (!shared.length) continue;
        pairs.push({ a, b, d: dist(a, b), shared });
      }
    }

    /** @type {VerdictItem} */
    const item = {
      cls: 'unexplained', errorType: v.errorType, rule: v.ruleName ?? '',
      positionMm: { x: +pos.x.toFixed(4), y: +pos.y.toFixed(4) },
        layers: layers.slice().sort((a, b) => a - b),
      requiredMm, engineActualMm, measuredMm: null,
      primA: null, primB: null,
      evidence: '',
      association: { pairs: pairs.length, accepted: 0, agree: true, tolMm: assocTol, basis: engineActualMm === null ? 'nearest' : 'engine-distance' },
    };

    if (!pairs.length) {
      item.unresolvedReason='no-compatible-pair';
      item.evidence = cands.length
        ? `邻域内命中 ${cands.length} 个图元，但没有一对同时满足『类型匹配（${v.obj1Type ?? '?'} × ${v.obj2Type ?? '?'}）+ 共享铜层』——不做任何断言`
        : `判词坐标邻域内找不到可解释的图元对（可能是 IR 与判词不同版本、图元未实化，或位置语义不同）——不做任何断言`;
      items.push(item);
      continue;
    }

    // 用引擎报的间距筛"它到底在说哪一对"；没有这个数时退回"最近的一组"
    //
    // 注意引擎的一个真实行为（cases/case3-seeded 实测）：铜已重叠时 minDistance
    // 被**夹到 0**，所以"引擎说 0"要按"≤ 0 即接触或重叠"理解，
    // 否则一个 -0.254 mm 的重叠会被判成"引擎的数字对不上"。
    let accepted;
    if (engineActualMm !== null && engineActualMm <= assocTol) {
      accepted = pairs.filter((p) => p.d <= assocTol);
    } else if (engineActualMm !== null) {
      accepted = pairs.filter((p) => Math.abs(p.d - engineActualMm) <= assocTol);
    } else {
      const minD = pairs.reduce((m, p) => Math.min(m, p.d), Infinity);
      accepted = pairs.filter((p) => p.d <= minD + assocTol);
    }

    if (!accepted.length) {
      item.unresolvedReason='distance-mismatch';
      const nearest = pairs.reduce((m, p) => (!m || p.d < m.d ? p : m), null);
      item.measuredMm = +nearest.d.toFixed(6);
      item.primA = { uid: nearest.a.prim.uid, kind: nearest.a.prim.kind, net: nearest.a.prim.net ?? '' };
      item.primB = { uid: nearest.b.prim.uid, kind: nearest.b.prim.kind, net: nearest.b.prim.net ?? '' };
      item.evidence =
        `引擎报的间距 ${engineActualMm} mm 与本地实测对不上（最近的一对 ` +
        `${item.primA.kind}#${item.primA.uid}(${item.primA.net || '-'}) × ${item.primB.kind}#${item.primB.uid}(${item.primB.net || '-'}) ` +
        `实测 ${nearest.d.toFixed(4)} mm，差 ${Math.abs(nearest.d - engineActualMm).toFixed(4)} mm > 容差 ${assocTol} mm）——` +
        '无法确认它说的是哪一对，保持未裁定';
      items.push(item);
      continue;
    }

    const allGeometric=accepted;
    const exact=verifySourcePair(v,source,accepted,pos,engineActualMm,assocTol,kindA,kindB);
    if(exact===false){
      item.unresolvedReason='source-geometry-mismatch';
      item.evidence='同板对象 ID 与坐标、层或距离不符，不采用附近其他对象的结论。';
      items.push(item);
      continue;
    }
    if(exact){
      item.association.geometricCandidates=accepted.length;
      item.association.basis='source-id-distance';
      item.association.sourceIds=[v.obj1,v.obj2];
      accepted=[exact];
    }

    // 每个候选给出各自的分类；分类不一致就不许挑
    const evaluated = accepted.map((p) => {
      const netA = p.a.prim.net ?? '';
      const netB = p.b.prim.net ?? '';
      const eps = pairEpsMm(p.a.prim, p.b.prim, { errOf });
      return { pair: p, netA, netB, epsMm: eps, ...classOf(p.d, netA, netB, eps) };
    });
    const clsSet = new Set(evaluated.map((e) => e.cls));
    item.association.accepted = accepted.length;

    const describe = (e) =>
      `${e.pair.a.prim.kind}#${e.pair.a.prim.uid}(${e.netA || '-'}) × ${e.pair.b.prim.kind}#${e.pair.b.prim.uid}(${e.netB || '-'}) ` +
      `实测 ${e.pair.d.toFixed(4)} mm → ${e.cls}`;

    if (clsSet.size > 1) {
      // 多个对象对给出不同结论：这是"无法唯一对应"，不是"可以豁免"
      const rep = evaluated.slice().sort((x, y) => x.pair.d - y.pair.d)[0];
      item.cls = 'unexplained';
      item.measuredMm = +rep.pair.d.toFixed(6);
      item.epsMm = rep.epsMm ?? null;
      item.decision = rep.decision ?? null;
      item.unresolvedReason = 'ambiguous-association';
      item.primA = { uid: rep.pair.a.prim.uid, kind: rep.pair.a.prim.kind, net: rep.netA };
      item.primB = { uid: rep.pair.b.prim.uid, kind: rep.pair.b.prim.kind, net: rep.netB };
      item.alternatives = evaluated.slice(0, 4).map(describe);
      item.association.agree = false;
      item.evidence =
        `有 ${evaluated.length} 对图元都能解释这条判词，但给出不同分类（${[...clsSet].join(' / ')}）——` +
        '无法唯一对应，保持未裁定，不按可豁免处理';
      items.push(item);
      continue;
    }

    // 分类一致：取与引擎数字最接近的那一对作为代表（身份可能仍有多个，如实记录）
    const rep = evaluated
      .slice()
      .sort((x, y) => {
        const dx = engineActualMm === null ? x.pair.d : Math.abs(x.pair.d - engineActualMm);
        const dy = engineActualMm === null ? y.pair.d : Math.abs(y.pair.d - engineActualMm);
        return dx - dy;
      })[0];
    item.cls = rep.cls;
    item.measuredMm = +rep.pair.d.toFixed(6);
    item.epsMm = rep.epsMm ?? null;
    item.decision = rep.decision ?? null;
    if (rep.unresolvedReason) item.unresolvedReason = rep.unresolvedReason;
    item.primA = { uid: rep.pair.a.prim.uid, kind: rep.pair.a.prim.kind, net: rep.netA };
    item.primB = { uid: rep.pair.b.prim.uid, kind: rep.pair.b.prim.kind, net: rep.netB };
    item.evidence = rep.evidence;
    if(exact){
      item.primA=describePrim(rep.pair.a.prim);
      item.primB=describePrim(rep.pair.b.prim);
      if(['engine-noise','same-net-contact'].includes(item.cls) && allGeometric.some(p=>
          classOf(p.d,p.a.prim.net,p.b.prim.net,pairEpsMm(p.a.prim,p.b.prim,{errOf})).cls!==item.cls)){
        item.cls='unexplained';
        item.unresolvedReason='ambiguous-waiver';
        item.evidence='其他几何候选与指定对象的判定冲突，不依据对象编号自动豁免。';
      }
    }
    if (evaluated.length > 1) {
      item.association.identityAmbiguous = true;
      item.alternatives = evaluated.slice(0, 4).map(describe);
      item.evidence += `（另有 ${evaluated.length - 1} 对同类对象也能解释该判词，分类相同）`;
    }
    items.push(item);
  }

  // 一处空绑定可以触发许多间距报告。按声明的对象编号汇总线索，
  // 与上面的几何裁定分开，不能从附近走线推断焊盘应接哪个网。
  const missing=new Map();
  if(source) for(const [i,item] of items.entries()){
    const raw=drc.violations[i];
    const refs=[source.get(raw.obj1),source.get(raw.obj2)].filter(Boolean);
    if(['same-net-contact','engine-noise'].includes(item.cls) &&
       refs.some(p=>p.uid!==item.primA?.uid && p.uid!==item.primB?.uid)){
      item.cls='unexplained';
      item.unresolvedReason='source-object-conflict';
      item.evidence='代表对未包含同板报告中已知的对象，不能据此豁免。';
      delete item.decision;
    }
    if(item.cls!=='unexplained')continue;
    if(raw.position && raw.errorType==='Safe Spacing'){
      const checked=review(raw,{x:raw.position.x*0.0254,y:raw.position.y*0.0254},item.requiredMm,item.engineActualMm);
      if(checked){
        Object.assign(item,checked);
        delete item.unresolvedReason;
        delete item.alternatives;
        delete item.decision;
      }
    }
    for(const p of new Set(refs)){
      if(p.kind!=='pad'||!p.raw?.component||String(p.net??'').trim())continue;
      const id=p.raw.component;
      if(!missing.has(id))missing.set(id,{id,ref:p.raw.designator,pins:new Map(),records:new Set()});
      const group=missing.get(id);
      if(!group.pins.has(p.uid))group.pins.set(p.uid,{uid:p.uid,pad:p.padNumber,records:[]});
      const pin=group.pins.get(p.uid);
      group.records.add(i);
      pin.records.push(i);
      const other=item.primA?.uid===p.uid?item.primB:item.primA;
      if(item.geometry?.matched && item.measuredMm===0 && other?.net?.trim() &&
          ![raw.obj1Type,raw.obj2Type].includes('Hole')){
        (pin.contacts??=[]).push({index:i,net:other.net,uid:other.uid,id:other.id});
      }
      (item.unboundUids??=[]).push(p.uid);
    }
  }
  const unboundGroups=[...missing.values()].map(g=>({id:g.id,ref:g.ref,count:g.records.size,
    pins:[...g.pins.values()]})).sort((a,b)=>b.count-a.count);
  const bridges=[];
  for(const g of unboundGroups)for(const pin of g.pins){
    const nets=[...new Set((pin.contacts??[]).map(x=>x.net))];
    if(nets.length<2)continue;
    bridges.push({ref:g.ref,id:g.id,pad:pin.pad,uid:pin.uid,nets,contacts:pin.contacts});
    for(const c of pin.contacts){
      items[c.index].geometry.reason='multiple-nets';
      items[c.index].evidence+=' 该空网名焊盘同时接触 '+nets.length+' 个已命名网络，优先核查。';
    }
  }
  // PCB 上多出来、`原理图位号里没有且全部焊盘无网络` 的封装是单一根因（F141）：
  // 它产生的几何判词不能按网络意图逐条讨论。保留为真实间距/铜冲突，不自动豁免；
  // 只把根因挂在每条判词上，并把该封装的证据写清楚。
  const pcbOnly = new Set(ir.exportMeta?.pcbOnlyComponents ?? []);
  const orphanDesignators = new Set();
  if (pcbOnly.size && Array.isArray(ir.prims)) {
    for (const d of pcbOnly) {
      const pads = ir.prims.filter(p => p.kind === 'pad' && String(p.raw?.designator ?? '').trim() === d);
      if (pads.length && pads.every(p => !String(p.net ?? '').trim())) orphanDesignators.add(d);
    }
  }
  if (orphanDesignators.size) {
    for (const it of items) {
      if (!['spacing-review', 'real-clearance'].includes(it.cls)) continue;
      const hit = [it.primA, it.primB].find(p => p && p.kind === 'pad' &&
        !String(p.net ?? '').trim() && orphanDesignators.has(String(p.designator ?? '').trim()));
      if (!hit) continue;
      const des = String(hit.designator).trim();
      if (it.cls === 'spacing-review') it.cls = 'real-clearance';
      it.rootCause = 'orphan-footprint';
      it.orphan = { designator: des };
      it.evidence = String(it.evidence ?? '').replace('网络身份不全，不能判定电气短路或自动豁免。', '')
        + ` 空网名焊盘属于 PCB 独有器件 ${des}：不在任何原理图页的位号中、全部焊盘无网络绑定；按设计外铜处理，判为真实间距冲突（不自动豁免），请核对该封装并删除或补回原理图/网表。`;
    }
  }
  // 同一封装里被设计为短接的 net-tie 封装（名字含 SHORT / NET_TIE）：
  // 它的焊盘按设计就是异网相连，引擎对同封装两块焊盘的 Safe Spacing 属设计意图，不是缺陷。
  // 只在两侧都是同一位号焊盘、且有明确封装名时才豁免（F143）。
  const componentFootprints = ir.exportMeta?.componentFootprints ?? {};
  const namedNetsByDesignator = new Map();
  for (const p of ir.prims ?? []) {
    if (p.kind !== 'pad' || !String(p.net ?? '').trim()) continue;
    const d = String(p.raw?.designator ?? '').trim();
    if (!d) continue;
    if (!namedNetsByDesignator.has(d)) namedNetsByDesignator.set(d, new Set());
    namedNetsByDesignator.get(d).add(String(p.net).trim());
  }
  for (const it of items) {
    if (!['spacing-review', 'unexplained'].includes(it.cls) || it.errorType !== 'Safe Spacing') continue;
    const a = it.primA, b = it.primB;
    if (!a || !b) continue;
    const pad = a.kind === 'pad' ? a : b.kind === 'pad' ? b : null;
    const other = pad === a ? b : a;
    if (!pad || !other || (other.kind === 'pad' && pad.kind !== 'pad')) continue;
    if (!pad.component || !pad.designator) continue;
    if (other.kind === 'pad' && (other.component !== pad.component || other.designator !== pad.designator)) continue;
    if (other.kind !== 'pad' && (!['track', 'via', 'pour'].includes(other.kind) ||
        !namedNetsByDesignator.get(String(pad.designator).trim())?.has(String(other.net ?? '').trim()))) continue;
    const fp = String(componentFootprints[pad.designator] ?? '');
    if (!/SHORT|NET[_-]?TIE/i.test(fp)) continue;
    it.cls = 'engine-noise';
    it.rootCause = 'net-tie-footprint';
    it.netTie = { designator: pad.designator, footprint: fp };
    delete it.unresolvedReason;
    delete it.decision;
    it.evidence = other.kind === 'pad'
      ? `同一封装 ${fp}（位号 ${pad.designator}）的两端按设计短接；引擎按异网 Safe Spacing 报出，属 net-tie 设计意图，按引擎噪声豁免。`
      : `同一封装 ${fp}（位号 ${pad.designator}）为 net-tie 短接封装；${other.kind} 的网络 ${other.net} 与该封装端子的网络一致，中间焊盘按设计与之相连。引擎按空网名异网 Safe Spacing 报出，属 net-tie 设计意图，按引擎噪声豁免。`;
    it.evidence += Number.isFinite(it.measuredMm) ? `本地实测净距 ${it.measuredMm} mm。` : '';
  }
  // 封装内自带的 Slot Region 与同一器件的金属化焊盘相接：常见于金属化安装孔/槽环
  // （焊盘边缘沿孔边分瓣）。只认同一封装 owner、金属化焊盘、且接界落在几何误差界内；
  // 不能把外部槽孔接触或焊盘侵入槽区一并豁免。
  for (const it of items) {
    if (!['real-clearance', 'spacing-review', 'unexplained'].includes(it.cls) || it.errorType !== 'Safe Spacing') continue;
    const geo = it.geometry;
    if (!geo?.slotOwner || !Number.isFinite(geo.signedGapMm)) continue;
    const pad = [it.primA, it.primB].find(p => p && p.kind === 'pad');
    const slot = [it.primA, it.primB].find(p => p && p.kind === 'Slot Region');
    if (!pad || !slot || !pad.component || pad.component !== geo.slotOwner) continue;
    const srcPad = (ir.prims ?? []).find(p => p.kind === 'pad' && p.id === pad.id);
    if (!srcPad?.raw?.plated) continue;
    if (Math.abs(geo.signedGapMm) > Math.max(it.epsMm ?? 0, 1e-6) + 1e-9) continue;
    const fp = String(componentFootprints[pad.designator] ?? '');
    it.cls = 'engine-noise';
    it.rootCause = 'footprint-slot-contact';
    it.footprintSlot = { component: pad.component, designator: pad.designator ?? '', footprint: fp };
    delete it.unresolvedReason;
    delete it.decision;
    delete it.alternatives;
    it.evidence = `位号 ${pad.designator ?? '?'} 的封装 ${fp || '(未命名)'} 内自带 Slot Region（同一器件 ${pad.component}），金属化焊盘边缘与该槽区相接；` +
      `有符号净距 ${geo.signedGapMm.toExponential(2)} mm 落在近似误差界内，属于同一封装金属化安装孔/槽环的设计意图，按 engine-noise 豁免（不凭邻近铜推断）。`;
  }
  // 外径等于自身圆孔直径且无网名的焊盘没有环形铜面积：引擎仍以 TH Pad 报出的
  // 那一条与 Hole 对同一钻孔的判词重复，不能按铜焊盘重复计数；孔边界净距在 Hole 分支复核。
  for (const it of items) {
    if (!['spacing-review', 'unexplained'].includes(it.cls) || it.errorType !== 'Safe Spacing') continue;
    const pad = [it.primA, it.primB].find(p => p && p.kind === 'pad');
    if (!pad) continue;
    const srcPad = (ir.prims ?? []).find(p => p.kind === 'pad' && p.id === pad.id);
    if (!srcPad || String(srcPad.net ?? '').trim() || !isZeroAnnulusPad(srcPad)) continue;
    it.cls = 'engine-noise';
    it.rootCause = 'zero-annulus-pad';
    it.zeroAnnulusPad = { designator: pad.designator ?? '', padNumber: srcPad.padNumber ?? '', holeMm: srcPad.raw.hole.width * 0.0254 };
    delete it.unresolvedReason;
    delete it.decision;
    it.evidence = `位号 ${pad.designator ?? '?'} 的 ${pad.padNumber ?? '?'} 号焊盘外径与圆孔直径同为 ${(srcPad.raw.hole.width * 0.0254).toFixed(4)} mm，环形铜面积为零；` +
      '该 TH Pad 判词是同一钻孔的重复表述，按 engine-noise 处理，钻孔边界净距由对应的 Hole 判词另行复核。';
  }
  const counts = {};
  for (const c of [...CLASSES, ...NON_GEOMETRIC]) counts[c] = 0;
  for (const it of items) counts[it.cls] = (counts[it.cls] ?? 0) + 1;

  const ambiguous = items.filter((i) => i.association && i.association.agree === false).length;
  const identityAmbiguous = items.filter((i) => i.association?.identityAmbiguous).length;

  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    engine: { total: drc.totalCount ?? null, violations: (drc.violations ?? []).length, state: drc.drcState ?? null },
    units: { drcBaseMm: 0.254, note: 'clearance / minDistance 均以 0.254mm 为单位，已换算为 mm' },
    counts,unboundGroups,bridges,
    realCount: realCount(counts),
    waivableCount: (counts['same-net-contact'] ?? 0) + (counts['engine-noise'] ?? 0),
    association: {
      assocTolMm: assocTol,
      ambiguous,
      identityAmbiguous,
      note: '同板离线 ID 需通过几何复核，孔间距单独量取。对象关联先按类型与共同铜层收窄，再用引擎 minDistance 确认；分类只由本地实测决定',
    },
    assumptions: [
      '分类由本地几何实测（mm）决定，引擎的 clearance/minDistance 只用来确认"它说的是哪一对"',
      '判定是三段的：d̂−ε ≥ 要求 → 满足；d̂+ε < 要求 → 违规；区间跨阈 → 未裁定（unexplained）',
      'ε = 两个图元各自的几何近似误差上界（弦高/多边形近似）+ 计算噪声 1e-9 mm；界算不出来时判未裁定，不当 0',
      '同板 ID 仅在类型、层、位置、间距均相符时收窄对象。剩余多解且结论不同时保持未裁定',
      '两个对象必须共享铜层才构成同层接触证据（异层重合不算短路）',
      '坐标邻域半径取 max(3×要求值, 1.5 mm)，超出范围的图元不参与关联',
    ],
    support: supportMatrix(),
    items,
  };
}
