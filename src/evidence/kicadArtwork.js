import { footprintContacts, footprintSummary } from '../verdict/kicadContacts.js';

const valid = id => typeof id === 'string' && id.trim() && !/^0+(?:-0+)*$/.test(id.trim()) && !id.includes('|') ? id.trim() : '';
const anchor = p => p.raw?.drillCenter ?? p.points?.[0] ?? p;
const layerName = id => id===1 ? 'F.Cu' : id===2 ? 'B.Cu' : 'In'+(id-100)+'.Cu';
const within = (a,b) => Math.hypot(a.x-b.x,a.y-b.y) <= 1e-3;
const hasWord = (s,word) => !!word && s.split(/[\s()[\]]/).includes(word);

// 旧板没有持久 UUID，加载时分配的 ID 会变化。要求报告提供两个独立锚点；
// 同点走线还要按网络和线长区分。无法读懂的描述保持未配对。
function legacyMatches(p, desc, layer) {
  const layers = desc.replace(/\[[^\]]*\]/g,' ').match(/\b(?:F|B|In\d+)\.Cu\b/g) ?? [];
  if (layers.length!==1 || layers[0]!==layerName(layer)) return false;
  const ref=p.raw?.designator;
  if (p.raw?.from === 'kicad:fp_line' || p.raw?.from === 'kicad:fp_poly') {
    return hasWord(desc.split('[')[0],ref) && desc.includes('[<no net>]') &&
      (p.kind==='track' ? /线段|segment|line/i : /多边形|polygon/i).test(desc);
  }
  if (!p.net || !desc.includes('['+p.net+']')) return false;
  if (p.kind==='pad') {
    const name=desc.split('[')[0];
    return hasWord(name,ref) && /焊盘|pad/i.test(name) && hasWord(name,p.padNumber);
  }
  if (p.raw?.from !== 'kicad:segment' || p.points?.length !== 2) return false;
  const lengths=[...desc.replace(/\[[^\]]*\]/g,' ').matchAll(/(?<![-+.\d])(\d+[.,]\d+)\s*mm\b/g)];
  if (lengths.length!==1) return false;
  const length=Number(lengths[0][1].replace(',','.'));
  const [a,b]=p.points;
  return Math.abs(Math.hypot(a.x-b.x,a.y-b.y)-length) < 0.000051;
}

function resolution(hit,row,uuidCounts) {
  const {items,layer,v}=row;
  if (items.length !== 2 || (layer!==null && layer!==hit.layer) ||
      (items[0].uuid && items[0].uuid===items[1].uuid)) return null;
  const supports = (prim,i) => {
    const {uuid,point}=items[i], id=valid(prim.raw?.uuid);
    if (id && uuid) {
      if (id!==uuid || uuidCounts.get(uuid)!==1) return false;
      return !point || prim.kind==='pour' || within(anchor(prim),point);
    }
    if ((uuid && uuidCounts.has(uuid)) || !point || !within(anchor(prim),point)) return false;
    return legacyMatches(prim,v.items[i].description,hit.layer);
  };
  const forward=supports(hit.graphic,0) && supports(hit.prim,1);
  const reverse=supports(hit.graphic,1) && supports(hit.prim,0);
  if (forward===reverse) return null;
  return items.every(x=>x.uuid) && valid(hit.graphic.raw.uuid) && valid(hit.prim.raw.uuid) ? 'uuid':'position';
}

// 只核对原始两条轴尚未消耗的判词。补充证据不冲销原始单方统计。
export function matchFootprintCopper(ir, rows) {
  const hits=footprintContacts(ir);
  const result={...footprintSummary(hits,ir), matched:[], ambiguous:0, contact:0, clearance:0, uuid:0, position:0};
  if (!hits.length) return result;
  const uuidCounts=new Map();
  for (const p of [...ir.prims,...(ir.reviewLines??[]),...(ir.reviewPolygons??[])]) {
    const id=valid(p.raw?.uuid);
    if (id) uuidCounts.set(id,(uuidCounts.get(id)??0)+1);
  }
  const candidates=[],votes=new Map();
  for (const row of rows) {
    const possible=[];
    for (const hit of hits) {
      const method=resolution(hit,row,uuidCounts);
      if (method) {
        possible.push({hit,method});
        votes.set(hit,(votes.get(hit)??0)+1);
      }
    }
    if (possible.length===1) candidates.push({row,...possible[0]});
    else if (possible.length>1) result.ambiguous++;
  }
  for (const {row,hit,method} of candidates) {
    if (votes.get(hit)!==1) {result.ambiguous++; continue;}
    const {v,key,index}=row;
    const axis=v.type==='clearance'?'clearance':'contact';
    result[axis]++;
    result[method]++;
    result.matched.push({
      key,index,method,type:v.type,description:v.description,
      graphicUid:hit.graphic.uid,primUid:hit.prim.uid,layer:hit.layer,
    });
  }
  return result;
}
