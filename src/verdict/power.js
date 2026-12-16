import { capsuleDist, segLen } from '../geom/dist.js';
import { detectStages } from './topology.js';

export const powerScope = '依据网络名和已解析的直线段筛查。长度为全网分支之和，未计覆铜、焊盘和过孔长度。候选需结合原理图、工作电流与回流路径复核，不能据此判断安规、温升或 EMI 达标。';
const roles = [
  ['switch', /^(?:(?:(?:BB|BUCK|BOOST)_)?SW(?:_[LR])?|SW_NODE|LX|PHASE|VSW)\d*$/],
  ['gate', /^(?:[HL]GATE|GATE[HL]|(?:BB_)?[HL]DRV|[HL]S_DRV|DRV[HL]|[HL]O(?:_Q\d+_G)?|G[HL][ABC]?)\d*$/],
  ['sense', /^(?:CS[PN][A-Z]?|ISEN[SPN]?|SENSE[PN+-]?|FB|VFB|VSENSE|CUR_SENSE|SHUNT(?:_\w+)?_[PN]|SR[PN])\d*$/],
  ['rail', /^(?:(?:V(?:IN|OUT|BUS[AC]?|BAT|CC|DD)|BAT[+-]?)\d*(?:_[A-Z0-9]+)*|\+?\d+V\d*)$/],
  ['ground', /^(?:[AP]GND|GND|GNDPWR)\d*$/],
];
export function powerRole(name) {
  // KiCad 层级网络仅用末级识别角色，分组始终保留完整路径。
  const path = String(name).toUpperCase();
  const base = path.split('/').at(-1).split('_$')[0];
  return roles.find(([, pattern]) => pattern.test(base))?.[0] ?? null;
}
const fmt = n => Number(n.toFixed(4));
const point = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// 找两段中心线最接近的位置，用于画布定位。间距数值始终由公共几何内核计算。
function nearest(a, b, c, d) {
  const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y;
  const det = ux * vy - uy * vx;
  if (det) {
    const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / det;
    const u = ((c.x - a.x) * uy - (c.y - a.y) * ux) / det;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { x: a.x + ux * t, y: a.y + uy * t };
  }
  function project(p, q, r) {
    const x = r.x - q.x, y = r.y - q.y;
    const t = Math.min(1, Math.max(0, ((p.x - q.x) * x + (p.y - q.y) * y) / (x*x + y*y)));
    const foot = { x: q.x + t*x, y: q.y + t*y };
    return { center: mid(p, foot), distance: segLen(p, foot) };
  }
  return [project(a,c,d), project(b,c,d), project(c,a,b), project(d,a,b)]
    .sort((p,q) => p.distance - q.distance)[0].center;
}

export function reviewPower(ir, conn = null, options = {}) {
  const limits = { gapMm: 0.5, minWidthMm: 0.3, gateMm: 15, ...options.limits };
  for (const key of Object.keys(limits)) {
    if (!['gapMm','minWidthMm','gateMm'].includes(key) || !Number.isFinite(limits[key]) || limits[key] <= 0)
      throw new Error('无效的电源筛查参数 ' + key);
  }
  const groups = new Map(), rows = [], skipped = { invalidSegments: 0, arcs: 0 };
  const shunts = new Map();
  if (options.roles !== undefined && (!options.roles || Array.isArray(options.roles) || typeof options.roles !== 'object'))
    throw new Error('roles 应为网络到角色的映射');
  if (options.limits !== undefined && (!options.limits || Array.isArray(options.limits) || typeof options.limits !== 'object'))
    throw new Error('limits 应为筛查值对象');
  const roleOf = name => Object.hasOwn(options.roles ?? {}, name) ? options.roles[name] : powerRole(name);
  const topology=detectStages(ir,roleOf);
  const inferred=new Set(topology.stages.flatMap(s=>s.loops.map(l=>l.sw)));
  for (const p of ir.prims) {
    if (!p.net) continue;
    const role = roleOf(p.net) ?? (inferred.has(p.net) ? 'switch' : null);
    if (!role || role === 'ignore') continue;
    if (!roles.some(([k]) => k === role)) throw new Error('未知网络角色 ' + role);
    if (!groups.has(p.net)) groups.set(p.net, { net: p.net, role, segments: [], pads: [], vias: 0, length: 0 });
    const group = groups.get(p.net);
    if (p.kind === 'pad' && point(p)) {
      group.pads.push(p);
      const ref = p.raw?.designator ?? p.designator;
      if (role === 'sense' && /^R\d/i.test(ref ?? '')) {
        const key = p.raw?.component || ref;
        if (!shunts.has(key)) shunts.set(key, { ref, pads: [] });
        shunts.get(key).pads.push(p);
      }
    }
    if (p.kind === 'via') group.vias++;
    if (p.kind === 'arc') skipped.arcs++;
    if (p.kind !== 'track') continue;
    if (!Array.isArray(p.points) || p.points.length < 2 || !Number.isFinite(p.width) || p.width <= 0 ||
        !Array.isArray(p.layerIds) || !p.layerIds.length) { skipped.invalidSegments++; continue; }
    for (let i = 1; i < p.points.length; i++) {
      const a = p.points[i-1], b = p.points[i];
      if (!point(a) || !point(b) || segLen(a,b) === 0) { skipped.invalidSegments++; continue; }
      const length = segLen(a,b);
      group.length += length;
      group.segments.push({ a, b, length, width: p.width, uid: p.uid, layers: p.layerIds });
    }
  }
  const all = [...groups.values()];
  function add(kind, level, nets, at, uids, detail, advice, valueMm = null) {
    rows.push({ kind, level, nets, x: fmt(at.x), y: fmt(at.y), uids, detail, advice,
      valueMm: valueMm === null ? null : fmt(valueMm) });
  }
  const metrics = all.map(g => {
    const min = g.segments.reduce((m,s) => !m || s.width < m.width ? s : m, null);
    if (min && g.role === 'rail' && min.width + 1e-6 < limits.minWidthMm) {
      add('线宽', 2, [g.net], mid(min.a,min.b), [min.uid],
        '最窄线段 ' + fmt(min.width) + ' mm，低于筛查值 ' + limits.minWidthMm + ' mm。',
        '确认该段是负载主路径还是取样支线，再核对并联铜皮、铜厚和设计电流。', min.width);
    }
    if (min && g.role === 'gate') {
      const long = g.segments.reduce((a,b) => a.length >= b.length ? a : b);
      const suspect = g.length > limits.gateMm || g.vias > 0;
      add('栅极', suspect ? 2 : 3, [g.net], mid(long.a,long.b), [long.uid],
        '全网走线 ' + fmt(g.length) + ' mm，过孔 ' + g.vias + ' 个，长度筛查值 ' + limits.gateMm + ' mm。',
        '对照驱动输出、栅极和源极回流，确认驱动回路是否绕行。全网长度不等于单条驱动路径。', g.length);
    }
    return { net: g.net, role: g.role, trackMm: fmt(g.length), minWidthMm: min ? fmt(min.width) : null,
      vias: g.vias, pads: g.pads.length, segments: g.segments.length };
  });
  for (const {ref, pads} of shunts.values()) {
    const pos = pads.find(p => /^CSP/i.test(p.net)), neg = pads.find(p => /^CSN/i.test(p.net));
    if (pos && neg && pos.net !== neg.net) {
      add('采样', 3, [pos.net, neg.net], mid(pos,neg), [pos.uid,neg.uid],
        ref + ' 的两端连接采样候选网络。', '核对器件阻值、正负端与放大器引脚，确认两根取样线从电阻端子独立引出。仅凭网络名不能确认 Kelvin 接法。');
    }
  }
  let comparisons = 0, measuredPairs = 0, closestMm = null, truncated = false;
  // 大板限制计算量。部分扫描明确标注，不以零命中推断无问题。
  scan: for (const sw of all.filter(g => g.role === 'switch' && g.segments.length)) {
    for (const sense of all.filter(g => g.role === 'sense' && g.segments.length)) {
      let best = null;
      for (const a of sw.segments) for (const b of sense.segments) {
        if (++comparisons > 1000000) { truncated = true; break scan; }
        if (!a.layers.some(l => b.layers.includes(l))) continue;
        const mm = capsuleDist(a.a,a.b,a.width/2,b.a,b.b,b.width/2);
        if (!best || mm < best.mm) best = { a, b, mm };
      }
      if (!best) continue;
      measuredPairs++;
      const { a, b, mm } = best;
      closestMm = Math.min(closestMm ?? Infinity, mm);
      if (mm + 1e-6 < limits.gapMm) add('同层间距', mm <= 0 ? 1 : 2, [sw.net,sense.net],
        nearest(a.a,a.b,b.a,b.b), [a.uid,b.uid],
        '开关与采样候选线净距 ' + fmt(mm) + ' mm，筛查值 ' + limits.gapMm + ' mm。',
        '先确认网络用途，再核查开关铜区、并行长度及参考平面。该几何距离不能量化实际耦合。', mm);
    }
  }
  for (const short of conn?.shorts ?? []) {
    const nets = short.nets.filter(n => groups.has(n));
    if (nets.length < 2 || !point(short.position)) continue;
    const grounds = nets.filter(n => groups.get(n).role === 'ground');
    add(grounds.length >= 2 ? '地网' : '跨网连通', 1, nets, short.position, (short.uids ?? []).slice(0,4),
      '独立连通重建发现同一铜连通体包含多个具名网络。', '回查网表、单点连接、Net Tie 及覆铜填充。标记为连通体代表位置。');
  }
  rows.sort((a,b) => a.level - b.level || a.kind.localeCompare(b.kind, 'zh') || a.nets[0].localeCompare(b.nets[0]));
  const warnings = [];
  const audit=ir.exportMeta?.associations;
  const instance=ir.exportMeta?.instance;
  if(audit?.remapped?.length)warnings.push('板内定制封装重新关联 '+audit.remapped.length+' 个现存焊盘，使用板上尺寸和位置。');
  if(audit?.vias?.length)warnings.push(audit.vias.length+' 个封装过孔独立建模。');
  if(audit?.recovered?.length)warnings.push('按器件库补全 '+audit.recovered.length+' 个封装，已按关联后图元复算。');
  if(instance?.padBindings>instance?.padInstances)warnings.push((instance.padBindings-instance.padInstances)+' 条焊盘绑定没进 IR，不是没有焊盘。');
  if(audit?.netlistSha256 && audit.filled && audit.conflicts)warnings.push('同板网表确认 '+audit.confirmed+' 条，新增网名 '+audit.filled.length+' 条，冲突 '+audit.conflicts.length+' 条。未绑定引脚需核对原理图。');
  if(audit?.duplicatePads?.length)warnings.push(audit.duplicatePads.length+' 个焊盘 ID 有重复绑定，请查看导入明细。');
  for (const name of Object.keys(options.roles ?? {})) {
    if (!ir.prims.some(p => p.net === name)) warnings.push('配置的网络未匹配到图元：' + name);
  }
  if (!metrics.length) warnings.push('未识别电源网络，请检查网络名或指定角色。');
  if (!measuredPairs) warnings.push('没有可比较的同层开关与采样走线对。');
  if (!shunts.size || !rows.some(r => r.kind === '采样')) warnings.push('未定位到跨接 CSP 和 CSN 的电阻，请人工核对采样端点。');
  if (!conn) warnings.push('未执行独立连通重建。');
  if (skipped.invalidSegments || skipped.arcs) warnings.push('未计入 ' + skipped.invalidSegments + ' 个无效线段和 ' + skipped.arcs + ' 个圆弧图元。');
  if (truncated) warnings.push('达到线段对上限，仅覆盖部分间距。');
  return { limits, scope: powerScope, topology, metrics, rows, measuredPairs, closestMm: closestMm === null ? null : fmt(closestMm),
    truncated, warnings, priority: rows.filter(r => r.level < 3).length };
}
