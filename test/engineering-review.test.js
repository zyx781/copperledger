import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {associateBoard,linkedBoard,readBindings} from '../src/ir/associate.js';
import {buildConnectivity} from '../src/verdict/connect.js';
import {reconcile, summarizeIr} from '../src/gerber/reconcile.js';
import {reviewPower} from '../src/verdict/power.js';
import {clearanceFixture,clearanceOutcome} from '../src/evidence/clearanceFixture.js';
import {kicadPcbToIr} from '../src/ir/kicadpcb.js';
import {compareWithKiCadDrc} from '../src/evidence/drcCompare.js';
import {parseKiCadDrcReport} from '../src/evidence/kicadDrc.js';

const rec=(type,id,body)=>({hdr:{type,id},body});
const pad=(n,net='')=>rec('PAD_NET',JSON.stringify(['PAD_NET','x',n,'p'+n]),{padNet:net});
function sample(){
  const doc={uuid:'board',records:[
    rec('COMPONENT','x',{}),rec('ATTR','a',{parentId:'x',key:'Device',value:'d'}),
    rec('ATTR','b',{parentId:'x',key:'Designator',value:'R1'}),
    rec('NET','["NET","VIN"]',{}),rec('NET','["NET","GND"]',{}),pad('1'),pad('2','GND')
  ]};
  const docs=[{docType:'DEVICE',uuid:'d',records:[rec('META','meta',{attributes:{Footprint:'f'}})]},
    {docType:'FOOTPRINT',uuid:'f',records:['1','2'].map(num=>rec('PAD','p'+num,{num,centerX:0,centerY:0,defaultPad:{padType:'RECT',width:1,height:1}}))}];
  return {doc,docs};
}
const sha=text=>createHash('sha256').update(text).digest('hex');
const sourceSha256=sha('source');
function proof(text='PROTEL NETLIST 2.0\n[\nDESIGNATOR\nR1\n]\n(\nVIN\nR1-1 text\n)\n(\nGND\nR1-2 text\n)'){
  return {mode:'offline',sourceSha256,pcb:{uuid:'board'},bindings:{type:'Protel2',text,sha256:sha(text)}};
}
test('器件库补封装和同板网表补空引脚均保留来源，不改原记录',()=>{
  const {doc,docs}=sample();
  const before=JSON.stringify(doc);
  const x=associateBoard(doc,docs,{proof:proof(),sourceSha256});
  assert.equal(x.audit.recovered[0].pads,2);
  assert.equal(x.audit.confirmed,1);
  assert.equal(x.audit.filled[0].net,'VIN');
  assert.equal(x.doc.records[5].body.padNet,'VIN');
  assert.equal(JSON.stringify(doc),before);
});
test('同一封装含通孔与焊盘时分别实例化，底层旋转和孔径沿用原始定义',()=>{
  const {doc,docs}=sample();
  doc.records[0].body={x:100,y:200,angle:90,layerId:2};
  doc.records.push(rec('PAD_NET','["PAD_NET","x","e5","e5"]',{padNet:'GND'}));
  const via=rec('VIA','e5',{viaType:'NORMAL',centerX:10,centerY:20,viaDiameter:24,holeDiameter:12});
  docs[1].records.push(via);
  const {board,meta}=linkedBoard(doc,docs,new Map([['f',docs[1]]]),{transform:{rotSign:1,mirror:'x'}});
  assert.deepEqual([meta.instance.padBindings,meta.instance.padInstances,meta.instance.viaBindings],[2,2,1]);
  const v=board.prims.find(p=>p.id==='x/e5');
  assert.equal(v.kind,'via');
  assert.equal(v.net,'GND');
  assert.ok(Math.abs(v.x-80*0.0254)<1e-9&&Math.abs(v.y-190*0.0254)<1e-9);
  assert.equal(v.hole,12*0.0254);
  via.body.holeDiameter=25;
  assert.equal(associateBoard(doc,docs).audit.recovered.length,0);
});
test('封装 ID 相同但焊盘号不同或同 UUID 的几何不同，不补全',()=>{
  const {doc,docs}=sample();
  docs[1].records[0].body.num='9';
  assert.equal(associateBoard(doc,docs).audit.recovered.length,0);
  docs[1].records[0].body.num='1';
  const copy=structuredClone(docs[1]); copy.records[0].body.centerY=3;
  assert.equal(associateBoard(doc,[...docs,copy]).audit.blocked.length,1);
});
test('保留 PCB 直接指定的封装，即使与器件库不同',()=>{
  const {doc,docs}=sample();
  doc.records.push(rec('ATTR','a2',{parentId:'x',key:'Footprint',value:'specific'}));
  assert.equal(associateBoard(doc,docs).audit.recovered.length,0);
  doc.records.at(-1).body.value='';
  const fixed=associateBoard(doc,docs);
  assert.equal(fixed.doc.records.at(-1).body.value,'f');
  assert.equal(doc.records.at(-1).body.value,'');
});
test('不同版本、跨板、被改动或截断的网表均拒绝',()=>{
  assert.throws(()=>readBindings(proof(),'other',sourceSha256));
  assert.throws(()=>readBindings(proof(),'board',sha('another')));
  const x=proof();x.bindings.text+='x';
  assert.throws(()=>readBindings(x,'board',sourceSha256));
  assert.throws(()=>readBindings(proof(proof().bindings.text.slice(0,-1)),'board',sourceSha256));
});
test('同一位号的其他引脚有冲突时没有补全任何网名',()=>{
  const {doc,docs}=sample();
  const p=proof(proof().bindings.text.replace('GND','VIN'));
  const a=associateBoard(doc,docs,{proof:p,sourceSha256}).audit;
  assert.equal(a.conflicts.length,1);
  assert.equal(a.filled.length,0);
});
test('同一物理焊盘多次绑定则暂停关联',()=>{
  const {doc,docs}=sample();
  doc.records.push(pad('1','GND'));
  const a=associateBoard(doc,docs,{proof:proof(),sourceSha256}).audit;
  assert.deepEqual([a.duplicatePads.length,a.recovered.length,a.filled.length],[1,0,0]);
});
function twoPins(reverse=false){
  const {doc,docs}=sample();
  doc.records[0].body={x:100,y:200,angle:90,layerId:2,footprintPrimitives:true};
  doc.records.push(rec('ATTR','f',{parentId:'x',key:'Footprint',value:'f'}));
  for(const [i,p] of docs[1].records.entries())Object.assign(p.body,{layerId:1,centerX:i*30});
  doc.records[5].body.padNet='VIN';
  for(let n=1;n<=2;n++){
    const p=structuredClone(doc.records[4+n]);
    p.hdr.id=JSON.stringify(['PAD_NET','x',String(n),reverse?'p'+(3-n):'silk'+n]);
    if(reverse)doc.records.push(p);
    else{
      doc.records[4+n]=p;
      docs[1].records.push(rec('POLY','silk'+n,{layerId:3}));
    }
  }
  return {doc,docs,map:new Map([['f',docs[1]]])};
}
test('双引脚旧 ID 均指向丝印，按唯一编号和同一封装定位，审计可回溯',()=>{
  const {doc,docs,map}=twoPins(),before=structuredClone(doc);
  const {board,meta}=linkedBoard(doc,docs,map,{transform:{rotSign:1,mirror:'x'}});
  assert.equal(meta.associations.byNumber.length,2);
  assert.deepEqual(board.prims.filter(p=>p.kind==='pad').map(p=>[p.id,p.net,p.raw.footprintSource,p.raw.previousPadId]),
    [['x/p1','VIN','PIN_NUMBER','silk1'],['x/p2','GND','PIN_NUMBER','silk2']]);
  assert.equal(meta.instance.padInstanceUnresolved,0);
  assert.deepEqual(doc,before);
});
test('正反两套双引脚仅保留编号与 ID 同时命中的一套，不依赖写入顺序',()=>{
  const {doc,docs}=twoPins(true);
  for(let i=0;i<2;i++){
    doc.records.reverse();
    const before=structuredClone(doc);
    const {doc:copy,audit:a}=associateBoard(doc,docs,{proof:proof(),sourceSha256});
    assert.deepEqual([a.redundant.length,a.duplicatePads.length,a.confirmed],[2,0,2]);
    assert.deepEqual(copy.records.filter(r=>r.hdr.type==='PAD_NET').map(r=>r.hdr.id).sort(),
      [pad('1').hdr.id,pad('2').hdr.id]);
    assert.deepEqual(doc,before);
  }
});
test('双引脚只有半套、同号异网、通孔、异库、多版本、空网、网表冲突均不改写',()=>{
  for(const change of [
    ({doc})=>doc.records.pop(),({doc})=>doc.records.at(-1).body.padNet='VIN',
    ({doc})=>doc.records.at(-1).hdr.id=pad('2').hdr.id,
    ({docs})=>docs[1].records[0].body.hole={diameter:1},({docs})=>docs.push(structuredClone(docs[1])),
    ({doc})=>doc.records[5].body.padNet='',({docs})=>docs[1].records[0].body.num='2'
  ]){
    const s=twoPins(true);change(s);
    const r=associateBoard(s.doc,s.docs);
    assert.equal(r.audit.redundant.length,0);
    assert.deepEqual(r.doc.records,s.doc.records);
  }
  for(const change of [
    ({docs})=>docs[0].records[0].body.attributes.Footprint='other',
    ({docs})=>docs[1].records[2].body.layerId=1,({docs})=>docs[1].records.pop(),
    ({doc})=>doc.records[5].hdr.id=pad('1').hdr.id,({doc})=>doc.records[0].body.footprintPrimitives=false
  ]){
    const s=twoPins();change(s);
    assert.deepEqual(associateBoard(s.doc,s.docs).doc.records,s.doc.records);
  }
  const {doc,docs}=twoPins();
  const a=associateBoard(doc,docs,{proof:proof(proof().bindings.text.replace('GND','VIN')),sourceSha256}).audit;
  assert.equal(a.byNumber.length,0);
  assert.equal(a.conflicts.length,1);
});
const stages=(parts,attrs={})=>reviewPower({prims:Object.entries(parts).flatMap(([ref,nets],i)=>nets.map((net,j)=>({
  kind:'pad',uid:100*i+j,x:i,y:j,net,raw:{component:'id'+i,designator:ref,...attrs[ref]?.[j]}
}))) }).topology;
const caps={C1:['VIN','GND'],C2:['VOUT','GND']};
const left={Q1:['VIN','SW1','HGATE1'],Q2:['GND','SW1','LGATE1']};
const right={Q3:['VOUT','SW2','HGATE2'],Q4:['GND','SW2','LGATE2']};
test('同步 Buck 识别输入换流路径，电感编号和栅极可定位',()=>{
  const s=stages({...caps,...left,L1:['SW1','VOUT']}).stages[0];
  assert.equal(s.type,'Buck');
  assert.equal(s.loops[0].cap,'C1');
  assert.deepEqual(s.gates.sort(),['HGATE1','LGATE1']);
});
test('Boost 换流支路包含输出电容，端点顺序无关',()=>{
  const s=stages({...caps,...right,L1:['SW2','VIN']}).stages[0];
  assert.equal(s.type,'Boost');
  assert.equal(s.loops[0].cap,'C2');
  assert.deepEqual(s.path,['VIN','SW2','VOUT']);
});
test('四开关 Buck-Boost 两侧桥臂、同地电容和独立器件证据',()=>{
  const s=stages({...caps,...left,...right,L1:['SW2','SW1']}).stages[0];
  assert.equal(s.type,'Buck-Boost');
  assert.deepEqual(s.loops.map(l=>l.cap),['C1','C2']);
  assert.equal(s.components.length,7);
});
test('同一颗分流电阻可以闭合两个桥臂，但不合并采样网与地网',()=>{
  const graph={...caps,...left,...right,L1:['SW1','SW2'],Q2:['CS','SW1','LGATE1'],
    Q4:['CS','SW2','LGATE2'],R25:['CS','GND']};
  const check=value=>stages(graph,{R25:[{value}]}).stages;
  for(const value of ['10M','1R','101mR','0m',''])assert.equal(check(value).length,0);
  assert.deepEqual(check('10mR')[0].loops.map(l=>[l.shunt,l.returnNet,l.ground]),
    [['R25','CS','GND'],['R25','CS','GND']]);
});
test('集成升降压需要芯片引脚明确，电感两端不能共用一种功能',()=>{
  const graph={...caps,U1:['VIN','VOUT','A','B','GND'],L1:['B','A']};
  const check=pin=>stages(graph,{U1:['VIN','VOUT','L1',pin,'GND'].map(pinFunction=>({pinFunction}))}).stages;
  assert.equal(check('L1').length,0);
  const s=check('L2')[0];
  assert.equal(s.integrated,true);
  assert.deepEqual(s.path,['VIN','A','B','VOUT']);
});
test('开关网名、缺桥臂、跨地电容和滤波电感不足以判型',()=>{
  for(const graph of [{...caps,L1:['SW1','SW2']},{...caps,...left,L1:['SW1','SW2']},
    {...caps,...left,...right,C2:['VOUT','AGND'],L1:['SW1','SW2']},{...caps,L1:['VIN','VOUT']}]){
    assert.equal(stages(graph).stages.length,0);
    assert.equal(stages(graph).pending.length,1);
  }
});
const track={kind:'track',points:[{x:0,y:3},{x:1,y:3}],layerIds:[1],net:'A',width:0.15};
const land={kind:'pad',x:1,y:2,shapeMm:['RECT',0.3,0.5,0],rotation:90,layerIds:[1],net:'B'};
test('双引擎夹具保留实际铜尺寸，负对照平移 10 mm，拒绝跨层和同网',()=>{
  const convert=ctrl=>kicadPcbToIr(clearanceFixture(track,land,0.1524,ctrl)).ir.prims;
  const a=convert(false),b=convert(true);
  assert.equal(b[1].x-a[1].x,10);
  assert.deepEqual(a[1].shapeMm,land.shapeMm);
  assert.equal(a[0].width,track.width);
  assert.throws(()=>clearanceFixture(track,{...land,layerIds:[2]},0.1524));
  assert.throws(()=>clearanceFixture(track,{...land,net:'A'},0.1524));
});
test('规则不匹配、无报告、负对照仍违规均不能算复现',()=>{
  const report={coordinate_units:'mm',included_severities:['error'],violations:[
    {type:'clearance',severity:'error',description:'CL-gap 0.1524 mm, actual 0.1000 mm'}]};
  assert.equal(clearanceOutcome(report,0.1524).consistent,true);
  assert.equal(clearanceOutcome(report,0.2).consistent,false);
  assert.equal(clearanceOutcome(report,0.1524,true).consistent,false);
  assert.throws(()=>clearanceOutcome({},0.1));
});
test('UUID 配对按多重集合一对一消耗，排除项和零 UUID 不计入匹配',()=>{
  const v={type:'clearance',severity:'error',items:[{uuid:'a'},{uuid:'b'}]};
  const parsed=parseKiCadDrcReport({violations:[v,v,{...v,excluded:true},{...v,items:[v.items[0],{uuid:'00000000-0000-0000-0000-000000000000'}]}]});
  const cmp=compareWithKiCadDrc(parsed,{ir:{prims:[{uid:1,raw:{uuid:'a'}},{uid:2,raw:{uuid:'b'}}]},
    sweep:{findings:[{aUid:1,bUid:2,state:'violation'}]}});
  assert.deepEqual([cmp.clearance.matched,cmp.clearance.onlyKiCad.length,cmp.clearance.kicadUnpaired,cmp.excludedViolations],[1,1,1,1]);
});

const stack219 = () => ['TOP', 'BOTTOM', 'SIGNAL', 'PLANE'].map((layerType, i) =>
  rec('LAYER', JSON.stringify(['LAYER', [1, 2, 15, 16][i]]), { layerType, use: true }));
const via219 = unusedInnerLayers => rec('VIA', 'e5', {
  viaType: 'NORMAL', centerX: 10, centerY: 20, viaDiameter: 24, holeDiameter: 12,
  netName: 'GND', unusedInnerLayers,
});
function import219(via, more = []) {
  const doc = { uuid: 'board', records: [...stack219(), via, ...more] };
  return linkedBoard(doc, [], new Map());
}

test('F219 · 按内层声明去掉焊环，保留普通通孔的孔径和其余铜层', () => {
  const src = via219([15]);
  const { board, meta } = import219(src);
  const v = board.prims[0];
  assert.deepEqual(v.layerIds, [1, 2, 16]);
  assert.equal(v.hole, 12 * 0.0254);
  assert.equal(v.diameter, 24 * 0.0254);
  assert.deepEqual(meta.viaRings, { affected: 1, hidden: 1, byLayer: {15: 1}, pending: 0 });
  src.body.unusedInnerLayers.push(16);
  assert.deepEqual(v.raw.unusedInnerLayers, [15]);
  assert.deepEqual(import219(via219([])).board.prims[0].layerIds, [1, 2, 15, 16]);
  assert.deepEqual(import219(via219(undefined)).board.prims[0].layerIds, [1, 2, 15, 16]);
});

test('F219 · 隐藏层同坐标铜不再引入假短路，保留层仍连接', () => {
  const track = layerId => rec('LINE', 't', {
    layerId, netName: 'SIGNAL', startX: 20, startY: 20, endX: 60, endY: 20, width: 2,
  });
  for (const layer of [1, 2, 15, 16]) {
    const { board } = import219(via219([15]), [track(layer)]);
    assert.equal(board.prims.length, 2);
    const c = buildConnectivity(board);
    assert.equal(c.summary.shorts, layer === 15 ? 0 : 1);
    const counts = summarizeIr(board);
    assert.equal(counts.get(layer)?.vias ?? 0, layer === 15 ? 0 : 1);
  }
});

test('F219 · 关联的封装过孔也读取自己的隐藏层', () => {
  const {doc, docs} = sample();
  doc.records[0].body = {x: 100, y: 200, angle: 90, layerId: 1};
  doc.records.push(...stack219(), rec('PAD_NET', '["PAD_NET","x","e5","e5"]', {padNet: 'GND'}));
  docs[1].records.push(via219([16, 15]));
  const {board, meta} = linkedBoard(doc, docs, new Map([['f', docs[1]]]));
  assert.deepEqual(board.prims.find(p => p.id === 'x/e5').layerIds, [1, 2]);
  assert.equal(meta.viaRings.hidden, 2);
});

test('F219 · 外层、未知、重复、类型不符和冲突层均不隐藏，制造比对明确待核', () => {
  for (const mask of [[15, 1], [16, 2], [15, 999], [15, 15], ['15'], [12], '15', null]) {
    const {board, meta} = import219(via219(mask));
    assert.deepEqual(board.prims[0].layerIds, [1, 2, 15, 16]);
    assert.equal(meta.viaRings.pending, 1);
    assert.ok(reconcile(board, []).checks.some(c => c.name.includes('焊环') && c.ok === null));
  }
  const blind = via219([15]);
  blind.body.viaType = 'BLIND';
  assert.equal(import219(blind).meta.viaRings.pending, 1);
  assert.equal(import219(via219([15]), [stack219()[2]]).meta.viaRings.pending, 1);
});

test('F219 · 内层没有焊环，走线穿到金属化孔壁仍接通，完全在孔内的线不算', () => {
  const line = (startX, endX, netName = 'GND') => rec('LINE', 's', {
    layerId: 15, startX, startY: 20, endX, endY: 20, width: 2, netName,
  });
  for (const [trace, parts, shorts] of [
    [line(10, 40), 1, 0], [line(10, 40, 'D'), 1, 1],
    [line(10, 11), 2, 0], [line(17.1, 40), 2, 0], [line(16.9, 40), 1, 0],
  ]) {
    const {board} = import219(via219([15]), [trace]);
    for (const ir of [board, {...board, prims: board.prims.slice().reverse()}]) {
      const c = buildConnectivity(ir);
      assert.equal(c.summary.components, parts);
      assert.equal(c.summary.shorts, shorts);
      assert.equal(c.viaWallContacts?.length ?? 0, 2 - parts);
      assert.equal(c.summary.openGaps['missing-via'] ?? 0, 0);
    }
  }
});

test('F219 · 实际填充抵达孔壁才参与连通，避空、孤岛和待核轮廓不补铜', () => {
  const {board} = import219(via219([15]));
  const v = board.prims[0];
  const box = r => [[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y]) => ({x: v.x + r*x, y: v.y + r*y}));
  const fill = {uid: 2, id:'f', layerIds:[15], kind:'pour', net:'GND', poly:box(1), geometrySource:'filled'};
  for (const [opts, wanted] of [
    [{}, 1], [{holes:[box(.16)]}, 2], [{holes:[box(.14)]}, 1],
    [{poly:box(.03)}, 2], [{geometrySource:'outline'}, 2], [{geometrySource:'unknown'}, 2],
  ]) {
    const c = buildConnectivity({...board, prims:[v, {...fill, ...opts}]});
    assert.equal(c.summary.components, wanted);
  }
});

function local230(){
  const {doc,docs}=sample();
  doc.records[0].body={layerId:2,x:0,y:0,angle:0};
  doc.records.push(rec('ATTR','f',{parentId:'x',key:'Footprint',value:'board_x'}),pad('3','VIN'));
  const fp=docs[1];fp.uuid='board_x';
  fp.records.push(rec('PAD','p3',structuredClone(fp.records[0].body)));
  fp.records.forEach((p,i)=>Object.assign(p.body,{layerId:1,num:String(3-i),centerX:100*i}));
  return {doc,docs,fp};
}
test('F230 板内封装编号完整置换，保留空网、旧 ID 和原始记录',()=>{
  const {doc,docs,fp}=local230(),original=structuredClone(doc);
  const {board,meta}=linkedBoard(doc,docs,new Map([[fp.uuid,fp]]));
  const pins=board.prims.filter(p=>p.kind==='pad');
  assert.equal(meta.associations.permuted.length,2);
  assert.deepEqual(pins.map(p=>[p.padNumber,p.net,p.id,p.raw.previousPadId]),[
    ['1','','x/p3','p1'],['2','GND','x/p2',undefined],['3','VIN','x/p1','p3']]);
  assert.deepEqual(doc,original);
});
test('F230 缺号、重复、通孔、外部封装、库定义冲突或网名未知均不能覆盖原绑定',()=>{
  for(const change of [
    ({doc})=>doc.records.pop(),({fp})=>fp.records[0].body.num='2',
    ({fp})=>fp.records[0].body.hole={diameter:1},({doc})=>doc.uuid='other',
    ({fp,docs})=>docs.push(structuredClone(fp)),({doc})=>doc.records.at(-1).body.padNet='unknown',
    ({doc})=>doc.records.at(-1).hdr.id='["PAD_NET","x","3","p2"]']){
    const v=local230();change(v);
    assert.equal(associateBoard(v.doc,v.docs).audit.permuted.length,0);
  }
});
