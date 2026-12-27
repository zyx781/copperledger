import { primLayers } from '../verdict/shapes.js';
import { summarizeGerber } from './measure.js';

// KiCad 板坐标向下，Gerber 坐标向上。只对已确认的 KiCad 正片原点做一次反射。
// 保留输入原样，摘要、几何贴合及覆盖检查共用处理后的对象。
function boardFrame(g) {
  const flip = p => ({ ...p, y:-p.y });
  const apertures = new Map(g.apertures);
  for (const [key,ap] of apertures) {
    if (ap.shape === 'KICAD_MACRO') {
      apertures.set(key,{ ...ap, points:ap.points.map(flip) });
      continue;
    }
    if (ap.shape !== 'P' || !ap.params[2]) continue;
    const params = ap.params.slice();
    params[2] = -params[2];
    apertures.set(key,{ ...ap, params });
  }
  const bbox = g.bbox && { ...g.bbox, minY:-g.bbox.maxY, maxY:-g.bbox.minY };
  return {
    ...g, apertures, bbox,
    flashes:g.flashes.map(flip),
    draws:g.draws.map(d => ({ ...d, a:flip(d.a), b:flip(d.b) })),
    regions:g.regions.map(r => ({ ...r, pts:r.pts.map(flip) })),
  };
}

// 文件声明里的 L1、L2… 是物理顺序。不能直接当成 IR 层号。
function stackLayer(stack, fn) {
  const [kind, layer, side] = fn;
  if (kind === 'Profile') return 'outline';
  if (kind !== 'Copper' || !/^L[1-9]\d*$/.test(layer)) return null;
  const i = Number(layer.slice(1))-1;
  const expected = i === 0 ? 'Top' : i === stack.length-1 ? 'Bot' : 'Inr';
  return side === expected ? stack[i]?.id ?? null : null;
}

function fileHint(name,stack) {
  if (/\.(gpt|gbp|gts|gbs|gtp|gto|gbo)$/i.test(name)) return 'nonCopper';
  if (/\.(gko|gm1)$/i.test(name) || /[-_]Edge_Cuts\.gbr$/i.test(name)) return 'outline';
  if (/\.gtl$/i.test(name) || /[-_]F_Cu\.gbr$/i.test(name)) return 1;
  if (/\.gbl$/i.test(name) || /[-_]B_Cu\.gbr$/i.test(name)) return 2;
  const m = /(?:\.g(\d+)|[-_]In(\d+)_Cu\.gbr)$/i.exec(name);
  if (!m) return null;
  const i = Number(m[1] ?? m[2]);
  return i > 0 && i < stack.length-1 ? stack[i].id : 'invalid';
}

// 同一批图必须共享坐标约定。文件名只做交叉检查，不拿扩展名补猜层序。
export function kicadGerberLayers(ir, files, checks, overrides = {}) {
  const stack = ir.layers.filter(l => l.kind === 'copper').sort((a,b) => a.order-b.order);
  const used = new Set(), projects = new Set();
  const layers = files.map(f => {
    const {name,parsed:g} = f;
    const attrs = g?.fileAttributes ?? {};
    const fn = attrs.FileFunction ?? [];
    const hint = fileHint(name,stack);
    const issue = (reason, ok = null) => {
      checks.push({name:'KiCad 图层 ' + name, ok, detail:reason + '。没进 IR，不是没有。'});
      return {...f, layer:null};
    };
    const auxiliary = hint === null || hint === 'nonCopper';
    if (Object.hasOwn(attrs,'FileFunction') && !fn[0]) return issue('TF.FileFunction 为空或重复，无法确认层');
    // 已确认非铜、非板框的辅助文件不参与本次对账。不能用它的对象属性裁决铜层。
    if (!fn.length && auxiliary && !/\.gbr$/i.test(name)) return {...f,layer:null};
    if (fn.length && !['Copper','Profile'].includes(fn[0]) && auxiliary) return {...f,layer:null};
    if (g?.attributeIssues?.length) return issue([...new Set(g.attributeIssues)].join('、'));
    if (!fn.length) return issue('缺少 TF.FileFunction，无法确认层');
    const layer = stackLayer(stack,fn);
    if (layer == null || (hint != null && hint !== layer)) {
      return issue('文件用途 ' + fn.join(',') + ' 与文件名或板层序冲突',false);
    }
    if (Object.hasOwn(overrides,name.toUpperCase()) && overrides[name.toUpperCase()] !== layer) {
      return issue('指定的层号与文件声明冲突',false);
    }
    if (attrs.GenerationSoftware?.[0] !== 'KiCad' || attrs.GenerationSoftware?.[1] !== 'Pcbnew' ||
        attrs.SameCoordinates?.join(',') !== 'Original') return issue('未确认 KiCad 原始坐标约定');
    if ((layer !== 'outline' || attrs.FilePolarity) && attrs.FilePolarity?.join(',') !== 'Positive') {
      return issue('未确认正片极性');
    }
    if (!g.standardFrame) {
      return issue('不支持的坐标、擦除或变换，不能按原点对应');
    }
    if (used.has(layer)) return issue('同层输入重复，请按版本分开核对',false);
    if (typeof layer==='number' && g.stats?.emptyComponents) {
      checks.push({name:'KiCad 图层 '+name,ok:null,
        detail:`有 ${g.stats.emptyComponents} 处 TO.C 位号为空。保留铜形，不能据此定位所属封装。`});
    }
    used.add(layer);
    if (attrs.ProjectId?.length) projects.add(JSON.stringify(attrs.ProjectId));
    const parsed = boardFrame(g);
    return { ...f, layer, parsed, summary:summarizeGerber(parsed) };
  });
  if (projects.size > 1) {
    checks.push({name:'KiCad 图层版本',ok:false,detail:'制造文件的 TF.ProjectId 不一致，不能合并为同一份制造输出。'});
    return files.map(f => ({...f,layer:null}));
  }
  return layers;
}

// 制造文件的位号、脚号和网名只作独立证据。不能用网名来选择候选，也不改动连通图。
// 同脚号的多个焊盘可由各自位置区分。重复曝光或同位置多解均不强行认领。
export function kicadPadLabels(ir, layers, checks) {
  const stack = ir.layers.filter(l => l.kind === 'copper').map(l => l.id);
  const pads = new Map(), groups = new Map(), rows = [];
  const key = (ref,pin) => JSON.stringify([ref,pin]);
  for (const p of ir.prims) {
    if (p.kind !== 'pad' || p.raw?.from !== 'kicad:pad' || !p.raw.designator || !p.padNumber) continue;
    const id = key(p.raw.designator,p.padNumber);
    if (!pads.has(id)) pads.set(id,[]);
    pads.get(id).push(p);
  }
  for (const {name,layer,parsed} of layers) {
    if (typeof layer !== 'number') continue;
    for (const [index,f] of parsed.flashes.entries()) {
      if (!f.pad?.pin) continue;
      const {ref,pin,net} = f.pad;
      const row = {file:name,index,layer,ref,pin,x:f.x,y:f.y,gerberNet:net,status:'unlocated'};
      rows.push(row);
      const named = pads.get(key(ref,pin)) ?? [];
      const sameLayer = named.filter(p => primLayers(p,stack).includes(layer));
      const candidates = sameLayer.filter(p => Math.hypot(p.x-f.x,p.y-f.y) <= 0.001);
      if (candidates.length !== 1) {
        row.reason = !named.length ? 'missingPin' : !sameLayer.length ? 'layer' : candidates.length ? 'ambiguous' : 'position';
        continue;
      }
      const p = candidates[0], id = key(layer,p.uid);
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push({p,row});
    }
  }
  for (const group of groups.values()) {
    if (group.length !== 1) {
      for (const {row} of group) row.reason = 'repeatedFlash';
      continue;
    }
    const [{p,row}] = group;
    row.uid = p.uid;
    row.uuid = p.raw.uuid ?? null;
    row.pcbNet = p.net || null;
    row.status = !row.gerberNet || !row.pcbNet ? 'unknownNet' : row.gerberNet === p.net ? 'same' : 'different';
  }
  const counts = { total:rows.length, same:0, different:0, unknownNet:0, unlocated:0 };
  for (const row of rows) counts[row.status]++;
  const {total, same, different, unknownNet, unlocated} = counts;
  checks.push({
    name:'KiCad 制造文件焊盘标注',
    ok:different ? false : !total || unlocated || unknownNet ? null : true,
    detail:`带位号和脚号的闪绘 ${total} 个，网名一致 ${same}，不同 ${different}，网名缺失或不唯一 ${unknownNet}，位置未唯一对应 ${unlocated}。只比较标注，铜形另查。`,
  });
  const reasons = {};
  for (const {reason} of rows) if (reason) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return {counts,reasons,rows};
}

// 只统计制造连通体自身可读的单网标注。不能用版图贴合的网名填补文件空白，
// 也不能用单一文件网名反过来否认几何跨网。跨层同位闪绘按原文件对象分别计数。
export function attachGerberLabels(gconn,join) {
  if (!join.multiNet.length) return;
  const members=new Map(gconn.conn.components.map(c=>[c.id,c.uids]));
  const objects=new Map(gconn.board.prims.map(p=>[p.uid,p]));
  for (const m of join.multiNet) {
    const counts=new Map();
    let unlabeled=0;
    for (const uid of members.get(m.comp)) {
      const net=objects.get(uid)?.raw?.netName;
      if (!net) unlabeled++;
      else counts.set(net,(counts.get(net)??0)+1);
    }
    m.fileLabels={nets:[...counts].map(([net,count])=>({net,count})),unlabeled};
  }
}
