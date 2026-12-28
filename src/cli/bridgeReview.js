import { createHash } from 'node:crypto';
import { canonicalJson } from '../verdict/inputs.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);

// 指纹来自实际交给解析器的制造输入。文件顺序不重要，同名重复文件保留次数。
export function manufacturingDigest(sources) {
  return hash(canonicalJson(sources.map(({name,folder,text})=>
    canonicalJson([folder??'',name,hash(text)])).sort()));
}

// 不按位号或网名豁免。整组直接邻居和输入都必须一致，原始检查与退出码不变。
export function bridgeReview(ir,groups,manufacturingSha256,data) {
  const {channel,docUuid,sourceSha256}=ir.exportMeta??{};
  const bound=channel==='epro2-offline' && typeof docUuid==='string' && docUuid &&
    digest(sourceSha256) && digest(manufacturingSha256);
  if(!bound || !groups?.length) {
    if(data!==undefined)throw Error('无同版嘉立创跨网焊盘清单或缺少工程指纹。请重新导入同版工程。');
    return;
  }
  const {layers,prims,nets,outline}=ir;
  const identity={kind:'copperledger-bridge-review-v1',docUuid,sourceSha256,manufacturingSha256,
    copperSha256:hash(canonicalJson({layers,prims,nets,outline}))};
  const rows=groups.map(g=>({...g,decision:null}));
  if(data!==undefined) {
    if(!data || Object.keys(identity).some(k=>data[k]!==identity[k]))
      throw Error('跨网焊盘复核文件的版号、工程、铜层或制造输入与当前数据不符。');
    if(!Array.isArray(data.bridges) || data.bridges.length!==rows.length)
      throw Error('跨网焊盘复核清单不完整。');
    const available=new Map(rows.map(r=>[canonicalJson(r),r]));
    for(const item of data.bridges) {
      const key=canonicalJson({...item,decision:null});
      const row=available.get(key);
      if(!row || ![null,'intended'].includes(item?.decision))
        throw Error('跨网焊盘或相邻接触已改变、重复或决定无效。');
      row.decision=item.decision;
      available.delete(key);
    }
  }
  const accepted=rows.filter(r=>r.decision==='intended');
  const pairs=list=>list.reduce((n,t)=>n+t.neighbors.length,0);
  return {candidatePads:rows.length,confirmedPads:accepted.length,candidateContacts:pairs(rows),
    confirmedContacts:pairs(accepted),pendingPads:rows.length-accepted.length,
    template:{...identity,bridges:rows}};
}
