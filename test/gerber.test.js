import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeReview, manufacturingDigest } from '../src/cli/bridgeReview.js';
import { readGerberSource, readReconcileSource } from '../src/cli/reconcile.js';
import { docToBoard } from '../src/ir/pcbdoc.js';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';
import { kicadGerberLayers } from '../src/gerber/kicad.js';
import { irCopperCoverage } from '../src/gerber/coverage.js';
import { gerberConnectivity, joinNetsOntoGerber } from '../src/gerber/connectivity.js';
import { gerberToPrims } from '../src/gerber/toPrims.js';
import { realizePrim, shapeDist } from '../src/verdict/shapes.js';
import { parseGerber } from '../src/gerber/parse.js';
import { drawArea, flashArea, polyArea, summarizeGerber } from '../src/gerber/measure.js';
import { layerOfFile, reconcile, summarizeIr } from '../src/gerber/reconcile.js';

/**
 * 一份手写的最小 Gerber（4:5、mm）：
 *  - 3 次 flash（2×圆 D10、1×矩形 D11）
 *  - 1 条 5mm 的走线（圆光圈 D10）
 *  - 1 个 1×1mm 的 G36 区域
 */
function tinyGerber({ dropAFash = false } = {}) {
  return [
    '%FSLAX45Y45*%',
    '%MOMM*%',
    '%ADD10C,0.50000*%',
    '%ADD11R,1.00000X2.00000*%',
    'G01*',
    '%LPD*%',
    'D10*',
    'X0Y0D03*',
    'X100000Y0D03*',
    ...(dropAFash ? [] : ['X200000Y0D03*']),
    'D11*',
    'X0Y200000D03*',
    'D10*',
    'X0Y0D02*',
    'X500000Y0D01*',
    'G36*',
    'X0Y0D02*',
    'X100000Y0D01*',
    'X100000Y100000D01*',
    'X0Y100000D01*',
    'X0Y0D01*',
    'G37*',
    'M02*',
  ].join('\n');
}

test('Gerber：格式、单位与坐标换算', () => {
  const g = parseGerber(tinyGerber());
  assert.deepEqual(g.format, { intDigits: 4, decDigits: 5, absolute: true });
  assert.equal(g.unit, 'mm');
  // 100000 / 10^5 = 1 mm
  assert.equal(g.flashes[1].x, 1);
  assert.equal(g.flashes[2].x, 2);
  assert.deepEqual(g.unsupported, []);
});

test('Gerber：flash / draw / region 分别记账', () => {
  const g = parseGerber(tinyGerber());
  assert.equal(g.stats.flashes, 4);
  assert.equal(g.stats.draws, 1);
  assert.equal(g.stats.regions, 1);
  // 区域轮廓末尾的重复起点会被去掉，所以是 4 个点
  assert.equal(g.regions[0].pts.length, 4);
  assert.equal(Math.abs(polyArea(g.regions[0].pts) - 1) < 1e-9, true);
});

test('Gerber：光圈面积（圆 / 矩形 / 长圆 / 正多边形）', () => {
  const c = flashArea({ shape: 'C', params: [0.5] });
  assert.ok(Math.abs(c.area - Math.PI * 0.25 ** 2) < 1e-12);
  assert.equal(c.approximated, false);

  const r = flashArea({ shape: 'R', params: [1, 2] });
  assert.equal(r.area, 2);

  const o = flashArea({ shape: 'O', params: [1, 2] }); // 长圆：1 宽 × 2 长
  assert.ok(Math.abs(o.area - (1 * 1 + Math.PI * 0.25)) < 1e-12);

  const p = flashArea({ shape: 'P', params: [2, 4] }); // 正四边形 = 正方形，对角线 2
  assert.ok(Math.abs(p.area - 2) < 1e-12);
});

test('Gerber：圆光圈沿线段扫过的面积是精确值（矩形 + 两个半圆）', () => {
  const d = drawArea({ shape: 'C', params: [0.5] }, 5);
  assert.ok(Math.abs(d.area - (0.5 * 5 + Math.PI * 0.25 ** 2)) < 1e-12);
  assert.equal(d.approximated, false);
});

test('Gerber：矩形光圈扫面积是近似，会被标记出来', () => {
  const d = drawArea({ shape: 'R', params: [0.5, 1] }, 5);
  assert.equal(d.approximated, true);
});

test('Gerber：不支持的构造被点名，而不是静默忽略', () => {
  const text = [
    '%FSLAX45Y45*%',
    '%MOMM*%',
    '%AMTHERMAL*1,1,$1,0,0*%',
    '%ADD10THERMAL*%',
    '%ADD11C,0.5*%',
    '%LPC*%',
    'D11*',
    'X0Y0D03*',
    'M02*',
  ].join('\n');
  const g = parseGerber(text);
  assert.ok(g.unsupported.some((u) => u.includes('光圈宏')));
  assert.ok(g.stats.lpcPolarityBlocks >= 1);
});

test('文件扩展名 → 层号（内层按编辑器约定 14+k，R10）', () => {
  assert.equal(layerOfFile('x.GTL'), 1);
  assert.equal(layerOfFile('x.GBL'), 2);
  assert.equal(layerOfFile('x.GKO'), 'outline');
  // 编辑器第 1 个内层 = 15（技能文档 INNER_1=15），所以 .G1 → 15，.G2 → 16。
  // 旧版用 13+k，会把内层对到错的层上，而且因为两层都有图元，对账还会显示 pass。
  assert.equal(layerOfFile('x.G1'), 15);
  assert.equal(layerOfFile('x.G2'), 16);
  assert.equal(layerOfFile('x.txt'), null);
  // 显式映射优先（其他导出器可用）
  assert.equal(layerOfFile('x.G1', { 'X.G1': 17 }), 17);
});

/** 两块焊盘 + 一个过孔的最小 IR（层 1 应有 3 个 flash，层 2 应有 1 个） */
function tinyIr() {
  const squareAt = (cx, cy, s = 0.1) => [
    { x: cx - s / 2, y: cy - s / 2 }, { x: cx + s / 2, y: cy - s / 2 },
    { x: cx + s / 2, y: cy + s / 2 }, { x: cx - s / 2, y: cy + s / 2 },
  ];
  return {
    irVersion: 1,
    project: 'tiny',
    units: 'mm',
    layers: [
      { id: 1, name: 'Top', kind: 'copper' },
      { id: 2, name: 'Bottom', kind: 'copper' },
    ],
    nets: [{ name: 'A' }, { name: 'B' }],
    outline: { kind: 'outline', poly: [{ x: -1, y: -1 }, { x: 10, y: -1 }, { x: 10, y: 10 }, { x: -1, y: 10 }] },
    prims: [
      { uid: 1, id: 'p1', kind: 'pad', net: 'A', layerIds: [1], locked: false, x: 0, y: 0, rotation: 0, shapeMm: ['RECT', 0.1, 0.1, 0], polyAbsoluteMm: squareAt(0, 0) },
      { uid: 2, id: 'p2', kind: 'pad', net: 'B', layerIds: [1], locked: false, x: 1, y: 0, rotation: 0, shapeMm: ['RECT', 0.1, 0.1, 0], polyAbsoluteMm: squareAt(1, 0) },
      { uid: 3, id: 'v1', kind: 'via', net: 'A', layerIds: [1, 2], locked: false, x: 0, y: 2, diameter: 0.5, hole: 0.2 },
    ],
    rules: [],
  };
}

/** 与 tinyIr 完全对应的 Gerber：层 1 三个 flash，层 2 一个 flash */
function irMatchedGerber() {
  const head = ['%FSLAX45Y45*%', '%MOMM*%', '%ADD10C,0.14142*%', 'G01*', '%LPD*%', 'D10*'];
  const tail = ['M02*'];
  return {
    top: [...head, 'X0Y0D03*', 'X100000Y0D03*', 'X0Y200000D03*', ...tail].join('\n'),
    bottom: [...head, 'X0Y200000D03*', ...tail].join('\n'),
    // 板框必须与 tinyIr 的 outline **双向**一致（-1,-1 → 10,10）；R11 之前只判单向包含，
// 一块大板框里套一个小板框也能过。
    outline: ['%FSLAX45Y45*%', '%MOMM*%', '%ADD10C,0.1*%', 'D10*',
      'X-100000Y-100000D02*', 'X1000000Y-100000D01*', 'X1000000Y1000000D01*',
      'X-100000Y1000000D01*', 'X-100000Y-100000D01*', 'M02*'].join('\n'),
  };
}

function summarize(name, text) {
  return { name, summary: summarizeGerber(parseGerber(text)) };
}

test('对账：焊盘+过孔数与 Gerber flash 数逐层相等 → 通过', () => {
  const ir = tinyIr();
  const g = irMatchedGerber();
  const rep = reconcile(ir, [
    summarize('a.GTL', g.top),
    summarize('a.GBL', g.bottom),
    summarize('a.GKO', g.outline),
  ]);
  const flashChecks = rep.checks.filter((c) => c.name.includes('flash'));
  assert.equal(flashChecks.length, 2);
  for (const c of flashChecks) assert.equal(c.ok, true, c.detail);
  assert.equal(rep.verdict, 'pass', JSON.stringify(rep.checks.filter((c) => c.ok === false)));
});

test('对账：少一个 flash 就判 mismatch，并指出差多少', () => {
  const ir = tinyIr();
  const g = irMatchedGerber();
  const top = g.top.split('\n').filter((l) => l !== 'X0Y200000D03*').join('\n');
  const rep = reconcile(ir, [summarize('a.GTL', top), summarize('a.GBL', g.bottom), summarize('a.GKO', g.outline)]);
  const c = rep.checks.find((x) => x.name.includes('层 1') && x.name.includes('flash'));
  assert.equal(c.ok, false);
  assert.match(c.detail, /差 -1/);
  assert.equal(rep.verdict, 'mismatch');
});

test('对账：IR 侧按层统计与 Gerber 口径一致（多层图元每层各算一次）', () => {
  const s = summarizeIr(tinyIr());
  assert.equal(s.get(1).pads, 2);
  assert.equal(s.get(1).vias, 1);
  assert.equal(s.get(2).pads, 0);
  assert.equal(s.get(2).vias, 1);
});
const g191 = (name, role, body, {legacy = false, project='demo,uuid,1', coordinates='Original', polarity='Positive'} = {}) => {
  const attr = cmd => legacy ? `G04 #@! ${cmd}*\n` : `%${cmd}*%\n`;
  const text = attr('TF.GenerationSoftware,KiCad,Pcbnew,10.0.9') + attr('TF.ProjectId,' + project) +
    attr('TF.FileFunction,' + role) + attr('TF.SameCoordinates,' + coordinates) + attr('TF.FilePolarity,' + polarity) +
    '%FSLAX46Y46*%\n%MOMM*%\n%ADD10R,1.8X3.1*%\nD10*\n' + body(attr) + 'M02*';
  const parsed = parseGerber(text);
  return {name,parsed,summary:summarizeGerber(parsed),text};
};
const f191 = a => a('TO.P,J1,6') + a('TO.N,GND') + 'X8000000Y-3000000D03*\n';
const ir191 = () => kicadPcbToIr(`(kicad_pcb (version 20241229)
  (layers (0 F.Cu signal) (4 In1.Cu signal) (6 In2.Cu signal) (2 B.Cu signal))
  (net 1 GND) (footprint "Header" (layer "B.Cu") (at 8 3) (property "Reference" "J1")
  (pad "6" smd rect (at 0 0) (size 1.8 3.1) (layers "B.Cu") (net 1 GND) (uuid "six"))))`,
  {withReferences:true}).ir;
const b191 = (body=f191,opts={}) => g191('demo-B_Cu.gbr','Copper,L4,Bot',body,opts);

test('F191 原生属性与注释写法等价，换脚继承网名，TD 可以按名或全部清除',()=>{
  for (const legacy of [true,false]) {
    const flash='X0Y0D03*\n';
    const f=b191(a=>a('TO.P,U1,5,SHIELD')+a('TO.N,N\\u002C1')+flash+
      a('TO.P,U1,6')+flash+a('TD.AperFunction')+flash+a('TD.N')+flash+
      a('TO.N,A,B')+flash+a('TO.N,N/C')+flash+a('TO.N,\\U00005730')+a('TD.P')+flash+
      a('TO.P,U1,7')+flash+a('TD')+flash+a('TO.P,U1,8')+flash,{legacy});
    assert.deepEqual(f.parsed.flashes.map(x=>x.pad ? [x.pad.pin,x.pad.net] : null),[
      ['5','N,1'],['6','N,1'],['6','N,1'],['6',null],['6',null],['6',null],null,['7','地'],null,['8',null],
    ]);
    assert.deepEqual(f.parsed.fileAttributes.FileFunction,['Copper','L4','Bot']);
    assert.deepEqual(f.parsed.attributeIssues,[]);
  }
});

test('F191 双格式四层板按物理层映射，点、走线、区域和多边形光圈反射一次，输入保持不变',()=>{
  const ir=ir191();
  const draw=()=>'%ADD11P,1.0X6X30*%D11*X1000000Y-2000000D03*D10*X0Y0D02*X5000000Y-1000000D01*'+
    'G36*X0Y0D02*X3000000Y0D01*X1000000Y-4000000D01*X0Y0D01*G37*';
  const empty=()=>'';
  const files=[g191('demo.gtl','Copper,L1,Top',draw,{legacy:true}),g191('demo.g1','Copper,L2,Inr',empty),
    g191('demo-GND.gbr','Copper,L3,Inr',empty),b191(),g191('demo.gm1','Profile,NP',draw,{legacy:true}),
    g191('demo-drl_map.gbr','Drillmap',draw),g191('demo.gts','Soldermask,Top',draw,{polarity:'Negative'})];
  const original=structuredClone(files);
  const report=reconcile(ir,files);
  assert.equal(report.irChannel,'kicad-offline');
  assert.deepEqual(report.gerberFiles.map(g=>g.layer),[1,101,102,2,'outline',null,null]);
  assert.deepEqual(report.crossCheck.gerber.perLayer.map(g=>g.layerId),[1,101,102,2]);
  assert.equal(report.crossCheck.coverage.coverage,1);
  assert.equal(report.crossCheck.join.matched,1);
  assert.ok(!report.checks.some(c=>c.name.includes('缺失')));
  assert.deepEqual(report.gerberPads.counts,{total:1,same:1,different:0,unknownNet:0,unlocated:0});
  const row=report.gerberPads.rows[0];
  assert.deepEqual([row.ref,row.pin,row.uuid,row.x,row.y,row.pcbNet,row.gerberNet],['J1','6','six',8,3,'GND','GND']);
  const checks=[], [layer]=kicadGerberLayers(ir,files,checks);
  assert.deepEqual(checks,[]);
  assert.equal(layer.parsed.flashes[0].y,2);
  assert.equal(layer.parsed.draws[0].b.y,1);
  assert.equal(layer.parsed.regions[0].pts[2].y,4);
  assert.equal(layer.parsed.apertures.get(11).params[2],-30);
  assert.equal(layer.summary.bbox.maxY,4);
  assert.deepEqual(files,original);
});

test('F191 版本、层序、文件属性有冲突或缺少变换依据就停止对应，不猜测坐标',()=>{
  const ir=ir191();
  for (const f of [
    g191('demo.g1','Copper,L3,Inr',f191),g191('demo-B_Cu.gbr','Copper,L4,Inr',f191),
    g191('demo.gbl','Soldermask,Bot',f191),g191('demo.gbl','Copper,L2,Bot',f191),
    g191('demo.gto','Copper,L1,Top',f191),b191(f191,{coordinates:'Offset'}),b191(f191,{polarity:'Negative'}),
    b191(a=>a('TF.FileFunction,Copper,L1,Top')+f191(a)),b191(a=>'%LMY*%'+f191(a)),
    b191(a=>'%LPC*%'+f191(a)),b191(a=>'%SRX2Y2I10J10*%'+f191(a)),b191(a=>a('TO.P,J1')+f191(a)),
    {name:'plain.gbr',parsed:parseGerber('%FSLAX46Y46*%%MOMM*%M02*')},
  ]){
    const issues=[];
    assert.equal(kicadGerberLayers(ir,[f],issues)[0].layer,null,f.name);
    assert.match(issues[0].detail,/没进 IR/);
  }
  const conflict=[];
  const mixed=kicadGerberLayers(ir,[b191(),g191('a.gtl','Copper,L1,Top',f191,{project:'other,uuid,2'})],conflict);
  assert.ok(mixed.every(o=>o.layer===null));
  assert.equal(conflict[0].ok,false);
  const duplicate=reconcile(ir,[b191(),b191()]);
  assert.ok(duplicate.checks.some(c=>c.ok===false && c.detail.includes('同层输入重复')));
  assert.equal(duplicate.gerberPads.counts.total,1);
  const badOverride=kicadGerberLayers(ir,[b191()],[],{'DEMO-B_CU.GBR':1});
  assert.equal(badOverride[0].layer,null);
});


test('F191 先独立确定焊盘，再比较网名，缺名或同脚号多解不冒认',()=>{
  const ir=ir191();
  const get=(f,board=ir)=>reconcile(board,[f]).gerberPads;
  const changed=b191(a=>f191(a).replace('GND','VCC'));
  const wrong=reconcile(ir,[changed]);
  assert.equal(wrong.verdict,'mismatch');
  assert.equal(wrong.gerberPads.rows[0].status,'different');
  assert.equal(wrong.gerberPads.rows[0].pcbNet,'GND');
  assert.equal(wrong.gerberPads.rows[0].gerberNet,'VCC');
  assert.equal(wrong.crossCheck.join.matched,1);
  assert.equal(get(b191(a=>f191(a).replace('GND','N/C'))).counts.unknownNet,1);
  assert.equal(get(b191(()=> 'X8000000Y-3000000D03*')).counts.total,0);
  const p=ir.prims.find(p=>p.kind==='pad');
  const board={...ir,prims:[p,{...p,uid:'other',net:'VCC'}]};
  for(const [items,reason,n] of [
    [get(b191(a=>f191(a).replace('J1','J2'))),'missingPin',1],
    [get(b191(a=>f191(a).replace('8000000','8001100'))),'position',1],
    [get(b191(a=>f191(a)+f191(a).replace('GND','VCC'))),'repeatedFlash',2],
    [get(g191('demo.gtl','Copper,L1,Top',f191)),'layer',1],
    [get(b191(),board),'ambiguous',1],
  ]){
    assert.deepEqual(items.reasons,{[reason]:n});
    assert.equal(items.counts.unlocated,n);
    assert.ok(items.rows.every(r=>r.uid===undefined && r.pcbNet===undefined));
  }
});

test('F191 已实填覆铜才贴合，未贴合保留身份，显示条数不截断覆盖风险总数',()=>{
  const ir=ir191();
  const g=gerberConnectivity(kicadGerberLayers(ir,[b191()],[]));
  const p=ir.prims.find(p=>p.kind==='pad');
  const fill={kind:'pour',uid:'filled',layerIds:[2],net:'GND',geometrySource:'filled',
    poly:[{x:8,y:3},{x:8.1,y:3},{x:8.1,y:3.1},{x:8,y:3.1}]};
  const missing=Array.from({length:25},(_,i)=>({...p,x:p.x+10+i*3,uid:'miss'+i}));
  const board={...ir,prims:[p,fill,{...fill,uid:'unknown',net:'VCC',geometrySource:'unknown'},...missing]};
  const j=joinNetsOntoGerber(board,g);
  assert.equal(j.fillsChecked,1);
  assert.equal(j.outlinesSkipped,1);
  assert.equal(j.matched,2);
  assert.deepEqual(j.multiNet,[]);
  assert.deepEqual(j.unmatchedItems.map(u=>u.uid),missing.map(u=>u.uid));
  for (const topN of [0,3,20,30]){
    const c=irCopperCoverage(board,g,{topN});
    assert.equal(c.lowCoveragePrims,25);
    assert.equal(c.irPrimsChecked,27);
    assert.equal(c.offenders.length,Math.min(25,topN));
    assert.equal(c.perLayer[2].lowCoverage,25);
  }
});

test('F191 采样容差跨越网格边界时仍然生效，不把容差借给真实连通',()=>{
  const ir=ir191();
  const g=gerberConnectivity([{name:'test.gbl',parsed:parseGerber('%FSLAX46Y46*%%MOMM*%%ADD10R,1X1*%D10*X-501000Y0D03*M02*')}]);
  const p=ir.prims.find(p=>p.kind==='pad');
  const probe=x=>({...ir,prims:[{...p,x,y:0,shapeMm:['RECT',0.002,0.002,0]}]});
  assert.equal(irCopperCoverage(probe(0.01),g).coverage,1);
  assert.equal(irCopperCoverage(probe(0.03),g).coverage,0);
  assert.equal(joinNetsOntoGerber(probe(0.01),g).matched,0);
});

test('F191 对账入口读取 KiCad 目录中的命名铜层、机械层及锡膏层，跳过无关文件',()=>{
  const dir=mkdtempSync(join(tmpdir(),'copperledger-f191-'));
  try {
    const names=['a-B_Cu.GBR','a.gm1','a.gtp','a.gbl'];
    for (const name of [...names,'a.kicad_pcb','a.gbrjob']) writeFileSync(join(dir,name),name);
    const got=readGerberSource(dir);
    assert.deepEqual(got.map(f=>f.name),names.sort());
    assert.ok(got.every(f=>f.name===f.text));
    assert.equal(readGerberSource(join(dir,names[0])).length,1);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('F191 千个有网名图元即使只缺一个也不能把 KiCad 贴合项写成全齐',()=>{
  const ir=ir191(), pad=ir.prims.find(p=>p.kind==='pad');
  ir.prims=Array.from({length:1000},(_,i)=>({...pad,x:i*2,y:3,uid:i+1,padNumber:String(i+1)}));
  const f=b191(()=>ir.prims.slice(0,-1).map(p=>`X${p.x*1e6}Y-3000000D03*`).join('\n'));
  const report=reconcile(ir,[f]);
  const check=report.checks.find(c=>c.name.includes('都能在 Gerber 里找到对应'));
  assert.equal(check.ok,false);
  assert.equal(report.crossCheck.join.matched,999);
  assert.equal(report.crossCheck.join.unmatchedItems[0].uid,1000);
});

// 模板按 KiCad 铜层文件的宏原语构造，坐标用小的合成数据。
const rr192=[
  '0 Rectangle with rounded corners',
  '4,1,4,$2,$3,$4,$5,$6,$7,$8,$9,$2,$3,0',
  '1,1,$1+$1,$2,$3','1,1,$1+$1,$4,$5','1,1,$1+$1,$6,$7','1,1,$1+$1,$8,$9',
  '20,1,$1+$1,$2,$3,$4,$5,0','20,1,$1+$1,$4,$5,$6,$7,0',
  '20,1,$1+$1,$6,$7,$8,$9,0','20,1,$1+$1,$8,$9,$2,$3,0',
].join('*\n');
const mods192='0.5X-1X-0.5X1X-0.5X1X0.5X-1X0.5X0';
const oval192='20,1,$1,$2,$3,$4,$5,0*1,1,$1,$2,$3*1,1,$1,$4,$5';
const rot192='21,1,$1,$2,0,0,$3';
const free192='4,1,7,0,0,2,0,2,1,1,1,1,2,0,2,0,0,0,0,$1';
const am192=(name,body,params,cmd='X0Y0D03*')=>`%AM${name}*\n${body}*%\n%ADD20${name},${params}*%D20*${cmd}`;
const g192=(...args)=>parseGerber('%FSLAX46Y46*%%MOMM*%'+am192(...args)+'M02*');
const near192=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);
function probe192(parsed,layer=1) {
  const {prims,meta}=gerberToPrims(parsed,layer);
  assert.equal(meta.skipped,0);
  const shapes=prims.flatMap(p=>realizePrim(p,[layer]).shapes);
  assert.ok(shapes.length);
  return (x,y)=>Math.min(...shapes.map(s=>shapeDist(s,{type:'circle',c:{x,y},r:0})));
}

test('F192 圆角为中心框与圆头边的并集，角外不补铜，面积只计一次',()=>{
  const g=g192('RoundRect',rr192,mods192,'X4000000Y1000000D03*');
  assert.deepEqual(g.unsupported,[]);
  assert.equal(g.stats.macroFlashes,1);
  assert.equal(g.stats.supportedMacroApertures,1);
  const d=probe192(g);
  assert.ok(d(4,1)<0);
  near192(d(5.5,1),0);
  near192(d(5.5,2),Math.SQRT1_2-0.5);
  near192(d(5.3,1.9),0);
  near192(flashArea(g.apertures.get(20)).area,5+Math.PI/4);
  assert.equal(summarizeGerber(g).approximated.flashes,0);
});

test('F192 旋转矩形与倾斜长圆按角度、两端圆心还原，英寸不改变角度和边数',()=>{
  const rect=g192('RotRect',rot192,'4X1X45');
  const d=probe192(rect);
  near192(d(Math.SQRT2,Math.SQRT2),0);
  assert.ok(d(1,-1)>0.9);
  near192(flashArea(rect.apertures.get(20)).area,4);
  const ov=g192('HorizOval',oval192,'0.5X-1X-1X1X1X0');
  near192(probe192(ov)(1.25,1),0);
  near192(probe192(ov)(1,-1),Math.SQRT2-0.25);
  near192(flashArea(ov.apertures.get(20)).area,Math.SQRT2+Math.PI/16);
  const inch=parseGerber('%FSLAX46Y46*%%MOIN*%'+am192('RotRect',rot192,'1X0.5X90')+'%ADD21P,1X6X30*%M02*');
  near192(probe192(inch)(0,12.7),0);
  assert.deepEqual(inch.apertures.get(21).params,[25.4,6,30]);
});

test('F192 异形焊盘保留凹口和重复闭合点语义，旋转在板坐标反射之前',()=>{
  const f=b191(()=>am192('FreePoly7',free192.replace('1,2,0,2','1,2,\n0,2'),'90','X8000000Y-3000000D03*'));
  const [prepared]=kicadGerberLayers(ir191(),[f],[]);
  const g=prepared.parsed, d=probe192(g,2);
  near192(flashArea(g.apertures.get(20)).area,3);
  assert.equal(g.apertures.get(20).points.length,6);
  assert.ok(d(6.5,1.5)>0.49,'凹口');
  assert.ok(d(6.5,2.5)<0 && d(7.5,1.5)<0);
  assert.ok(probe192(f.parsed)(6.5,-2.5)<0);
  const both=gerberConnectivity([{layer:1,name:'a.gtl',parsed:g},{layer:2,name:'b.gbl',parsed:g}]);
  assert.equal(both.meta.throughConnections,0,'单凭同坐标不得把异形焊盘推成贯通孔');
  assert.equal(both.meta.components,2);
});

test('F192 名称相同的非模板、负片、表达式、空参数、自交和重定义均须明确拒绝',()=>{
  for (const [name,body,params] of [
    ['RoundRect',rr192.replace('1,1,$1+$1','1,0,$1+$1'),mods192],
    ['RoundRect',rr192+'*1,1,1,0,0',mods192],
    ['RoundRect',rr192,mods192.replace('0.5X','-0.5X')],
    ['RoundRect',rr192,mods192.replace('X-1X','XX-1X')],
    ['RoundRect',rr192,mods192.slice(0,-1)+'45'],
    ['RoundRect',rr192,'0.4X0X0X1X1X0X1X1X0X0'],
    ['RoundRect',rr192,'0.4X0X0X1X0X0.1X0.1X0X1X0'],
    ['HorizOval',oval192,'1X1X1X1X1X0'],
    ['RotRect',rot192,'0X1X0'],
    ['RotRect',rot192,'2X1X1+1'],
    ['FreePoly0',free192.replace('4,1,','4,0,'),'0'],
    ['FreePoly0',free192.replace('1,7','1,6'),'0'],
    ['FreePoly0',free192.replace('0,0,$1','1,0,$1'),'0'],
    ['FreePoly0','4,1,4,0,0,2,2,2,0,0,2,0,0,$1','0'],
    ['FreePoly0',free192,'Infinity'],
    ['Alien',rot192,'1X1X90'],
  ]){
    const g=g192(name,body,params);
    assert.equal(g.stats.macroFlashes,0,name+' '+params);
    assert.equal(gerberToPrims(g,1).meta.skipped,1);
    assert.ok(g.unsupported.some(s=>s.includes('没进 IR，不是没有')));
  }
  const duplicate=parseGerber('%FSLAX46Y46*%%MOMM*%%AMRotRect*'+rot192+'*%'+am192('RotRect',rot192,'1X1X90')+'M02*');
  assert.ok(duplicate.unsupported.some(s=>s.includes('重复')));
  assert.equal(gerberToPrims(duplicate,1).meta.skipped,1);
  const draw=g192('RoundRect',rr192,mods192,'X0Y0D02*X1000000Y0D01*');
  assert.ok(draw.unsupported.some(x=>x.includes('扫掠')));
  assert.equal(gerberToPrims(draw,1).meta.skipped,1);
  assert.ok(parseGerber('%FSLAX46Y46*%%MOMM*%D99*X0Y0D03*M02*').unsupported.some(x=>x.includes('D99')));
});

test('F192 两块圆角铜相切、相隔或重叠 1 µm 时分别保留真实的连通关系',()=>{
  for (const [delta,components] of [[0,1],[1000,2],[-1000,1]]){
    const g=g192('RoundRect',rr192,mods192,`X0Y0D03*X${3000000+delta}Y0D03*`);
    const result=gerberConnectivity([{name:'test.gtl',parsed:g}]);
    assert.equal(result.meta.components,components);
    const [a,b]=result.board.prims.map(p=>realizePrim(p,[1]).shapes);
    near192(Math.min(...a.flatMap(x=>b.map(y=>shapeDist(x,y)))),delta/1e6);
  }
});

test('F192 凹口和避让孔内的平均值换成铜内采样点，不减少样本，不遗漏中心缺铜',()=>{
  const points=coords=>coords.map(([x,y])=>({x,y}));
  const L=points([[0,0],[4,0],[4,1],[1,1],[1,4],[0,4]]);
  const rect=points([[0,0],[4,0],[4,4],[0,4]]);
  const hole=points([[1,1],[3,1],[3,3],[1,3]]);
  const pour=(poly,holes=[])=>({kind:'pour',uid:1,layerIds:[1],poly,holes,net:'GND',geometrySource:'filled'});
  const cov=(irItem,plotted)=>irCopperCoverage({layers:[{id:1,kind:'copper'}],prims:[irItem]},
    {board:{prims:[plotted]},meta:{copperLayerIds:[1]}});
  for (const [item,total] of [[pour(L),13],[pour(rect,[hole]),9]]){
    const c=cov(item,item);
    assert.equal(c.samples,total);
    assert.equal(c.covered,total);
    assert.deepEqual(c.interiorSamples,{relocated:1,missing:0});
  }
  const real=cov(pour(rect),pour(rect,[hole]));
  assert.equal(real.covered,8);
  assert.equal(real.samples,9);
  assert.equal(real.lowCoveragePrims,1);
  const degenerate=cov(pour(points([[0,0],[1,0],[2,0]])),pour(rect));
  assert.equal(degenerate.interiorSamples.missing,1);
  assert.ok(degenerate.skipped.some(s=>s.includes('只核对边界')));
});

const line194='(fp_line (start 0 0)(end 4 0)(stroke (type solid)(width 0.25))(layer F.Cu)(uuid bridge))';
const poly194=`(fp_poly (pts (xy 0 -0.3) (xy 4 -0.3) (xy 4 0.3) (xy 0 0.3))
  (stroke (type solid)(width 0.25))(fill yes)(layer F.Cu)(uuid copper))`;
const ir194=(graphic=line194,extras='',tie='')=>kicadPcbToIr(`(kicad_pcb
  (layers (0 F.Cu signal)(31 B.Cu signal)) (net 1 A)(net 2 B)
  (footprint "PCB_fuse" (layer F.Cu)(at 10 10)(property Reference F2)(property Value "Fuse 5A") ${tie}
    ${graphic}
    (pad 1 smd rect (at 0 0)(size 1.8 3.1)(layers F.Cu)(net 1 A)(uuid left))
    (pad 2 smd rect (at 4 0)(size 1.8 3.1)(layers F.Cu)(net 2 B)(uuid right)))
  ${extras})`,{reviewCopper:true}).ir;
const front194=(body,opts)=>g191('demo-F_Cu.gbr','Copper,L1,Top',body,opts);
const draw194='X14000000Y-10000000D02*X10000000Y-10000000D01*';
const outline194='X14000000Y-10300000D02*X14000000Y-9700000D01*X10000000Y-9700000D01*X10000000Y-10300000D01*X14000000Y-10300000D01*';
const region194=`G36*${outline194}G37*`;
const body194=(art=draw194,ref='F2',padNet='B',addition='')=>a=>
  '%ADD11C,0.25*%D11*'+a('TO.C,'+ref)+art+a('TD')+'D10*'+
  a('TO.P,F2,1')+a('TO.N,A')+'X10000000Y-10000000D03*'+
  a('TO.P,F2,2')+a('TO.N,'+padNet)+'X14000000Y-10000000D03*'+a('TD')+addition;
const check194=(ir,body,opts)=>reconcile(ir,[front194(body,opts)]);

test('F194 图形位号随对象继承和按名清除，兼容注释写法，不从焊盘或网络猜测位号',()=>{
  for (const legacy of [false,true]) {
    const {parsed}=front194(a=>'%ADD11C,0.25*%D11*'+a('TO.C,U\\u002C1')+draw194+
      a('TD.AperFunction')+region194+a('TO.P,U,7')+draw194+a('TD.P')+draw194+
      a('TD.N')+draw194+a('TD.C')+draw194+a('TO.C,U2')+draw194+a('TD')+draw194,{legacy});
    assert.deepEqual(parsed.draws.map(d=>d.component),['U,1',undefined,'U,1','U,1',undefined,'U2',undefined]);
    assert.equal(parsed.regions[0].component,'U,1');
    assert.deepEqual(parsed.attributeIssues,[]);
  }
  const bad=front194(a=>a('TO.C,F2')+a('TO.C,F3,extra')+draw194);
  assert.equal(bad.parsed.draws[0].component,undefined);
  assert.match(bad.parsed.attributeIssues[0],/TO.C/);
  assert.equal(kicadGerberLayers(ir194(),[bad],[])[0].layer,null);
});

test('F194 反向直线按真实位号、两端铜和相同网络定位，保留跨网失败、坐标与原始计数',()=>{
  for (const legacy of [false,true]) {
    const report=check194(ir194(),body194(),{legacy});
    const {join,footprintCopper:f}=report.crossCheck;
    assert.deepEqual(f.counts,{graphics:1,located:1,ambiguous:0,contacts:2,confirmedContacts:2,linked:1});
    assert.deepEqual(f.rows[0].drawIndices,[0]);
    assert.deepEqual(f.rows[0].contacts.map(c=>c.plot.gerberNet).sort(),['A','B']);
    const [m]=join.multiNet;
    assert.deepEqual(m.graphicLocations,[{ref:'F2',uid:'graphic1',value:'Fuse 5A',layer:1,
      position:{x:12,y:10},confirmedNets:['A','B'],declaredGroups:[],multiNetRisk:true}]);
    assert.deepEqual([m.comp,join.multiNetCount,report.verdict],[f.rows[0].comp,1,'mismatch']);
    assert.ok(m.position);
  }
});

test('F194 闭合区可换起点或反向，填充和每段描边必须齐全，桥脚声明不会豁免跨网',()=>{
  const ir=ir194(poly194,'','(net_tie_pad_groups "1,2")');
  const good=check194(ir,body194(outline194+region194));
  const [r]=good.crossCheck.footprintCopper.rows;
  assert.deepEqual([r.regionIndex,r.drawIndices.length,r.multiNetRisk,r.declaredGroups],[0,4,false,['1,2']]);
  assert.equal(good.verdict,'mismatch');
  assert.equal(good.crossCheck.join.multiNet[0].graphicLocations.length,1);
  for (const art of [outline194,region194,outline194.replace('X14000000Y-10300000D01*','')+region194,
    outline194+region194.replace('X14000000Y-10300000D01*',''),outline194+region194.replace('9700000','9700100')]) {
    const s=check194(ir,body194(art)).crossCheck.footprintCopper;
    assert.equal(s.counts.located,0);
    assert.equal(s.counts.linked,0);
  }
});

test('F194 重名同形、错号、错层、错线宽和仅有包围盒吻合都不指认，缺项不写成通过',()=>{
  const bottom=ir194(line194.replace('layer F.Cu','layer B.Cu'));
  for (const p of bottom.prims) p.layerIds=[2];
  for (const [ir,body] of [[ir194(),body194(draw194,'F3')],
    [ir194(),body194(draw194.replace('14000000','14000002'))],
    [ir194(line194.replace('0.25','0.35')),body194()],
    [bottom,body194()],
    [ir194(),a=>body194()(a).replace('ADD11C,0.25','ADD11R,0.25X0.25')]]) {
    const s=check194(ir,body);
    assert.equal(s.crossCheck.footprintCopper.counts.located,0);
    assert.equal(s.checks.find(c=>c.name==='KiCad 制造文件封装铜图形').ok,null);
  }
  const a=check194(ir194(),body194(draw194+draw194)).crossCheck;
  const b=check194(ir194(line194+line194.replace('bridge','second')),body194()).crossCheck;
  assert.equal(a.footprintCopper.counts.ambiguous,1);
  assert.equal(b.footprintCopper.counts.ambiguous,2);
  assert.equal(a.join.multiNet[0].graphicLocations,undefined);
});

test('F194 标注冲突、缺网名与经其他铜相连均不能把图形指认为两网直接接触',()=>{
  for (const net of ['C','N/C','B,C']) {
    const s=check194(ir194(),body194(draw194,'F2',net)).crossCheck;
    assert.equal(s.footprintCopper.counts.confirmedContacts,2);
    assert.equal(s.footprintCopper.counts.linked,0);
    assert.equal(s.join.multiNet[0].graphicLocations,undefined);
  }
  const ir=ir194(line194.replace('start 0','start 0.8'));
  const file=a=>body194(draw194.replace('X10000000','X10800000'))(a)
    .replace(a('TO.P,F2,1')+a('TO.N,A'),'%ADD12C,0.2*%D12*'+a('TO.P,F2,1')+a('TO.N,A'))+
    'D11*X10000000Y-10000000D02*X10800000Y-10000000D01*';
  const s=check194(ir,file).crossCheck;
  assert.equal(s.join.multiNetCount,1);
  assert.deepEqual([s.footprintCopper.counts.confirmedContacts,s.footprintCopper.counts.linked],[1,0]);
  assert.equal(s.footprintCopper.rows[0].contacts.find(c=>c.pad==='1').plot,null);
});

test('F194 过孔要求 ViaPad、同网同径同心和钻孔外有铜，普通同径闪绘及孔内线不作证',()=>{
  const via='(via (at 12 10)(size 0.6)(drill 0.4)(layers F.Cu B.Cu)(net 1)(uuid v))';
  const body=(fn='ViaPad',diameter=0.6,net='A')=>a=>a('TA.AperFunction,'+fn)+
    `%ADD14C,${diameter}*%`+a('TD.AperFunction')+body194()(a)+
    a('TO.N,'+net)+'D14*X12000000Y-10000000D03*';
  const verify=(ir,file)=>check194(ir,file).crossCheck.footprintCopper.rows[0].contacts.find(c=>c.kind==='via');
  const ir=ir194(line194,via);
  assert.equal(verify(ir,body()).plot.sameNet,true);
  for (const bad of [body('ComponentPad'),body('ViaPad',0.61),body('ViaPad',0.6,'B')]) {
    assert.equal(verify(ir,bad).plot,null);
  }
  const inner=ir194(line194.replace('start 0','start 1.97').replace('end 4','end 2.03'),via);
  const file=a=>body()(a).replace(draw194,'X11970000Y-10000000D02*X12030000Y-10000000D01*');
  assert.equal(verify(inner,file).plot,null);
});

test('F194 走线和实填区域分别要求完整几何和网名，未确认填充、轮廓缺失不能充当证据',()=>{
  const extra=`(segment (start 12 10)(end 12 11)(width 0.25)(layer F.Cu)(net 1)(uuid route))
  (zone (net 1)(layer F.Cu)(uuid fill)
    (filled_polygon (layer F.Cu)(pts (xy 10 9.7)(xy 14 9.7)(xy 14 10.3)(xy 10 10.3))))`;
  const ir=ir194(line194,extra);
  const zone=ir.prims.find(p=>p.kind==='pour');
  const part=(net='A',region=region194)=>a=>body194()(a)+a('TO.N,'+net)+
    'D11*X12000000Y-11000000D02*X12000000Y-10000000D01*'+region;
  const verify=file=>check194(ir,file).crossCheck.footprintCopper.rows[0].contacts
    .filter(c=>c.kind!=='pad' && c.plot).map(c=>c.kind).sort();
  zone.geometrySource='filled';
  assert.deepEqual(verify(part()),['pour','track']);
  assert.deepEqual(verify(part('A',region194.replace('9700000','9700020'))),['track']);
  assert.deepEqual(verify(part('C')),[]);
  zone.geometrySource='unknown';
  assert.deepEqual(verify(part()),['track']);
});

test('F194 凹形引用点须落在真实铜上，原始报告中的空网名保持为空',()=>{
  const g=`(fp_poly (pts (xy 0 0)(xy 4 0)(xy 4 0.5)(xy 0.5 0.5)(xy 0.5 4)(xy 0 4))
    (stroke(width 0)(type solid))(fill yes)(layer F.Cu)(uuid corner))`;
  const ir=ir194(g);
  for (const p of ir.prims) p.net='';
  const poly=`G36*X10000000Y-10000000D02*X14000000Y-10000000D01*X14000000Y-10500000D01*
    X10500000Y-10500000D01*X10500000Y-14000000D01*X10000000Y-14000000D01*X10000000Y-10000000D01*G37*`;
  const check=check194(ir,a=>body194(poly)(a).replace(a('TO.N,A'),a('TO.N,')).replace(a('TO.N,B'),a('TO.N,')));
  const [r]=check.crossCheck.footprintCopper.rows;
  assert.equal(r.status,'located');
  assert.deepEqual(r.position,{x:10,y:10});
  assert.ok(r.contacts.every(c=>c.plot && !c.plot.sameNet && !c.plot.gerberNet));
  assert.deepEqual(r.nets,[]);
  assert.equal(check.crossCheck.join.multiNetCount,0);
});

test('F195 空位号清除前一个对象的身份，铜层保留几何且明确列为未核',()=>{
  for (const legacy of [false,true]) {
    const g=front194(a=>'%ADD11C,0.25*%D11*'+a('TO.C,X1')+draw194+
      a('TO.C,')+draw194+a('TO.C, ')+region194+a('TO.C,X3')+draw194,{legacy});
    assert.deepEqual(g.parsed.draws.map(d=>d.component),['X1',undefined,'X3']);
    assert.equal(g.parsed.regions[0].component,undefined);
    assert.equal(g.parsed.stats.emptyComponents,2);
    const checks=[],[layer]=kicadGerberLayers(ir194(),[g],checks);
    assert.equal(layer.layer,1);
    assert.equal(layer.parsed.draws.length,3);
    assert.equal(checks[0].ok,null);
    assert.match(checks[0].detail,/2 处 TO\.C 位号为空/);
    const result=check194(ir194(),a=>a('TO.C,X1')+body194(draw194,'')(a),{legacy});
    assert.equal(result.crossCheck.footprintCopper.counts.located,0);
    assert.ok(result.checks.some(c=>c.ok===null && c.detail.includes('位号为空')));
  }
});

test('F195 非铜丝印的空位号、畸形属性不影响铜层复核，保留源文件诊断',()=>{
  const ir=ir194(),cu=front194(body194());
  const silk=g191('demo-F_Silkscreen.gto','Legend,Top',a=>a('TO.C,').repeat(5)+a('TO.P,X1')+draw194,{legacy:true});
  assert.equal(silk.parsed.stats.emptyComponents,5);
  assert.equal(silk.parsed.attributeIssues.length,1);
  const before=reconcile(ir,[cu]),after=reconcile(ir,[cu,silk]);
  assert.equal(after.gerberFiles[1].layer,null);
  assert.deepEqual(after.checks,before.checks);
  assert.deepEqual(after.crossCheck,before.crossCheck);
  assert.equal(after.unknownCount,before.unknownCount);
});

test('F195 同层用途冲突、铜层伪装成丝印及空用途不能靠非铜后缀跳过',()=>{
  const ir=ir194();
  for (const file of [
    g191('demo.gto','Legend,Top',a=>a('TF.FileFunction,Copper,L1,Top')+draw194),
    g191('demo.gto','Copper,L1,Top',a=>a('TF.FileFunction,Legend,Top')+draw194),
    g191('demo.gto','Copper,L1,Top',()=>draw194),
    g191('demo.gto','',()=>draw194),
    g191('demo.gtl','Legend,Top',()=>draw194),
  ]) {
    const checks=[],[layer]=kicadGerberLayers(ir,[file],checks);
    assert.equal(layer.layer,null);
    assert.equal(checks.length,1);
    assert.notEqual(checks[0].ok,true);
    assert.match(checks[0].detail,/没进 IR，不是没有/);
  }
});

test('F195 内层通孔没有脚号时保留位号和网名，推断贯通后仍能逐层查到，不补猜焊盘',()=>{
  for (const legacy of [false,true]) {
    const inner=g191('demo.g1','Copper,L2,Inr',a=>a('TO.N,GND')+a('TO.C,J1')+'X8000000Y-3000000D03*',{legacy});
    const ir=ir191(),files=[inner,b191()];
    const parsed=inner.parsed.flashes[0];
    assert.deepEqual([parsed.component,parsed.netName,parsed.pad],['J1','GND',undefined]);
    const board=gerberConnectivity(kicadGerberLayers(ir,files,[])).board;
    assert.deepEqual(board.prims.map(p=>[p.raw.through,p.raw.plotLayer,p.raw.netName]),[[true,101,'GND'],[true,2,'GND']]);
    assert.equal(board.prims[0].raw.plotRef,'J1');
    assert.equal(board.prims[0].raw.viaNet,undefined);
    const labels=reconcile(ir,files).gerberPads;
    assert.equal(labels.rows.length,1);
    assert.equal(labels.rows[0].layer,2);
  }
});

test('F195 文件单网标注与版图贴合的跨网记录并列，未知网名不补齐且不抵消原判词',()=>{
  for (const [name,nets,unlabeled] of [
    ['A',[{net:'A',count:2}],1],['B',[{net:'A',count:1},{net:'B',count:1}],1],
    ['N/C',[{net:'A',count:1}],2],['B,C',[{net:'A',count:1}],2],
  ]) {
    const report=check194(ir194(),body194(draw194,'F2',name));
    const [m]=report.crossCheck.join.multiNet;
    assert.equal(report.verdict,'mismatch');
    assert.deepEqual(m.nets,['A','B']);
    assert.deepEqual(m.fileLabels,{nets,unlabeled});
    assert.equal(unlabeled+nets.reduce((n,r)=>n+r.count,0),m.size);
  }
});

const multi197 = () => kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal))
  (footprint IC (layer F.Cu) (at 8 3) (property Reference J1)
    (pad 6 smd custom (at 0 0) (size 0.2 0.2) (layers F.Cu) (net "GND") (uuid piece)
      (options (anchor rect))
      (primitives (gr_rect (start 0.2 -0.1) (end 0.6 0.1) (width 0) (fill yes))))))`,
  {withReferences:true,reviewCopper:true}).ir;
const rect197=(l,r)=>`4,1,4,${l},-0.1,${r},-0.1,${r},0.1,${l},0.1,${l},-0.1,$1`;
const parts197=(xs,body=rect197(0.2,0.6))=>g191('demo-F_Cu.gbr','Copper,L1,Top',a=>
  `%AMFreePoly0*${rect197(-0.1,0.1)}*%\n%AMFreePoly1*${body}*%\n`+
  '%ADD20FreePoly0,0*%\n%ADD21FreePoly1,0*%\n'+xs.map(([ap,net='GND'])=>
    `D${ap}*\n`+a('TO.P,J1,6')+a('TO.N,'+net)+'X8000000Y-3000000D03*\n').join(''));

test('F197 按铜块匹配同原点的 FreePoly，闪绘调序不改变判定，保留分片风险',()=>{
  for (const seq of [[[20],[21]],[[21],[20]]]) {
    const r=reconcile(multi197(),[parts197(seq)]);
    assert.deepEqual(r.gerberPads.rows.map(t=>t.piece),seq.map(([k])=>k-20));
    assert.deepEqual(r.gerberPads.rows.map(t=>t.status),['same','same']);
    assert.equal(r.gerberPads.splitFlashes[0].pieces,2);
    assert.equal(r.checks.find(c=>c.name.includes('Gerber flash')).ok,true);
    assert.equal(r.checks.find(c=>c.name.includes('自定义焊盘内')).ok,false);
  }
});

test('F197 重复曝光、缺片、铜落在间隙、外形不符，均不能凭同网同坐标认领',()=>{
  for (const g of [parts197([[20],[20]]),parts197([[20]]),parts197([[20],[21],[20]]),
    parts197([[20],[21]],rect197(0.12,0.18)),parts197([[20],[21]],rect197(0.2,0.55)),
    parts197([[20],[21]],rect197(0.09,0.6))]) {
    const r=reconcile(multi197(),[g]);
    assert.equal(r.gerberPads.splitFlashes.length,0);
    assert.equal(r.gerberPads.counts.unlocated,g.parsed.flashes.length);
    assert.equal(r.gerberPads.rows[0].reason,'splitFlashMismatch');
    assert.notEqual(r.checks.find(c=>c.name.includes('Gerber flash')).ok,true);
    assert.ok(r.gerberPads.rows.every(x=>x.uid===undefined));
    assert.equal(r.checks.find(c=>c.name.includes('焊盘标注')).ok,null);
  }
});

test('F197 宏闪绘的网名按块逐个核对，不能用第一块的结果代表整个焊盘',()=>{
  const r=reconcile(multi197(),[parts197([[21],[20,'VCC']])]);
  assert.deepEqual(r.gerberPads.rows.map(t=>[t.piece,t.status]),[[1,'same'],[0,'different']]);
  assert.equal(r.checks.find(c=>c.name.includes('焊盘标注')).ok,false);
  assert.equal(r.checks.find(c=>c.name.includes('Gerber flash')).ok,true);
});

test('F197 同坐标圆环和圆贴片必须逐个吻合外径，网名不能作为选择依据',()=>{
  const ir=kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal))
    (footprint X (layer F.Cu) (at 8 3) (property Reference J1)
      (pad 6 thru_hole circle (at 0 0) (size 0.45 0.45) (drill 0.2) (layers *.Cu) (net "GND") (uuid hole))
      (pad 6 smd circle (at 0 0) (size 1 1) (layers F.Cu) (net "VCC") (uuid surface))))`,
    {withReferences:true}).ir;
  const report=seq=>reconcile(ir,[g191('top.gtl','Copper,L1,Top',a=>
    '%ADD20C,0.45*%\n%ADD21C,1*%\n%ADD22R,1X1*%\n'+seq.map(d=>`D${d}*\n`+f191(a)).join(''))]).gerberPads;
  assert.deepEqual(report([21,20]).rows.map(r=>[r.uuid,r.status]),[['surface','different'],['hole','same']]);
  for (const seq of [[20],[20,20],[20,22],[20,21,20]]) {
    assert.equal(report(seq).counts.unlocated,seq.length);
  }
});

test('F200 Gerber 圆弧从起点连续画到终点，整圆闭合，支持两个方向与省略一轴的圆心',()=>{
  for (const [mode,y] of [['G02',-1],['G03',1]]) {
    const file=g191('demo-F_Cu.gbr','Copper,L1,Top',()=>`G75*X1000000Y0D02*${mode}X0Y${y*1000000}I-1000000D01*`);
    const {draws,unsupported}=file.parsed;
    assert.deepEqual(unsupported,[]);
    assert.deepEqual(draws[0].a,{x:1,y:0});
    assert.deepEqual(draws.at(-1).b,{x:0,y});
    assert.ok(draws.every((d,i)=> (!i || d.a===draws[i-1].b) && d.b.x>=0 && d.b.y*y>0));
  }
  const full=g191('circle.gbr','Profile,NP',()=> 'G75*X0Y1000000D02*G03X0Y1000000I0J-1000000D01*').parsed;
  assert.deepEqual(full.draws[0].a,full.draws.at(-1).b);
  assert.equal(full.stats.arcDraws,1);
});

test('F200 区域内的弧保留圆心和弧顶，不能用弦代替半圆或用折线认领封装图形',()=>{
  const f=g191('demo-F_Cu.gbr','Copper,L1,Top',a=>a('TO.C,U1')+
    'G75*G36*X1000000Y0D02*G03X-1000000Y0I-1000000J0D01*G01X1000000Y0D01*G37*');
  const [r]=f.parsed.regions;
  assert.ok(r.pts.length>20);
  assert.ok(r.pts.some(p=>Math.abs(p.y-1)<1e-8));
  assert.equal(r.component,undefined);
  assert.deepEqual(f.parsed.unsupported,[]);
});

test('F200 无圆心、半径冲突、零半径和不支持的 G74 单象限显式降级，恢复 G75 后继续画弧',()=>{
  for (const cmd of ['G02X0Y1000000','G02X0Y1000000I0J0','G02X0Y2000000I-1000000','G74G03X0Y1000000I1000000J0']) {
    const parsed=g191('demo-F_Cu.gbr','Copper,L1,Top',()=>`X1000000Y0D02*${cmd}D01*G75*X1000000Y0D02*G03X0Y1000000I-1000000J0D01*`).parsed;
    assert.equal(parsed.unsupported.length,1,cmd);
    assert.match(parsed.unsupported[0],/没进 IR，不是没有/);
    assert.deepEqual(parsed.draws[0].a,{x:1,y:0});
    assert.ok(parsed.draws.length>10);
  }
});

test('F200 已声明原始坐标的 KiCad 同尺寸错位板框须拦住，不接受开口及损坏弧',()=>{
  const board=kicadPcbToIr('(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal)) (gr_rect (start 1 2) (end 5 8) (layer Edge.Cuts)))').ir;
  const check=(shift=0,gap=0,extra='')=>{
    const a=1000000+shift,b=5000000+shift;
    const draw=()=>`G01*X${a}Y-2000000D02*X${b}Y-2000000D01*X${b}Y-8000000D01*X${a}Y-8000000D01*X${a}Y-${2000000+gap}D01*${extra}`;
    const report=reconcile(board,[g191('x-Edge_Cuts.gbr','Profile,NP',draw)]);
    return {result:report.checks.find(x=>x.name.startsWith('板框尺寸')).ok,plot:report.profile.gerber};
  };
  assert.equal(check().result,true);
  assert.equal(check(500001).result,false,'原点偏移不可舍入为容差内');
  assert.equal(check(0,200).result,null,'不能把未闭合的矩形算作通过');
  assert.equal(check(0,0,'G74*G03X0Y0I1J1D01*').result,null);
  const joined=check(0,84);
  assert.equal(joined.result,true);
  assert.equal(joined.plot.seams,1);
  assert.ok(Math.abs(joined.plot.maxGapMm-0.000084)<1e-9);
});

test('F201 板级铜矩形计入完整外缘和铜面积，四个角和填充不重复加算',()=>{
  for (const fill of ['yes','no']) {
    const {ir}=kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal))
      (gr_rect (start 3 4) (end 1 1) (stroke (width 0.2) (type solid)) (fill ${fill}) (layer F.Cu) (net "A")))`);
    const b=summarizeIr(ir).get(1);
    assert.equal(b.copperRects,1);
    assert.deepEqual([b.bbox.minX,b.bbox.maxY],[0.9,4.1]);
    assert.equal(b.areaRectMm2,+(6+1+0.01*Math.PI-(fill==='no'?1.8*2.8:0)).toFixed(4));
    assert.deepEqual([b.tracks,b.pours,b.pads],[0,0,0]);
  }
});

const bot202=()=>g191('demo-B_Cu.gbr','Copper,L2,Bot',()=>'');
const bridge202=()=>{
  const text=parts197([[21],[20]]).text.replace('M02*','%TD*%\n%ADD22C,0.04*%\nD22*\nX8000000Y-3000000D02*\nX8300000Y-3000000D01*\nM02*');
  const parsed=parseGerber(text);
  return {name:'demo-F_Cu.gbr',parsed,summary:summarizeGerber(parsed),text};
};

test('F202 分片焊盘逐片追溯制造连通体，不按闪绘顺序或全板组号比较',()=>{
  const ir=multi197(), g=parts197([[21],[20]]);
  const full=reconcile(ir,[g,bot202()]);
  const [p]=full.crossCheck.padCopper.pieces;
  assert.deepEqual(p.parts.map(a=>[a.piece,a.index,a.plotSize]),[[0,1,1],[1,0,1]]);
  assert.equal(p.plotComponents,2);
  assert.equal(p.samePartition,true);
  assert.equal(full.checks.find(c=>c.name.includes('自定义焊盘内')).ok,false);
  assert.equal(reconcile(ir,[g],{crossCheck:false}).crossCheck,null);
});

test('F202 制造回接须和版图逐片对应，双方都回接仍保留焊盘内分片风险',()=>{
  const ir=multi197(),plots=[bridge202(),bot202()];
  const first=reconcile(ir,plots);
  assert.equal(first.crossCheck.padCopper.pieces[0].plotComponents,1);
  assert.equal(first.crossCheck.padCopper.pieces[0].samePartition,false);
  assert.equal(first.checks.find(c=>c.name.includes('分片焊盘整板')).ok,false);
  ir.prims.push({uid:42,id:'link',kind:'track',width:0.04,net:'GND',points:[{x:8,y:3},{x:8.3,y:3}],layerIds:[1],raw:{}});
  const second=reconcile(ir,plots);
  assert.equal(second.crossCheck.padCopper.pieces[0].samePartition,true);
  assert.equal(second.checks.find(c=>c.name.includes('自定义焊盘内')).ok,false);
  assert.equal(second.checks.some(c=>c.name.includes('分片焊盘整板')),false);
});

test('F202 缺层、重复层或未读图形均不判整板分组，身份或标注有疑点不拼接分片',()=>{
  const ir=multi197(),g=parts197([[20],[21]]);
  const unknown=g191('demo-B_Cu.gbr','Copper,L2,Bot',()=>'%SRX2Y1I1J1*%\n');
  for (const layers of [[g],[g,bot202(),bot202()],[g,unknown]]) {
    const w=reconcile(ir,layers).crossCheck.padCopper;
    assert.equal(w.allCopperRead,false);
    assert.equal(w.pieces[0].samePartition,null);
  }
  for (const seq of [[[20]],[[20],[20]],[[20],[21],[21]],[[20],[21,'VCC']]]) {
    const r=reconcile(ir,[parts197(seq),bot202()]);
    assert.deepEqual(r.crossCheck.padCopper.pieces,[]);
  }
});

const peers202=({dx=0.8,otherFootprint=false,width=1,plotWidth=1.8,net='D',known=false}={})=>{
  const fp='(footprint IC (layer F.Cu) (at 8 3) (property Reference Q1)';
  const ir=kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (2 B.Cu signal))
    ${fp} (pad 9 smd rect (at 0 0) (size ${width} 1) (layers F.Cu) ${known?'(net "D")':''})
    ${otherFootprint?') '+fp:''}
      (pad 5 smd rect (at ${dx} 0) (size ${width} 1) (layers F.Cu) (net "D"))))`,
    {withReferences:true,reviewCopper:true}).ir;
  const top=g191('demo-F_Cu.gbr','Copper,L1,Top',a=>`%ADD21R,${plotWidth}X1.0*%\nD21*\n`+
    a('TO.P,Q1,9')+'X8000000Y-3000000D03*\n'+a('TO.P,Q1,5')+a('TO.N,'+net)+`X${Math.round(8e6+dx*1e6)}Y-3000000D03*\n`);
  return reconcile(ir,[top,bot202()]);
};

test('F202 缺网名的焊盘只展示两侧直接接触的同封装已核脚，不按邻脚填网名',()=>{
  for (const known of [true,false]) {
    const r=peers202({known});
    const [p]=r.crossCheck.padCopper.contacts;
    assert.deepEqual([p.ref,p.pin,p.peers.map(t=>[t.pin,t.net])],['Q1','9',[['5','D']]]);
    const row=r.gerberPads.rows[0];
    assert.deepEqual([row.status,row.gerberNet,row.pcbNet],['unknownNet',null,known?'D':null]);
  }
  for (const options of [{otherFootprint:true},{width:0.4},{plotWidth:0.3},{net:'G'},{dx:4}]) {
    const w=peers202(options).crossCheck.padCopper;
    assert.deepEqual(w.contacts,[]);
  }
});

test('F202 两边都是两组，但 1–2 与 2–3 的回接关系不同，必须报告分组冲突',()=>{
  const ir=multi197();
  ir.prims[0].partsAbsMm.push({type:'poly',pts:[{x:8.7,y:2.9},{x:8.9,y:2.9},{x:8.9,y:3.1},{x:8.7,y:3.1}]});
  ir.prims.push({uid:42,id:'link',kind:'track',width:0.04,net:'GND',points:[{x:8,y:3},{x:8.3,y:3}],layerIds:[1],raw:{}});
  const text=parts197([[20],[21],[23]]).text
    .replace('%ADD20',`%AMFreePoly2*${rect197(0.7,0.9)}*%\n%ADD23FreePoly2,0*%\n%ADD20`)
    .replace('M02*','%TD*%\n%ADD22C,0.04*%\nD22*\nX8400000Y-3000000D02*\nX8800000Y-3000000D01*\nM02*');
  const parsed=parseGerber(text);
  const r=reconcile(ir,[{name:'demo-F_Cu.gbr',parsed,summary:summarizeGerber(parsed)},bot202()]);
  const [p]=r.crossCheck.padCopper.pieces;
  assert.equal(new Set(p.parts.map(t=>t.boardComponent)).size,2);
  assert.equal(p.plotComponents,2);
  assert.equal(p.samePartition,false);
});

const nc205=(mode='normal')=>{
  const net='unconnected-(J301-R2-Pad4)';
  const ir=kicadPcbToIr(`(kicad_pcb (layers (0 F.Cu signal) (31 B.Cu signal))
    (footprint Jack (at 0 0) (layer F.Cu) (property Reference J301)
      (pad 4 thru_hole circle (at 0 0) (size 0.45 0.45) (drill 0.2) (layers *.Cu)
        (net "${net}") (pinfunction R2) (pintype passive+no_connect) (uuid ring))
      (pad 4 smd roundrect (at 0.775 0.5) (size 3 2) (roundrect_rratio 0.25) (layers F.Cu)
        (net "${net}_1") (pinfunction R2) (pintype passive+no_connect) (uuid smd))))`,
    {reviewCopper:true,withReferences:true}).ir;
  const ring=a=>`%ADD22C,${mode==='diameter'?'0.5':'0.45'}*%\nD22*\n`+
    a('TO.P,J301,4')+a('TO.N,'+net)+'X0Y0D03*\n';
  const top=g191('demo-F_Cu.gbr','Copper,L1,Top',a=>ring(a)+
    a('TO.P,J301,4')+a('TO.N,'+(mode==='net'?'VCC':net+'_1'))+
    am192('RoundRect',rr192,mode==='radius'?mods192.replace('0.5X-1','0.45X-1'):mods192,
      mode==='offset'?'X775010Y-500000D03*':'X775000Y-500000D03*')+'\n'+a('TD')+
    (mode==='extra'?'%ADD24C,0.1*%\nD24*\nX0Y0D02*\nX2000000Y0D01*\n':''));
  const bot=g191('demo-B_Cu.gbr','Copper,L2,Bot',a=>mode==='missing'?'':ring(a));
  return reconcile(ir,mode==='incomplete'?[top]:[top,bot]);
};

test('F205 NC 完整制造连通体与端子逐层对应，输出对应关系本身不代表人工确认',()=>{
  const r=nc205(),[t]=r.crossCheck.padCopper.terminals;
  assert.deepEqual([t.ref,t.pin,t.pairs,t.plotStatus,t.flashes],['J301','4',1,'matched',3]);
  assert.equal(t.plotComponent,r.crossCheck.join.multiNet[0].comp);
  assert.equal(r.verdict,'mismatch');
  assert.equal(r.crossCheck.ncReview,undefined);
  assert.equal(t.decision,undefined);
});

test('F205 NC 少层、缺少闪绘、标签不同、尺寸变动和额外导线都不能给制造对应结论',()=>{
  for (const [mode,expected] of Object.entries({incomplete:'incomplete',missing:'missing',net:'labels',
      diameter:'shape',radius:'shape',offset:'shape',extra:'extra'})) {
    const [g]=nc205(mode).crossCheck.padCopper.terminals;
    assert.equal(g.plotStatus,expected,mode);
    assert.equal(g.plotComponent,undefined,mode);
  }
});

test('F207 覆铜描边待核时汇总对账也不能通过，明确差异仍优先', () => {
  const ir=tinyIr(),g=irMatchedGerber();
  const files=[summarize('a.GTL',g.top),summarize('a.GBL',g.bottom),summarize('a.GKO',g.outline)];
  ir.exportMeta={channel:'epro2-offline',pours:{pendingStrokes:0}};
  assert.equal(reconcile(ir,files).verdict,'pass');
  ir.exportMeta.pours.pendingStrokes=3;
  const rep=reconcile(ir,files);
  assert.equal(rep.verdict,'incomplete');
  assert.equal(rep.unknownCount,1);
  assert.match(rep.checks.find(c=>c.ok===null).detail,/3 条 POURED/);
  assert.equal(reconcile(ir,files.slice(1)).verdict,'mismatch');
});

const jlcRR='1,1,$1,$2,$3*1,1,$1,$4,$5*1,1,$1,0-$2,0-$3*1,1,$1,0-$4,0-$5*20,1,$1,$2,$3,$4,$5,0*20,1,$1,$4,$5,0-$2,0-$3,0*20,1,$1,0-$2,0-$3,0-$4,0-$5,0*20,1,$1,0-$4,0-$5,$2,$3,0*4,1,4,$2,$3,$4,$5,0-$2,0-$3,0-$4,0-$5,$2,$3,0';
const jlcOval='1,1,$1,$2,$3*1,1,$1,$4,$5*20,1,$1,$2,$3,$4,$5,0';
const fixedPoly=(body,mods='')=>parseGerber('%FSLAX45Y45*%%MOMM*%%AMPolygonMacro4*'+body+'*%'+
  '%ADD20PolygonMacro4'+mods+'*%D20*X0Y0D03*M02*');

test('F213 嘉立创 D1 旋转矩形和倾斜长圆按正片模板还原',()=>{
  const rect=g192('Rect',rot192,'1.80086X1.69926X135.0');
  assert.deepEqual(rect.unsupported,[]);
  assert.equal(rect.apertures.get(20).shape,'JLC_MACRO');
  const d=probe192(rect);
  assert.ok(d(-.6,.6)<0);
  assert.ok(d(.85,.85)>0);
  near192(flashArea(rect.apertures.get(20)).area,1.80086*1.69926);
  const oval=g192('Oval',jlcOval,'0.5X-1X-1X1X1');
  assert.equal(oval.stats.macroFlashes,1);
  near192(probe192(oval)(1,1.25),0);
  near192(flashArea(oval.apertures.get(20)).area,Math.SQRT2+Math.PI/16);
});

test('F213 嘉立创圆角矩形取直径和两个角心，与 KiCad 同名宏分开识别',()=>{
  const rr=g192('RoundRect',jlcRR,'1X-1X0.5X1X0.5');
  assert.deepEqual(rr.unsupported,[]);
  near192(flashArea(rr.apertures.get(20)).area,5+Math.PI/4);
  near192(probe192(rr)(1.5,0),0);
  assert.ok(g192('RoundRect',rr192,'1X-1X0.5X1X0.5').unsupported.length);
  assert.ok(g192('RoundRect',jlcRR,mods192).unsupported.length);
  assert.ok(g192('RoundRect',jlcRR.replace('0-$3','0+$3'),'1X-1X0.5X1X0.5').unsupported.length);
});

test('F213 定值多边形校验闭合点和边数，允许 H610 弧交接处连续重写同一点',()=>{
  const p='4,1,5,0,0,2,0,2,0,2,1,0,1,0,0,0';
  const g=fixedPoly(p);
  assert.deepEqual(g.unsupported,[]);
  assert.equal(g.apertures.get(20).points.length,4);
  near192(flashArea(g.apertures.get(20)).area,2);
  assert.ok(probe192(g)(1,.5)<0);
  for(const bad of [p.replace('4,1,5','4,0,5'),p.replace('4,1,5','4,1,4'),p.slice(0,-1)+'90',
      '4,1,4,0,0,2,1,0,1,2,0,0,0,0']) assert.ok(fixedPoly(bad).unsupported.length);
  assert.ok(fixedPoly(p,',0').unsupported.length);
  assert.ok(g192('Oval',jlcOval,'0.5X-1X-1X1X1','X1000Y2000D01*').unsupported.length);
});

const td214='G04 TearDrop Start*G36*X200000Y0D02*X300000Y0D01*X300000Y100000D01*X200000Y100000D01*X200000Y0D01*G37*G04 TearDrop End*';
const producer214='G04 EasyEDA Pro v4.1.123, export*';

test('F214 只有明确生产者和闭合泪滴分组才赋予来源，不完整分组不能通过',()=>{
  const data=irMatchedGerber().top.replace('M02*',td214+'M02*');
  const good=parseGerber(producer214+data);
  assert.equal(summarizeGerber(good).areaTeardropMm2,1);
  assert.equal(good.regions[0].teardrop,true);
  assert.equal(parseGerber(data).regions[0].teardrop,undefined);
  for (const cmd of ['', 'G04 Copper End*','G04 TearDrop Start*']) {
    const broken=parseGerber(producer214+data.replace('G04 TearDrop End*',cmd));
    assert.equal(broken.regions[0].teardrop,undefined);
    assert.ok(broken.unsupported.some(m=>m.includes('泪滴分组')));
  }
});

test('F214 泪滴与覆铜分别核数核面积，缺失、错标、面积偏小均被检出',()=>{
  const ir=tinyIr(),g=irMatchedGerber();
  ir.exportMeta={channel:'epro2-offline'};
  const rect=x=>[{x,y:0},{x:x+1,y:0},{x:x+1,y:1},{x,y:1}];
  ir.prims.push({uid:4,kind:'teardrop',net:'A',layerIds:[1],poly:rect(2)},
    {uid:5,kind:'pour',net:'A',layerIds:[1],poly:rect(4),holes:[]});
  const copper=td214.replaceAll('TearDrop','Copper').replaceAll('X200000','X400000').replaceAll('X300000','X500000');
  const run=(td,cu=copper)=>reconcile(ir,[summarize('a.GTL',producer214+g.top.replace('M02*',cu+td+'M02*')),
    summarize('a.GBL',g.bottom),summarize('a.GKO',g.outline)]);
  const both=run(td214);
  assert.equal(both.verdict,'pass');
  assert.equal(both.layers[0].gerber.areaRegionMm2,2);
  assert.equal(both.layers[0].gerber.areaTeardropMm2,1);
  assert.equal(both.layers[0].pourCheck.ratio,1);
  for (const variant of ['',td214.replaceAll('TearDrop','Copper'),td214.replaceAll('X300000','X250000')])
    assert.ok(run(variant).checks.some(t=>t.name.includes('泪滴数量')&&t.ok===false));
  assert.ok(run(td214,'').checks.some(t=>t.name.includes('覆铜填充面积')&&t.ok===false));
});

const native215=(name,text)=>{
  const parsed=parseGerber(producer214+'G04 Scale: 100 percent, Rotated: No, Reflected: No*'+text);
  return {name,parsed,summary:summarizeGerber(parsed)};
};
// tinyIr 的过孔直径 0.5 mm，旧计数样例共用的 0.14142 mm 光圈不能用于覆盖率验证。
function plots215() {
  const g=irMatchedGerber();
  for (const layer of ['top','bottom'])g[layer]=g[layer].replace('X0Y200000D03*','%ADD11C,0.5*%D11*X0Y200000D03*');
  return g;
}
const epro215=origin=>({...tinyIr(),exportMeta:{channel:'epro2-offline',canvasOriginMm:origin}});

test('F215 嘉立创各层加回同一个画布原点，保留原始坐标，不按包围盒拟合',()=>{
  const ir=epro215({x:-1.143,y:45.9486}),g=plots215();
  const offset=text=>text.replace(/X(-?\d+)Y(-?\d+)D/g,(_,x,y)=>'X'+(+x+114300)+'Y'+(+y-4594860)+'D');
  const layers=[native215('b.GTL',offset(g.top)),native215('b.GBL',offset(g.bottom)),native215('b.GKO',offset(g.outline))];
  const before=structuredClone(layers);
  for(let i=0;i<2;i++){
    const r=reconcile(ir,layers);
    assert.equal(r.verdict,'pass',JSON.stringify(r.checks.filter(c=>!c.ok)));
    assert.deepEqual(r.canvasOriginMm,ir.exportMeta.canvasOriginMm);
    assert.equal(r.crossCheck.coverage.coverage,1);
    assert.deepEqual(layers,before);
  }
  const wrong=epro215({x:1.143,y:45.9486});
  assert.equal(reconcile(wrong,layers).verdict,'mismatch');
  const moved=[layers[0],layers[1],native215('b.GKO',g.outline)];
  assert.ok(reconcile(ir,moved).checks.some(c=>c.name.includes('板框') && c.ok===false));
});

test('F215 缺少原点、缩放、非同一坐标系均不硬套补偿，平移不消除 LPC 风险',()=>{
  const g=irMatchedGerber(),ir=epro215({x:2,y:1});
  const old=epro215(undefined);
  const all=[native215('b.GTL',g.top),native215('b.GBL',g.bottom),native215('b.GKO',g.outline)];
  assert.equal(reconcile(old,all).canvasOriginMm,undefined);
  old.exportMeta.canvasOriginInvalid=true;
  assert.equal(reconcile(old,all).verdict,'incomplete');
  for(const top of [native215('b.GTL','G04 Scale: 50 percent, Rotated: No, Reflected: No*'+g.top),
      native215('b.GTL',g.top.replace('MOMM','MOIN')),summarize('b.GTL',g.top)]){
    const r=reconcile(ir,[top,...all.slice(1)]);
    assert.equal(r.canvasOriginMm,undefined);
    assert.equal(r.crossCheck,null);
    assert.ok(r.checks.some(c=>c.name.includes('画布原点') && c.ok===null));
  }
  const clear=native215('b.GTL',g.top.replace('M02*','%LPC*%M02*'));
  assert.equal(clear.parsed.standardFrame,false);
  assert.equal(clear.parsed.easyEdaFrame,true);
  assert.ok(clear.summary.unsupported.some(t=>t.includes('LPC')));
});

test('F215 Pad 闭合区域逐一对应多边形焊盘，换起点和方向有效，缺口、重复和错层不抵扣',()=>{
  const ir=epro215({x:0,y:0}),g=plots215();
  ir.prims[0].shapeMm=['POLYGON',0,0,0];
  ir.prims[0].polyAbsoluteMm.push({...ir.prims[0].polyAbsoluteMm[0]});
  const path='G36*X5000Y5000D02*X5000Y-5000D01*X-5000Y-5000D01*X-5000Y5000D01*X5000Y5000D01*G37*';
  const pad=path=>'G04 Pad Start*'+path+'G04 Pad End*';
  const run=(region,board=ir)=>reconcile(board,[native215('b.GTL',g.top.replace('X0Y0D03*',region)),
    native215('b.GBL',g.bottom),native215('b.GKO',g.outline)]);
  const ok=run(pad(path));
  assert.equal(ok.verdict,'pass',JSON.stringify(ok.checks.filter(c=>!c.ok)));
  assert.equal(ok.layers[0].gerber.flashes,2);
  assert.equal(ok.layers[0].gerber.padRegions.matched[0].id,'p1');
  assert.equal(ok.layers[0].gerber.regions,1);
  for(const p of [path,pad(path+path),pad(path.replace('X-5000Y-5000','X-2000Y-5000')),pad(path).replace('Pad End','Via End'),
    pad(path.replace('X5000Y5000D01*','')),pad(path.replace('X-5000Y-5000D01','X-5000Y-5000D02'))]){
    assert.ok(run(p).checks.some(c=>c.name.includes('Gerber flash') && c.ok===false));
  }
  const other=structuredClone(ir);
  other.prims[0].layerIds=[2];
  assert.ok(run(pad(path),other).checks.some(t=>t.name.includes('多边形焊盘')&&t.ok===false));
  const two=structuredClone(ir);
  two.prims.push({...two.prims[0],uid:4,id:'p4'});
  assert.equal(run(pad(path),two).layers[0].gerber.padRegions.matched.length,0);
});

test('F215 安装孔分瓣焊盘的圆弧细分误差受控，不能把额外铜归入区域焊盘',()=>{
  // 4 mm 圆弧按固定 5° 离散时弓高约 0.0038 mm，已超过实例化精度。
  const ir=epro215({x:0,y:0}),g=irMatchedGerber();
  const sector=[{x:5,y:5}];
  for(let i=0;i<=26;i++) sector.push({x:5+4*Math.cos(i*Math.PI/52),y:5+4*Math.sin(i*Math.PI/52)});
  ir.prims.push({kind:'pad',uid:4,id:'mh',layerIds:[1],shapeMm:['POLYGON',0,0,0],x:6,y:6,
    polyAbsoluteMm:sector,net:'F',approxErrMm:4*(1-Math.cos(Math.PI/104))});
  const zone='G04 Pad Start*G36*G01X500000Y500000D02*G01X900000Y500000D01*'+
    'G03X500000Y900000I-400000J0D01*G01X500000Y500000D01*G37*G04 Pad End*';
  const check=(z)=>reconcile(ir,[native215('b.GTL',g.top.replace('M02*',z+'M02*')),
    native215('b.GBL',g.bottom),native215('b.GKO',g.outline)]).layers[0].gerber.padRegions;
  assert.equal(check(zone).matched[0].id,'mh');
  assert.equal(check(zone.replaceAll('X500000Y500000','X501000Y500000')).matched.length,0);
});

function box216(x,y,w) {
  const xy=(a,b)=>'X'+Math.round(a*1e5)+'Y'+Math.round(b*1e5);
  const path=[[x,y],[x+w,y],[x+w,y+w],[x,y+w],[x,y]];
  return 'G36*'+path.map(([a,b],i)=>xy(a,b)+(i?'D01*':'D02*')).join('')+'G37*';
}
const head216='G04 Layer: InnerLayer1*%FSLAX45Y45*%%MOMM*%G04 PlaneZone Start*';
const expose216=(p)=>head216+p+'G04 PlaneZone End*M02*';
const planePlot216=(p)=>native215('b.G1',expose216(p));
const dark216=box216(0,0,8),clear216=box216(2,2,1);
const cut216=q=>'%LPC*%'+q+'%LPD*%';

test('F216 内电层正片挖孔后可以重加铜，面积和铜形不含擦除区域',()=>{
  const plot=planePlot216(dark216+cut216(clear216)+box216(2.25,2.25,.5));
  const {parsed,summary}=plot;
  assert.deepEqual(parsed.unsupported,[]);
  assert.deepEqual([summary.rawRegions,summary.planeZones,summary.planeHoles,summary.areaRegionMm2],[3,2,1,63.25]);
  const {prims}=gerberToPrims(parsed,15);
  assert.equal(prims.length,2);
  assert.equal(prims[0].holes.length,1);
  const probe={type:'circle',c:{x:2.5,y:2.5},r:.1,bbox:{minX:2.4,minY:2.4,maxX:2.6,maxY:2.6}};
  assert.ok(shapeDist(realizePrim(prims[0],[15]).shapes[0],probe)>0);
  assert.ok(shapeDist(realizePrim(prims[1],[15]).shapes[0],probe)<=0);
});

test('F216 反例覆盖非局部 LPC、跨界、重叠、越序、缺分组和普通文字擦除',()=>{
  const ok=dark216+cut216(clear216);
  const bad=[cut216(clear216),dark216+cut216(box216(7.5,7.5,1)),dark216+cut216(clear216+box216(2.5,2.5,1)),
    box216(2.4,2.4,.2)+ok,dark216+cut216('X0Y0D02*X10Y0D01*'),dark216+cut216('X0Y0D03*'),
    dark216+cut216(clear216.replace('X200000Y200000D01*','')),ok.replace('%LPD*%','')].map(expose216);
  bad.push(expose216(ok).replace('PlaneZone End','Other End'),expose216(ok).replaceAll('PlaneZone','Text'),
    expose216(ok).replace('InnerLayer1','TopLayer'),expose216(ok).replace('G04 PlaneZone Start*',clear216+'G04 PlaneZone Start*'));
  for (const text of bad){
    const g=native215('b.G1',text).parsed;
    assert.ok(g.unsupported.some(s=>s.includes('LPC')));
    assert.equal(g.unconfirmedErasures,true);
    assert.equal(gerberToPrims(g,15).prims.length,0);
  }
  const stray=parseGerber('%MOMM*%%FSLAX45Y45*%%ADD10C,1*%D10*%LPC*%X0Y0D03*'+clear216+'M02*');
  assert.deepEqual([stray.flashes.length,stray.regions.length],[0,0]);
});

test('F216 制造对账逐环核对避空，等面积移孔、缺孔和错层均不能通过',()=>{
  const board=epro215({x:0,y:0}),g=plots215();
  const ring=(x,y,w)=>[{x,y},{x:x+w,y},{x:x+w,y:y+w},{x,y:y+w}];
  board.layers.push({id:15,type:'PLANE',kind:'copper',name:'Inner1'});
  board.prims.push({uid:4,id:'P',kind:'pour',layerIds:[15],net:'G',poly:ring(0,0,8),holes:[ring(2,2,1)],
    geometrySource:'filled',raw:{from:'LAYER_FILL'}});
  board.exportMeta.planes={modeled:1,holes:1,pendingLayers:[]};
  const check=(file)=>reconcile(board,[native215('b.GTL',g.top),native215('b.GBL',g.bottom),native215('b.GKO',g.outline),file]);
  const good=check(planePlot216(dark216+cut216(clear216)));
  assert.equal(good.verdict,'pass',JSON.stringify(good.checks.filter(c=>!c.ok)));
  assert.equal(good.layers[2].pourCheck.ratio,1);
  for(const file of [planePlot216(dark216+cut216(box216(3,2,1))),planePlot216(dark216),
    native215('b.G1',expose216(dark216+cut216(clear216)).replace('InnerLayer1','InnerLayer2'))]) {
    const r=check(file);
    assert.ok(r.checks.some(c=>c.name.includes('逐环核对')&&c.ok===false));
  }
  const unknown=check(planePlot216(cut216(clear216)));
  assert.equal(unknown.crossCheck,null);
  assert.ok(unknown.unknownCount);
  board.exportMeta.planes.pendingLayers=[15];
  assert.equal(check(planePlot216(dark216+cut216(clear216))).verdict,'incomplete');
});

test('F216 内电层的正片与孔同时应用原点补偿，不改原始结果',()=>{
  const g=plots215(),other=epro215({x:1,y:1});
  const shift=t=>t.replace(/X(-?\d+)Y(-?\d+)D/g,(_,x,y)=>'X'+(+x-100000)+'Y'+(+y-100000)+'D');
  other.layers.push({id:15,type:'PLANE',kind:'copper',name:'P'});
  const inner=planePlot216(shift(dark216+cut216(clear216)));
  const sq=(x,w)=>[{x,y:x},{x:x+w,y:x},{x:x+w,y:x+w},{x,y:x+w}];
  other.prims.push({uid:4,id:'Z',kind:'pour',net:'G',layerIds:[15],geometrySource:'filled',poly:sq(0,8),holes:[sq(2,1)],raw:{from:'LAYER_FILL'}});
  const r=reconcile(other,[native215('b.GTL',shift(g.top)),native215('b.GBL',shift(g.bottom)),native215('b.GKO',shift(g.outline)),inner]);
  assert.equal(r.verdict,'pass',JSON.stringify(r.checks.filter(c=>!c.ok)));
  assert.deepEqual(inner.parsed.regions[0].holes[0][0],{x:1,y:1});
});

const gen220 = 'G04 Gerber Generator version 0.3*';
const circle220 = '%ADD20C,0.51308*%G04 Circle Start*G54D20*G01X254000Y254000D03*G04 Circle End*';
function source220(width = .2) {
  const ir = epro215({x:0,y:0});
  const doc = {uuid:'P', records:[
    {hdr:{type:'LAYER',id:'["LAYER",1]'},body:{layerType:'TOP',use:true}},
    {hdr:{type:'FILL',id:'F'},body:{width, layerId:1, netName:'A', fillStyle:'SOLID',
      path:[['CIRCLE',100,100,10]]}},
  ]};
  const p = docToBoard(doc, new Map()).board.prims[0];
  ir.prims.push({...p,uid:4});
  return ir;
}
function run220(ir, block = circle220, header = gen220) {
  const g = plots215();
  return reconcile(ir, [native215('a.GTL', header + g.top.replace('M02*', block+'M02*')),
    native215('a.GBL', g.bottom), native215('a.GKO', g.outline)]);
}

test('F220 · 嘉立创 D03 圆形填充按已验证的导出版本、圆心和外径单独核数', () => {
  for (const width of [.1,.2,1,4]) {
    const ir = source220(width);
    assert.equal(ir.prims.at(-1).raw.wMm, width*.0254);
    const r = run220(ir);
    assert.equal(r.verdict,'pass',JSON.stringify(r.checks.filter(c=>!c.ok)));
    assert.equal(r.layers[0].gerber.flashes,4);
    assert.equal(r.layers[0].gerber.regions,0);
    assert.equal(r.layers[0].gerber.circleFills.matched[0].id,'F');
    assert.equal(r.layers[0].ir.pours,1);
    assert.equal(r.layers[0].pourCheck.ok,true);
  }
});

test('F220 · 圆形的错位、缺失、重复或其他格式不能抵扣，原始多边形被改动也失效', () => {
  const ir = source220();
  for (const t of ['', circle220+circle220, circle220.replace('0.51308','0.508'),
    circle220.replace('X254000','X254010'), circle220.replace('C,','R,'),
    circle220.replace('0.51308','0.51308X0.2'), circle220.replaceAll('Circle','Pad'),
    circle220.replace('Circle End','Via End')]) {
    assert.ok(run220(ir,t).checks.some(c=>c.name.includes('圆形填充') && c.ok===false));
  }
  assert.equal(run220(ir,circle220,gen220.replace('0.3','0.4')).verdict,'mismatch');
  for (const change of [p=>p.poly[0].x+=.01, p=>p.layerIds=[2], p=>p.holes=[p.poly], p=>p.raw.from='POLY']) {
    const altered = structuredClone(ir);
    change(altered.prims.at(-1));
    assert.equal(run220(altered).verdict,'mismatch');
  }
  const clone = structuredClone(ir);
  clone.prims.push({...structuredClone(clone.prims.at(-1)),uid:5,id:'F2'});
  assert.equal(run220(clone).layers[0].gerber.circleFills.matched.length,0);
});

test('F220 · 跨层同址圆铜不推定为通孔，残缺的组保留原闪绘及不支持提示', () => {
  const text = gen220 + '%FSLAX45Y45*%%MOMM*%' + circle220 + 'M02*';
  const layers = [native215('x.GTL',text),native215('x.GBL',text)];
  const conn = gerberConnectivity(layers);
  assert.equal(conn.meta.throughConnections,0);
  assert.equal(conn.meta.components,2);
  const broken = native215('x.GTL', text.replace('G04 Circle End*','')).parsed;
  assert.equal(broken.flashes.length,1);
  assert.ok(!broken.flashes[0].circleFill);
  assert.ok(broken.unsupported.some(t=>t.includes('圆形分组')));
});

const file223='Drill_PTH_Through_Via.DRL';
const drill223=[';TYPE=PLATED',';Layer: PTH_Through_Via',';EasyEDA Pro Client v4.1.123, 2026-12-27 15:23:43',
  ';Gerber Generator version 0.3','M48','METRIC,LZ,0000.00000',';Hole size 1 = 0.20000 METRIC','T01C0.20000',
  ';Hole size 2 = 3.20000 METRIC','T02C3.20000','%','G05','G90','T01','X0Y2','T02','X4Y3','M30'].join('\n');
function sample223(){
  const ir=epro215({x:0,y:0});
  ir.bindingExceptions=[{id:'M',ref:'M1',num:'e1',padId:'e1',net:'',reason:'zero-annulus',kind:'mechanical-hole',
    conductive:false,x:4.00000062,y:3.00000062,diameter:3.19999868}];
  const g=plots215(),obj='%ADD12C,3.2*%D12*X400000Y300000D03*';
  const via='G04 Via Start*X0Y200000D03*'+obj+'G04 Via End*';
  const layer=t=>'G04 Gerber Generator version 0.3*'+t.replace('X0Y200000D03*',via);
  const all=[layer(g.top),layer(g.bottom),g.outline];
  const plots=()=>all.map((t,i)=>native215(['a.GTL','a.GBL','a.GKO'][i],t));
  const run=(text=drill223)=>reconcile(ir,plots(),{viaDrills:[{name:file223,text}]});
  return {ir,all,obj,plots,run};
}
test('F223 过孔钻孔与等径安装孔逐层核对，闪绘保留计数，孔内圆盘不参与贴合',()=>{
  const {ir,plots}=sample223(),layers=plots(),before=structuredClone(layers[0].parsed.flashes);
  const r=reconcile(ir,layers,{viaDrills:[{name:file223,text:drill223.replaceAll('\n','\r\n')}]});
  assert.equal(r.verdict,'pass',JSON.stringify(r.checks.filter(c=>!c.ok)));
  assert.deepEqual([r.viaDrills.matched,r.viaDrills.excludedFlashes,r.viaDrills.mechanical[0].line],[2,2,17]);
  assert.deepEqual(r.layers.map(l=>[l.gerber.flashes,l.gerber.mechanicalFlashes]),[[4,1],[2,1]]);
  assert.deepEqual(layers[0].parsed.flashes,before);
  assert.equal(r.crossCheck.gerber.prims,4);
  const p=ir.prims[0];
  ir.prims.push({...p,id:'p3',uid:4,x:4,y:3,polyAbsoluteMm:p.polyAbsoluteMm.map(t=>({x:t.x+4,y:t.y+3}))});
  const missing=reconcile(ir,layers,{viaDrills:[{name:file223,text:drill223}]});
  assert.equal(missing.crossCheck.join.unmatched,1);
  assert.equal(missing.verdict,'mismatch');
});
test('F223 钻孔校验包括非零原点、半个末位、错径、偏移及同位同径重复孔次数',()=>{
  const {ir,run}=sample223();
  ir.prims[2].x=-0.000005;
  assert.equal(run().viaDrills.confirmed,true);
  for(const text of [drill223.replace('X0Y2','X0.00001Y2'),drill223.replaceAll('0.20000','0.20001'),
    drill223.replace('X0Y2','X0Y2\nX0Y2')]){
    const r=run(text);
    assert.equal(r.viaDrills.confirmed,false);
    assert.equal(r.viaDrills.excludedFlashes,0);
    assert.equal(r.verdict,'mismatch');
  }
  const tie=run(drill223.replace('X0Y2','X0Y2\nX-0.00001Y2')).viaDrills;
  assert.deepEqual(tie.ambiguous,['v1']);
  assert.equal(tie.excludedFlashes,0);
  ir.prims.push({...ir.prims[2],id:'v2',uid:4});
  assert.equal(run().viaDrills.missing.length,1);
  const twice=run(drill223.replace('X0Y2','X0Y2\nX0Y2')).viaDrills;
  assert.deepEqual([twice.confirmed,twice.matched,twice.repeated],[true,3,2]);
  ir.prims.pop();
  ir.exportMeta.canvasOriginMm={x:2,y:-1};
  ir.prims[2].x=2;ir.prims[2].y=1;
  ir.bindingExceptions[0].x=6;ir.bindingExceptions[0].y=2;
  assert.equal(run().viaDrills.excludedFlashes,2);
});
test('F223 不使用格式冲突、截断、多份、过时或缺失的过孔表，不误读其他厂商',()=>{
  const {ir,plots,run}=sample223(),d={name:file223,text:drill223};
  for(const bad of [drill223.replace('G90','G91'),drill223.replace('LZ','TZ'),drill223.replace('4.1.123','4.1.122'),
    drill223.replace('T01C0.20000','T01C0.30000'),drill223.replace('M30',''),drill223.replace('T02\n','T01\n'),
    drill223.replace('X4Y3','X4Y3G85X8Y3'),drill223.replace('METRIC,LZ','INCH,LZ')]){
    assert.equal(run(bad).viaDrills.confirmed,false);
  }
  for(const files of [[d,d],[],[{...d,name:'Drill_PTH_Through.DRL'}]]){
    const r=reconcile(ir,plots(),{viaDrills:files});
    assert.equal(r.verdict,'mismatch');
    assert.equal(r.viaDrills.confirmed,false);
  }
  assert.equal(reconcile(tinyIr(),plots(),{viaDrills:[d]}).viaDrills,undefined);
});
test('F223 仅限完整 Via 组的同径无网圆形曝光，缺层、重复、错组、编号冲突均不扣铜',()=>{
  for(const edit of [
    s=>s.replace('G04 Via End*',''),s=>s.replaceAll('G04 Via ','G04 Pad '),
    s=>s.replace('X400000Y300000D03*','X400000Y300000D03*X400000Y300000D03*'),
    s=>s.replace('X400000Y300000D03*',''),s=>s.replace('C,3.2','C,3.2X0.3'),
    s=>s.replace('C,3.2','C,3.1'),s=>s.replace('X400000Y','X400010Y'),
    s=>s.replace('G04 Via Start*','G04 Via Start*G04 Via End*G04 Via Start*')
  ]){
    const {all,run}=sample223();all[1]=edit(all[1]);
    const r=run();
    assert.equal(r.viaDrills.excludedFlashes,0);
    assert.notEqual(r.verdict,'pass');
  }
  const {ir,run}=sample223();ir.bindingExceptions[0].net='B';
  assert.equal(run().viaDrills.excludedFlashes,0);
});
test('F223 同目录读取专用过孔表，不把 DRL 混成 Gerber，也不混入焊盘或 NPTH 钻孔',()=>{
  const dir=mkdtempSync(join(tmpdir(),'copperledger-f223-'));
  try {
    for(const name of [file223,'Drill_PTH_Through.DRL','Drill_NPTH_Through.DRL'])writeFileSync(join(dir,name),drill223);
    writeFileSync(join(dir,'a.GTL'),plots215().top);
    const {parsed,viaDrills}=readReconcileSource(dir);
    assert.equal(readGerberSource(dir).length,1);
    assert.equal(parsed.length,1);
    assert.deepEqual(viaDrills,[{name:file223,text:drill223}]);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

const slot224='D11*X-250000Y100000D02*X-250000Y400000D01*X-50000Y400000D01*X-50000Y100000D01*X-250000Y100000D01*';
const edge224='%ADD11C,0.0254*%';
function fixture224(){
  const ir=epro215({x:0,y:0}),g=plots215();
  ir.exportMeta.slotFillsSkipped=1;
  ir.exportMeta.cutouts=[{id:'slot',widthMm:0.0254,approxErrMm:0,points:[
    {x:-2.5,y:4},{x:-2.5,y:1},{x:-0.5,y:1},{x:-0.5,y:4}]}];
  const plots=(extra,header='G04 Layer: BoardOutlineLayer*')=>[
    native215('a.GTL',g.top),native215('a.GBL',g.bottom),native215('a.GKO',header+
      'G04 Gerber Generator version 0.3*'+g.outline.replace('M02*',edge224+extra+'M02*'))];
  const run=(s=slot224,npth)=>reconcile(ir,plots(s),{npth});
  return {ir,g,plots,run};
}
test('F224 槽孔与板框分开核对，D02 路径允许不同起点和反向，原始尺寸不改',()=>{
  const {run}=fixture224(),r=run();
  assert.equal(r.verdict,'pass');
  assert.equal(r.gerberFiles.find(t=>t.layer==='outline').bbox.minX,-2.5);
  assert.equal(r.cutouts.box.minX,-1);
  assert.deepEqual(r.cutouts.matched,[{id:'slot',source:'GKO',pathIndex:1}]);
});
test('F224 同外接框异形、错宽、断口、重复或没有主板框均不能扣减通过',()=>{
  const {run,g}=fixture224();
  for(const s of [slot224.replace('X-50000Y400000','X-60000Y400000'),slot224.replace('D11*','D10*'),
    slot224.slice(0,slot224.lastIndexOf('X')),slot224+slot224,'']){
    const r=run(s);
    assert.equal(r.cutouts.confirmed,false);
    assert.notEqual(r.verdict,'pass');
  }
  g.outline=g.outline.slice(0,g.outline.indexOf('X-100000Y'))+'M02*';
  const r=run();
  assert.equal(r.cutouts.confirmed,false);
  assert.equal(r.verdict,'mismatch');
});
test('F224 圆槽必须在 NPTH 或 GKO 唯一命中，不与 PTH 混计，不重复使用',()=>{
  const {ir,run}=fixture224();
  ir.exportMeta.cutouts=[{id:'c',circle:{x:4,y:3,diameter:3.2},widthMm:0.0254}];
  const f={name:'Drill_NPTH_Through.DRL',text:drill223.replace(';TYPE=PLATED',';TYPE=NON_PLATED')
    .replace(';Layer: PTH_Through_Via',';Layer: NPTH_Through')};
  const r=run('',[f]);
  assert.equal(r.verdict,'pass');
  assert.deepEqual(r.cutouts.matched,[{id:'c',source:'NPTH',line:17}]);
  const circle='D11*G75*G01X240000Y300000D02*G03X560000Y300000I160000J0D01*G03X240000Y300000I-160000J0D01*';
  assert.equal(run(circle).verdict,'pass');
  assert.equal(run(circle,[f]).cutouts.ambiguous.length,1);
  for(const files of [[],[f,f],[{...f,text:drill223}],[{...f,name:file223}]]){
    assert.equal(run('',files).verdict,'incomplete');
  }
  assert.equal(run('',[{...f,text:f.text.replace('X4Y3','X4Y3.00001')}]).verdict,'mismatch');
  ir.exportMeta.slotFillsSkipped++;
  ir.exportMeta.cutouts.push({...ir.exportMeta.cutouts[0],id:'c2'});
  assert.equal(run('',[f]).cutouts.ambiguous.length,2);
});
test('F224 板框只有部分闭合、槽孔缺原始数据或板框文件来源不明时不能通过',()=>{
  const {ir,run,plots}=fixture224();
  ir.outline.raw={complete:false};
  assert.equal(run().verdict,'incomplete');
  ir.outline.raw.complete=true;
  assert.equal(reconcile(ir,plots('','')).verdict,'incomplete');
  delete ir.exportMeta.cutouts;
  assert.equal(run('').verdict,'incomplete');
});

const short225='G01X0Y0D02*X254Y0D01*';
function sample225(){
  const ir=epro215({x:0,y:0}),g=plots215();
  const trace={uid:4,id:'short',kind:'track',layerIds:[1],net:'A',width:0.02,
    points:[{x:0,y:0},{x:0.00254,y:0}],raw:{from:'LINE'}};
  ir.prims.push(trace);
  const header='G04 Gerber Generator version 0.3*G04 Object Configs: Pad,Via,Track,CopperFilled*';
  const run=(segments=short225,group='Track',w=0.02,topHeader=header)=>{
    const item='%ADD12C,'+w+'*%D12*G04 '+group+' Start*'+segments+'G04 '+group+' End*';
    return reconcile(ir,[native215('a.GTL',topHeader+g.top.replace('M02*',item+'M02*')),
      native215('a.GBL',header+g.bottom),native215('a.GKO',g.outline)]);
  };
  return {ir,run,trace};
}
test('F225 0.1 mil 的真实直线可正反匹配，即使焊盘已覆盖也另查独立记录',()=>{
  const {run}=sample225();
  for(const text of [short225,'G01X254Y0D02*X0Y0D01*']){
    const ok=run(text);
    assert.equal(ok.verdict,'pass');
    assert.equal(ok.trackLines.matched,1);
  }
  const missing=run('');
  assert.equal(missing.crossCheck.coverage.coverage,1);
  assert.equal(missing.trackLines.missing[0].id,'short');
  assert.equal(missing.verdict,'incomplete');
});
test('F225 覆铜、弧的离散段和其他层不能补直线，线宽差另列',()=>{
  const {trace,run}=sample225();
  assert.equal(run(short225,'CopperFilled').trackLines.missing.length,1);
  assert.equal(run('G75*G01X0Y0D02*G03X254Y0I127J0D01*').trackLines.matched,0);
  const wrong=run(short225,'Track',0.02001);
  assert.deepEqual(wrong.trackLines.widthDifferences[0].plotWidths,[0.02001]);
  assert.equal(wrong.trackLines.missing.length,0);
  assert.equal(wrong.verdict,'incomplete');
  trace.layerIds=[2];
  assert.equal(run().trackLines.matched,0);
});
test('F225 同位置同宽逐次匹配，缺一次或两个不同格点均可能时保留待核',()=>{
  const {ir,run,trace}=sample225();
  ir.prims.push({...trace,uid:5,id:'again'});
  assert.equal(run().trackLines.missing.length,1);
  assert.equal(run(short225.repeat(2)).trackLines.repeated,2);
  ir.prims.pop();
  trace.points[1].x=0.002545;
  assert.equal(run().trackLines.matched,1);
  const tie=run(short225+short225.replace('254','255'));
  assert.equal(tie.trackLines.ambiguous.length,1);
  assert.equal(tie.verdict,'incomplete');
});
test('F225 混入其他图元、嵌套和未知导出配置不得用作走线证明',()=>{
  const {run}=sample225();
  for(const bad of [short225+'G04 Pad Start*G04 Pad End*',short225+'G01X0Y0D03*',
    short225+'G04 Track End*G04 Track Start*']){
    const r=run(bad);
    assert.equal(r.trackLines.confirmed,false);
    assert.ok(r.unsupportedSemantics.length>0);
  }
  assert.equal(run(short225,'Track',0.02,'G04 Gerber Generator version 0.3*G04 Object Configs: Pad*').trackLines.confirmed,false);
});
test('F226 原生文字区域只在有相同源声明时分开计数，制造铜仍进连通',()=>{
  const ir=epro215({x:0,y:0}),g=plots215();
  const art='G04 Gerber Generator version 0.3*';
  const plot='G04 Text Start*G36*G01X400000Y400000D02*X500000Y400000D01*X500000Y500000D01*X400000Y500000D01*X400000Y400000D01*G37*G04 Text End*';
  const run=t=>reconcile(ir,[native215('a.GTL',art+g.top.replace('M02*',t+'M02*')),
    native215('b.GBL',art+g.bottom),native215('c.GKO',art+g.outline)]);
  assert.equal(run(plot).verdict,'mismatch');
  ir.exportMeta.copperGraphics=[{id:'t',group:'Text',layer:1}];
  const r=run(plot);
  assert.equal(r.verdict,'incomplete');
  assert.equal(r.layers[0].gerber.graphics.regions,1);
  assert.equal(r.layers[0].gerber.bbox.maxX,5);
  assert.equal(r.layers[0].gerber.copperBox.maxX,1);
  assert.equal(r.crossCheck.gerber.prims,5);
  assert.equal(run(plot.replace('G04 Text End*','')).verdict,'mismatch');
  assert.equal(run(plot.replaceAll('Text','Image')).verdict,'mismatch');
  assert.equal(run('').verdict,'incomplete');
});
test('F226 缺少已保存的填充时其余面积一致仍须复核',()=>{
  const ir=epro215({x:0,y:0}),g=plots215();
  ir.exportMeta.pours={empty:1};
  const r=reconcile(ir,[native215('a.GTL',g.top),native215('b.GBL',g.bottom),native215('c.GKO',g.outline)]);
  assert.equal(r.verdict,'incomplete');
  assert.ok(r.checks.some(t=>t.ok===null&&t.name.includes('未保存填充')));
});

test('F227 不以局部闭环代替整板。开口加工线范围相符仍待核，确有尺寸差时仍报错',()=>{
  const {ir,run}=fixture224();
  const whole=run().cutouts.box;
  ir.outline=null;
  ir.exportMeta.outlineTrace={bounds:{...whole},partial:true,footprintEdges:[],pieces:1,gapsMm:[0.06]};
  const check=()=>run().checks.find(q=>q.name.startsWith('板框尺寸'));
  assert.equal(check().ok,null);
  assert.match(check().detail,/0.06 mm/);
  ir.exportMeta.outlineTrace.bounds.maxX+=1;
  assert.equal(check().ok,false);
  ir.exportMeta.outlineTrace.unparsed=true;
  assert.equal(check().ok,null);
});

test('F228 没有制造记录的线碰到邻网焊盘时，版图报接触，不能据此给焊盘贴上邻网名',()=>{
  const {run,trace}=sample225();
  trace.net='B';
  const r=run('');
  assert.equal(r.crossCheck.join.multiNetCount,0);
  assert.equal(r.crossCheck.join.withheld[0].uid,trace.uid);
  assert.equal(r.crossCheck.shorts.irShortPairs,1);
  assert.equal(r.crossCheck.shorts.confirmedByGerber.length,0);
  assert.equal(r.crossCheck.coverage.coverage,1);
  assert.notEqual(r.verdict,'pass');
  const drawn=run();
  assert.equal(drawn.crossCheck.join.multiNetCount,1);
  assert.equal(drawn.crossCheck.shorts.confirmedByGerber.length,1);
  assert.equal(drawn.verdict,'mismatch');
});

test('F228 两个同网接点不算跨网，只有直接接触异网的无网焊盘才列为线索',()=>{
  const {run,ir,trace}=sample225();
  const pad={uid:5,kind:'pad',id:'c/p',layerIds:[1],net:'',padNumber:'3',raw:{designator:'PR1'},
    x:.5,y:0,rotation:0,shapeMm:['RECT',.96,.1,0]};
  ir.prims.push(pad);
  const [bridge]=run().crossCheck.ir.padBridges;
  assert.deepEqual(bridge.nets,['A','B']);
  assert.equal(bridge.ref,'PR1');
  assert.deepEqual(bridge.neighbors.map(t=>t.uid).sort(),[1,2]);
  ir.prims[1].net=trace.net;
  assert.equal(run().crossCheck.ir.padBridges,undefined);
  ir.prims[1].net='B';
  pad.layerIds=[2];
  assert.equal(run().crossCheck.ir.padBridges,undefined);
});

const text229=(prior='',hole=box216(1,1,1))=>'G04 Gerber Generator version 0.3*G04 Layer: TopLayer*'+
  '%FSLAX45Y45*%%MOMM*%%ADD10C,0.2*%D10*'+prior+'G04 Text Start*'+box216(0,0,3)+
  '%LPC*%'+hole+'%LPD*%G04 Text End*M02*';
test('F229 原生文字负片只在本字形里挖孔，面积和连通均扣掉字孔',()=>{
  const {parsed,summary}=native215('a.GTL',text229('X-100000Y0D02*X-100000Y300000D01*'));
  assert.equal(summary.textHoles,1);
  assert.equal(summary.areaRegionMm2,8);
  const {prims}=gerberToPrims(parsed,1);
  assert.equal(prims.find(p=>p.kind==='pour').holes.length,1);
  assert.equal(parsed.graphics[0].regionEnd,1);
  assert.equal(parsed.stats.regions,2);
});
test('F229 文字镂空越界、早先的铜、组不完整、非原生输出和混合极性均不能放行',()=>{
  const t=text229();
  for(const code of [text229('',box216(2.5,2.5,1)),text229(box216(1,1,1)),
    text229('X95000Y0D02*X95000Y300000D01*'),text229('X120000Y120000D03*'),
    t.replace('G04 Text End*',''),t.replace('version 0.3','version 0.4'),
    t.replace('TopLayer','InnerLayer1'),t.replace('%LPD*%',''),
    t.replace('%LPC*%','%LPC*%X0Y0D02*'),t.replace('%LPD*%',box216(1,1,1)+'%LPD*%')]){
    const {parsed}=native215('a.GTL',code);
    assert.equal(parsed.unconfirmedErasures,true,code);
    assert.equal(gerberToPrims(parsed,1).prims.length,0);
  }
});

function opposed230(){
  const ir=epro215({x:0,y:0}),g=plots215();
  const rect='%ADD12R,0.3X0.4*%D12*G04 Pad Start*X800000Y800000D03*G04 Pad End*';
  for(const l of [1,2])ir.prims.push({uid:l+3,id:'c'+l+'/p',kind:'pad',layerIds:[l],net:l===1?'A':'B',
    x:8,y:8,rotation:90,shapeMm:['RECT',.4,.3,0],raw:{from:'COMPONENT',hole:null}});
  const header='G04 Gerber Generator version 0.3*';
  const via=drill223.split('\n').filter(l=>!l.includes('3.20000') && !['T02','X4Y3'].includes(l)).join('\n');
  const plate=via.replace('Through_Via','Through');
  const run=(text=plate,group=rect)=>reconcile(ir,[
    native215('a.GTL',header+g.top.replace('M02*',group+'M02*')),
    native215('b.GBL',header+g.bottom.replace('M02*',group+'M02*')),native215('c.GKO',g.outline)],
    {viaDrills:[{name:file223,text:via}],pth:[{name:'Drill_PTH_Through.DRL',text}]}).crossCheck;
  return {ir,plate,rect,run};
}
test('F230 双面同位同尺寸矩形贴片，独立焊盘声明和钻孔表一致才分离',()=>{
  const {run}=opposed230(),r=run();
  assert.equal(r.gerber.separateSurfacePads.length,1);
  assert.equal(r.gerber.throughConnections,1);
  assert.equal(r.join.multiNetCount,0);
});
test('F230 贯通孔、跨焊盘槽、缺钻孔、错误分组或焊盘不符都保留贯通候选',()=>{
  const {ir,plate,rect,run}=opposed230();
  for(const t of ['',plate.replace('M30','X8Y8\nM30'),plate.replace('M30','X6Y8G85X9Y8\nM30'),
     plate.replace('X0Y2','X0Y3'),plate.replace('M30','X3Y2G85bad\nM30')])
    assert.equal(run(t).join.multiNetCount,1);
  assert.equal(run(plate,rect.replaceAll('Pad ','Other ')).join.multiNetCount,1);
  ir.prims.at(-1).raw.hole={};
  assert.equal(run().join.multiNetCount,1);
});

function bridgeFixture() {
  const ir = {...tinyIr(), exportMeta:{channel:'epro2-offline',docUuid:'abc',sourceSha256:'a'.repeat(64)}};
  const groups = [1,2].map(uid=>({uid,ref:'U1',pin:'',nets:['A','B'],
    neighbors:[{uid:3,net:'A',layer:1},{uid:4,net:'B',layer:1}]}));
  const fab = 'b'.repeat(64);
  return {ir,groups,fab,review:bridgeReview(ir,groups,fab).template};
}

test('跨网复核只统计显式确认的焊盘，保留原始接触',()=>{
  const {ir,groups,fab,review}=bridgeFixture();
  const raw=structuredClone(groups);
  assert.equal(bridgeReview(ir,groups,fab,review).confirmedPads,0);
  review.bridges.reverse()[0].decision='intended';
  const r=bridgeReview(ir,groups,fab,review);
  assert.deepEqual([r.candidatePads,r.confirmedPads,r.pendingPads,r.candidateContacts,r.confirmedContacts],[2,1,1,4,2]);
  assert.deepEqual(groups,raw);
});

test('跨网复核拒绝换版、增删接触、重复焊盘和无效决定',()=>{
  for(const change of [
    v=>v.ir.exportMeta.docUuid='def',v=>delete v.ir.exportMeta.sourceSha256,
    v=>v.ir.exportMeta.sourceSha256='d'.repeat(64),v=>v.ir.prims[0].x=999,
    v=>v.fab='c'.repeat(64),v=>v.groups[0].neighbors.push({uid:7}),
    v=>v.groups[0].neighbors[0].layer=2,v=>v.review.bridges.pop(),
    v=>v.review.bridges[1]=v.review.bridges[0],v=>v.review.bridges[0].decision=true,
  ]) {
    const v=bridgeFixture();
    v.review=structuredClone(v.review);
    v.review.bridges[0].decision='intended';
    change(v);
    assert.throws(()=>bridgeReview(v.ir,v.groups,v.fab,v.review),/跨网/);
  }
  assert.equal(bridgeReview(tinyIr(),[],null),undefined);
});

test('制造输入指纹忽略顺序，区分目录、重复文件和钻孔内容',()=>{
  const a={name:'top.gtl',text:'top'}, b={name:'via.drl',text:'via'};
  const hash=manufacturingDigest([a,b]);
  assert.equal(hash,manufacturingDigest([b,a]));
  for(const files of [[a,b,b],[a,{...b,folder:'alt'}],[a,{...b,text:'changed'}]])
    assert.notEqual(hash,manufacturingDigest(files));
});
