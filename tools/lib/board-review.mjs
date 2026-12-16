import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {checkEngineResult} from './engine-results.mjs';
import {readProjectFile,indexDocs} from '../../src/ir/project.js';
import {pickBoardDoc} from '../../src/ir/pcbdoc.js';
import {linkedBoard} from '../../src/ir/associate.js';

const groups={'原清单':'engine-4.1.128','跨版本':'wide-engine-4.1.128','另版':'alternate-4.1.128'};
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

// 每种局部复核都校验同一份原始 IR 和 DRC。重建模式另外校验工程字节并按 UUID 选板。
export function loadReview(root,run,refresh=false){
  if(!run||!Object.hasOwn(groups,run.group)||!/^[a-z0-9_-]+$/.test(run.id))throw Error('未知来源');
  const prefix=join(root,'out',groups[run.group],run.id);
  const ib=readFileSync(prefix+'.ir.json'),db=readFileSync(prefix+'.drc.json');
  const ir=JSON.parse(ib),drc=JSON.parse(db);
  if(hash(ib)!==run.irSha256||hash(db)!==run.drcSha256||ir.exportMeta.docUuid!==run.uuid||
      checkEngineResult(drc,run.uuid)!==run.count||drc.violations.length!==run.count)throw Error('输入或板号不符');
  if(!refresh)return {board:ir,drc};
  const file=join(root,'datasets/cache',run.id+'.epro2');
  if(hash(readFileSync(file))!==run.sourceSha256)throw Error('工程文件哈希不符 '+run.id);
  const project=readProjectFile(file),doc=pickBoardDoc(project.docs,run.uuid);
  if(doc?.uuid!==run.uuid)throw Error('未找到目标 PCB '+run.id);
  const {board}=linkedBoard(doc,project.docs,indexDocs(project.docs).map,{project:project.title,sourceSha256:run.sourceSha256});
  return {board,drc};
}
