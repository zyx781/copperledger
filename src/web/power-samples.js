import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateDrcInput } from '../verdict/inputs.js';
import { readProjectFile, indexDocs } from '../ir/project.js';
import { pickBoardDoc, docToBoard } from '../ir/pcbdoc.js';
import { linkedBoard } from '../ir/associate.js';
import { kicadPcbToIr } from '../ir/kicadpcb.js';
import { annotateProjectBoard, annotateKicadBoard } from '../report/import-warnings.js';

const samples = [
  ['oshwhub-sample3', '四路彩屏桌面电源'],
  ['oshwhub-sw3538-pd', 'SW3538 桌面充电站'],
  ['oshwhub-b9', '电流电压检测 USB Hub'],
];
function probes(root) {
  const manifest=join(root,'datasets/topology.json');
  if(!existsSync(manifest))return [];
  return JSON.parse(readFileSync(manifest,'utf8')).sources.filter(s=>/^probe-\d+$/.test(s.id) &&
    existsSync(join(root,'out/verify-v2/topology',s.id+'.kicad_pcb')));
}
export function powerSamples(root) {
  const native=samples.map(([id,name]) => ({ id, name })).filter(({id}) =>
    existsSync(join(root, 'datasets/cache', id + '.epro2')) &&
    existsSync(join(root, 'datasets/engine-drc', id + '.ir.json')) &&
    existsSync(join(root, 'datasets/manifest.json')));
  return native.concat(probes(root).map(({id,name})=>({id,name})));
}

// 只允许明确列出的本地公开样本。板号取自对应的原始 IR，几何重新解析。
export function loadPowerSample(root, id) {
  const sample = powerSamples(root).find(s => s.id === id);
  if (!sample) throw new Error('本地未收录该电源样本');
  const probe=probes(root).find(s=>s.id===id);
  if(probe){
    const bytes=readFileSync(join(root,'out/verify-v2/topology',id+'.kicad_pcb'));
    const hash=createHash('sha256').update(bytes).digest('hex');
    if(hash!==probe.sha256)throw Error('拓扑板与登记的哈希不符');
    const ir=annotateKicadBoard(kicadPcbToIr(bytes.toString('utf8'),{project:probe.name,withReferences:true}));
    if(!ir.prims.length)throw Error('没有可复核的图元');
    return {...sample,ir,hash};
  }
  const manifest = JSON.parse(readFileSync(join(root, 'datasets/manifest.json'), 'utf8'));
  const file = join(root, 'datasets/cache', id + '.epro2');
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (hash !== manifest.sources.find(s => s.id === id)?.sha256) throw new Error('公开样本与登记的 SHA-256 不符');
  const ref = JSON.parse(readFileSync(join(root, 'datasets/engine-drc', id + '.ir.json'), 'utf8'));
  const uuid = ref.exportMeta?.docUuid;
  if (!uuid) throw new Error('缺少样本 PCB 标识');
  const project = readProjectFile(file);
  const doc = pickBoardDoc(project.docs, uuid);
  if (!doc) throw new Error('原始工程未找到登记的板号');
  const map=indexDocs(project.docs).map;
  const options={project: project.title, arcSense: 1, searchTransform: true};
  const { board } = docToBoard(doc,map,options);
  if (board.exportMeta?.docUuid !== uuid) throw new Error('解析板号不一致');
  // 凭据校验仍针对采集时的原始 IR。当前视图使用同一份工程的关联版，重新计算判词。
  const ir = linkedBoard(doc,project.docs,map,options).board;
  annotateProjectBoard(ir, project);
  const sampleData = { ir, hash, uuid, name: sample.name, id, badLines: project.badLines.length };
  const dir = process.env.CL_DRC_DIR || join(root, 'out/engine-4.1.128');
  if (!existsSync(join(dir,'receipt.json'))) return sampleData;
  try {
    const receipt = JSON.parse(readFileSync(join(dir,'receipt.json'),'utf8'));
    const entry = receipt.results.find(x => x.id === id);
    if (!entry?.ok) return { ...sampleData, notice: '当前批次没有可验收的同板引擎报告。' };
    const { proof } = entry;
    const bytes = readFileSync(join(dir,id+'.drc.json'));
    const irBytes = readFileSync(join(dir,id+'.ir.json'));
    const original = JSON.parse(irBytes);
    const drc = JSON.parse(bytes);
    if (hash !== proof.epro2Sha256 || uuid !== proof.uuid || drc.pcb?.uuid !== uuid ||
        proof.drcSha256 !== createHash('sha256').update(bytes).digest('hex') ||
        proof.irSha256 !== createHash('sha256').update(irBytes).digest('hex') ||
        !isDeepStrictEqual({ ...original, exportedAt:null }, { ...board, exportedAt:null }) ||
        drc.ok !== true || drc.totalCount !== entry.count || validateDrcInput(drc).length)
      throw new Error('证据或几何发生变化');
    return { ...sampleData, drc, version: proof.version };
  } catch {
    return { ...sampleData, notice:'采集凭据校验失败，只显示离线筛查。' };
  }
}
