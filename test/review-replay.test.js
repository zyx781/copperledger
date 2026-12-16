import test from 'node:test';
import assert from 'node:assert/strict';
import {linkedBoard} from '../src/ir/associate.js';
import {place,footprintFrame,polygonPadAbs} from '../src/ir/pcbdoc.js';
import {pcbOnlyComponents} from '../src/ir/schematic-refs.js';
import {reviewGeometry} from '../src/ir/review-geometry.js';
import {classifyViolations} from '../src/verdict/classify.js';
import {pendingCount} from '../src/verdict/categories.js';
import {compareRuns,inspectDifferences} from '../src/evidence/kicadStability.js';
import {contactFixture,contactResults} from '../src/evidence/contactFixture.js';

const rec=(type,id,body)=>({hdr:{type,id},body});
const fp={uuid:'fp',docType:'FOOTPRINT',records:[rec('CANVAS','cv',{originX:20,originY:4})]};
const component={layerId:2,x:50,y:100,angle:90};
const frame=footprintFrame(component,fp);
const transform={mirror:'y',rotSign:1};

test('非零封装原点先扣除，再做底层镜像与旋转',()=>{
  assert.deepEqual(place({x:20,y:4},frame,transform),{x:50,y:100});
  assert.deepEqual(place({x:22,y:8},frame,transform),{x:54,y:102});
  assert.equal(component.originMil,undefined);
});
test('多边形焊盘也使用封装原点，不只修正中心点',()=>{
  const pad={defaultPad:{padType:'POLYGON',path:[20,4,'L',22,4,22,8,20,4]}};
  const ring=polygonPadAbs(pad,frame,transform);
  assert.ok(Math.abs(ring[0].x-1.27)<1e-9);
  assert.ok(Math.abs(ring[0].y-2.54)<1e-9);
});
test('原点字段损坏时不使用未经校正的坐标',()=>{
  assert.throws(()=>footprintFrame(component,{records:[rec('CANVAS','cv',{originX:NaN})]}),/原点无效/);
});

function hole(net=''){
  const def={...fp,records:[...fp.records,rec('VIA','e1',{viaType:'NORMAL',holeDiameter:20,viaDiameter:20,centerX:20,centerY:4})]};
  const doc={uuid:'p',records:[rec('COMPONENT','c',component),rec('ATTR','fp',{parentId:'c',key:'Footprint',value:'fp'}),
    rec('PAD_NET','["PAD_NET","c","e1","e1"]',{padNet:net})]};
  return linkedBoard(doc,[def],new Map([['fp',def]]),{transform}).board;
}
test('等径安装孔只作为机械对象，不增加导电面积',()=>{
  const board=hole();
  assert.equal(board.prims.length,0);
  const [o]=board.bindingExceptions;
  assert.deepEqual([o.kind,o.x,o.y,o.diameter,o.conductive],['mechanical-hole',1.27,2.54,0.508,false]);
});
test('有网名的等径孔保持冲突，不能归为无网安装孔',()=>{
  assert.equal(hole('GND').bindingExceptions.length,0);
});

const pad={kind:'pad',id:'c/p',uid:1,x:0,y:0,layerIds:[1],rotation:0,net:'',padNumber:'A1',
  shapeMm:['ELLIPSE',0.2,0.2,0],raw:{component:'c',designator:'U1'}};
const trace={kind:'track',id:'t',uid:2,points:[{x:0,y:0},{x:1,y:0}],layerIds:[1],width:0.1,net:'X'};
const v={errorType:'Safe Spacing',layerIds:[1],position:{x:0,y:0},obj1:'t',obj2:'cp',obj1Type:'Track',
  obj2Type:'SMD Pad',clearance:0.5,minDistance:0};
function evaluate(violations,extra=[],prims=[pad,trace]){
  const board={exportMeta:{channel:'epro2-offline',docUuid:'p',copperLayers:[1,2]},reviewGeometry:extra,
    layers:[{kind:'copper',id:1},{kind:'copper',id:2}],prims};
  return classifyViolations(board,{pcb:{uuid:'p'},violations});
}
test('空网名接触有几何证据，仍待人工复核且不可豁免',()=>{
  const r=evaluate([v]);
  assert.equal(r.items[0].cls,'spacing-review');
  assert.equal(r.items[0].geometry.matched,true);
  assert.deepEqual([r.realCount,r.waivableCount,pendingCount(r.counts)],[0,0,1]);
});
test('PCB 独有且全部焊盘无网络的封装：归到同一根因，不再逐条待复核',()=>{
  const base={exportMeta:{channel:'epro2-offline',docUuid:'p',copperLayers:[1,2]},reviewGeometry:[],
    layers:[{kind:'copper',id:1},{kind:'copper',id:2}],prims:[pad,trace]};
  const withMeta={...base,exportMeta:{...base.exportMeta,pcbOnlyComponents:['U1']}};
  const r=classifyViolations(withMeta,{pcb:{uuid:'p'},violations:[v]});
  assert.equal(r.items[0].cls,'real-clearance');
  assert.equal(r.items[0].rootCause,'orphan-footprint');
  assert.deepEqual(r.items[0].orphan,{designator:'U1'});
  assert.equal(r.realCount,1);
  assert.equal(pendingCount(r.counts),0);
  assert.match(r.items[0].evidence,/PCB 独有器件 U1/);
  const bound={...base,exportMeta:{...base.exportMeta,pcbOnlyComponents:['U1']},
    prims:[{...pad,net:'X'},trace]};
  assert.equal(classifyViolations(bound,{pcb:{uuid:'p'},violations:[v]}).items[0].rootCause,undefined,
    '有网络绑定的焊盘不能按 orphan-footprint 处理');
});
test('原理图位号集合只收 SCH/SCH_PAGE 的 Designator，PCB 独有器件可被找出',()=>{
  const docs=[{docType:'SCH_PAGE',records:[rec('ATTR','a',{key:'Designator',value:'U1'})]},
    {docType:'PCB',records:[rec('ATTR','b',{key:'Designator',value:'U2'})]}];
  const board={components:[{designator:'U1'},{designator:'U2'},{designator:'U3'}]};
  assert.deepEqual(pcbOnlyComponents(board,docs),['U2','U3']);
});
test('net-tie 封装（名字含 SHORT）同封装焊盘间的 Safe Spacing 归 engine-noise',()=>{
  const p1={...pad,id:'c/p1',uid:1,net:''};
  const p2={...p1,id:'c/p2',uid:2,net:'Y',padNumber:'A2'};
  const v2={...v,obj1:'c/p1',obj2:'c/p2',obj1Type:'SMD Pad',obj2Type:'SMD Pad'};
  const base={exportMeta:{channel:'epro2-offline',docUuid:'p',copperLayers:[1,2]},reviewGeometry:[],
    layers:[{kind:'copper',id:1},{kind:'copper',id:2}],prims:[p1,p2]};
  const ir={...base,exportMeta:{...base.exportMeta,componentFootprints:{U1:'ISEN_SHORTNI'}}};
  const r=classifyViolations(ir,{pcb:{uuid:'p'},violations:[v2]});
  assert.equal(r.items[0].cls,'engine-noise');
  assert.equal(r.items[0].rootCause,'net-tie-footprint');
  assert.deepEqual(r.items[0].netTie,{designator:'U1',footprint:'ISEN_SHORTNI'});
  assert.equal(r.waivableCount,1);
  assert.equal(pendingCount(r.counts),0);
  const plain=classifyViolations(base,{pcb:{uuid:'p'},violations:[v2]});
  assert.notEqual(plain.items[0].cls,'engine-noise','没有封装名证据时不能按 net-tie 豁免');
});
test('net-tie 封装的中间空网焊盘与同封装端子的走线相接，也归同一 engine-noise 根因',()=>{
  const p1={...pad,id:'c/p1',uid:1,net:'',padNumber:'1'};
  const p2={...p1,id:'c/p2',uid:2,net:'Y',padNumber:'2'};
  const tr={...trace,id:'t',uid:3,net:'Y'};
  const vr={...v,obj1:'t',obj2:'c/p1',obj1Type:'Track',obj2Type:'SMD Pad'};
  const base={exportMeta:{channel:'epro2-offline',docUuid:'p',copperLayers:[1,2]},reviewGeometry:[],
    layers:[{kind:'copper',id:1},{kind:'copper',id:2}],prims:[p1,p2,tr]};
  const ir={...base,exportMeta:{...base.exportMeta,componentFootprints:{U1:'ISEN_SHORTNI'}}};
  const r=classifyViolations(ir,{pcb:{uuid:'p'},violations:[vr]});
  assert.equal(r.items[0].cls,'engine-noise');
  assert.equal(r.items[0].rootCause,'net-tie-footprint');
  assert.deepEqual(r.items[0].netTie,{designator:'U1',footprint:'ISEN_SHORTNI'});
  assert.equal(r.waivableCount,1);
  assert.equal(pendingCount(r.counts),0);
  const unrelated=classifyViolations(ir,{pcb:{uuid:'p'},violations:[{...vr,obj1:'z'}]});
  assert.notEqual(unrelated.items[0].cls,'engine-noise','走线网络不属于该短接封装端子时不能豁免');
});
test('同一空焊盘接触不同网才报告跨网风险，保留对应索引',()=>{
  const b={...trace,id:'b',uid:3,net:'Y'};
  const result=evaluate([v,{...v,obj1:'b'}],[],[pad,trace,b]);
  assert.deepEqual(result.bridges[0].nets,['X','Y']);
  assert.deepEqual(result.bridges[0].contacts.map(c=>c.index),[0,1]);
  assert.equal(evaluate([v,v]).bridges.length,0);
  assert.equal(pad.net,'');
});
test('失配距离或异地标记不能由同名对象强行复核',()=>{
  for(const overrides of [{minDistance:0.1},{position:{x:10000,y:0}}]){
    const item=evaluate([{...v,...overrides}]).items[0];
    assert.equal(item.geometry,undefined);
    assert.equal(item.cls,'unexplained');
  }
});
const slot={type:'Slot Region',id:'s',layer:12,path:['CIRCLE',0,0,2]};
const slotRule={...v,layerIds:[1,12],obj2:'s',obj2Type:'Slot Region'};
test('槽孔按原始圆形尺寸复算，重复编号和缺失路径不得裁定',()=>{
  assert.equal(evaluate([slotRule],[slot]).items[0].cls,'real-clearance');
  for(const parts of [[slot,slot],[],[{...slot,path:[]}]]){
    assert.equal(evaluate([slotRule],parts).items[0].cls,'unexplained');
  }
});
test('同一封装内金属化焊盘与 Slot Region 相接属封装孔环设计，按 footprint-slot-contact 豁免',()=>{
  const s={type:'Slot Region',id:'c/s',layer:12,path:['CIRCLE',0,0,39.37007874],net:'',owner:'c'};
  const p={kind:'pad',id:'c/p',uid:1,x:2,y:0,net:'GND',layerIds:[1],rotation:0,padNumber:'1',
    shapeMm:['ELLIPSE',2,2,0],raw:{component:'c',designator:'MH1',plated:true}};
  const sv={...v,obj1:'c/p',obj1Type:'SMD Pad',obj2:'c/s',obj2Type:'Slot Region',
    position:{x:39.37007874,y:0},layerIds:[1,12],clearance:0.5,minDistance:0};
  const r=evaluate([sv],[s],[p]);
  assert.equal(r.items[0].cls,'engine-noise');
  assert.equal(r.items[0].rootCause,'footprint-slot-contact');
  assert.deepEqual(r.items[0].footprintSlot,{component:'c',designator:'MH1',footprint:''});
  assert.equal(evaluate([sv],[s],[{...p,raw:{...p.raw,plated:false}}]).items[0].cls,'real-clearance',
    '非金属化焊盘不能按孔环设计豁免');
  assert.equal(evaluate([sv],[{...s,owner:'other'}],[p]).items[0].cls,'real-clearance',
    '槽区不属于同一封装时不能豁免');
  const overlap=evaluate([sv],[s],[{...p,x:1.5}]);
  assert.equal(overlap.items[0].cls,'real-clearance','焊盘侵入槽区的深度超出误差界时保持真实');
});
test('Board Outline × Slot Region 走槽区复核，不被板边分支误配到附近覆铜',()=>{
  const s={type:'Slot Region',id:'s',layer:12,path:['CIRCLE',0,0,78.740157],net:''};
  const o={type:'Board Outline',id:'o',layer:11,path:[78.740157,-196.850394,'L',78.740157,196.850394],net:''};
  const ov={...v,obj1:'o',obj1Type:'Board Outline',obj2:'s',obj2Type:'Slot Region',
    position:{x:78.740157,y:0},layerIds:[12],clearance:0.5,minDistance:0};
  const r=evaluate([ov],[o,s],[]);
  assert.equal(r.items[0].cls,'spacing-review');
  assert.equal(r.items[0].geometry?.reason,'outline-slot');
});
const outline=(id,path)=>({type:'Board Outline',id,layer:11,net:'',path});
const slotContact={...v,obj1:'edge',obj1Type:'Board Outline',obj2:'s',obj2Type:'Slot Region',layerIds:[12]};
const curvedSlot={...slot,path:[[0,0,'L',40,0,'CARC',90,40,40,'L',0,40,0,0]]};
const bottom=outline('edge',[40,0,'L',0,0]);
const rounding=outline('round',[40,40,'ARC',-90,40,0]);
const rest=outline('corner',[0,0,'L',0,40,40,40]);
test('F150：反向弧和多段板框完整覆盖同一槽，交换对象顺序仍保留待复核证据',()=>{
  const reverse={...slotContact,obj1:'s',obj1Type:'Slot Region',obj2:'round',obj2Type:'Board Outline',
    position:{x:40,y:40}};
  const r=evaluate([slotContact,reverse],[curvedSlot,bottom,rounding,rest],[]);
  for(const it of r.items){
    assert.equal(it.cls,'spacing-review');
    assert.equal(it.geometry.reason,'outline-slot-coincident');
    assert.deepEqual(it.geometry.outlineSlot,{slotId:'s',outlineIds:['edge','round','corner'],edgeCount:4,arcCount:1});
    assert.match(it.evidence,/逐段重合/);
  }
  assert.equal(r.waivableCount,0);
});
test('F150：缺边、重复边、弧向错误、端点偏差、无关附加边均不能证明完整重合',()=>{
  for(const parts of [
    [rest],
    [rest,rounding,{...rounding,id:'dup'}],
    [rest,outline('wrong',[40,40,'CARC',90,40,0])],
    [rest,outline('near',[40,40.000001,'ARC',-90,40,0])],
    [rounding,outline('more',[0,0,'L',0,40,40,40,50,50])],
  ]){
    const [it]=evaluate([slotContact],[curvedSlot,bottom,...parts],[]).items;
    assert.equal(it.geometry.reason,'outline-slot');
    assert.equal(it.geometry.outlineSlot,undefined);
    assert.equal(it.cls,'spacing-review');
  }
});
test('F150：闭合板框补回末边，开口路径不自动补边，圆形板框内部没有实体面',()=>{
  const path=[0,-20,'L',40,-20,40,20,0,20];
  const review=path=>evaluate([slotContact],[slot,outline('edge',path)],[]).items[0];
  const closed=review([...path,0,-20]);
  assert.equal(closed.cls,'spacing-review');
  assert.equal(closed.geometry.reason,'outline-slot-diameter');
  assert.equal(review(path).cls,'unexplained');
  for(const circle of [['CIRCLE',0,0,40],[['CIRCLE',0,0,40]]]){
    assert.equal(review(circle).cls,'unexplained');
  }
});
test('F150：过圆心直线须贯穿整圆，端点止于圆心、偏心切割或远处标记不升级证据',()=>{
  const run=(path,position={x:0,y:0})=>evaluate([{...slotContact,position}],
    [{...slot,path:[slot.path]},outline('edge',path)],[]).items[0];
  const through=[-5,0,'L',5,0];
  const item=run(through);
  assert.equal(item.cls,'spacing-review');
  assert.equal(item.geometry.reason,'outline-slot-diameter');
  assert.deepEqual(item.geometry.outlineSlot,{slotId:'s',outlineIds:['edge']});
  assert.equal(run([-5,0,'L',0,0]).geometry.reason,'outline-slot');
  assert.equal(run([-5,1,'L',5,1],{x:0,y:1}).geometry.reason,'outline-slot');
  assert.equal(run(through,{x:0,y:1}).geometry.reason,'outline-slot');
  assert.equal(run(through,{x:100,y:100}).cls,'unexplained');
});
test('Fill Region × Hole 按真实槽孔边界复算，铜覆盖钻孔判真实间距不足',()=>{
  const pour={kind:'pour',id:'p1',uid:1,net:'GND',layerIds:[1],
    poly:[{x:-1,y:-1},{x:3,y:-1},{x:3,y:3},{x:-1,y:3}],approxErrMm:0,raw:{from:'FILL'}};
  const p={kind:'pad',id:'c/p4',uid:2,x:1,y:1,net:'',layerIds:[12],rotation:0,padNumber:'4',
    shapeMm:['OVAL',3,3,0],raw:{component:'c',designator:'U1',plated:true,relativeAngle:0,holeSlotAngleDeg:0,
      hole:{holeType:'SLOT',width:80,height:40},unit:'mil'}};
  const hv={errorType:'Safe Spacing',ruleName:'copperThickness1oz',layerIds:[1,12],
    position:{x:1/0.0254,y:1/0.0254},obj1:'p1',obj1Type:'Fill Region',obj2:'c/p4',obj2Type:'Hole',
    clearance:0.8,minDistance:0};
  const r=evaluate([hv],[],[pour,p]);
  assert.equal(r.items[0].cls,'real-clearance');
  assert.equal(r.items[0].geometry?.matched,true);
  assert.equal(r.items[0].primB.kind,'pad');
});
test('无网名且外径等于圆孔的焊盘没有环形铜，TH Pad 的重复判词归 zero-annulus-pad',()=>{
  const zp={...pad,id:'c/zp',uid:1,net:'',shapeMm:['ELLIPSE',3.2004,3.2004,0],
    raw:{component:'c',designator:'SCREW1',plated:true,hole:{holeType:'ROUND',width:126,height:126},unit:'mil'}};
  const r=evaluate([{...v,obj1:'t',obj2:'c/zp'}],[],[zp,trace]);
  assert.equal(r.items[0].cls,'engine-noise');
  assert.equal(r.items[0].rootCause,'zero-annulus-pad');
  assert.equal(r.items[0].zeroAnnulusPad.designator,'SCREW1');
  const named=evaluate([{...v,obj1:'t',obj2:'c/zp'}],[],[{...zp,net:'GND'},trace]);
  assert.equal(named.items[0].rootCause,undefined,'有网名的等径孔不能按无环形铜的重复报告处理');
});
test('Text 在 IR 中没有独立几何：保留 unsupported-geometry，不用邻近焊盘替代',()=>{
  const tv={...v,obj1:'txt1',obj1Type:'Text',obj2:'c/p',obj2Type:'SMD Pad'};
  const r=evaluate([tv],[],[pad,trace]);
  assert.equal(r.items[0].cls,'unexplained');
  assert.equal(r.items[0].unresolvedReason,'unsupported-geometry');
});
test('铜文字：从 FONT 矢量轮廓生成 Text 几何，并按真实轮廓与焊盘的间距分类',()=>{
  const fontDoc={uuid:'FONT',docType:'FONT',records:[{hdr:{type:'FONT',id:JSON.stringify(['TXT','',5,10,0,0,0,0])},
    body:{width:100,height:50,path:[[0,0,'L',10,0,10,5,0,5,0,0]]}}]};
  const pcb={uuid:'p',docType:'PCB',records:[{hdr:{type:'STRING',id:'txt1'},
    body:{text:'TXT',layerId:1,x:300,y:400,fontSize:50,strokeWidth:6,origin:'LEFT_TOP',angle:0,mirror:false,reverse:false,expansion:0}}]};
  const map=new Map([['FONT',fontDoc],['p',pcb]]);
  const {extra}=reviewGeometry(pcb,map,{rotSign:1,mirror:'none'},[],[1,2]);
  const tx=extra.find(e=>e.type==='Text');
  assert.ok(tx,'FONT 缓存对应的 String 应生成 Text 特殊几何');
  assert.equal(tx.id,'txt1');
  assert.equal(tx.layer,1);
  const xs=tx.path.flatMap(r=>r.filter((_,i)=>i%2===0)), ys=tx.path.flatMap(r=>r.filter((_,i)=>i%2===1));
  assert.ok(Math.min(...xs)>=300-1e-6 && Math.max(...xs)<=400+1e-6);
  assert.ok(Math.min(...ys)>=350-1e-6 && Math.max(...ys)<=400+1e-6);
  const txShape={type:'Text',id:'txt1',layer:1,net:'',
    path:[[-1,-1,'L',1,-1,1,1,-1,1,-1,-1]]};
  const tv={...v,obj1:'txt1',obj1Type:'Text',obj2:'c/p',obj2Type:'SMD Pad',position:{x:0,y:0},layerIds:[1]};
  const r=evaluate([tv],[txShape],[{...pad,net:'GND'},trace]);
  assert.equal(r.items[0].cls,'real-clearance');
  assert.equal(r.items[0].geometry?.reason,'rule');
});
test('Hole × Hole 支持封装焊盘的圆孔/槽孔，与普通过孔按真实孔边净距比较',()=>{
  const slotPad={kind:'pad',id:'c/ps',uid:1,x:0,y:0,net:'X',layerIds:[12],rotation:0,padNumber:'1',
    shapeMm:['OVAL',2.5,1,0],raw:{component:'c',designator:'P1',plated:true,relativeAngle:0,holeSlotAngleDeg:0,
      hole:{holeType:'SLOT',width:80,height:40},unit:'mil'}};
  const via={kind:'via',id:'v1',uid:2,x:1.3,y:0,net:'X',layerIds:[1,2],diameter:0.5,hole:0.2,
    raw:{from:'VIA',viaType:'NORMAL',holeExplicit:true,unit:'mil'}};
  const d=1.3-1.016-0.1;
  const raw={errorType:'Other Spacing',ruleName:'otherClearance',position:{x:(1.016+d/2)/0.0254,y:0},layerIds:[12],
    obj1:'c/ps',obj1Type:'Hole',obj2:'v1',obj2Type:'Hole',clearance:0.3/0.254,minDistance:d/0.254};
  const r=evaluate([raw],[],[slotPad,via]);
  assert.equal(r.items[0].cls,'hole-spacing');
  assert.ok(Math.abs(r.items[0].measuredMm-d)<1e-9);
  assert.equal(r.counts['hole-spacing'],1);
  assert.equal(evaluate([{...raw,minDistance:0.5/0.254}],[],[slotPad,via]).items[0].cls,'unexplained',
    '引擎距离与槽孔复算不符时保持未裁定');
});
test('实际覆铜边界按填充精度计算，缺少精度不能默认补值',()=>{
  const p={type:'Copper Region(Filled)',id:'f',layer:1,scale:10,finenessMil:4,net:'X',
    path:[[0.5,-1,'L',2,-1,2,1,0.5,1,0.5,-1]]};
  const rule={...v,obj1:'f',obj1Type:p.type};
  assert.equal(evaluate([rule],[p]).items[0].geometry?.matched,true);
  assert.equal(evaluate([rule],[{...p,finenessMil:null}]).items[0].geometry,undefined);
});
test('接触对照使用独立固定网，移开空网焊盘后几何不同',()=>{
  const rows=[{pad,other:trace}];
  const positive=contactFixture(rows),negative=contactFixture(rows,true);
  assert.match(positive.pcb,/smd oval/);
  assert.notEqual(positive.pcb,negative.pcb);
  assert.deepEqual(positive.pairs,negative.pairs);
  assert.equal(pad.net,'');
});
test('接触复核拒绝错对、重复项以及仅满足间距规则的对象',()=>{
  const ids=[['a','b']],hit={severity:'error',type:'shorting_items',items:[{uuid:'a'},{uuid:'b'}]};
  const run=violations=>contactResults({coordinate_units:'mm',included_severities:['error'],violations},ids);
  assert.deepEqual(run([hit]),[true]);
  assert.deepEqual(run([]),[false]);
  for(const rows of [[hit,hit],[{...hit,type:'clearance'}],[{...hit,items:[]}]])assert.throws(()=>run(rows));
});

const object=(uuid,x=0)=>({description:'track',pos:{x,y:1},uuid});
const item={type:'clearance',severity:'error',description:'test',items:[object('a'),object('b',1)]};
const run=violations=>({violations,unconnected_items:[]});
test('旧板自动分配的 UUID 和对象顺序不改变对照结果',()=>{
  const alt={...item,items:[object('c',1),object('d')]};
  const r=compareRuns('',[run([item]),run([alt])]);
  assert.deepEqual([r.common,r.union,r.identical,r.positionGroups],[1,1,true,1]);
  const pcb='(kicad_pcb (version 20171130) (layers (0 F.Cu signal) (31 B.Cu signal)) '+
    '(module Dummy (layer F.Cu) (at 10 10 90) (fp_text reference R25) '+
    '(fp_line (start -1 0) (end 1 0) (layer F.Cu) (width 0.5)) '+
    '(fp_line (start -1 0) (end 1 0) (layer F.SilkS) (width 0.5))) '+
    '(segment (start 10 10) (end 11 10) (width 0.2) (layer F.Cu) (net 0)))';
  const refs=[JSON.stringify([10,11,'R25 [<no net>]']),JSON.stringify([10,10,'trace 1.0000 mm'])];
  assert.equal(inspectDifferences(pcb,[{refs}])[0].status,'overlap');
  assert.equal(inspectDifferences(pcb.replace('F.SilkS','F.Cu'),[{refs}])[0].status,'unresolved');
});
test('同对短路与间距互换时保留两轮类型和报告索引',()=>{
  const r=compareRuns('',[run([item]),run([{...item,type:'shorting_items'}])]);
  assert.equal(r.identical,false);
  assert.deepEqual(r.differences[0].byRun.map(a=>a[0].type),['clearance','shorting_items']);
});
test('多重集不吞重复记录，偶发项取并集并单列',()=>{
  const r=compareRuns('',[run([item,item]),run([item])]);
  assert.deepEqual([r.common,r.union,r.differences.length],[1,2,1]);
});
test('比较拒绝单次采集和缺明细报告',()=>{
  assert.throws(()=>compareRuns('',[run([])]));
  assert.throws(()=>compareRuns('',[run([]),{}]));
});
