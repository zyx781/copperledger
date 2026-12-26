// 同一组三个焊盘。对照板只换 UUID，文件名、铜形与对象位置不变。
// 预期的铜账判定由尺寸推导，原生引擎随版本变化的行为只作为观测值。
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {kicadPcbToIr} from '../../src/ir/kicadpcb.js';
import {sweepClearance} from '../../src/verdict/sweep.js';
import {compareWithKiCadDrc} from '../../src/evidence/drcCompare.js';
import {validateDrcReport} from './kicad-cli.mjs';

// 三个焊盘的坐标、网络和 UUID 集合固定，仅交换桥脚 1 与外部焊盘的 UUID。
// 另外去掉桥声明、反转封装顺序，分别观察声明和文件顺序是否影响判词。
const id=n=>n.toString(16).padStart(8,'0')+'-143a-4bca-8c37-abd76d870205';
const low=id(1),high=id(9),peer=id(2);
export const target=[low,high].join('|');

export function bridgeBoard({swapped=false, declared=true, reversed=false, delta=0}={}) {
  const first=swapped?high:low, third=swapped?low:high;
  const ref=(name,n)=>`(property "Reference" "${name}" (at 0 0) (layer "F.SilkS") (hide yes)
      (uuid "${id(n)}") (effects (font (size 1 1) (thickness 0.15))))`;
  const tie=`  (footprint "CL:Bridge" (layer "F.Cu") (uuid "${id(3)}") (at 10 10)
    ${ref('NT1',4)}
    (attr smd board_only exclude_from_pos_files exclude_from_bom)
    ${declared?'(net_tie_pad_groups "1, 2")':''}
    (fp_poly (pts (xy 0 0.28) (xy 0.6 0.28) (xy 0.6 -0.28) (xy 0 -0.28))
      (stroke (width 0) (type solid)) (fill yes) (layer "F.Cu") (uuid "${id(5)}"))
    (pad "1" smd circle (at 0 0) (size 0.6 0.6) (layers "F.Cu") (net 1 "A") (uuid "${first}"))
    (pad "2" smd circle (at 0.6 0) (size 0.6 0.6) (layers "F.Cu") (net 2 "B") (uuid "${peer}")))`;
  const ext=`  (footprint "CL:External" (layer "F.Cu") (uuid "${id(6)}") (at ${(10.6+delta).toFixed(3)} 10)
    ${ref('R1',7)}
    (attr smd board_only exclude_from_pos_files exclude_from_bom)
    (pad "1" smd rect (at 0 0) (size 0.8 0.8) (layers "F.Cu") (net 2 "B") (uuid "${third}")))`;
  return `(kicad_pcb (version 20240108) (generator "CopperLedger")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (net 0 "") (net 1 "A") (net 2 "B")
  (gr_rect (start 3 3) (end 17 17) (stroke (width 0.05) (type default))
    (fill none) (layer "Edge.Cuts") (uuid "${id(8)}"))
${(reversed?[ext,tie]:[tie,ext]).join('\n')}
)
`;
}

const write=(path,data)=>writeFileSync(path,data,{flag:'wx'});
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const pair=items=>items.map(x=>x.uuid).sort().join('|');
export const bridgeCases=[
  {name:'tangent',delta:0.100},
  {name:'tangent-reversed',delta:0.100,reversed:true},
  {name:'tangent-untied',delta:0.100,declared:false},
  {name:'gap-1um',delta:0.101},
  {name:'gap-1um-reversed',delta:0.101,reversed:true},
  {name:'gap-1um-untied',delta:0.101,declared:false},
  {name:'overlap',delta:0.050},
  {name:'separated',delta:0.350},
];

// 圆半径 0.3、矩形半宽 0.4、两中心距离 0.6 + delta。
export function bridgeInput(options) {
  const text=bridgeBoard(options);
  const {ir}=kicadPcbToIr(text,{reviewCopper:true});
  const sweep=sweepClearance(ir,{}, {assumedRequiredMm:0.2});
  const ids=new Map(ir.prims.map(p=>[p.uid,p.raw.uuid]));
  const targets=sweep.findings.filter(p=>[ids.get(p.aUid),ids.get(p.bUid)].sort().join('|')===target);
  const gapUm=Math.round(options.delta*1000)-100;
  const expected=gapUm<=0?'contact':gapUm<200?'violation':'safe';
  if (targets.length!==1 || targets[0].state!==expected || ir.prims.length!==3) {
    throw Error('三焊盘夹具未正确建模 '+options.name);
  }
  return {text,ir,sweep,gapUm,expected};
}

function collect(dir,cli,c,swapped) {
  const name=c.name+(swapped?'-swapped':'-base');
  const cwd=join(dir,name),board='bridge.kicad_pcb',raw='drc.json';
  mkdirSync(cwd);
  const input=bridgeInput({...c,swapped});
  const pcb=join(cwd,board),report=join(cwd,raw);
  write(pcb,input.text);
  const before=hash(pcb);
  execFileSync(cli,['pcb','drc','--format','json','--units','mm','--severity-all',
    '--all-track-errors','--output',raw,board],{cwd,encoding:'utf8',timeout:120000});
  if (hash(pcb)!==before) throw Error('采集期间板文件变更 '+name);
  const parsed=validateDrcReport(JSON.parse(readFileSync(report,'utf8').replace(/^\uFEFF/,'')),board);
  const matches=parsed.violations.filter(v=>!v.excluded && v.severity!=='exclusion' &&
    ['shorting_items','tracks_crossing','clearance'].includes(v.type) && pair(v.items)===target);
  const codes=matches.map(v=>v.type).sort();
  const {expected}=input;
  const axis=expected==='contact'?'contact':'clearance';
  const same=compareWithKiCadDrc(parsed,input);
  const foreign=compareWithKiCadDrc(parsed,bridgeInput({...c,swapped:!swapped}));
  const rejected=foreign.objectConflicts.filter(p=>p.key===target).length;
  const issues=[];
  if (same.objectConflicts.length || same[axis].onlyKiCad.some(v=>v.key===target)) issues.push('原板配对冲突');
  if (codes.some(type=>(type==='clearance')!==(axis==='clearance'))) issues.push('目标判词种类与几何不符');
  if (codes.length!==rejected) issues.push('异版交换锚点未全部拒配');
  if (c.declared===false && !codes.length) issues.push('无桥声明时未报目标');
  if (expected==='safe' && codes.length) issues.push('远离对照意外告警');
  return {name,version:parsed.kicadVersion,sha256:before,reportSha256:hash(report),
    expected,gapUm:input.gapUm,codes,rejected,issues};
}

export function probeBridge(dir,cli) {
  const rows=[];
  for (const c of bridgeCases) {
    const base=collect(dir,cli,c,false),swapped=collect(dir,cli,c,true);
    const changed=base.codes.join()!==swapped.codes.join();
    const issues=[...base.issues,...swapped.issues];
    if (base.version!==swapped.version) issues.push('原生版本不一致');
    rows.push({name:c.name,changed,base,swapped,issues});
    console.log(c.name,base.codes.join('/')||'无','→',swapped.codes.join('/')||'无',issues.join(' / '));
  }
  const changed=rows.filter(r=>r.changed).length;
  const ok=rows.every(r=>!r.issues.length) && new Set(rows.map(r=>r.base.version)).size===1;
  write(join(dir,'summary.json'),JSON.stringify({cli,target,changed,total:rows.length,ok,rows},null,2)+'\n');
  console.log(`交换焊盘 UUID 后，${rows.length} 组中有 ${changed} 组原生判词变化。仅记录本机版本的行为。`);
  return ok?0:1;
}
