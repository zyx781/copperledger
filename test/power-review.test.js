import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reviewPower, powerRole } from '../src/verdict/power.js';
import { powerReport } from '../src/report/power.js';
import { buildViewModel } from '../src/web/model.js';
import { createBoard } from '../src/ir/schema.js';
import { explainPower } from '../src/web/power-assistant.js';

const trace = (uid,net,y,width=0.2,layer=1) => ({
  uid,kind:'track', net,width, layerIds:[layer], points:[{x:20,y},{x:25,y}],
});
const pair = (layer=1) => createBoard({prims:[trace(1,'SW1',0),trace(2,'FB',0.5,0.2,layer)]});

test('网络角色识别避开 SWD 调试信号，保留重复电源通道后缀', () => {
  assert.equal(powerRole('SWDIO'),null);
  assert.equal(powerRole('SWCLK'),null);
  assert.equal(powerRole('HGATE_$IB2P'),'gate');
  assert.equal(powerRole('CSNA1'),'sense');
  assert.equal(powerRole('VBUSA1'),'rail');
  assert.equal(powerRole('/MCU/SWCLK'),null);
  assert.equal(powerRole('/DC/DC/SW_NODE'),'switch');
  assert.equal(powerRole('/DC/DC/HS_DRV'),'gate');
  assert.equal(powerRole('/Gate Driver/GLC'),'gate');
  assert.equal(powerRole('/DC/DC/SHUNT_DCDC_P'),'sense');
  assert.equal(powerRole('/BQ76952/SRP'),'sense');
  const {metrics}=reviewPower({prims:[trace(1,'/A/FB',0),trace(2,'/B/FB',1)]});
  assert.deepEqual(metrics.map(m=>m.net),['/A/FB','/B/FB']);
});

test('开关净距扣除两条线的半宽，跨层不计入同层证据', () => {
  const a=reviewPower(pair());
  assert.equal(a.closestMm,0.3);
  assert.deepEqual(a.rows[0].uids,[1,2]);
  assert.equal(a.rows[0].level,2);
  assert.equal(reviewPower(pair(2)).closestMm,null);
  assert.equal(reviewPower(pair(2)).measuredPairs,0);
  assert.equal(reviewPower(pair(),null,{limits:{gapMm:0.3}}).rows.length,0);
});

test('相交走线标出交点，并允许人工指定匿名网络角色', () => {
  const ir=pair();
  ir.prims[0].net='$N1';
  ir.prims[1].points=[{x:22,y:-1},{x:22,y:1}];
  const p=reviewPower(ir,null,{roles:{'$N1':'switch'}});
  assert.deepEqual([p.rows[0].x,p.rows[0].y,p.rows[0].level],[22,0,1]);
  assert.throws(()=>reviewPower(ir,null,{limits:{gapMm:-1}}));
  assert.throws(()=>reviewPower(ir,null,{roles:{FB:'unknown'}}));
  assert.match(reviewPower(ir,null,{roles:{MISSING:'rail'}}).warnings.join(''),/MISSING/);
});

test('线宽按最窄段定位，栅极长度累计多线段及过孔，避免载流结论', () => {
  const a=trace(1,'VIN',0,1), b=trace(2,'VIN',1), c=trace(3,'LGATE1',5);
  c.points.push({x:25,y:8});
  const p=reviewPower({prims:[a,b,c,{uid:4,kind:'via',net:'LGATE1'}]});
  assert.equal(p.metrics.find(m=>m.net==='LGATE1').trackMm,8);
  assert.equal(p.rows.find(r=>r.kind==='栅极').level,2);
  assert.deepEqual(p.rows.find(r=>r.kind==='线宽').uids,[2]);
  assert.match(p.scope,/温升/);
});

test('采样正负端必须跨接同一器件，地网接触需要独立连通证据', () => {
  const pad=(uid,net,component)=>({uid,net,kind:'pad',x:uid,y:3,raw:{component,designator:'R1'}});
  const ir={prims:[pad(1,'CSP','a'),pad(2,'CSN','b'),pad(3,'AGND','c'),pad(4,'PGND','d')]};
  assert.equal(reviewPower(ir).rows.length,0);
  ir.prims[1].raw.component='a';
  const p=reviewPower(ir,{shorts:[{nets:['AGND','PGND'],position:{x:1,y:2},uids:[3,4]}]});
  assert.deepEqual(p.rows.map(r=>r.kind),['地网','采样']);
  assert.match(p.rows[1].advice,/不能确认 Kelvin/);
});

test('缺少板框时以图元确定绘图范围，保留板框未知状态', () => {
  const m=buildViewModel({ir:pair()});
  assert.equal(m.bboxSource,'drawing');
  assert.ok(m.bbox.minX < 20 && m.bbox.maxX > 25);
  assert.equal(m.outline.length,0);
});

test('独立报告转义工程名和网名，未测净距不显示为零', () => {
  const p=reviewPower(pair(2));
  p.metrics[0].net='<img>';
  const html=powerReport('<script>',p);
  assert.doesNotMatch(html,/<script>|<img>/);
  assert.match(html,/未测/);
});

test('离线检索不调用模型，模型不可用时保留原证据',async()=>{
  const p=reviewPower(pair());
  let calls=0;
  const request=async()=>{calls++; throw new Error('offline');};
  assert.equal((await explainPower(p,'间距',0,{request})).mode,'evidence');
  assert.equal(calls,0);
  const r=await explainPower(p,'间距',0,{model:'local',useModel:true,request});
  assert.equal(calls,1);
  assert.equal(r.mode,'evidence');
  assert.match(r.text,/0.3 mm/);
  assert.ok(r.warning);
});

test('本机模型适配器只传问题及筛选证据，不附带原始工程', async()=>{
  const p=reviewPower(pair());
  const request=async(url,opts)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/chat');
    assert.doesNotMatch(opts.body,/prims|layerIds/);
    assert.match(opts.body,/SW1/);
    return {ok:true,json:async()=>({message:{content:'检查 #1'}})};
  };
  const a=await explainPower(p,'SW1',0,{useModel:true,model:'local',request});
  assert.equal(a.mode,'model');
  assert.deepEqual(a.refs,[0]);
  assert.match(a.evidence,/FB/);
});

test('指定板暂未出现在树中时，直接查询仍严格匹配 UUID', async()=>{
  const AsyncFunction=(async()=>{}).constructor;
  const run=new AsyncFunction('eda','args',readFileSync(new URL('../src/eda/drc.entry.js',import.meta.url),'utf8'));
  const eda={
    dmt_Project:{waitForReady:()=>true,getCurrentProjectInfo:()=>({uuid:'p'})},
    dmt_Pcb:{ getAllPcbsInfo:()=>[{uuid:'other'}],getPcbInfo:uuid=>({uuid}) },
    dmt_EditorControl:{ openDocument:uuid=>uuid,waitForDocumentReady:()=>true },
    pcb_Drc:{checkDetailed:()=>({state:'passed',totalCount:0,violations:[]}), getCurrentRuleConfiguration:()=>({})},
  };
  const r=await run(eda,{pcbUuid:'correct',projectWaitMs:1000});
  assert.equal(r.pcb.uuid,'correct');
  assert.equal((await run(eda,{pcbUuid:'missing',projectWaitMs:0})).ok,false);
});
