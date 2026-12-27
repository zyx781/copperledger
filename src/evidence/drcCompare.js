/**
 * 把 KiCad 的 DRC 判词与我们的间距扫描/连通重建**逐对象对账**。
 *
 * 这是本项目第一次拿第二条独立实现当尺子。两条轴分开算，因为它们的假设量不一样：
 *
 *   轴 1「接触/重叠」：KiCad `shorting_items` / `tracks_crossing` vs 我们的 `state==='contact'`。
 *      **零假设**——只看两块异网铜有没有贴上，不需要任何间距规则值。这条轴最硬。
 *   轴 2「间距违规」：KiCad `clearance` vs 我们的 `state==='violation'`。
 *      需要"要求值"，而要求值来自 `.kicad_pro` 的网络类（单文件 `.kicad_pcb` 里没有）。
 *      所以这里必须显式给一个假设值（默认 0.2 mm = KiCad 默认网络类），
 *      并把它写进输出的 `assumptions`——**不许让读者以为这是从板子里读出来的**。
 *
 * 配对方式：优先按 **uuid 对**（KiCad 的 `items[].uuid` 就是文件里 `(uuid …)` 那个值，
 * 我们在导入时把它记进了 `prim.raw.uuid`）。任一侧缺 uuid → 退化为位置匹配（1 µm）。
 * 两种匹配的结果分开计数，缺 uuid 的数量单独报，不许混进"对上了"里。
 */

import { contactReviewer, summarizeContactReview } from '../verdict/kicadIntent.js';
import { matchFootprintCopper } from './kicadArtwork.js';
import { isDeepStrictEqual } from 'node:util';
import { ptSegDist } from '../geom/dist.js';
import { layerIdOf } from '../ir/kicadpcb.js';
import { realizePrim, primApproxErrMm, shapeDist } from '../verdict/shapes.js';

export const POS_TOL_MM = 1e-3;
export const DEFAULT_ASSUMED_CLEARANCE_MM = 0.2;

// 旧版 KiCad 有短标识符。保留它们，但排除空值、全零标识和键分隔符。
const uuidOf = u => typeof u === 'string' && !u.includes('|') && !/^0+(?:-0+)*$/.test(u.trim()) ? u.trim() : '';
const pairKey = (a, b) => !a || !b || a === b ? null : (a < b ? `${a}|${b}` : `${b}|${a}`);

// padstack_invalid 也可能源于其他几何，只说明判词和分离铜指向同一焊盘。
// 不以网名或相近位置补猜 UUID，排除项不抵消几何风险。
function padstackReview(parsed,ir,conn) {
  const pads=conn?.splitPads??[];
  const relevant=parsed.violations.filter(v=>v.type==='padstack_invalid');
  const active=relevant.filter(v=>!v.excluded && v.severity!=='exclusion');
  const linked=new Set();
  const records=new Map(), byUuid=new Map();
  const note=v=>({index:v.sourceIndex,description:v.description,items:v.items});
  for (const v of active) {
    const key=v.items.length===1 && uuidOf(v.items[0].uuid);
    if (!key) continue;
    if (!records.has(key)) records.set(key,[]);
    records.get(key).push(v);
  }
  if (pads.length) for (const p of ir?.prims??[]) {
    const id=uuidOf(p.raw?.uuid);
    if (id) byUuid.set(id,byUuid.has(id)?null:p);
  }
  const rows=pads.map(p=>{
    const id=uuidOf(p.uuid),matches=records.get(id),prim=byUuid.get(id);
    if (!prim || prim.uid!==p.uid || matches?.length!==1) return {...p,index:null};
    const [v]=matches;
    const {items,layer}=reportPair(v,parsed.unitToMm);
    if (!finitePoint(items[0].point) || !(distanceToAnchor(prim,items[0].point)<=POS_TOL_MM) ||
        (v.layer && layer===null) || !onLayer(prim,layer)) return {...p,index:null};
    linked.add(v);
    return {...p,index:v.sourceIndex};
  });
  return {reported:active.length, linked:linked.size, rows,
    unlocated:active.filter(v=>!linked.has(v)).map(note),
    excluded:relevant.filter(v=>v.excluded||v.severity==='exclusion').map(note)};
}

// 原生报告指向同网焊盘及铜区，而文件内保存的填充却碰到了焊盘。
// 区 UUID 可以对应不同岛或层。不能把其中一个碰到的岛当作整个区已连通。
function savedFillContacts(active,ir,scale,onlyKiCad) {
  if (!onlyKiCad.length || !(ir?.channel==='kicad-offline' || ir?.exportMeta?.channel==='kicad-offline')) return [];
  const unique=new Map(), rows=[];
  for (const p of ir.prims??[]) {
    const id=uuidOf(p.raw?.uuid);
    if (id) unique.set(id,unique.has(id) ? null : p);
  }
  const stack=ir.layers?.filter(x=>x.kind==='copper').map(x=>x.id)??[];
  for (const v of active) {
    const {items,key,layer}=reportPair(v,scale);
    if (!key || v.type!=='unconnected_items' || (v.layer && layer===null)) continue;
    const [u,w]=items.map(t=>unique.get(t.uuid));
    const [pad,fill,i]=u?.kind==='pad' ? [u,w,0] : [w,u,1];
    const point=items[i].point;
    if (!point || pad?.kind!=='pad' || pad.raw?.from!=='kicad:pad' || fill?.kind!=='pour' ||
        fill.raw?.from!=='kicad:filled_polygon' || fill.geometrySource!=='filled' ||
        pad.padType==='np_thru_hole' || !pad.net || pad.net!==fill.net || !onlyKiCad.includes(pad.net) ||
        !finitePoint(pad) || !(distanceToAnchor(pad,point)<=POS_TOL_MM) ||
        fill.layerIds?.length!==1 || !stack.includes(fill.layerIds[0]) || !onLayer(fill,layer) ||
        !pad.layerIds?.length || !onLayer(pad,fill.layerIds[0]) ||
        !Array.isArray(fill.poly) || fill.poly.length<3 || !fill.poly.every(finitePoint) ||
        fill.holes?.length || pad.raw.shape==='custom') continue;
    const a=realizePrim(pad,stack),b=realizePrim(fill,stack);
    if (a.shapes.length!==1 || b.shapes.length!==1 || !a.layers.includes(fill.layerIds[0])) continue;
    const error=primApproxErrMm(pad,null), zoneError=primApproxErrMm(fill,null);
    const gap=shapeDist(a.shapes[0],b.shapes[0]);
    if (!Number.isFinite(gap) || error===null || zoneError===null || !(gap < -error-zoneError)) continue;
    rows.push({key,net:pad.net,padUid:pad.uid,zoneUid:fill.uid,ref:pad.raw.designator??null,
      pin:pad.padNumber,layer:fill.layerIds[0],x:pad.x,y:pad.y});
  }
  return rows;
}

// 原生 isolated_copper 指向区，不一定指向该区的某一块填充或某一层。
// 只列同区、同网、仅有一个独立填充候选的线索，绝不抵消 unconnected_items。
function isolatedCopper(violations, ir, opens) {
  const rows = violations.filter(v => v.type === 'isolated_copper');
  const result = { reported: rows.length, candidates: [], unlocated: rows.length };
  if (!rows.length) return result;
  const byZone = new Map();
  for (const p of ir?.prims ?? []) {
    const uuid = uuidOf(p.raw?.uuid);
    if (!uuid) continue;
    if (!byZone.has(uuid)) byZone.set(uuid, []);
    byZone.get(uuid).push(p);
  }
  const singles = new Map();
  for (const o of opens ?? []) {
    for (const p of o.isolatedFills ?? []) singles.set(p.uid, o.net);
  }
  const records = new Map();
  for (const v of rows) {
    if (v.items.length !== 1) continue;
    const uuid = uuidOf(v.items[0].uuid);
    if (!uuid) continue;
    if (!records.has(uuid)) records.set(uuid, []);
    records.get(uuid).push(v);
  }
  for (const [uuid, reports] of records) {
    const parts = byZone.get(uuid);
    if (!parts?.length || reports.length !== 1) continue;
    const [v] = reports;
    const net = parts[0].net;
    if (!net || !parts.every(p => p.net === net && p.kind === 'pour' &&
        p.raw?.from === 'kicad:filled_polygon' && p.geometrySource === 'filled')) continue;
    const possible = parts.filter(p => singles.get(p.uid) === net);
    if (possible.length !== 1) continue;
    const [p] = possible;
    const layer = layerIdOf(v.layer);
    if (p.layerIds?.length !== 1 || (v.layer && (layer === null || !p.layerIds.includes(layer)))) continue;
    result.candidates.push({index: v.sourceIndex, uuid, net, uid:p.uid, layers:p.layerIds, zoneParts:parts.length});
    result.unlocated--;
  }
  return result;
}

// 仅标出同一封装明确声明的网络桥。不得凭器件名、接触位置或间接邻接豁免。
function tieGroup(a, b) {
  if (a?.kind !== 'pad' || b?.kind !== 'pad' || !a.raw?.component ||
      a.raw.component !== b.raw?.component || !a.padNumber || !b.padNumber || a.padNumber === b.padNumber) return null;
  for (const field of a.raw.netTieGroups ?? []) {
    if (typeof field !== 'string' || !b.raw.netTieGroups?.includes(field)) continue;
    const members = field.split(',').map(s=>s.trim());
    if (members.includes(a.padNumber) && members.includes(b.padNumber)) {
      return {component:a.raw.component, designator:a.raw.designator, members};
    }
  }
  return null;
}

// 给复核人定位用。网络相符不能证明外部铜也在网络桥的许可区域内。
function contactContext(a, b, bridgePads) {
  const declaredTie = tieGroup(a,b);
  if (declaredTie) return {declaredTie};
  if (a?.kind === 'pad' && b?.kind === 'pad' && a.raw?.component &&
      a.raw.component === b.raw?.component && a.padNumber && a.padNumber === b.padNumber) {
    return {declaredTie:null, samePin:{component:a.raw.component, pad:a.padNumber}};
  }
  const related = [];
  for (const [pad, other] of [[a,b],[b,a]]) {
    if (!pad?.raw?.netTieGroups?.length || !other?.net || pad.net === other.net ||
        other.raw?.component === pad.raw.component) continue;
    for (const peer of bridgePads.get(pad.raw.component) ?? []) {
      if (peer.net !== other.net) continue;
      const group = tieGroup(pad,peer);
      if (group) related.push({...group, padUid:pad.uid, peerUid:peer.uid, peerNet:peer.net});
    }
  }
  return related.length ? {declaredTie:null, relatedTies:related} : {declaredTie:null};
}

/** 图元 uid → uuid（导入时写进 raw.uuid；没有就是空串） */
export function uuidByUidOf(ir) {
  const m = new Map();
  for (const p of ir?.prims ?? []) m.set(p.uid, uuidOf(p.raw?.uuid));
  return m;
}

const finitePoint = p => Number.isFinite(p?.x) && Number.isFinite(p?.y);
function distanceToAnchor(p, point) {
  if (p?.kind === 'track' && p.points?.length >= 2) {
    let d = Infinity;
    for (let i = 1; i < p.points.length; i++) {
      d = Math.min(d, ptSegDist(point, p.points[i - 1], p.points[i]));
    }
    return d;
  }
  const anchor = p?.raw?.from === 'kicad:pad' ? p.raw.drillCenter ?? p : p;
  return finitePoint(anchor) ? Math.hypot(point.x - anchor.x, point.y - anchor.y) : Infinity;
}

// 仅在双方都能确定铜层时排除矛盾。12 是 IR 里的多层焊盘标识。
const onLayer = (p, layer) => layer === null || !p?.layerIds?.length ||
  p.layerIds.includes(12) || p.layerIds.includes(layer);

function reportPair(v, scale) {
  const items = v.items.map(({ uuid, pos }) => ({
    uuid: uuidOf(uuid),
    point: finitePoint(pos) && Number.isFinite(scale) && scale > 0
      ? { x: pos.x * scale, y: pos.y * scale } : null,
  }));
  const key = items.length === 2 ? pairKey(items[0].uuid, items[1].uuid) : null;
  return { v, items, key, layer: layerIdOf(v.layer) };
}

// 同名副本交换焊盘 UUID 后，无序 UUID 对不变，必须按各自的锚点核对。
// KiCad 偏心焊盘使用钻孔锚点。走线允许在线宽内，不推断覆铜或其他格式的库坐标。
function compatibleUuid(row, pair) {
  if (!onLayer(pair.a, row.layer) || !onLayer(pair.b, row.layer)) return false;
  return row.items.every(({ uuid, point }) => {
    const p = uuid === pair.aId ? pair.a : pair.b;
    if (point && p.raw?.from === 'kicad:pad' && finitePoint(p.raw.drillCenter ?? p)) {
      return distanceToAnchor(p,point) <= POS_TOL_MM;
    }
    if (!point || p.raw?.from !== 'kicad:segment' || p.points?.length !== 2 ||
        !p.points.every(finitePoint) || !Number.isFinite(p.width)) return true;
    return distanceToAnchor(p, point) <= p.width / 2 + POS_TOL_MM;
  });
}

// 位置线索只对两条 item 各自的坐标有效。整条违规的 pos 不能替代任何一个对象。
function rescuePositions(rows, remaining, knownIds) {
  const noKey = remaining.filter(p => !p.key);
  const fits = (item, p, id) => {
    if (item.uuid && (id || knownIds.has(item.uuid)) && item.uuid !== id) return false;
    return distanceToAnchor(p, item.point) <= POS_TOL_MM;
  };
  const unique = [];
  let ambiguousByPos = 0;
  for (const row of rows) {
    const [x, y] = row.items;
    if (row.items.length !== 2 || !x.point || !y.point || row.conflict || (x.uuid && x.uuid === y.uuid)) continue;
    const candidates = [];
    for (const p of row.key ? noKey : remaining) {
      if (!p.a || !p.b || p.a === p.b || (p.aId && p.aId === p.bId)) continue;
      if (!onLayer(p.a, row.layer) || !onLayer(p.b, row.layer)) continue;
      if ((fits(x, p.a, p.aId) && fits(y, p.b, p.bId)) ||
          (fits(y, p.a, p.aId) && fits(x, p.b, p.bId))) {
        p.votes++;
        candidates.push(p);
      }
    }
    if (candidates.length === 1) unique.push(candidates[0]);
    else if (candidates.length > 1) ambiguousByPos++;
  }
  // 双向唯一，一条我方判词不能被多条报告复用。歧义与输入顺序无关。
  const rescuedByPos = unique.filter(p => p.votes === 1).length;
  return { rescuedByPos, ambiguousByPos: ambiguousByPos + unique.length - rescuedByPos };
}

// 排除证据单独列出。工程里的历史条目只说明同一对 UUID 曾被记录。
// 本次报告的 excluded 标记与未排除记录可共存，二者都不抵销单方计数。
function contactExclusions(parsed, settings, byKey, ir) {
  const result = {
    unparsed: 0,
    reported: 0, unlocated: 0, rows: [],
  };
  const groups = new Map();
  const inAxis = type => type === 'shorting_items' || type === 'tracks_crossing';
  const records = parsed.violations.filter(v => inAxis(v.type) && (v.excluded || v.severity === 'exclusion'));
  result.reported = records.length;
  if (!records.length && !settings?.entries?.length) return result;
  const ids = new Map();
  for (const obj of [...(ir?.prims ?? []), ...(ir?.reviewLines ?? []), ...(ir?.reviewPolygons ?? [])]) {
    const id = uuidOf(obj.raw?.uuid);
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const lookup = key => {
    const candidates = byKey.get(key);
    if (candidates?.length !== 1) return null;
    const [pair] = candidates;
    if (ids.get(pair.aId) !== 1 || ids.get(pair.bId) !== 1) return null;
    return pair;
  };
  const group = pair => {
    if (!groups.has(pair.key)) groups.set(pair.key, {
      key:pair.key, aUid:pair.a.uid, bUid:pair.b.uid, project:[], mask:[], report:[],
    });
    return groups.get(pair.key);
  };
  for (const [index, entry] of (settings?.entries ?? []).entries()) {
    // 已实测两种形式，原始字符串或 [字符串, 注释]。坐标属于保存的标记，不是焊盘中心。
    const raw = Array.isArray(entry) && entry.length === 2 && typeof entry[1] === 'string' ? entry[0] : entry;
    if (typeof raw !== 'string' || !raw.includes('|')) { result.unparsed++; continue; }
    const [type, x, y, a, b, ...extra] = raw.split('|');
    if (!inAxis(type) && type !== 'solder_mask_bridge') continue;
    const key = pairKey(uuidOf(a),uuidOf(b));
    if (!key || extra.length || ![x,y].every(t => /^-?\d+$/.test(t) && Number.isSafeInteger(Number(t)))) {
      result.unparsed++;
      continue;
    }
    const pair = lookup(key);
    if (!pair) continue;
    group(pair)[inAxis(type) ? 'project' : 'mask'].push({ index, type, positionNm:[Number(x),Number(y)] });
  }
  for (const [i,v] of parsed.violations.entries()) {
    if (!inAxis(v.type)) continue;
    const excluded = !!v.excluded || v.severity === 'exclusion';
    const row = reportPair(v,parsed.unitToMm);
    const pair = lookup(row.key);
    if (!pair || (v.layer && row.layer === null) || !compatibleUuid(row,pair)) {
      if (excluded) result.unlocated++;
      continue;
    }
    group(pair).report.push({ index:v.sourceIndex ?? i, type:v.type, excluded });
  }
  result.rows = [...groups.values()].filter(g => g.project.length || g.mask.length || g.report.some(r => r.excluded));
  return result;
}

// KiCad 把原理图一致性警告放在独立数组。只对一个可唯一定位的焊盘给出关联。
// 不从本地化描述猜测网络，也不把封装级的“缺少焊盘”映射到附近的脚。
function schematicIssues(parsed, ir, bridges, pending, review) {
  const supplied = parsed.schematicParity ?? [];
  const active = supplied.filter(v => !v.excluded && v.severity !== 'exclusion');
  const evidence = (v,i) => ({ index:v.sourceIndex ?? i, severity:v.severity, description:v.description, items:v.items });
  const excludedRows = supplied.flatMap((v,i) => v.type === 'net_conflict' && (v.excluded || v.severity === 'exclusion')
    ? [evidence(v,i)] : []);
  const result = { reported:supplied.length, excluded:supplied.length-active.length,
    byType:{}, netConflicts:0, unlocated:0, rows:[], excludedRows };
  if (!active.length) return result;
  const types = new Map();
  for (const v of active) types.set(v.type,(types.get(v.type) ?? 0)+1);
  result.byType = Object.fromEntries(types);
  result.netConflicts = types.get('net_conflict') ?? 0;
  if (!result.netConflicts) return result;
  const objects = new Map();
  for (const p of [...(ir?.prims ?? []), ...(ir?.reviewLines ?? []), ...(ir?.reviewPolygons ?? [])]) {
    const id = uuidOf(p.raw?.uuid);
    if (id) objects.set(id,objects.has(id) ? null : p);
  }
  const pairs = new Map();
  for (const pair of [...bridges, ...pending, ...review.rows]) {
    for (const uid of new Set([pair.aUid, pair.bUid, pair.primUid, pair.padUid, pair.externalUid])) {
      if (uid == null) continue;
      if (!pairs.has(uid)) pairs.set(uid,[]);
      pairs.get(uid).push(pair);
    }
  }
  for (const [i,v] of supplied.entries()) {
    if (v.type !== 'net_conflict' || v.excluded || v.severity === 'exclusion') continue;
    const row = evidence(v,i);
    const index = row.index;
    result.rows.push(row);
    const { items,layer } = reportPair(v,parsed.unitToMm);
    const pad = items.length===1 && objects.get(items[0].uuid);
    if (!pad || pad.kind !== 'pad' || pad.raw?.from !== 'kicad:pad' ||
        !finitePoint(items[0].point) || !(distanceToAnchor(pad,items[0].point) <= POS_TOL_MM) ||
        (v.layer && layer === null) || !onLayer(pad,layer)) {
      result.unlocated++;
      continue;
    }
    const relevant = pairs.get(pad.uid) ?? [];
    row.pad={uid:pad.uid, uuid:items[0].uuid, ref:pad.raw.designator, pin:pad.padNumber, net:pad.net};
    row.relatedKeys=[...new Set(relevant.map(p=>p.key).filter(Boolean))];
    for (const pair of relevant) (pair.schematicConflicts ??= []).push(index);
  }
  return result;
}

// 每条未配对的接触判词都占一行，包括没有有效 UUID 对的记录。
// 以报告下标区分重复判词。关联间距的图形不能混入接触复核。
function reviewContacts(review,details,unpaired,art,pending) {
  const rows=[];
  const graphics=new Map(art.matched.filter(m=>m.type!=='clearance').map(m=>[m.index,m]));
  for (const {v,index,key} of unpaired) {
    if (v.type==='clearance') continue;
    const match=graphics.get(index);
    rows.push({side:'kicad',index,key,type:v.type,...(match ? {
      kind:match.method==='uuid'?'graphicUuid':'graphicPosition',
      graphicUid:match.graphicUid,primUid:match.primUid,layers:[match.layer],
    } : {kind:'unknown'})});
  }
  const pours=new Map(pending.filter(p=>p.geometryState==='contact').map(p=>[JSON.stringify([p.aUid,p.bUid]),p]));
  for (const {key,items} of details) {
    const [aUid,bUid]=items.map(it=>it.uid);
    const pour=pours.get(JSON.stringify([aUid,bUid]));
    const context=pour ? {kind:'pendingPour',relatedClearance:pour.relatedClearance} : review(aUid,bUid);
    rows.push({side:'copperledger',key,aUid,bUid,...(context ?? {kind:'unknown'})});
  }
  return {counts:summarizeContactReview(rows),rows};
}

/**
 * @param {ReturnType<import('./kicadDrc.js').parseKiCadDrcReport>} parsed
 * @param {{sweep?:any, conn?:any, ir:any, assumedRequiredMm?:number, contactSettings?:{entries?:any[]}}} ours
 */
export function compareWithKiCadDrc(parsed, ours) {
  const assumedRequiredMm = typeof ours?.assumedRequiredMm === 'number'
    ? ours.assumedRequiredMm
    : DEFAULT_ASSUMED_CLEARANCE_MM;
  const uuidByUid = uuidByUidOf(ours?.ir);
  const primByUid = new Map((ours?.ir?.prims ?? []).map((p) => [p.uid, p]));

  const types = new Map();
  for (const v of parsed.violations) types.set(v.type, (types.get(v.type) ?? 0) + 1);

  // ── 我方两类判词：contact（零假设）与 violation（带假设）
  const findings = ours?.sweep?.findings ?? [];
  // 对账保留原始几何轨迹。尚未确认的覆铜另列，不能靠改成未裁定让单方判词消失。
  const geometryState = f => f.geometryState ?? f.state;
  const ourContacts = findings.filter(f => geometryState(f) === 'contact');
  const ourViolations = findings.filter(f => geometryState(f) === 'violation');
  const pendingPour = findings.filter(f => f.unresolvedKind === 'pour-geometry' &&
    ['contact','violation'].includes(f.geometryState)).map(f => ({
      key:pairKey(uuidByUid.get(f.aUid),uuidByUid.get(f.bUid)), aUid:f.aUid, bUid:f.bUid,
      geometryState:f.geometryState, gapMm:f.gapMm, requiredMm:f.requiredMm,
    }));

  const knownIds = new Set(uuidByUid.values());
  const contactDetails = [];
  let exclusions;
  const unpairedNative=[], objectConflicts=[], bridgeCandidates=[];
  const indices=new Map(parsed.violations.map((v,i)=>[v,i]));
  const bridgePads = new Map();
  for (const p of primByUid.values()) {
    if (p.kind !== 'pad' || !p.raw?.component || !p.raw.netTieGroups?.length) continue;
    if (!bridgePads.has(p.raw.component)) bridgePads.set(p.raw.component, []);
    bridgePads.get(p.raw.component).push(p);
  }
  const compareAxis = (kicadList, ourList, label, recordContacts=false) => {
    const rows = kicadList.map(v => reportPair(v, parsed.unitToMm));
    const pairs = ourList.map(({ aUid, bUid }) => {
      const aId = uuidByUid.get(aUid);
      const bId = uuidByUid.get(bUid);
      return { a: primByUid.get(aUid), b: primByUid.get(bUid), aId, bId, key: pairKey(aId, bId), votes: 0 };
    });
    const byKey = new Map();
    for (const pair of pairs) {
      if (!pair.key) continue;
      if (!byKey.has(pair.key)) byKey.set(pair.key, []);
      byKey.get(pair.key).push(pair);
    }
    // 逐条消耗对象对，不用 Set 吞掉重复记录。同一 UUID 对可横跨多层，
    // 先匹配有明确层约束的判词，避免未知层先占用唯一可行的候选。
    const ordered = rows.filter(r => r.key).sort((a, b) => Number(a.layer === null) - Number(b.layer === null));
    let matched = 0;
    for (const row of ordered) {
      const candidates = byKey.get(row.key);
      if (!candidates) continue;
      const choice = candidates.find(p => !p.used && compatibleUuid(row, p));
      if (choice) {
        choice.used = row.used = true;
        matched++;
      } else if (!candidates.some(p => compatibleUuid(row, p))) {
        row.conflict = true;
        objectConflicts.push({index:row.v.sourceIndex ?? indices.get(row.v),key:row.key,
          type:row.v.type,layer:row.layer,items:row.items});
      }
    }
    const unmatched = rows.filter(r => !r.used);
    for (const row of unmatched) unpairedNative.push({...row,index:row.v.sourceIndex ?? indices.get(row.v)});
    const remaining = pairs.filter(p => !p.used);
    if (recordContacts) {
      exclusions = contactExclusions(parsed, ours?.contactSettings, byKey, ours?.ir);
      for (const p of pairs) {
        if (p.a?.kind==='pad' && p.b?.kind==='pad' &&
            Boolean(p.a.raw?.netTieGroups?.length)!==Boolean(p.b.raw?.netTieGroups?.length)) bridgeCandidates.push(p);
      }
      for (const p of remaining) {
        contactDetails.push({
          key:p.key, ...contactContext(p.a,p.b,bridgePads),
          items:[p.a,p.b].map(prim=>({
            uid:prim?.uid, kind:prim?.kind, net:prim?.net, ref:prim?.raw?.designator,
            pad:prim?.padNumber, layers:prim?.layerIds, anchor:prim?.points?.[0] ??
              (finitePoint(prim) ? {x:prim.x,y:prim.y} : null),
          })),
        });
      }
    }
    // 同一 UUID 对可有不同层、坐标及规则。只标记整条原始记录完全一致的
    // 额外报告，不合并、不减掉 onlyKiCad，也不据此认定引擎有误。
    const matchedRecords = new Map();
    for (const { key, v, used } of ordered) {
      if (!used) continue;
      if (!matchedRecords.has(key)) matchedRecords.set(key, []);
      matchedRecords.get(key).push(v.raw ?? v);
    }
    const unmatchedPairs = unmatched.filter(r => r.key);
    const repeatedAfterMatch = unmatchedPairs.filter(({ key, v }) =>
      matchedRecords.get(key)?.some(record => isDeepStrictEqual(record, v.raw ?? v))).length;
    const onlyKiCad = unmatchedPairs.map(({ key, v }) => ({
      key, type: v.type, severity: v.severity, description: v.description,
    }));
    const onlyOurs = remaining.filter(p => p.key).map(p => p.key);
    return {
      axis: label,
      kicad: kicadList.length,
      ours: ourList.length,
      kicadPairs: ordered.length,
      kicadUnpaired: rows.length - ordered.length,
      matched, onlyKiCad, onlyOurs, repeatedAfterMatch,
      ourWithoutUuid: remaining.length - onlyOurs.length,
      uuidEvidenceConflicts: unmatched.filter(r => r.conflict).length,
      ...rescuePositions(unmatched, remaining, knownIds),
    };
  };

  const active = parsed.violations.filter(v => !v.excluded && v.severity !== 'exclusion');
  const contactAxis = compareAxis(
    active.filter((v) => v.type === 'shorting_items' || v.type === 'tracks_crossing'),
    ourContacts, 'contact（零假设）', true);
  const clearanceAxis = compareAxis(
    active.filter((v) => v.type === 'clearance'),
    ourViolations, `clearance（假设要求值 ${assumedRequiredMm} mm）`);
  // 同一个填充对象在原生报告中可能归为 clearance。仅关联未配对的同 UUID 记录，
  // 保留原文和两条轴的独立计数，避免把有间隔的间距告警也改成短路。
  const relatedByKey = new Map();
  for (const row of clearanceAxis.onlyKiCad) {
    if (!relatedByKey.has(row.key)) relatedByKey.set(row.key, []);
    relatedByKey.get(row.key).push(row.description);
  }
  for (const p of pendingPour) p.relatedClearance = relatedByKey.get(p.key) ?? [];
  const reportLimits = [];
  // 10.0.9 本机实测：498/499/500/501/510 对独立违规分别输出 498/499/499/499/499 条。
  // 恰有 499 条也可能完整，故只提示风险，不替其它版本、类别或单块板推断漏报数。
  if (parsed.kicadVersion === '10.0.9' && clearanceAxis.kicad >= 499) {
    reportLimits.push({
      name: 'clearance',
      observed: clearanceAxis.kicad,
      message: `KiCad 10.0.9 有 ${clearanceAxis.kicad} 条未排除的间距判词，疑似截断。本机独立走线实验观察到 499 条输出上限，不能据此认定本板报告完整或将铜账单方判词算作误报。`,
    });
  }

  // ── 未连接：KiCad 是"哪两个对象之间少一条连接"，我们是"哪个网络被拆开"
  const ourOpenNets = new Set((ours?.conn?.opens ?? []).map(o => o.net).filter(Boolean));
  const netOfUuid = new Map();
  for (const [uid, u] of uuidByUid) {
    if (!u) continue;
    const net = primByUid.get(uid)?.net || null;
    // 同一个区可能拆成多块同网铜。网络冲突时不得用最后一块铜覆盖前面的证据。
    netOfUuid.set(u, netOfUuid.has(u) && netOfUuid.get(u) !== net ? null : net);
  }
  const kicadUnconnNets = new Set();
  let unconnNoNet = 0;
  const activeOpens = parsed.unconnected.filter(v => !v.excluded && v.severity !== 'exclusion');
  for (const v of activeOpens) {
    const [a, b] = v.items.map(it => uuidOf(it.uuid));
    const net = netOfUuid.get(a);
    if (v.items.length === 2 && pairKey(a, b) && net && net === netOfUuid.get(b)) kicadUnconnNets.add(net);
    else unconnNoNet++;
  }
  const bothUnconn = [...kicadUnconnNets].filter((n) => ourOpenNets.has(n));
  const onlyKiCadUnconn = [...kicadUnconnNets].filter((n) => !ourOpenNets.has(n));
  const onlyOurOpen = [...ourOpenNets].filter((n) => !kicadUnconnNets.has(n));

  const footprintCopper=matchFootprintCopper(ours?.ir ?? {},unpairedNative);
  const review=(contactDetails.length || bridgeCandidates.length) && contactReviewer(ours?.ir ?? {},footprintCopper.graphics);
  const bridgePadChecks=[];
  for (const {a,b,key,used} of bridgeCandidates) {
    const evidence=review(a.uid,b.uid);
    if (evidence?.kind!=='tieNeighbor') continue;
    bridgePadChecks.push({key,matched:!!used,ref:evidence.ref,layers:evidence.layers,
      padUid:evidence.padUid,externalUid:evidence.padUid===a.uid?b.uid:a.uid,
      ...(evidence.outsideGraphic?{outsideGraphic:evidence.outsideGraphic}:{})});
  }
  const contactReview = reviewContacts(review,contactDetails,unpairedNative,footprintCopper,pendingPour);
  const schematicParity = schematicIssues(parsed,ours?.ir,bridgePadChecks,pendingPour,contactReview);
  const assumptions = [
    `间距违规那条轴假设要求值 ${assumedRequiredMm} mm（KiCad 默认网络类 0.2 mm）；`
    + '这个值**不是从板子里读出来的**——要求值在 .kicad_pro 的网络类里，单文件 .kicad_pcb 没有',
    'KiCad 判词里 type 不在 clearance/shorting_items/tracks_crossing 的，不参与对账，但逐类计数（outOfScope）',
    `配对优先按 uuid，不能据此证明同版。缺 uuid 时按两项位置双向唯一匹配（≤${POS_TOL_MM} mm）兜底，位置命中单列，不更改 UUID 对应的 matched 和单方计数`,
    'KiCad 的 unconnected_items 是"对象对"，我们的 opens 是"网络"：按网络名对齐，粒度不同，只作定性对照',
  ];

  return {
    kicadVersion: parsed.kicadVersion,
    reportLimits,
    pendingPour,
    units: parsed.units,
    coordinateUnits: parsed.units,
    includedSeverities: parsed.includedSeverities,
    assumptions,
    violationTypes: Object.fromEntries([...types.entries()].sort((a, b) => b[1] - a[1])),
    excludedViolations: parsed.violations.length - active.length,
    contact: contactAxis,
    contactExclusions: exclusions,
    unmatchedContactDetails: contactDetails,
    footprintCopper,
    contactReview,
    schematicParity,
    objectConflicts,
    bridgePadChecks,
    clearance: clearanceAxis,
    isolatedCopper: isolatedCopper(active, ours?.ir, ours?.conn?.opens),
    savedFillContacts:Array.isArray(ours?.conn?.opens) ? savedFillContacts(activeOpens,ours?.ir,parsed.unitToMm,onlyKiCadUnconn) : [],
    padstack: padstackReview(parsed,ours?.ir,ours?.conn),
    unconnected: {
      kicadItems: activeOpens.length,
      kicadNets: kicadUnconnNets.size,
      ourOpenNets: ourOpenNets.size,
      both: bothUnconn.length,
      onlyKiCad: onlyKiCadUnconn.slice(0, 40),
      onlyOurs: onlyOurOpen.slice(0, 40),
      kicadItemsWithoutKnownNet: unconnNoNet,
    },
    outOfScope: parsed.violations
      .filter((v) => !['clearance', 'shorting_items', 'tracks_crossing'].includes(v.type))
      .reduce((acc, v) => { acc[v.type] = (acc[v.type] ?? 0) + 1; return acc; }, {}),
    unknown: parsed.unknown,
  };
}

/**
 * 一句话结论（给 CLI 第一屏用）。**不做"通过/不通过"的自动判定**：
 * 两条实现的分歧可能来自任何一侧，自动判定会把"需要人看"变成"已经看过"。
 */
export function summarizeComparison(cmp) {
  const axis = (name, a) =>
    `${name}：KiCad ${a.kicadPairs} 对 / 我们 ${a.ours - a.ourWithoutUuid} 对 → UUID 对上 ${a.matched}`
    + `，只有 KiCad ${a.onlyKiCad.length}，只有我们 ${a.onlyOurs.length}，证据冲突 ${a.uuidEvidenceConflicts}`
    + (a.repeatedAfterMatch ? `，KiCad 单方记录中有 ${a.repeatedAfterMatch} 条与已匹配记录完全相同（保留计数）` : '')
    + `，缺有效对象对 KiCad ${a.kicadUnpaired} / 我们 ${a.ourWithoutUuid}，位置补充 ${a.rescuedByPos}，位置歧义 ${a.ambiguousByPos}`;
  const islands = cmp.isolatedCopper;
  const ps = cmp.padstack;
  const u = cmp.unconnected;
  const art = cmp.footprintCopper;
  return [
    axis('接触轴（零假设）', cmp.contact),
    ...(cmp.pendingPour?.length ? [`以上接触和下列间距按原文件几何计数，其中 ${cmp.pendingPour.length} 对填充未确认，需在副本重填或核对制造铜层。`] : []),
    [axis('间距轴（假设要求值）', cmp.clearance), ...(cmp.reportLimits ?? []).map(r => r.message)].join('。'),
    ...(art?.pairs ? [`封装图形：${art.pairs} 对几何接触，能关联原生接触 ${art.contact} 对、间距 ${art.clearance} 对（UUID ${art.uuid}，位置 ${art.position}，歧义 ${art.ambiguous}）。原判词分类与单方计数均保留。`] : []),
    ...(ps?.reported || ps?.rows.length ? [`焊盘复核：几何分离 ${ps.rows.length} 个，原生 padstack_invalid ${ps.reported} 条，指向同一焊盘 ${ps.linked} 条。封装内分离和整板断网分列。`] : []),
    ...(cmp.savedFillContacts?.length ? [`重铺铜复核：原生报告未连接，保存的填充却接触同网焊盘，共 ${cmp.savedFillContacts.length} 对（${cmp.savedFillContacts.slice(0,5).map(t=>(t.ref??'焊盘')+'.'+t.pin+' / '+t.net).join('、')}）。请在副本重铺后复查，保留原始断网计数。`] : []),
    ...(islands?.reported ? [`孤立覆铜：KiCad ${islands.reported} 条，同区单块候选 ${islands.candidates.length} 条，未唯一定位 ${islands.unlocated} 条。仅作区域线索，未抵消断网。`] : []),
    `未连接：KiCad ${u.kicadNets} 网 / 我们 ${u.ourOpenNets} 网 → 交集 ${u.both}，无法归网 ${u.kicadItemsWithoutKnownNet} 条`,
  ];
}
