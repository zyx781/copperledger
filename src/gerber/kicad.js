import { isMacroFlash } from './macros.js';
import { circle, CONTACT_TOL, poly, primLayers, realizePrim, rotatedRect, shapeDist } from '../verdict/shapes.js';
import { padPartition } from '../verdict/connect.js';
import { summarizeGerber } from './measure.js';

// KiCad 板坐标向下，Gerber 坐标向上。只对已确认的 KiCad 正片原点做一次反射。
// 保留输入原样，摘要、几何贴合及覆盖检查共用处理后的对象。
function boardFrame(g) {
  const flip = p => ({ ...p, y:-p.y });
  const apertures = new Map(g.apertures);
  for (const [key,ap] of apertures) {
    if (isMacroFlash(ap)) {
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

// 同位、同号的圆环和贴片可有不同外径。只有整组一一对应才指派，不用网名选候选。
function stackedCircles(candidates,flashes) {
  if (flashes.length!==candidates.length || !candidates.every(p=>p.raw.shape==='circle' &&
      p.x===candidates[0].x && p.y===candidates[0].y && p.shapeMm?.[1]===p.shapeMm?.[2])) return null;
  const assigned=[];
  for (const {ap} of flashes) {
    if (ap?.shape!=='C' || ap.params.length!==1) return null;
    const matches=candidates.filter(p=>Math.abs(p.shapeMm[1]-ap.params[0])<=1e-6);
    if (matches.length!==1 || assigned.includes(matches[0])) return null;
    assigned.push(matches[0]);
  }
  return assigned;
}

// KiCad 可在同一原点重复发出 FreePoly 闪绘，分别表示焊盘各块铜。
// 只查原点附近会把主铜和锚点混为一谈。先根据 IR 分块，再独立定位每个闪绘。
// 轮廓点和边中点用于身份核对，完整覆盖仍由 crossCheck 单独检查。
function matchPieces(shapes,pieces,items) {
  if (items.length!==pieces.length || shapes.length>512) return null;
  const blocks=pieces.map(part=>part.map(i=>shapes[i]));
  if (blocks.some(b=>b.some(s=>!['circle','poly','capsule'].includes(s.type)))) return null;
  const used=[],plots=[];
  for (const {row,ap} of items) {
    if (ap?.shape!=='KICAD_MACRO' || ap.radius!==0 || !/^FreePoly\d+$/.test(ap.name)) return null;
    const pts=ap.points.map(q=>({x:row.x+q.x,y:row.y+q.y}));
    const plot=poly(pts);
    if (plots.some(p=>shapeDist(p,plot)<=CONTACT_TOL)) return null;
    const hit=blocks.filter(b=>b.some(s=>shapeDist(s,plot)<=CONTACT_TOL));
    if (hit.length!==1 || used.includes(hit[0])) return null;
    const [block]=hit;
    for (const k of ['minX','minY','maxX','maxY']) {
      const bound=k.startsWith('min') ? Math.min : Math.max;
      if (Math.abs(bound(...block.map(s=>s.bbox[k]))-plot.bbox[k])>0.001) return null;
    }
    const contains=pt=>block.some(s=>shapeDist(s,circle(pt,0))<=0.000002);
    for (let i=0;i<pts.length;i++) {
      const a=pts[i],b=pts[(i+1)%pts.length];
      if (!contains(a) || !contains({x:(a.x+b.x)/2,y:(a.y+b.y)/2})) return null;
    }
    for (const s of block) {
      const anchors=s.type==='poly'?s.pts:s.type==='circle'?[s.c]:[s.a,s.b];
      if (anchors.some(pt=>shapeDist(plot,circle(pt,0))>0.000002)) return null;
    }
    plots.push(plot);
    used.push(block);
  }
  return used.map(b=>blocks.indexOf(b));
}

function assignLabel(row,p) {
  row.uid = p.uid;
  row.uuid = p.raw.uuid ?? null;
  row.pcbNet = p.net || null;
  row.status = !row.gerberNet || !row.pcbNet ? 'unknownNet' : row.gerberNet === p.net ? 'same' : 'different';
}


// 首先在同一铜层按位号、脚号和中心匹配，再核对同址歧义。
export function kicadPadLabels(ir, layers, checks) {
  const stack = ir.layers.filter(l => l.kind === 'copper').map(l => l.id);
  const pads = new Map(), groups = new Map(), rows = [], splitFlashes = [];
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
      if (!candidates.length) {
        row.reason = !named.length ? 'missingPin' : !sameLayer.length ? 'layer' : 'position';
        continue;
      }
      const id = key(layer,candidates.map(p=>p.uid));
      if (!groups.has(id)) groups.set(id,{candidates,items:[]});
      groups.get(id).items.push({row,ap:parsed.apertures.get(f.ap)});
    }
  }
  for (const {candidates,items} of groups.values()) {
    if (candidates.length>1) {
      const assigned=stackedCircles(candidates,items);
      for (const [i,{row}] of items.entries()) {
        if (assigned) {
          assignLabel(row,assigned[i]);
          row.method='circleDiameter';
        } else row.reason='ambiguous';
      }
      continue;
    }
    const [p]=candidates;
    if (p.raw.shape==='custom' && p.partsAbsMm?.length>1) {
      const shapes=realizePrim(p,stack).shapes;
      const split=padPartition(p,shapes);
      if (split) {
        const indices=matchPieces(shapes,split.pieces,items);
        for (const [i,{row}] of items.entries()) {
          if (!indices) {
            row.reason='splitFlashMismatch';
            continue;
          }
          assignLabel(row,p);
          row.method='splitPiece';
          row.piece=indices[i];
          row.shapeIndices=split.pieces[indices[i]];
        }
        if (indices) splitFlashes.push({layer:items[0].row.layer,uid:p.uid,pieces:indices.length});
        continue;
      }
    }
    if (items.length!==1) {
      for (const {row} of items) row.reason='repeatedFlash';
    } else assignLabel(items[0].row,p);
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
  return {counts,reasons,rows,splitFlashes};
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

// F205 复核文件只对版图生效。核对制造侧时要求每层铜形和全体成员逐个对应。
function terminalShape(p,flash,ap) {
  const tol=0.000002; // mm，允许 Gerber 坐标及宏参数末位的舍入
  const near=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)<=tol;
  if (!p || !ap || !near(p,flash) || p.partsAbsMm?.length || p.polyAbsoluteMm?.length ||
      ap.washerPad || (ap.smdPad && p.padType!=='smd')) return false;
  const [type,w,h,r=0]=p.shapeMm??[];
  if (type==='ELLIPSE' && w===h) {
    return ap.shape==='C' && ap.params.length===1 && Math.abs(w-ap.params[0])<=tol;
  }
  if (type!=='RECT' || !(w>2*r && h>2*r)) return false;
  const expected=rotatedRect(0,0,w-2*r,h-2*r,p.rotation??0);
  let actual;
  if (r>0 && ap.shape==='KICAD_MACRO' && ap.name==='RoundRect' && Math.abs(ap.radius-r)<=tol) {
    actual=ap.points;
  } else if (!r && ap.shape==='R' && ap.params.length===2) {
    actual=rotatedRect(0,0,...ap.params,0);
  } else return false;
  // 四角允许不同起点与方向，禁止重复顶点或对角交叉。
  return actual.length===4 && actual.some((a,i)=>near(a,expected[0]) && [1,-1].some(step=>
    expected.every((b,j)=>near(actual[(i+step*j+4)%4],b))));
}

// F202 先独立重建制造连通体，再查已定位的闪绘。仅补充物理证据，不写回原网名。
export function padCopperEvidence(ir,rows,splits,layers,gconn,layersVerified,groups=[],multiNet=[]) {
  const contacts=[], pieces=[];
  if (!groups.length && !splits.length && !rows.some(r=>r.status==='unknownNet')) return null;
  const stack=ir.layers.filter(l=>l.kind==='copper').map(l=>l.id);
  const copper=layers.filter(l=>typeof l.layer==='number');
  const complete=layersVerified && stack.length>0 && stack.every(id=>copper.filter(t=>t.layer===id).length===1) &&
    copper.every(t=>!t.parsed?.unsupported?.length) && !gconn.meta.skipped;
  const pads=new Map(ir.prims.filter(p=>p.kind==='pad').map(p=>[p.uid,p]));
  const plots=new Map(), components=new Map();
  for (const c of gconn.conn.components) for (const uid of c.uids) components.set(uid,c);
  const pos=(layer,index)=>layer+':'+index;
  for (const p of gconn.board.prims) {
    if (p.raw?.flashIndex===undefined) continue;
    const id=pos(p.raw.plotLayer,p.raw.flashIndex);
    plots.set(id,plots.has(id)?null:p);
  }
  const plot=r=>plots.get(pos(r.layer,r.index));
  for (const p of splits) {
    // 多层焊盘要逐层确认。这里只对可完整定位的单层分片比较每一对的分组。
    if (p.layers.length!==1) continue;
    const group=rows.filter(r=>r.uid===p.uid && r.layer===p.layers[0] && r.method==='splitPiece');
    if (group.length!==p.pieces.length || group.some(r=>r.status!=='same')) continue;
    const parts=p.pieces.map((part,i)=>{
      const r=group.find(t=>t.piece===i);
      const c=r && components.get(plot(r)?.uid);
      if (!c || !Number.isInteger(part.component)) return null;
      return {piece:i,index:r.index,boardComponent:part.component,plotComponent:c.id,plotSize:c.size};
    });
    if (!parts.every(Boolean)) continue;
    const same=parts.every(a=>parts.every(b=>(a.boardComponent===b.boardComponent)===(a.plotComponent===b.plotComponent)));
    pieces.push({uid:p.uid,ref:p.ref,pin:p.pin,layer:p.layers[0],parts,
      plotComponents:new Set(parts.map(a=>a.plotComponent)).size,samePartition:complete?same:null});
  }

  // 同层同一封装内不同脚的直接接触。即使两边都接触，也不推定缺失网名。
  const known=new Map();
  for (const r of rows) {
    const obj=pads.get(r.uid);
    if (!obj?.raw?.component || r.status!=='same' || r.method==='splitPiece' || !plot(r)) continue;
    const key=pos(r.layer,obj.raw.component);
    if (!known.has(key)) known.set(key,[]);
    known.get(key).push(r);
  }
  const cache=new Map();
  function touches(a,b) {
    for (const p of [a,b]) if (!cache.has(p)) cache.set(p,realizePrim(p,stack).shapes);
    return cache.get(a).some(x=>cache.get(b).some(y=>shapeDist(x,y)<=0));
  }
  for (const r of rows) {
    if (r.status!=='unknownNet' || r.method==='splitPiece' || !plot(r)) continue;
    const obj=pads.get(r.uid);
    if (!obj?.raw?.component) continue;
    const peers=[];
    for (const t of known.get(pos(r.layer,obj.raw.component))??[]) {
      if (t.ref!==r.ref || t.pin===r.pin || t.uid===r.uid) continue;
      if (touches(obj,pads.get(t.uid)) && touches(plot(r),plot(t))) {
        peers.push({uid:t.uid,pin:t.pin,index:t.index,net:t.pcbNet});
      }
    }
    if (peers.length) contacts.push({uid:r.uid,index:r.index,layer:r.layer,ref:r.ref,pin:r.pin,peers});
  }

  const byLayer=new Map(copper.map(t=>[t.layer,t.parsed]));
  function terminalEvidence(g) {
    const flashes=rows.filter(r=>r.ref===g.ref && r.pin===g.pin);
    if (!complete) return {plotStatus:'incomplete'};
    if (flashes.some(t=>!g.uids.includes(t.uid) || t.status!=='same')) return {plotStatus:'labels'};
    const seen=new Set(), nets=new Set();
    let comp;
    for (const uid of g.uids) {
      const p=pads.get(uid);
      if (!p?.net || nets.has(p.net)) return {plotStatus:'labels'};
      nets.add(p.net);
      const planes=primLayers(p,stack), targets=flashes.filter(t=>t.uid===uid);
      if (!planes.length || planes.length!==targets.length) return {plotStatus:'missing'};
      for (const layer of planes) {
        const t=targets.find(r=>r.layer===layer);
        const obj=t && plot(t), parsed=byLayer.get(layer);
        if (!obj || seen.has(obj.uid)) return {plotStatus:'missing'};
        const ap=parsed.apertures.get(parsed.flashes[t.index].ap);
        if (!terminalShape(p,obj,ap)) return {plotStatus:'shape'};
        const c=components.get(obj.uid);
        if (!c || (comp && c!==comp)) return {plotStatus:'separate'};
        comp=c;
        seen.add(obj.uid);
      }
    }
    if (!comp || comp.size!==seen.size || !comp.uids.every(uid=>seen.has(uid))) return {plotStatus:'extra'};
    const match=multiNet.find(m=>m.comp===comp.id);
    if (!match || match.nets.length!==nets.size || !match.nets.every(n=>nets.has(n))) return {plotStatus:'nets'};
    return {plotStatus:'matched',plotComponent:comp.id,flashes:seen.size};
  }
  const terminals=groups.map(g=>({...g,...terminalEvidence(g)}));
  return {allCopperRead:complete,pieces,contacts,...(terminals.length?{terminals}:{})};
}
