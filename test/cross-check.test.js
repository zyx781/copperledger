import test from 'node:test';
import assert from 'node:assert/strict';
import {associateBoard,linkedBoard} from '../src/ir/associate.js';
import {classifyViolations} from '../src/verdict/classify.js';
import {drillFixture,drillResults} from '../src/evidence/drillFixture.js';
import {sourceIndex} from '../src/verdict/source-pairs.js';

const rec=(type,id,body)=>({hdr:{type,id},body});
function local(){
  const doc={uuid:'pcb',records:[rec('COMPONENT','c',{}),rec('ATTR','d',{parentId:'c',key:'Device',value:'dev'}),
    rec('ATTR','fp',{parentId:'c',key:'Footprint',value:'pcb_c'}),rec('NET','["NET","N"]',{}),
    rec('PAD_NET','["PAD_NET","c","1","old"]',{padNet:'N'})]};
  const pad=(id,x)=>rec('PAD',id,{num:'1',centerX:x,centerY:1,layerId:1,defaultPad:{padType:'RECT',width:1,height:1}});
  const docs=[{docType:'DEVICE',uuid:'dev',records:[rec('META','m',{attributes:{Footprint:'lib'}})]},
    {docType:'FOOTPRINT',uuid:'lib',records:[pad('old',0)]},
    {docType:'FOOTPRINT',uuid:'pcb_c',records:[pad('new',0.01)]}];
  return {doc,docs};
}
test('局部封装换号只认原库 ID 和现有焊盘，保留板上几何与原记录',()=>{
  const {doc,docs}=local();
  const before=JSON.stringify(doc);
  const {board,meta}=linkedBoard(doc,docs,new Map(docs.map(d=>[d.uuid,d])));
  assert.equal(meta.associations.remapped.length,1);
  const p=board.prims.find(p=>p.kind==='pad');
  assert.deepEqual([p.id,p.raw.previousPadId,p.net,p.x],['c/new','old','N',0.01*0.0254]);
  assert.equal(JSON.stringify(doc),before);
});
test('同号但尺寸、位置或层改变，或出现两个候选时不替换',()=>{
  for(const mutate of [r=>r[0].body.centerX=1,r=>r[0].body.defaultPad.width=2,r=>r[0].body.layerId=2,
    r=>r.push({...r[0],hdr:{type:'PAD',id:'newer'}})]){
    const {doc,docs}=local();
    mutate(docs[2].records);
    assert.equal(associateBoard(doc,docs).audit.remapped.length,0);
  }
});
test('板上删除的焊盘与孤立记录分别计数，不从器件库复活',()=>{
  const {doc,docs}=local();
  docs[2].records=[];
  doc.records.push(rec('PAD_NET','["PAD_NET","missing","3","p"]',{padNet:'N'}));
  const {meta}=linkedBoard(doc,docs,new Map(docs.map(d=>[d.uuid,d])));
  assert.deepEqual(meta.associations.unresolved.map(x=>x.reason),['absent-local-pad','missing-component']);
});
const board=prims=>({exportMeta:{channel:'epro2-offline',docUuid:'pcb'},layers:[{id:1,kind:'copper'}],prims});
const rule={obj1:'e1',obj2:'e2e3',obj1Type:'Track',obj2Type:'SMD Pad',layerIds:[1],
  position:{x:0.15/0.0254,y:0},minDistance:0.1/0.254,clearance:0.15/0.254,errorType:'Safe Spacing'};
const trace={uid:1,id:'e1',kind:'track',points:[{x:0,y:-1},{x:0,y:1}],width:0.2,layerIds:[1],net:'A'};
const pad={uid:2,id:'e2/e3',kind:'pad',x:0.3,y:0,shapeMm:['RECT',0.2,0.2,0],layerIds:[1],net:'B',
  padNumber:'3',rotation:0,raw:{component:'e2',designator:'U2'}};
const other={...pad,id:'e4',uid:3,net:'A',y:0.5};
const report=(prims,v=rule,uuid='pcb')=>classifyViolations(board(prims),{pcb:{uuid},violations:[v]});
test('同板几何交叉核对后区分等距离的不同焊盘',()=>{
  const r=report([trace,pad,other]).items[0];
  assert.equal(r.association.basis,'source-id-distance');
  assert.equal(r.association.geometricCandidates,2);
  assert.equal(r.cls,'real-clearance');
});
test('异板不按相同编号定位，别名碰撞不得覆盖另一个对象',()=>{
  assert.equal(report([trace,pad,other],rule,'pcb2').items[0].cls,'unexplained');
  const map=sourceIndex(board([pad,{...other,id:'e2e3'}]),{pcb:{uuid:'pcb'}});
  assert.equal(map.get('e2e3'),null);
});
test('同板对象在坐标以外时不能用相邻同网对豁免',()=>{
  const z=report([trace,{...pad,y:10},other]).items[0];
  assert.equal(z.unresolvedReason,'source-geometry-mismatch');
});
test('存在异网候选时 ID 指向同网也不能豁免',()=>{
  assert.equal(report([trace,{...pad,net:'A'},{...other,net:'B'}]).items[0].cls,'unexplained');
});
test('同一无网焊盘涉及多条判词只归一组，仍保留全部原始索引',()=>{
  const r=classifyViolations(board([trace,{...pad,net:''}]),{pcb:{uuid:'pcb'},violations:[rule,rule]});
  assert.equal(r.counts.unexplained,2);
  assert.equal(r.unboundGroups[0].count,2);
  assert.deepEqual(r.unboundGroups[0].pins,[{uid:2,pad:'3',records:[0,1]}]);
});
test('差分对和长度限制不能误配至同网铜，槽边界缺失也不豁免',()=>{
  for(const errorType of ['Net Length Range','Differential Pair Error']){
    const z=report([trace,other],{...rule,errorType});
    assert.equal(z.counts['constraint-review'],1);
    assert.equal(z.waivableCount,0);
  }
  assert.equal(report([trace,other],{...rule,obj2Type:'Slot Region'}).items[0].unresolvedReason,'unsupported-geometry');
});
const a={kind:'via',id:'v1',uid:1,x:0,y:0,diameter:0.45,hole:0.3,layerIds:[1,2],net:'GND',raw:{viaType:'NORMAL'}};
const b={...a,id:'v2',uid:2,x:0.5};
const hole={...rule,obj1:'v1',obj2:'v2',obj1Type:'Hole',obj2Type:'Hole',layerIds:[12],errorType:'Other Spacing',
  position:{x:0.25/0.0254,y:0},minDistance:0.2/0.254,clearance:0.3/0.254};
test('同网孔间距按孔壁计算，独立计入真实违规',()=>{
  const r=report([a,b],hole);
  assert.equal(r.items[0].measuredMm,0.2);
  assert.deepEqual([r.realCount,r.waivableCount,r.counts['hole-spacing']],[1,0,1]);
});
test('孔径缺失、板号错误、重用 ID、非普通孔和距离不符均不得确认',()=>{
  for(const p of [{...a,hole:null},{...a,raw:{viaType:'BLIND'}},{...a,hole:0.2},{...a,hole:0.225,raw:{viaType:'NORMAL',holeInferred:true}}]){
    assert.equal(report([p,b],hole).items[0].cls,'unexplained');
  }
  assert.equal(report([a,b],hole,'other').realCount,0);
  assert.equal(report([a,b],{...hole,obj2:'v1'}).realCount,0);
  for(const changes of [{errorType:'Unknown'},{position:{}},{position:{x:NaN,y:0}},{clearance:Infinity}]){
    assert.equal(report([a,b],{...hole,...changes}).items[0].cls,'unexplained');
  }
});
const rows=[{a,b,required:0.3,jlc:0.2,local:0.2}];
const fixture=drillFixture(rows);
const violation={type:'hole_to_hole',description:'CL-holes 0.3000 mm 0.2000 mm',severity:'warning',
  items:fixture.pairs[0].map(uuid=>({uuid}))};
const drc=violations=>({coordinate_units:'mm',included_severities:['warning','error'],violations});
test('钻孔复算按两个 UUID 验证，负对照不得有相关报告',()=>{
  assert.ok(drillResults(drc([violation]),rows,fixture.pairs)[0].ok);
  assert.ok(!drillResults(drc([]),rows,fixture.pairs)[0].ok);
  assert.ok(!drillResults(drc([violation]),rows,fixture.pairs,true)[0].ok);
  assert.ok(drillResults(drc([]),rows,fixture.pairs,true)[0].ok);
  assert.match(drillFixture(rows,true).pcb,/15\.500000/);
});
test('过孔复核拒绝遗漏警告级别、错规则、错项和重复项',()=>{
  assert.throws(()=>drillResults({...drc([]),included_severities:['error']},rows,fixture.pairs,true));
  assert.throws(()=>drillResults(drc([violation,violation]),rows,fixture.pairs));
  assert.throws(()=>drillResults(drc([{...violation,items:[]}]),rows,fixture.pairs));
  assert.equal(drillResults(drc([{...violation,description:'CL-holes 0.4000 mm 0.2000 mm'}]),rows,fixture.pairs)[0].ok,false);
});
test('KiCad 10.0.9 近同位孔：按写入夹具后的二维中心距分型，保留原始距离和零净距证据',()=>{
  const check=(dx,dy,{version='10.0.9',type='holes_co_located',jlc=0,local=-0.2999,control=false}={})=>{
    const sample=[{a,b:{...b,x:dx/1e6,y:dy/1e6},required:0.3,jlc,local}];
    const f=drillFixture(sample,control);
    const description=type==='holes_co_located'?'Drilled holes co-located':'CL-holes 0.3000 mm 0.0000 mm';
    const report={...drc([{type,severity:'warning',description,items:f.pairs[0].map(uuid=>({uuid}))}]),kicad_version:version};
    return drillResults(report,sample,f.pairs,control)[0];
  };
  const near=check(-76.2,76.2);
  assert.equal(near.ok,true);
  assert.ok(Math.abs(near.sourceCenterDistanceMm-Math.hypot(76.2,76.2)/1e6)<1e-12);
  assert.deepEqual(near.fixtureDeltaNm,[-76,-76]);
  for(const [x,y] of [[499,0],[499,31],[353,353],[499.4,0]])assert.equal(check(x,y).ok,true);
  for(const [x,y] of [[500,0],[300,400],[499,32],[499.6,0]]){
    assert.equal(check(x,y).ok,false);
    assert.equal(check(x,y,{type:'hole_to_hole'}).ok,true);
  }
  for(const opts of [{version:'10.0.8'},{version:'10.0.10'},{version:null},{local:0},{jlc:0.001},{control:true},{type:'hole_to_hole'}]){
    assert.equal(check(76,76,opts).ok,false);
  }
  assert.equal(check(0,0,{version:'10.0.8'}).ok,true);
});
