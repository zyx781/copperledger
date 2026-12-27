import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { canonicalJson } from '../verdict/inputs.js';

const kind='copperledger-nc-review-v1';
const sha256=value=>createHash('sha256').update(value).digest('hex');
const identity=({ref,pin,pinFunction,uuids})=>({ref,pin,pinFunction,uuids});

// 只读用户明确传入的复核文件。板文件指纹覆盖钻孔等未完整建模的属性，
// 另核对实际输入的铜层，防止手工修改过的 IR 沿用同一份决定。
export function applyNcReview(ir,conn,file) {
  const review=reviewNcGroups(ir,conn.contactReview?.terminals??[],conn.summary.shorts,file);
  if (review) conn.ncReview=review;
}

export function reviewNcGroups(ir,groups,shorts,file) {
  if (!groups.length && !file) return;
  const boardSha256=ir.import?.boardSha256;
  const {prims,layers,copperLayers,reviewLines,reviewPolygons}=ir;
  const copperSha256=sha256(canonicalJson({prims,layers,copperLayers,reviewLines,reviewPolygons}));
  const bound=ir.channel==='kicad-offline' && /^[0-9a-f]{64}$/.test(boardSha256 ?? '');
  const decisions=new Map();
  if (file) {
    let data;
    try {
      data=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    } catch (e) {
      throw new Error(`读不到 NC 端子复核文件 ${file}（${e.message}）`);
    }
    if (!bound || data?.kind!==kind || data.boardSha256!==boardSha256 || data.copperSha256!==copperSha256) {
      throw new Error('NC 端子复核文件与板文件或铜层指纹不符，请从同版 PCB 重新导入并核对。');
    }
    if (!Array.isArray(data.terminals) || !data.terminals.length) throw new Error('NC 端子复核文件缺少端子清单。');
    const available=new Set(groups.map(g=>canonicalJson(identity(g))));
    for (const item of data.terminals) {
      const key=canonicalJson(identity(item??{}));
      if (!available.delete(key) || ![null,'same-terminal'].includes(item?.decision)) {
        throw new Error('NC 端子的位号、脚号、功能、完整 UUID 组或决定不符，或存在重复端子。');
      }
      decisions.set(key,item.decision);
    }
  }
  let confirmedTerminals=0,confirmedPairs=0;
  const terminals=groups.map(g=>{
    const info=identity(g);
    const decision=decisions.get(canonicalJson(info)) ?? null;
    if (decision) {
      confirmedTerminals++;
      confirmedPairs+=g.pairs;
      g.decision=decision;
    }
    return {...info,decision};
  });
  return {candidateTerminals:groups.length,confirmedTerminals,confirmedPairs,
    remainingShorts:shorts-confirmedTerminals,
    template:bound ? {kind,boardSha256,copperSha256,terminals} : null};
}

export function ncReviewNote(review) {
  return `NC 同号端子候选 ${review.candidateTerminals} 组，人工确认 ${review.confirmedTerminals} 组（${review.confirmedPairs} 对接触）。`+
    `未由此解释的短路连通体 ${review.remainingShorts} 个。保留原始计数及门禁。`;
}
