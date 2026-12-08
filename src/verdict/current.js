/**
 * 电气判词（二）：载流能力。
 *
 * 用的是 **IPC-2221** 的经典经验式，不是 IPC-2152 图表族：
 *
 *     I = k · ΔT^0.44 · A^0.725        （I 单位 A，A 单位 mil²，ΔT 单位 ℃）
 *
 * 反解得：
 *
 *     ΔT = ( I / (k · A^0.725) )^(1/0.44)
 *
 * k = 0.048（外层）/ 0.024（内层）。
 *
 * 为什么不用 IPC-2152：IPC-2152 是一族曲线，没有公开闭式解；强行"实现"它只会得到
 * 一个看起来精确、实际无法复核的数。本项目宁可给一个可复核的保守估计，
 * 并把"这是 IPC-2221、对宽铜偏保守"写在 assumptions 里。
 *
 * 输入是显式的：哪条网络走多大电流、允许多少温升。工具不猜电流。
 */

const OZ_TO_MIL = 1.378;      // 1 oz 铜厚 ≈ 1.378 mil (35 µm)
const MM_TO_MIL = 1 / 0.0254;

/** @typedef {{net:string, amp:number, maxRiseC?:number, note?:string}} CurrentSpec */

/**
 * IPC-2221 温升。
 * @param {number} amp 电流（A）
 * @param {number} areaMil2 截面积（mil²）
 * @param {'outer'|'inner'} layerKind
 * @returns {number|null} ΔT（℃），参数非法返回 null
 */
export function riseC(amp, areaMil2, layerKind = 'outer') {
  if (!(amp > 0) || !(areaMil2 > 0)) return null;
  const k = layerKind === 'inner' ? 0.024 : 0.048;
  return (amp / (k * Math.pow(areaMil2, 0.725))) ** (1 / 0.44);
}

/**
 * 反解：给定电流与允许温升，需要多少截面积（mil²）。
 * @param {number} amp
 * @param {number} maxRiseC
 * @param {'outer'|'inner'} layerKind
 */
export function requiredAreaMil2(amp, maxRiseC, layerKind = 'outer') {
  if (!(amp > 0) || !(maxRiseC > 0)) return null;
  const k = layerKind === 'inner' ? 0.024 : 0.048;
  // A = ( I / (k · ΔT^0.44) )^(1/0.725)
  return (amp / (k * Math.pow(maxRiseC, 0.44))) ** (1 / 0.725);
}

/** 圆形截面积（mil²），用于过孔环宽 */
const annulusMil2 = (odMil, idMil) => (Math.PI / 4) * (odMil * odMil - idMil * idMil);

/**
 * @param {any} ir
 * @param {{currents: CurrentSpec[], thicknessOz?: number, copperThicknessOzByLayer?: Record<string, number>}} cfg
 */
export function checkCurrent(ir, cfg) {
  const thicknessOz = cfg.thicknessOz ?? 1;
  /**
   * 逐层铜厚覆盖（R13）。
   *
   * 为什么必须实现而不是留个类型声明：真实板的铜厚**逐层不同**——
   * 外层 1 oz、内层 2 oz、大电流层 4 oz 是常态。只读全局 thicknessOz 时，
   * 用户写了 `copperThicknessOzByLayer` 却得不到任何变化，等于拿着错的
   * 截面积去算温升，而且报告里看不出来（数字照旧、看着还挺像结论）。
   * 现在：有覆盖就用覆盖，并把每层实际采用的 oz 写进结果。
   */
  const ozOf = (layerId) => {
    const byLayer = cfg.copperThicknessOzByLayer;
    if (byLayer && byLayer !== null && typeof byLayer === 'object') {
      const v = byLayer[String(layerId)];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    }
    return thicknessOz;
  };
  const copperLayers = new Set((ir.layers ?? []).filter((l) => l.kind === 'copper').map((l) => l.id));
  // 内层：除 1、2 之外的铜层
  const isInner = (layerId) => layerId !== 1 && layerId !== 2;

  /** @type {Map<string, {tracks:any[], vias:any[], pours:any[]}>} */
  const byNet = new Map();
  for (const p of ir.prims ?? []) {
    const net = p.net ?? '';
    if (!net) continue;
    if (!byNet.has(net)) byNet.set(net, { tracks: [], vias: [], pours: [] });
    const e = byNet.get(net);
    if (p.kind === 'track') e.tracks.push(p);
    else if (p.kind === 'via') e.vias.push(p);
    else if (p.kind === 'pour') e.pours.push(p);
  }

  const results = [];
  for (const spec of cfg.currents ?? []) {
    const entry = byNet.get(spec.net);
    const maxRise = spec.maxRiseC ?? 10;
    const rec = {
      net: spec.net,
      amp: spec.amp,
      maxRiseC: maxRise,
      thicknessOz,
      tracks: 0,
      vias: 0,
      pours: 0,
      minWidthMil: null,
      minAreaMil2: null,
      requiredAreaMil2: null,
      bottleneck: null,
      viaAreaMil2: null,
      riseC: null,
      verdict: 'unknown',
      evidence: '',
    };

    if (!entry) {
      rec.evidence = `板上没有找到网络 ${spec.net} 的铜`;
      results.push(rec);
      continue;
    }
    rec.tracks = entry.tracks.length;
    rec.vias = entry.vias.length;
    rec.pours = entry.pours.length;

    // 最窄的走线就是瓶颈（含它所在的层类型与**该层**实际铜厚）
    let worst = null;
    for (const t of entry.tracks) {
      const layerId = (t.layerIds ?? [])[0] ?? 1;
      if (!copperLayers.has(layerId)) continue;
      const widthMil = (t.width ?? 0) * MM_TO_MIL;
      if (!(widthMil > 0)) continue;
      const layerOz = ozOf(layerId);
      const area = widthMil * layerOz * OZ_TO_MIL;
      const kind = isInner(layerId) ? 'inner' : 'outer';
      const dt = riseC(spec.amp, area, kind);
      const cand = { uid: t.uid, layerId, widthMil, layerOz, areaMil2: area, kind, dt, x: (t.points?.[0]?.x ?? 0), y: (t.points?.[0]?.y ?? 0) };
      if (!worst || (dt ?? Infinity) > (worst.dt ?? Infinity)) worst = cand;
    }

    if (worst) {
      rec.minWidthMil = +worst.widthMil.toFixed(3);
      rec.minAreaMil2 = +worst.areaMil2.toFixed(3);
      rec.riseC = worst.dt === null ? null : +worst.dt.toFixed(3);
      rec.thicknessOz = worst.layerOz;
      rec.bottleneck = {
        uid: worst.uid, layerId: worst.layerId, kind: worst.kind,
        widthMil: +worst.widthMil.toFixed(3),
        thicknessOz: worst.layerOz,
        position: { x: +worst.x.toFixed(4), y: +worst.y.toFixed(4) },
      };
    }

    if (entry.vias.length) {
      const v = entry.vias[0];
      const od = (v.diameter ?? 0) * MM_TO_MIL;
      const id = (v.hole ?? 0) * MM_TO_MIL;
      rec.viaAreaMil2 = +annulusMil2(od, id).toFixed(3);
    }

    const kindForReq = worst?.kind ?? 'outer';
    rec.requiredAreaMil2 = +(requiredAreaMil2(spec.amp, maxRise, kindForReq) ?? NaN).toFixed(3);

    if (rec.riseC === null && !entry.pours.length) {
      rec.verdict = 'unknown';
      rec.evidence = '网络上有铜但没有可计算的走线截面';
    } else if (entry.pours.length && !worst) {
      rec.verdict = 'plane';
      rec.evidence = '网络以整片覆铜为主，不做单线载流判定（覆铜载流需按面积与散热建模）';
    } else if (rec.riseC !== null && rec.riseC <= maxRise) {
      rec.verdict = 'pass';
      rec.evidence = `最窄处 ${rec.minWidthMil} mil（${kindForReq}，层 ${rec.bottleneck?.layerId}）× ${rec.thicknessOz} oz → 截面积 ${rec.minAreaMil2} mil²，`
        + `${spec.amp} A 下温升约 ${rec.riseC} ℃ ≤ 允许 ${maxRise} ℃`;
    } else {
      rec.verdict = 'over';
      const oz = rec.thicknessOz ?? thicknessOz;
      rec.evidence = `最窄处 ${rec.minWidthMil} mil（${kindForReq}，层 ${rec.bottleneck?.layerId}）× ${oz} oz → 截面积 ${rec.minAreaMil2} mil²，`
        + `${spec.amp} A 下温升约 ${rec.riseC} ℃ > 允许 ${maxRise} ℃；`
        + `按 IPC-2221 需至少 ${rec.requiredAreaMil2} mil²（该层铜厚下约 ${(rec.requiredAreaMil2 / (oz * OZ_TO_MIL)).toFixed(1)} mil 宽）`;
    }
    results.push(rec);
  }

  return {
    generatedAt: new Date().toISOString(),
    project: ir.project ?? '',
    results,
    over: results.filter((r) => r.verdict === 'over').length,
    assumptions: [
      '使用 IPC-2221 经验式 I = k·ΔT^0.44·A^0.725（k 外层 0.048 / 内层 0.024），不是 IPC-2152 图表族',
      'IPC-2221 对宽铜偏保守：实际温升通常低于本估算',
      '铜厚按配置的 oz 折算（1 oz ≈ 1.378 mil）：copperThicknessOzByLayer 优先于全局 thicknessOz（R13）',
      '未读取叠层里的实际铜厚，也没有做铜箔/镀层分离',
      '走线按"最窄一段"取瓶颈，未做电流在并联路径间的分配',
      '过孔只报环宽截面积（(π/4)(OD²−ID²)），这不是孔壁镀铜的载流截面，不能当成过孔载流结论',
      '覆铜不参与单线载流判定',
    ],
  };
}