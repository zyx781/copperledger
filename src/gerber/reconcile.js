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
 * | 焊盘+过孔数 ↔ Gerber flash 数 | 对已定位的分片焊盘单独计数 |
 * | 走线面积 ↔ Gerber draw 面积 | 软对比（弧走线会被拆段、区域化，面积口径不同） |
 * | 覆铜面积 | epro2 离线实填对 G36，泪滴单列。编辑器通道只有轮廓时不可比 |
 *
 * 软对比只报数、不下结论；硬约束不满足才判 `mismatch`。
 */

import { realizePrim } from '../verdict/shapes.js';
import { outlineBBox } from '../ir/outline.js';
import { withPolygonQueries } from '../geom/polyindex.js';
import { profileBounds } from '../ir/profile.js';
import { polyArea } from './measure.js';
import { buildConnectivity } from '../verdict/connect.js';
import { compareShorts, gerberConnectivity, joinNetsOntoGerber } from './connectivity.js';
import { kicadGerberLayers, kicadPadLabels, attachGerberLabels, padCopperEvidence } from './kicad.js';
import { kicadFootprintCopper } from './footprint.js';
import { irCopperCoverage } from './coverage.js';
import { gerberBounds } from './parse.js';
import { nativePlot } from './easyeda-drill.js';
import { checkTrackLines } from './easyeda-lines.js';
import { checkViaDrills, separateSurfacePads } from './easyeda-drill.js';
import { easyEdaLayers, checkCutouts, easyEdaRegionPads, easyEdaCircleFills, checkPlaneZones } from './easyeda.js';

/**
 * Gerber 扩展名 → IR 层号（外层固定，内层用 .G<n>）。
 *
 * R10：编辑器把第 1 个内层分配为 15（技能文档的 INNER_1 = 15），
 * 而行业 Gerber 惯例 .G1/.G2 就是"第 1/2 个内层"。所以映射是 **14 + k**，
 * 不是 13 + k。旧版少一位，会让内层对到错的层上——而且因为两层图元都"存在"，
 * 对账还会显示 pass。`>0 && 20` 这种越界一律返回 null，由调用方按"层缺失"处理。
 *
 * @param {string} name
 * @param {Record<string, number>} [override] 显式映射（其他导出器可按文件覆盖）
 * @returns {number|'outline'|null}
 */
export function layerOfFile(name, override = {}) {
  const n = String(name).toUpperCase();
  if (Object.prototype.hasOwnProperty.call(override, n)) return override[n];
  if (n.endsWith('.GTL')) return 1;
  if (n.endsWith('.GBL')) return 2;
  if (n.endsWith('.GKO')) return 'outline';
  const m = /\.G(\d+)$/.exec(n);
  if (m) {
    const k = Number(m[1]);
    return k >= 1 && k <= 30 ? 14 + k : null;
  }
  return null;
}

/**
 * IR 侧按层汇总面积与计数（与 Gerber 侧独立实现，互为印证）。
 *
 * 同时算两个包围盒（F108）：
 *   `bbox`        全部铜（含**板外**图元，例如 X86-PC 的 PCIEX1_1 有 38 个焊盘落在板框外，F89）
 *   `bboxInBoard` 只有与板框包围盒相交的铜 —— 这才是能与 Gerber 对得上的口径
 * 编辑器的 Gerber 只画板上铜，拿"含板外焊盘"的 bbox 去比，会把 55 mm 的差算成"缺铜/多铜"。
 *
 * @param {any} ir
 * @param {{outlineBox?: {minX:number,minY:number,maxX:number,maxY:number}|null}} [opts]
 */
export function summarizeIr(ir, opts = {}) {
  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);
  const ob = opts.outlineBox ?? null;
  /** @type {Map<number, any>} */
  const perLayer = new Map();
  const get = (id) => {
    if (!perLayer.has(id)) {
      perLayer.set(id, {
        pads: 0, vias: 0, tracks: 0, pours: 0,
        areaPadMm2: 0, areaViaMm2: 0, areaTrackMm2: 0, areaPourMm2: 0,
        bbox: null,
        bboxInBoard: null,
      });
    }
    return perLayer.get(id);
  };
  const extend = (box, pts) => {
    if (!pts.length) return;
    if (!box.bbox) box.bbox = { minX: pts[0].x, minY: pts[0].y, maxX: pts[0].x, maxY: pts[0].y };
    for (const p of pts) {
      if (p.x < box.bbox.minX) box.bbox.minX = p.x;
      if (p.x > box.bbox.maxX) box.bbox.maxX = p.x;
      if (p.y < box.bbox.minY) box.bbox.minY = p.y;
      if (p.y > box.bbox.maxY) box.bbox.maxY = p.y;
    }
    if (!ob) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    // 与板框包围盒不相交 → 这块铜在板外，Gerber 不会画它
    if (maxX < ob.minX || minX > ob.maxX || maxY < ob.minY || minY > ob.maxY) return;
    if (!box.bboxInBoard) box.bboxInBoard = { minX, minY, maxX, maxY };
    for (const k of ['minX', 'minY', 'maxX', 'maxY']) {
      const v = k === 'minX' ? minX : k === 'maxX' ? maxX : k === 'minY' ? minY : maxY;
      if (k === 'minX' ? v < box.bboxInBoard.minX : k === 'maxX' ? v > box.bboxInBoard.maxX
        : k === 'minY' ? v < box.bboxInBoard.minY : v > box.bboxInBoard.maxY) box.bboxInBoard[k] = v;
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
      if (p.kind==='copperRect') {
        // 矩形与半径 r 的圆盘做外扩。空心矩形需扣除内框，不能把四角或填充交叠重复相加。
        const [a,,b]=p.points,r=p.width/2,w=Math.abs(a.x-b.x),h=Math.abs(a.y-b.y);
        const outer=w*h+2*r*(w+h)+Math.PI*r*r;
        const inner=p.filled ? 0 : Math.max(0,w-2*r)*Math.max(0,h-2*r);
        box.copperRects=(box.copperRects??0)+1;
        box.areaRectMm2=(box.areaRectMm2??0)+outer-inner;
        pts.push({x:Math.min(a.x,b.x)-r,y:Math.min(a.y,b.y)-r},{x:Math.max(a.x,b.x)+r,y:Math.max(a.y,b.y)+r});
      }
      if (p.kind === 'pour' && (p.edgeWidth || p.stroke)) {
        for (const {bbox:b} of r.shapes)
          pts.push({x:b.minX,y:b.minY},{x:b.maxX,y:b.maxY});
      }
      extend(box, pts);
      if (p.kind === 'pad') { box.pads++; box.areaPadMm2 += area; }
      else if (p.kind === 'via') { box.vias++; box.areaViaMm2 += area; }
      else if (p.kind === 'track') { box.tracks++; box.areaTrackMm2 += area; }
      else if (p.kind === 'teardrop') {
        box.teardrops=(box.teardrops ?? 0)+1;
        box.areaTeardropMm2=(box.areaTeardropMm2 ?? 0)+area;
      }
      // G36/G37 只比较区域面积。D01 描边与区域、相邻线段重叠，不能累加当成并集。
      else if (p.kind === 'pour' && p.stroke) box.pourStrokePaths = (box.pourStrokePaths ?? 0) + 1;
      else if (p.kind === 'pour') { box.pours++; box.areaPourMm2 += area; }
    }
  }
  for (const box of perLayer.values()) {
    if (box.teardrops) box.areaTeardropMm2=+box.areaTeardropMm2.toFixed(4);
    if (box.copperRects) box.areaRectMm2=+box.areaRectMm2.toFixed(4);
    for (const k of ['areaPadMm2', 'areaViaMm2', 'areaTrackMm2', 'areaPourMm2']) {
      box[k] = +box[k].toFixed(4);
    }
  }
  return perLayer;
}

/**
 * 两个 bbox 的相对偏差（宽高差）、是否被包含，以及**是否只是整体平移**。
 *
 * 为什么要多一个 `sameExtent`（F108 实测出来的）：编辑器的 Gerber 按**导出原点**落坐标，
 * 而 IR 用板内坐标，两者常常差一个常数平移。实测 X86-PC（4 层）：
 *   Gerber 179.13×224.05 @(-42.6,-83.1)   IR 179.13×224.05 @(0.4,-224.0)
 * 宽高**完全相同**、只是平移 43 mm —— 旧版按"必须包含"判 FAIL，等于把"原点不同"
 * 说成"Gerber 画出 IR 之外的铜"，于是每一块有原点偏移的板都会红。
 * 平移不改变形状，所以这里单独标出来交给调用方按"同尺寸、平移 N mm"通过。
 */
export function bboxCompare(inner, outer, tolMm) {
  if (!inner || !outer) {
    return { contained: null, dw: null, dh: null, sameExtent: null, dx: null, dy: null };
  }
  const dw = +((inner.maxX - inner.minX) - (outer.maxX - outer.minX)).toFixed(4);
  const dh = +((inner.maxY - inner.minY) - (outer.maxY - outer.minY)).toFixed(4);
  const dx = +(((inner.minX + inner.maxX) - (outer.minX + outer.maxX)) / 2).toFixed(4);
  const dy = +(((inner.minY + inner.maxY) - (outer.minY + outer.maxY)) / 2).toFixed(4);
  const contained =
    inner.minX >= outer.minX - tolMm && inner.maxX <= outer.maxX + tolMm &&
    inner.minY >= outer.minY - tolMm && inner.maxY <= outer.maxY + tolMm;
  const sameExtent = Math.abs(dw) <= tolMm && Math.abs(dh) <= tolMm;
  return { contained, dw, dh, sameExtent, dx, dy };
}

/**
 * 对账主函数。
 *
 * 三态结论（R11/R12 之后）：
 *   pass        所有必须项都过，且没有"未支持的制造语义"降级
 *   mismatch    有必须项失败
 *   incomplete  没有失败项，但有必需项无法判定（缺板框、不支持的语义、覆盖通道未跑）
 * 旧版只有 pass / mismatch，于是"解析器点名了不支持的 SR 步进重复"仍然 pass。
 *
 * @param {any} ir
 * @param {{name:string, summary:any, parsed?:any}[]} gerberLayers 已解析并汇总的 Gerber 层
 * @param {{tolMm?:number, areaTolRatio?:number, coverageMin?:number,
 *          viaDrills?:{name:string,text:string}[], pth?:{name:string,text:string}[], npth?:{name:string,text:string}[],
 *          unsupportedPolicy?:'unknown'|'fail'|'ignore', layerMap?:Record<string,number>}} [opts]
 */
export function reconcile(ir, gerberLayers, opts = {}) {
  return withPolygonQueries(()=>compareLayers(ir,gerberLayers,opts));
}

function compareLayers(ir,gerberLayers,opts){
  const tolMm = opts.tolMm ?? 0.5;
  const areaTol = opts.areaTolRatio ?? 0.05;
  const coverageMin = opts.coverageMin ?? 0.98;
  const unsupportedPolicy = opts.unsupportedPolicy ?? 'unknown';
  const irOutlineBox = outlineBBox(ir.outline);
  const trace = ir.exportMeta?.channel==='epro2-offline' && ir.exportMeta.outlineTrace;
  const partial = !!trace?.partial || ir.outline?.raw?.complete===false && ir.exportMeta?.channel==='epro2-offline';
  const irByLayer = summarizeIr(ir, { outlineBox: partial ? null : irOutlineBox });

  const copperLayers = (ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id);

  /** @type {any[]} */
  const layers = [];
  const checks = [];
  /** 解析器明确点名"不支持"的制造语义（铜层 / 板框才算审计范围） */
  const unsupportedSemantics = [];

  const kicad = ir.channel === 'kicad-offline' || ir.exportMeta?.channel === 'kicad-offline';
  const eda = kicad ? null : easyEdaLayers(ir,
    gerberLayers.map(g => ({ ...g, layer:layerOfFile(g.name, opts.layerMap) })),checks);
  const prepared = eda ? eda.layers : kicadGerberLayers(ir,gerberLayers,checks,opts.layerMap);
  const drill=eda && checkViaDrills(ir,eda,copperLayers,opts.viaDrills,checks);
  const trackLines=eda && checkTrackLines(ir,eda,checks);
  const layersVerified=kicad && !checks.length;
  const gerberPads = kicad ? kicadPadLabels(ir,prepared,checks) : null;
  if (ir.exportMeta?.pendingPolys) checks.push({
    name:'铜层 POLY 描边', ok:null,
    detail:'存在未读通的铜层折线，不能用已建模部分代表整层。',
  });
  if (ir.exportMeta?.viaRings?.pending) checks.push({
    name:'过孔内层焊环', ok:null,
    detail:'存在无法确认的隐藏层声明，不能按全层过孔作出通过结论。',
  });
  const pours=ir.exportMeta?.channel==='epro2-offline' && ir.exportMeta.pours;
  if(pours?.empty>0){
    const rows=pours.unfilled;
    const note=Array.isArray(rows) && rows.length===pours.empty ?
      '其中单线折返 '+rows.filter(t=>t.retraced).length+' 块，已保存空数组 '+rows.filter(t=>t.state==='empty').length+
      ' 块。'+rows.slice(0,6).map(t=>t.id+'@L'+t.layer+' '+(t.net||'无网名')).join('、')+'。' : '';
    checks.push({name:'未保存填充结果的覆铜',ok:null,
      detail:pours.empty+' 块覆铜没有可用的 POURED 结果。'+note+'仅核对已保存的铜，不能代替重铺后的检查。'});
  }
  const strokes=ir.exportMeta?.pours?.pendingStrokes;
  if (strokes!==undefined && strokes!==0) {
    checks.push({name:'覆铜描边覆盖范围',ok:null,
      detail:Number.isSafeInteger(strokes) && strokes>0
        ? `${strokes} 条 POURED 描边未计入铜形，须核对同版 Gerber 中的线宽及连接。`
        : 'POURED 描边计数无效，请从原始工程重新导入。'});
  }
  const pending=ir.exportMeta?.planes?.pendingLayers;
  if(pending?.length)checks.push({name:'内电层填充覆盖范围',ok:null,detail:`层 ${pending.join('、')} 缺少可验证的 LAYER_FILL，平面铜待核。`});
  const outlineGerber = prepared.find(g => g.layer === 'outline');
  // KiCad 原始坐标已验证才比较位置。编辑器导出可以另设原点，保留原有尺寸口径。
  const outlineBox = kicad ? ir.kicadProfile?.bbox ?? irOutlineBox : trace?.bounds ?? irOutlineBox;
  const cutouts=eda && checkCutouts(ir,eda,outlineGerber,opts.npth,checks);
  const plot = outlineGerber?.parsed;
  const unsupportedProfile = outlineGerber?.summary.unsupported ?? [];
  const profile = kicad && plot && !plot.flashes.length && !plot.regions.length && !unsupportedProfile.length
    ? profileBounds(plot.draws.map(d=>[d.a,d.b]),0.0001) : null;
  if (outlineGerber && unsupportedProfile.length) {
    unsupportedSemantics.push({layerId:'outline',file:outlineGerber.name,items:unsupportedProfile.slice(0,8),count:unsupportedProfile.length});
    checks.push({name:'板框制造语义',ok:unsupportedPolicy==='fail' ? false : null,detail:unsupportedProfile.slice(0,3).join('、')});
  }
  if (outlineGerber && !outlineBox) {
    const why=ir.kicadProfile?.reason;
    checks.push({name:'板框尺寸',ok:null,detail:why ? 'Edge.Cuts '+why+'，无法对账' : 'Gerber 有板框，但 IR 没有板框（无法对账）'});
  } else if (outlineGerber && kicad && !profile) {
    checks.push({name:'板框尺寸',ok:null,detail:'Gerber 板框未确认单一闭环，不能用局部包围盒判断通过。'});
  } else if (outlineGerber) {
    const bg=profile?.bbox ?? cutouts?.box ?? outlineGerber.summary.bbox;
    const bi=outlineBox;
    const cmp=bboxCompare(bg,bi,tolMm);
    const offsetMm=bg ? Math.max(...['minX','maxX','minY','maxY'].map(k=>Math.abs(bg[k]-bi[k]))) : null;
    // 宽高及位置使用原值比较，仅展示时舍入。
    const sizeOk=bg && ['X','Y'].every(k=>Math.abs((bg['max'+k]-bg['min'+k])-(bi['max'+k]-bi['min'+k]))<=tolMm);
    const sizeMatches=!!sizeOk && ((!kicad && !eda?.origin) || offsetMm<=tolMm);
    const incomplete = partial || (!kicad && ir.outline?.raw?.complete===false);
    const ok=trace?.unparsed || (sizeMatches && (incomplete || cutouts?.confirmed===false)) ? null : sizeMatches;
    const note=profile ? `；Gerber 按 ${profile.tolMm} mm 拼接，非零接缝 ${profile.seams} 处，最大 ${profile.maxGapMm.toFixed(7)} mm。仅比较外接尺寸与位置。` : '';
    checks.push({
      name: '板框尺寸（Gerber ↔ IR outline，双向）',
      ok,
      detail: `Gerber ${fmtBox(bg)} vs IR ${fmtBox(bi)}；Δ宽 ${cmp.dw} Δ高 ${cmp.dh} mm，四边最大偏移 ${offsetMm===null ? 'n/a' : offsetMm.toFixed(6)} mm（容差 ±${tolMm}）`+note+
        (trace ? '。加工范围含板级路径 '+trace.pieces+' 条、封装路径 '+trace.footprintEdges.length+' 条'+
          (trace.gapsMm.length ? '，开链首尾距离 '+trace.gapsMm.join(' / ')+' mm' : '')+
          (trace.ambiguous ? '，存在端点歧义' : '')+(trace.degenerate ? '，存在退化路径' : '')+(trace.unparsed ? '，有路径没进 IR，不是没有' : '') : '')+
        (incomplete ? '。未确认完整闭合外框，仅比较加工范围，仍须复核。' : ''),
    });
  } else {
    checks.push({ name: '板框尺寸', ok: false, detail: 'Gerber 里没有可识别的板框文件' });
  }

  for (const g of prepared) {
    const layerId = g.layer;
    if (layerId === null || layerId === 'outline') continue;
    const box = irByLayer.get(layerId) ?? { pads: 0, vias: 0, tracks: 0, pours: 0, areaPadMm2: 0, areaViaMm2: 0, areaTrackMm2: 0, areaPourMm2: 0, bbox: null };
    const s = g.summary;
    // 图形仍参加制造侧的连通检查。只将有源声明且分组完整的图形单列核算，
    // 缺少独立的字形或像素模型时，不能把整层判为通过。
    const declared=(ir.exportMeta?.copperGraphics??[]).filter(t=>t.layer===layerId);
    const groups=eda?.origin && nativePlot(g) ? g.parsed.graphics??[] : [];
    const arts=groups.filter(t=>declared.some(d=>d.group===t.group));
    const graphicRegions=new Set(),graphicDraws=new Set();
    for(const t of arts){
      for(let i=t.region;i<t.regionEnd;i++)graphicRegions.add(g.parsed.regions[i]);
      for(let i=t.draw;i<t.drawEnd;i++)graphicDraws.add(g.parsed.draws[i]);
    }
    const artCount=graphicRegions.size;
    const artArea=[...graphicRegions].reduce((a,r)=>a+polyArea(r.pts)-
      (r.holes??[]).reduce((n,h)=>n+polyArea(h),0),0);
    const graphics=declared.length || groups.length ? {declared,groups,regions:artCount,draws:graphicDraws.size,areaMm2:artArea} : null;
    if(graphics)checks.push({name:'层 '+layerId+'：铜层文字与图片',ok:null,
      detail:'源文件声明 '+declared.length+' 个，按制造分组单列 '+artCount+' 块正片区域、'+graphicDraws.size+
        ' 道描边。字形和图像铜未独立重建，需复核实际铜形和避空。'});

    // R12：解析器明确点名"不支持"的语义，几何上就是"少了一部分铜"。
    // 旧版把它写进 unsupported 列表后照样 pass；现在进入门禁：
    // 默认让结论降级为 incomplete（unknown），把 policy 设成 'fail' 则直接 mismatch。
    const uns = Array.isArray(s.unsupported) ? s.unsupported : [];
    if (uns.length) {
      unsupportedSemantics.push({ layerId, file: g.name, items: uns.slice(0, 8), count: uns.length });
      const ok = unsupportedPolicy === 'ignore' ? true : unsupportedPolicy === 'fail' ? false : null;
      checks.push({
        name: `层 ${layerId}：不支持的制造语义`,
        ok,
        detail: `${uns.length} 项未建模：${uns.slice(0, 4).join(' / ')}${uns.length > 4 ? ' …' : ''}` +
          `（策略 ${unsupportedPolicy}：这些铜没有被读入，不能当作"已核对"）`,
      });
    }

    // 只对一一定位的独立铜块追加计数。重复曝光或缺块仍保留原判词。
    const extra = gerberPads?.splitFlashes.filter(f=>f.layer===layerId).reduce((n,f)=>n+f.pieces-1,0) ?? 0;
    const padRegions=eda && !eda.unconfirmed ? easyEdaRegionPads(ir,g,copperLayers) : null;
    const inRegions=padRegions?.matched.length??0;
    if(padRegions) checks.push({
      name:`层 ${layerId}：嘉立创多边形焊盘 ↔ Gerber Pad 区域`,
      ok:inRegions===padRegions.count,
      detail:`Pad 组 ${padRegions.count} 个区域，逐个按闭合轮廓唯一定位 ${inRegions} 个。其余不抵扣闪绘数和覆铜面积。`,
    });
    const circles = eda && !eda.unconfirmed ? easyEdaCircleFills(ir, g) : null;
    const inFlashes = circles?.matched.length ?? 0;
    if (circles) checks.push({
      name: `层 ${layerId}：嘉立创圆形填充 ↔ Gerber Circle 闪绘`,
      ok: inFlashes === circles.expected && inFlashes === circles.found,
      detail: `IR ${circles.expected} 个实心圆，Circle 组 ${circles.found} 个闪绘，按位置与直径唯一对应 ${inFlashes} 个。`,
    });
    const mounts = drill?.excluded?.size ? g.parsed.flashes.filter(f=>drill.excluded.has(f)) : [];
    const flashWant = box.pads + box.vias + extra - inRegions + inFlashes + mounts.length;
    const flashDiff = s.flashes - flashWant;
    const missingPart = gerberPads?.rows.some(p=>p.layer===layerId && p.reason==='splitFlashMismatch');
    const flashOk = flashDiff!==0 ? false : missingPart ? null : true;
    checks.push({
      name: `层 ${layerId}：焊盘+过孔 ↔ Gerber flash`,
      ok: flashOk,
      detail: `IR ${flashWant}（焊盘 ${box.pads} + 过孔 ${box.vias}${extra?' + 分片闪绘 '+extra:''}${inRegions?' − 区域焊盘 '+inRegions:''}${inFlashes?' + 圆形填充 '+inFlashes:''}${mounts.length?' + 等径孔曝光 '+mounts.length:''}） vs Gerber ${s.flashes}，差 ${flashDiff}` +
        (missingPart ? '。分片焊盘尚未逐块定位，数量相符也不能确认曝光完整。' : ''),
    });

    const irSolid = box.areaPadMm2 + box.areaViaMm2 + box.areaTrackMm2 + (box.areaRectMm2??0);
    const drilledArea=mounts.reduce((a,f)=>a+Math.PI*(g.parsed.apertures.get(f.ap).diameter/2)**2,0);
    const gSolid = s.areaFlashMm2 + s.areaDrawMm2 - (circles?.plotAreaMm2 ?? 0) - drilledArea;

    // draw 还含填充边界和辐条，不能当成走线总面积。保留原始比值作诊断。
    // F212 的边界宽度只用于铜形核对。G36 面积不累加 D01，F214 另查泪滴。

    // 与 Gerber 比"板内铜"：板外焊盘（F89）编辑器不画，混进来会把差值算成缺铜（F108）。
    const irBoxForCmp = box.bboxInBoard ?? box.bbox;
    const copperBox=mounts.length || arts.length ? gerberBounds({
      flashes:g.parsed.flashes.filter(f=>!drill?.excluded?.has(f)),
      draws:g.parsed.draws.filter(d=>!graphicDraws.has(d)),
      regions:g.parsed.regions.filter(r=>!graphicRegions.has(r))}) : s.bbox;
    const cmp = bboxCompare(copperBox, irBoxForCmp, tolMm);
    // 同尺寸 + 只是平移 = 坐标系原点不同，不是"Gerber 多画了铜"（F108）。
    const alignedByTranslation = !kicad && !eda?.origin && cmp.contained === false && cmp.sameExtent === true;
    const offBoardNote = box.bboxInBoard && box.bbox
      && (box.bboxInBoard.minX !== box.bbox.minX || box.bboxInBoard.maxX !== box.bbox.maxX
        || box.bboxInBoard.minY !== box.bbox.minY || box.bboxInBoard.maxY !== box.bbox.maxY)
      ? `；IR 全部铜 ${fmtBox(box.bbox)}（含板外图元，口径不同，不参与本项）`
      : '';
    checks.push({
      name: `层 ${layerId}：Gerber 铜落在 IR 铜范围内`,
      // 这一项只查"Gerber 没画出 IR 范围之外的铜"，是单向的；
      // 反向（IR 的铜是否都出现在 Gerber 里）由下面的覆盖检查负责（R14）。
      ok: cmp.contained !== false || alignedByTranslation,
      detail: `Gerber ${fmtBox(copperBox)} vs IR ${fmtBox(irBoxForCmp)}；Δ宽 ${cmp.dw} Δ高 ${cmp.dh} mm`
        + (alignedByTranslation ? `；同尺寸但原点不同，整体平移 (${cmp.dx}, ${cmp.dy}) mm —— 按平移后比较，判通过` : '')
        + offBoardNote,
    });

    // 覆铜：只有离线通道的 IR 是**填充结果**，这时面积才与 Gerber 的 region 可比
    const offlineFills = ir.exportMeta?.channel === 'epro2-offline';
    // F214 保留所有区域的原始统计，带明确分组的泪滴单独核对，不能用多余泪滴补足缺失的覆铜。
    const planes=eda && !eda.unconfirmed ? checkPlaneZones(ir,g) : null;
    if(planes)checks.push({name:`层 ${layerId}：内电层正片和避空孔逐环核对`,ok:planes.ok,
      detail:`IR ${planes.expected} 块 / ${planes.irHoles} 孔，Gerber ${planes.found} 块 / ${planes.plotHoles} 孔，外形和所属孔均对应 ${planes.matched} 块。`});
    const tdCount = s.teardrops ?? 0, tdIr = box.teardrops ?? 0;
    const tdArea = s.areaTeardropMm2 ?? 0, tdWant = box.areaTeardropMm2 ?? 0;
    const otherArea = s.areaRegionMm2 - tdArea - (padRegions?.areaMm2??0) - artArea;
    if (offlineFills && (tdCount || tdIr)) {
      const paired = tdIr === tdCount && tdWant > 0 && Math.abs(tdArea/tdWant-1) <= areaTol;
      checks.push({
        name: `层 ${layerId}：泪滴数量和面积 ↔ Gerber TearDrop`,
        ok: paired,
        detail: `IR ${tdIr} 个 / ${tdWant.toFixed(4)} mm²，Gerber 泪滴组 ${tdCount} 个 / ${tdArea.toFixed(4)} mm²`,
      });
    }
    let pourCheck = null;
    const remaining = box.pours - inFlashes;
    const regionWant = remaining ? box.areaPourMm2 - (circles?.irAreaMm2 ?? 0) : 0;
    const irFillNote = inFlashes ? `，扣除 ${inFlashes} 个单独核实的圆形闪绘后 ${regionWant.toFixed(2)} mm²` : '';
    if (offlineFills && box.pours > 0) {
      const ratio = regionWant > 0 ? otherArea / regionWant : null;
      const ok = !remaining ? s.regions === tdCount + inRegions + artCount :
        ratio === null ? null : Math.abs(ratio - 1) <= areaTol;
      pourCheck = { ratio, ok };
      checks.push({
        name: `层 ${layerId}：覆铜填充面积 ↔ Gerber region`,
        ok,
        detail: `IR ${box.areaPourMm2.toFixed(2)} mm²（${box.pours} 块填充${irFillNote}）vs Gerber ${otherArea.toFixed(2)} mm²（${s.regions-tdCount-inRegions-artCount} 块剩余区域），比 ${ratio === null ? 'n/a' : ratio.toFixed(4)}`,
      });
    }

    layers.push({
      layerId,
      file: g.name,
      gerber: {
        flashes: s.flashes, draws: s.draws, regions: s.regions,
        areaFlashMm2: s.areaFlashMm2, areaDrawMm2: s.areaDrawMm2, areaRegionMm2: s.areaRegionMm2,
        areaTotalMm2: s.areaTotalMm2,
        ...(tdCount ? {teardrops:tdCount,areaTeardropMm2:tdArea} : {}),
        ...(padRegions ? {padRegions} : {}),
        ...(graphics ? {graphics,copperBox} : {}),
        ...(circles ? {circleFills:circles} : {}),
        ...(mounts.length ? {mechanicalFlashes:mounts.length,copperBox} : {}),
        ...(planes ? {planes,rawRegions:s.rawRegions} : {}),
        approximated: s.approximated,
        bbox: s.bbox,
        unsupported: s.unsupported,
      },
      ir: {
        pads: box.pads, vias: box.vias, tracks: box.tracks, pours: box.pours,
        ...(extra ? {extraPieceFlashes:extra} : {}),
        ...(box.copperRects ? {copperRects:box.copperRects,areaRectMm2:box.areaRectMm2} : {}),
        areaPadMm2: box.areaPadMm2, areaViaMm2: box.areaViaMm2, areaTrackMm2: box.areaTrackMm2,
        areaPourMm2: box.areaPourMm2,
        ...(tdIr ? {teardrops:tdIr,areaTeardropMm2:tdWant} : {}),
        ...(box.pourStrokePaths ? {pourStrokePaths: box.pourStrokePaths} : {}),
        bbox: box.bbox,
      },
      areaInfo: {
        irSolidMm2: +irSolid.toFixed(4),
        gerberSolidMm2: +gSolid.toFixed(4),
        ratio: irSolid > 0 ? +(gSolid / irSolid).toFixed(4) : null,
        comparable: false,
        why: 'Gerber 区域与光圈描边可能重叠，逐项面积未做几何并集。面积只报数不判定。',
      },
      pourCheck,
      // 覆铜：编辑器通道的 IR 只有轮廓、Gerber 是真实填充 —— 口径不同，只报数不判定
      pourNote: box.pours
        ? `IR 覆铜 ${box.pours} 块、面积 ${box.areaPourMm2.toFixed(2)} mm²（${offlineFills ? '填充结果' : kicad ? '板文件保存的填充，部分可能待核，不按面积判定' : '只有轮廓，与 Gerber 的填充不可比'}${irFillNote}）。Gerber 剩余区域 ${s.regions-tdCount-inRegions-artCount} 块、面积 ${otherArea.toFixed(2)} mm²`
        : box.pourStrokePaths ? `本层有 ${box.pourStrokePaths} 条覆铜描边路径，无填充区域` : 'IR 里这一层没有覆铜',
    });
  }

  // 期望存在的铜层是否都在 Gerber 里
  const seen = new Set(layers.map((l) => l.layerId));
  for (const id of copperLayers) {
    if (!seen.has(id)) checks.push({ name: `层 ${id} 缺失`, ok: false, detail: 'IR 有这一铜层，Gerber 里没有对应文件' });
  }

  // ---- 制造输出侧的连通重建 + 网络贴合 ----
  //
  // 此处独立于文件的网络标注，制造侧只判断
  // "哪些铜连在一起"。把版图的网络名贴上去，就能问出两个只有这一步才能问的问题：
  //   ① 版图判为不同网络的铜，制造输出里是不是连成了一体？（漏判）
  //   ② 版图判为短路的网络，制造输出里是否真的连着？（印证）
  let crossCheck = null;
  const canCross = !eda?.unconfirmed && opts.crossCheck !== false && prepared.every(l=>l.parsed && (l.layer===null || !l.parsed.unconfirmedErasures));
  if (canCross) {
    // 原图、面积汇总及原始闪绘总数保留，只有铜连通与采样跳过已核实的等径孔圆盘。
    const exposed=drill?.excluded?.size ? prepared.map(g=>!Number.isInteger(g.layer) ? g :
      {...g,parsed:{...g.parsed,flashes:g.parsed.flashes.filter(f=>!drill.excluded.has(f))}}) : prepared;
    const separate=eda && drill?.report?.confirmed ? separateSurfacePads(ir,eda,opts.pth,opts.viaDrills) : null;
    const gconn = gerberConnectivity(exposed,separate?.flashes);
    const missingLines=new Set(trackLines?.missing?.map(t=>t.uid));
    const join = joinNetsOntoGerber(ir, gconn, {missingLines});
    const irConn = buildConnectivity(ir, {collectPadBridges:!!eda});
    const shorts = compareShorts(irConn, join);

    crossCheck = {
      gerber: {
        prims: gconn.meta.prims,
        components: gconn.meta.components,
        throughConnections: gconn.meta.throughConnections,
        ...(separate?.pairs.length ? {separateSurfacePads:separate.pairs} : {}),
        partialThroughConnections: gconn.meta.partialThroughConnections,
        approximated: gconn.meta.approximated,
        skipped: gconn.meta.skipped,
        copperLayers: gconn.meta.copperLayerIds,
        perLayer: gconn.meta.perLayer,
      },
      ir: { components: irConn.summary.components, shorts: irConn.summary.shorts,
        ...(irConn.padBridges?.length ? {padBridges:irConn.padBridges} : {}) },
      join: {
        irPrimsWithNet: join.irPrimsWithNet,
        matched: join.matched,
        unmatched: join.unmatched,
        unmatchedItems: join.unmatchedItems,
        ...(join.withheld ? {withheld:join.withheld} : {}),
        fillsChecked: join.fillsChecked,
        outlinesSkipped: join.outlinesSkipped,
        pourGeometryUsable: join.pourGeometryUsable,
        componentsWithNets: join.componentsWithNets,
        multiNet: join.multiNet.slice(0, 20),
        multiNetCount: join.multiNet.length,
      },
      shorts,
      note: kicad ? '已确认填充才参与贴合。制造侧按几何重建，贯通关系为推断。对照跨网连接与已定位焊盘的分片关系，不直接比较全板连通体数量。' : [
        '连通体数量两边不可直接比：版图的覆铜按"只与同网合并"处理（F15），会把大片同网铜并成一体，',
        '而 Gerber 里是真实填充铜，边界更碎。所以这里只比"有没有跨网连接"，不比条数。',
      ].join(''),
    };


    if (kicad) {
      attachGerberLabels(gconn,join);
      const evidence=padCopperEvidence(ir,gerberPads.rows,irConn.splitPads??[],prepared,gconn,
        layersVerified,irConn.contactReview?.terminals,join.multiNet);
      if (evidence) {
        crossCheck.padCopper=evidence;
        const conflicts=evidence.pieces.filter(s=>s.samePartition===false);
        if (conflicts.length) checks.push({name:'KiCad 分片焊盘整板连通分组',ok:false,
          detail:`${conflicts.length} 个焊盘的分片在版图和 Gerber 中的回接关系不同，请核对制造铜层。`});
      }
      crossCheck.footprintCopper=kicadFootprintCopper(ir,gconn,join,prepared,gerberPads);
      const {graphics,located,ambiguous,contacts,confirmedContacts,linked}=crossCheck.footprintCopper.counts;
      if (graphics) checks.push({
        name:'KiCad 制造文件封装铜图形',
        ok:located===graphics && confirmedContacts===contacts ? true : null,
        detail:`参与接触的封装铜图形 ${graphics} 个，按位号、层和完整几何定位 ${located} 个，歧义 ${ambiguous} 个。`+
          `制造铜直接接触已核对 ${confirmedContacts}/${contacts} 对，${linked} 个图形同时接触两个或更多已标注网络。未核对的对象见 crossCheck.footprintCopper，不能按无接触处理。`,
      });
    }
    if (kicad && irConn.summary.splitPads) {
      crossCheck.ir.splitPads=irConn.splitPads;
      const count=irConn.splitPads.filter(p=>p.boardComponents.length>1).length;
      checks.push({name:'KiCad 自定义焊盘内的连通',ok:false,
        detail:`${irConn.summary.splitPads} 个焊盘内部铜块分离，其中 ${count} 个在已建模的整板铜上仍分离。请按位号和脚号核对实物。`});
    }
    if (kicad && join.outlinesSkipped) {
      checks.push({ name:'KiCad 待核填充',ok:null,detail:`有 ${join.outlinesSkipped} 个未确认的覆铜图元不能贴合，请核对导出时的填充版本。` });
    }
    if (join.withheld) {
      const count=new Set(join.withheld.map(t=>t.uid)).size;
      checks.push({name:'缺少独立走线的网名归属',ok:null,
        detail:count+' 条未定位的直线碰到其他制造铜，保留几何命中，不据此贴网名。逐项见 crossCheck.join.withheld。'});
    }
    const rate = join.irPrimsWithNet ? join.matched / join.irPrimsWithNet : 1;
    checks.push({
      name: '对账：版图铜都能在 Gerber 里找到对应',
      ok: kicad ? join.unmatched === 0 : rate < 0.999 ? false : join.withheld ? null : true,
      detail: `有网络的版图图元 ${join.irPrimsWithNet}，配上 ${join.matched}（${(rate * 100).toFixed(2)}%），配不上 ${join.unmatched}` +
        (join.outlinesSkipped ? `，跳过覆铜轮廓或未确认填充 ${join.outlinesSkipped} 个` : ''),
    });
    checks.push({
      name: '对账：制造输出里没有多余的跨网连接',
      ok: join.multiNet.length ? false : join.withheld ? null : true,
      detail: join.multiNet.length === 0
        ? (join.withheld ? '存在未定位的独立直线，不能确认跨网情况。' :
           `Gerber 侧 ${gconn.meta.components} 个连通体，贴到网络的 ${join.componentsWithNets} 个，没有一个同时含两个网络`)
        : `${join.multiNet.length} 个连通体同时含多个网络：` +
          join.multiNet.slice(0, 5).map((m) => `${m.nets.join('×')} 包围盒中心@${m.position?.x},${m.position?.y}`).join('  '),
    });
    if (shorts.irShortPairs > 0) {
      checks.push({
        name: '对账：版图报的短路在制造输出里得到印证',
        ok: shorts.onlyInIr.length === 0,
        detail: `版图 ${shorts.irShortPairs} 对短路，Gerber 印证 ${shorts.confirmedByGerber.length} 对` +
          (shorts.onlyInIr.length ? `，未被印证：${shorts.onlyInIr.slice(0, 5).join(' ')}` : ''),
      });
    }

    // R14：覆盖率（版图铜是否**完整**出现在制造输出里）
    //
    // 贴合只证明碰到过，采样用来追查局部缺口。一条 10 mm 的走线只导出 1 mm
    // 也能贴上，但厂里就是断的——这一项专门抓这种情况。
    const cov = irCopperCoverage(ir, gconn, { coverageMin });
    crossCheck.coverage = cov;
    checks.push({
      name: '对账：版图铜被 Gerber 铜完整覆盖（按图元采样检查）',
      ok: cov.coverage === null ? null : cov.lowCoveragePrims ? false : cov.interiorSamples.missing ? null : true,
      detail: cov.coverage === null
        ? `无法计算（${cov.skipped.join('；')}）`
        : `${cov.irPrimsChecked} 个有网络的版图图元、${cov.samples} 个采样点，覆盖率 ${(cov.coverage * 100).toFixed(3)}%（阈值 ${(coverageMin * 100).toFixed(1)}%），` +
          `覆盖不足的图元 ${cov.lowCoveragePrims} 个` +
          (cov.offenders.length
            ? `；最差：${cov.offenders.slice(0, 3).map((o) => `${o.kind}#${o.uid}(${o.net}) ${(o.coverage * 100).toFixed(1)}%@${o.position.x},${o.position.y}`).join('  ')}`
            : ''),
    });
    if (cov.skipped.length) {
      for (const s of cov.skipped) checks.push({ name: '对账：覆盖率范围', ok: cov.interiorSamples?.missing ? null : true, detail: s });
    }
  }

  const failed = checks.filter((c) => c.ok === false);
  const unknown = checks.filter((c) => c.ok === null);
  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    irChannel: ir.exportMeta?.channel ?? ir.channel ?? 'editor',
    gerberFiles: prepared.map(g => ({ name:g.name, layer:g.layer, ...g.summary,
      ...(kicad ? { fileAttributes:g.parsed?.fileAttributes, boardFrame:g.layer !== null } : {}) })),
    ...(kicad ? { gerberPads } : {}),
    ...(eda?.origin ? {canvasOriginMm:eda.origin} : {}),
    ...(drill ? {viaDrills:drill.report} : {}),
    ...(cutouts ? {cutouts} : {}),
    ...(trackLines ? {trackLines} : {}),
    ...(pours?.unfilled?.length ? {unfilled:pours.unfilled} : {}),
    layers,
    crossCheck,
    unsupportedSemantics,
    ...(kicad ? {profile:{board:ir.kicadProfile ?? null,gerber:profile}} : {}),
    checks,
    // 三态：mismatch（有失败项）> incomplete（有无法判定的必需项）> pass
    verdict: failed.length ? 'mismatch' : unknown.length ? 'incomplete' : 'pass',
    failedCount: failed.length,
    unknownCount: unknown.length,
    assumptions: [
      '三源指：PCB 网络声明（PAD_NET/net 字段）／版图铜几何／制造输出。原理图网表与 PCB 的完整一致性是独立能力，不在本对账里',
      '面积按图元面积之和统计，未扣除重叠，绝对值不等于实际铜面积',
      '矩形/长圆光圈沿线段扫过的面积是近似（见 approximated.draws）',
      '已核对 KiCad 与嘉立创各四类宏闪绘。嘉立创局部避空限经过验证的内电层 PlaneZone 和外层文字镂空。其他宏、擦除极性和步进重复默认 incomplete，policy=fail 时 mismatch。',
      '总面积按图元求和，仅作参考。嘉立创离线覆铜区域及明确分组的泪滴分别核对，D01 描边不重复加入 G36 区域面积。',
      '仅 epro2-offline 比较覆铜面积。KiCad 实填区域按图元参与贴合，未确认的填充另列。',
      kicad ? '按 KiCad 文件用途和板层顺序对齐，Gerber 的 Y 取反到板坐标。未拟合平移或旋转。焊盘标注按位号、脚号、层和中心点核对，位置容差 0.001 mm。'
        : '内层 Gerber（.G<n>）映射为 IR 的 14+n（编辑器第 1 个内层 = 15），可用 layerMap 显式覆盖；'
        + '已用 X86-PC（4 层，真实导出 `Gerber_InnerLayer1.G1`/`Gerber_InnerLayer2.G2`）实测确认：'
        + '按此映射，四个铜层的覆铜面积比 0.9993～1.0006（F108）',
      kicad ? '若使用镜像或自定义导出原点，请重新按原点导出。相同网名或相同坐标不能证明工程版本相同。'
        : eda?.origin ? `嘉立创板坐标 = Gerber 坐标 + CANVAS 原点 (${eda.origin.x}, ${eda.origin.y}) mm。光圈内的相对坐标不变，未按图形拟合偏移。`
        : 'Gerber 按导出原点落坐标、IR 用板内坐标：两者常差一个常数平移；「铜落在范围内」在"同尺寸 + 平移"时判通过并报出平移量，'
        + 'IR 侧只用与板框相交的铜（板外图元编辑器不画，F89/F108）',
      ...(partial ? ['板框不完整，不按局部轮廓过滤铜。板框尺寸包含开口路径，不能据此认定闭合。'] : []),
      '覆盖率为采样点命中率，走线步长不超过 0.2 mm，容差 0.02 mm，不保证整段连续',
      'Gerber 仅在同坐标、同标准光圈的实际闪绘层间推定连接，排除宏闪绘、SMDPad 表贴焊盘和 WasherPad 非金属化孔垫环，未核对钻孔和镀层',
      '连通体数量的两边差异不作判据，只比较跨网连接',
    ],
  };
}

function fmtBox(b) {
  if (!b) return 'n/a';
  return `${(b.maxX - b.minX).toFixed(2)}×${(b.maxY - b.minY).toFixed(2)}mm @${b.minX.toFixed(1)},${b.minY.toFixed(1)}`;
}