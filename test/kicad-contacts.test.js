import {test} from 'node:test';
import assert from 'node:assert/strict';
import {kicadPcbToIr} from '../src/ir/kicadpcb.js';
import {bridgeBoard,bridgeCases,bridgeInput,target} from '../tools/lib/kicad-bridge.mjs';
import {regress} from '../src/verdict/regress.js';
import {buildViewModel} from '../src/web/model.js';
import {buildConnectivity} from '../src/verdict/connect.js';
import {connectionSignature,diffSignature} from '../src/verdict/connsig.js';
import {splitRecords} from '../src/verdict/splits.js';
import {contactReviewer} from '../src/verdict/kicadIntent.js';
import {contactSvg} from '../src/report/kicadContacts.js';
import {buildHtmlReport} from '../src/report/html.js';
import {footprintContacts} from '../src/verdict/kicadContacts.js';
import {annotateKicadBoard} from '../src/report/import-warnings.js';
import {parseKiCadDrcReport} from '../src/evidence/kicadDrc.js';
import {compareWithKiCadDrc} from '../src/evidence/drcCompare.js';

const parse = (s) => kicadPcbToIr(`(kicad_pcb
  (layers (0 F.Cu signal) (31 B.Cu signal)) (net 1 A) (net 2 B) ${s})`,{reviewCopper:true});
const poly = (fill='yes',width=0.4) => `(footprint Logo (layer F.Cu) (at 10 10 90)
    (property Reference X1)
    (fp_poly (pts (xy 0 0) (xy 4 0) (xy 4 4) (xy 0 4))
      (stroke (width ${width}) (type solid)) (fill ${fill}) (layer F.Cu) (uuid poly))
    (pad 1 smd circle (at 2 2) (size 0.2 0.2) (layers F.Cu) (uuid inner))
    (pad 2 smd rect (at 0 0) (size 0.2 0.2) (layers F.Cu) (uuid corner))
    (pad 3 smd circle (at 1 -0.28) (size 0.2 0.2) (layers F.Cu) (uuid stroke))
    (pad 4 smd circle (at 2 2) (size 0.2 0.2) (layers B.Cu) (uuid bottom)))`;
const ids = ir=>footprintContacts(ir).map(x=>x.prim.raw.uuid).sort();
const item=(uuid,x,y,description='')=>({uuid,pos:{x,y},description});
const finding=(items,type='shorting_items')=>({type,items,severity:'error',description:'原生记录'});
function compare(ir,violations) {
  const parsed=parseKiCadDrcReport({coordinate_units:'mm',violations});
  return compareWithKiCadDrc(parsed,{ir});
}

test('F178 封装多边形按封装旋转，区分填充、描边、反面和角点重复命中',()=>{
  const {ir,stats}=parse(poly());
  assert.deepEqual(stats.footprintCopper,{lines:0,polygons:1,skipped:0});
  assert.deepEqual(ids(ir),['corner','inner','stroke']);
  assert.deepEqual(ids(parse(poly('no')).ir),['corner','stroke']);
  assert.deepEqual(ids(parse(poly('none')).ir),['corner','stroke']);
  assert.deepEqual(ids(parse(poly('solid',0)).ir),['corner','inner']);
  assert.equal(ir.prims.length,4);
  assert.deepEqual(ir.reviewPolygons[0].points[1],{x:10,y:6});
});

test('F178 不把不支持的弧边和无效封装铜猜成直边，非铜图形不参与',()=>{
  for(const text of [poly().replace('(xy 0 0)','(arc (start 0 0) (end 1 1))'),
    poly('xyz'),poly('solid',-1),poly().replace('type solid','type dash'),poly().replace('(xy 4 0)','(xy NaN 0)')]){
    const {stats,warnings,ir}=parse(text);
    assert.equal(stats.footprintCopper.skipped,1);
    assert.ok(warnings.some(w=>w.includes('没进 IR，不是没有')));
    assert.deepEqual(ids(ir),[]);
  }
  assert.deepEqual(ids(parse(poly().replace('(layer F.Cu) (uuid poly)','(layer F.Mask) (uuid poly)')).ir),[]);
});

test('F178 同一无网图形的接触与间距原文分列，对照不改变严格 UUID 计数',()=>{
  const {ir}=parse(poly());
  const cmp=compare(ir,[finding([item('poly',10,10),item('inner',12,8)]),
    finding([item('stroke',9.72,9),item('poly',10,10)],'clearance')]);
  const a=cmp.footprintCopper;
  assert.equal(a.contact,1);
  assert.equal(a.clearance,1);
  assert.equal(a.uuid,2);
  assert.equal(a.position,0);
  assert.equal(a.pairs,3);
  assert.equal(cmp.contact.matched,0);
  assert.equal(cmp.contact.onlyKiCad.length,1);
  assert.deepEqual(a.matched.map(m=>m.index),[0,1]);
  assert.equal(cmp.clearance.onlyKiCad.length,1);
});

test('F178 拒绝错误图层、坐标冲突、排除项及重复报告对同一图形的复用',()=>{
  const {ir}=parse(poly());
  const a=item('poly',10,10),b=item('inner',12,8),v=finding([a,b]);
  for(const row of [{...v,layer:'B.Cu'},{...v,excluded:true},{...v,severity:'exclusion'},
    finding([a,a]),finding([a,item('inner',10,10)]),finding([item('poly2',10,10),b])]){
    assert.equal(compare(ir,[row]).footprintCopper.matched.length,0);
  }
  const dup=compare(ir,[v,{...v}]).footprintCopper;
  assert.equal(dup.matched.length,0);
  assert.equal(dup.ambiguous,2);
  ir.prims[3].raw.uuid='inner';
  assert.equal(compare(ir,[v]).footprintCopper.matched.length,0);
});

const legacy = `(module S (layer B.Cu) (at 10 10 90) (fp_text reference R25)
  (fp_line (start 0 0) (end 1 0) (width 0.5) (layer B.Cu))
  (pad 1 smd rect (at 0.5 0) (layers B.Cu) (size 0.2 0.2) (net 2 B)))
  (segment (start 10 10) (end 11 10) (width 0.2) (layer B.Cu) (net 1))
  (segment (start 10 10) (end 12 10) (width 0.2) (layer B.Cu) (net 1))`;
const line=item('ephemeral-1',10,10,'R25 的 线段 [<no net>], 位于 B.Cu');
const trace=item('ephemeral-2',10,10,'走线 [A] (B.Cu), 长度: 2.0000 mm');
const pad=item('ephemeral-3',10,9.5,'B.Cu 上 R25 的焊盘 1 [B]');

test('F178 旧板用双端坐标、封装、层、网名和线长区分同起点走线，不信任临时编号',()=>{
  const imported=parse(legacy);
  const ir=annotateKicadBoard(imported);
  assert.equal(ir.footprintContacts.pairs,3);
  assert.ok(ir.exportMeta.warnings.some(w=>w.includes('R25')));
  assert.equal(ir.prims.length,3);
  const parsed=parseKiCadDrcReport({coordinate_units:'mm',violations:[
    {...finding([line,pad]),severity:'warning'},finding([trace,line]),finding([line,pad],'clearance'),
  ]});
  parsed.violations=parsed.violations.filter(v=>v.severity==='error');
  const a=compareWithKiCadDrc(parsed,{ir}).footprintCopper;
  assert.equal(a.position,2);
  assert.equal(a.uuid,0);
  assert.deepEqual(a.matched.map(m=>[m.index,m.primUid]),[[1,2],[2,3]]);
  const variant=compare(ir,[finding([{...line,uuid:'new-a'},{...trace,uuid:'new-b'}])]);
  assert.equal(variant.footprintCopper.matched[0].primUid,2);
});

test('F178 旧板有歧义、同点同长、位号只部分相同或网络冲突时不强配',()=>{
  const {ir}=parse(legacy);
  const replace=(item,a,b)=>({...item,description:item.description.replace(a,b)});
  for(const pair of [[line,replace(trace,'[A]','[X]')],[line,replace(trace,'B.Cu','F.Cu')],
      [line,replace(trace,'B.Cu','XB.Cu')],[replace(line,'B.Cu','B.Cu 或 F.Cu'),trace],
      [line,replace(trace,'2.0000','-2.0000')],[replace(line,'R25','R250'),trace],[line,replace(pad,'焊盘 1','焊盘 10')],
      [line,replace(trace,'2.0000','2.0010')],[line,{...pad,pos:null}]]){
    assert.equal(compare(ir,[finding(pair)]).footprintCopper.matched.length,0);
  }
  const dup=parse(legacy.replace('end 11 10','end 12 10')).ir;
  assert.equal(compare(dup,[finding([line,trace])]).footprintCopper.ambiguous,1);
});

const tie = `(footprint Link (at 0 0) (layer F.Cu) (property Reference NT1)
  (net_tie_pad_groups "1, 2")
  (fp_poly (pts (xy -0.3 -0.15) (xy 1.3 -0.15) (xy 1.3 0.15) (xy -0.3 0.15))
    (fill yes) (layer F.Cu) (uuid bridge))
  (pad 1 smd circle (at 0 0) (size 1 1) (layers F.Cu) (net 1) (uuid one))
  (pad 2 smd circle (at 1 0) (size 1 1) (layers F.Cu) (net 2) (uuid two)))
  (segment (start 0.5 0) (end 1.6 0) (layer F.Cu) (net 2) (width 0.2) (uuid external))`;
const nc = `(footprint Jack (at 0 0) (layer F.Cu) (property Reference J301)
  (pad 4 thru_hole circle (at 0 0) (size 0.45 0.45) (drill 0.2) (layers *.Cu)
    (net "unconnected-(J301-R2-Pad4)") (pinfunction R2) (pintype passive+no_connect) (uuid ring))
  (pad 4 smd rect (at 0.775 0.5) (size 2.05 2) (layers F.Cu)
    (net "unconnected-(J301-R2-Pad4)_1") (pinfunction R2) (pintype passive+no_connect) (uuid smd)))`;
const get=(ir,id)=>ir.prims.find(p=>p.raw.uuid===id);
const inspect=(ir,a,b)=>contactReviewer(ir)(get(ir,a).uid,get(ir,b).uid);
function review(ir,pairs,violations=[]) {
  const findings=pairs.map(([a,b,props])=>({aUid:get(ir,a).uid,bUid:get(ir,b).uid,state:'contact',...props}));
  return compareWithKiCadDrc(parseKiCadDrcReport({coordinate_units:'mm',violations}),{ir,sweep:{findings}});
}

test('F179 同组两脚实际相切，外部铜同时接触两脚和同一封装铜，保留原风险',()=>{
  const {ir}=parse(tie);
  const cmp=review(ir,[['one','two'],['external','one']]);
  const [direct,outside]=cmp.contactReview.rows;
  assert.equal(direct.kind,'netTie');
  assert.equal(direct.relations[0].geometry,'touch');
  assert.deepEqual(direct.layers,[1]);
  assert.equal(outside.kind,'tieNeighbor');
  assert.equal(outside.peerNet,'B');
  assert.equal(outside.peerUid,get(ir,'two').uid);
  assert.deepEqual(outside.graphicUids,['graphic1']);
  assert.equal(outside.relations.length,3);
  assert.deepEqual(inspect(ir,'one','external'),outsideEvidence(outside));
  assert.equal(cmp.contact.onlyOurs.length,2);
  assert.equal(cmp.contact.matched,0);
  const conn=buildConnectivity(ir);
  assert.equal(conn.summary.shorts,1);
  assert.deepEqual(conn.contactReview.counts,cmp.contactReview.counts);
  function outsideEvidence({side,key,aUid,bUid,...evidence}) {return evidence;}
});

test('F179 位号、组声明、网络名称和单端接触均不能单独推导出桥外接触',()=>{
  for (const text of [
    tie.replace('1, 2','1, 1, 2'),tie.replace('1, 2','1, 2, 3'),
    tie.replace('1, 2','1, 2" "1, 2'),tie.replace('1, 2','1, 2,'),
    tie.replace('(net_tie_pad_groups "1, 2")',''),
    tie.replace('(net 2) (width','(net OTHER) (width'),
    tie.replace('start 0.5 0','start -1 0').replace('end 1.6 0','end 0.1 0'),
    tie.replace('(at 1 0)','(at 1.1 0)'),tie.replace('(layer F.Cu) (net 2)','(layer B.Cu) (net 2)'),
    tie.replace('(layer F.Cu) (uuid bridge)','(layer B.Cu) (uuid bridge)'),
    tie.replace('(layers F.Cu) (net 2)','(layers B.Cu) (net 2)'),
    tie+'(segment (start 0 0) (end 1 0) (width 0.1) (layer F.Cu) (net THIRD) (uuid intruder))',
  ]) {
    const {ir}=parse(text);
    assert.equal(inspect(ir,'one','external'),null,text);
    assert.equal(review(ir,[['one','external']]).contactReview.counts.unknown,1);
  }
});

test('F179 缺铜层表、同号多实物、重复标识或仅位号相同，不能出具桥内证据',()=>{
  for (const alter of [
    ir=>delete ir.copperLayers,
    ir=>get(ir,'two').raw.component='elsewhere',
    ir=>ir.prims.push({...get(ir,'one'),uid:99,raw:{...get(ir,'one').raw,uuid:'another'}}),
    ir=>get(ir,'external').raw.uuid='two',
    ir=>get(ir,'external').uid=get(ir,'one').uid,
    ir=>ir.reviewPolygons[0].raw.component='elsewhere',
    ir=>ir.reviewPolygons[0].raw.uuid='one',
  ]) {
    const {ir}=parse(tie);
    alter(ir);
    assert.equal(inspect(ir,'one','two'),null);
  }
});

test('F179 同脚号 NC 证据要求同封装、同功能、专有网名，通孔和贴片须实际接触',()=>{
  const {ir}=parse(nc);
  const cmp=review(ir,[['ring','smd']]);
  const r=cmp.contactReview.rows[0];
  assert.equal(r.kind,'ncPad');
  assert.equal(r.pinFunction,'R2');
  assert.deepEqual(r.layers,[1]);
  assert.equal(r.relations[0].geometry,'overlap');
  assert.deepEqual(cmp.contact.onlyOurs,['ring|smd']);
  assert.equal(buildConnectivity(ir).summary.shorts,1);
  assert.equal(buildConnectivity(ir).contactReview.counts.ncPad,1);
});

test('F179 同脚号普通网络、错功能、伪前缀、他处使用或第三个异类焊盘均留作待核',()=>{
  for (const text of [nc.replace('passive+no_connect','passive'),nc.replace('pinfunction R2','pinfunction R1'),
    nc.replace('Pad4)_1','Pad4)_0'),nc.replace('Pad4)_1','Pad4)_1foo'),nc.replace('J301-R2','J302-R2'),
    nc.replace('0.775 0.5','4 0.5'),nc.replace('pad 4 smd','pad 5 smd'),
    nc.replace('unconnected-(J301-R2-Pad4)_1','GND'),
    nc+'(segment (start 5 0) (end 6 0) (layer F.Cu) (net "unconnected-(J301-R2-Pad4)") (width 0.2) (uuid tr))',
    nc.slice(0,-1)+' (pad 4 smd rect (at 10 0) (size 1 1) (layers F.Cu) (net OTHER) (uuid third)))',
  ]) {
    const {ir}=parse(text);
    assert.equal(inspect(ir,'ring','smd'),null,text);
  }
  const {ir}=parse(nc);
  get(ir,'smd').raw.component='elsewhere';
  assert.equal(inspect(ir,'ring','smd'),null);
});

test('F179 复核清单保留缺编号的原生接触、未配对和填充待核，每条一行且不混入间距',()=>{
  const {ir}=parse(poly());
  const cmp=review(ir,[['inner','corner',{state:'unresolved',geometryState:'contact',unresolvedKind:'pour-geometry'}]],
    [finding([item('poly',10,10),item('inner',12,8)]),finding([item('',1,1)]),
      finding([item('inner',12,8),item('corner',10,10)],'clearance'),finding([], 'clearance')]);
  const reviewRows=cmp.contactReview.rows;
  assert.equal(cmp.contactReview.counts.total,cmp.contact.kicad+cmp.contact.ours-2*cmp.contact.matched);
  assert.deepEqual(reviewRows.map(r=>r.kind),['graphicUuid','unknown','pendingPour']);
  assert.equal(reviewRows[1].index,1);
  assert.deepEqual(reviewRows[2].relatedClearance,['原生记录']);
  assert.equal(cmp.contact.kicadUnpaired,1);
  assert.equal(cmp.clearance.kicad,2);
  assert.deepEqual(compare(parse(legacy).ir,[finding([line,pad])]).contactReview.rows.map(x=>x.kind),['graphicPosition']);
});

test('F179 HTML 给出局部铜形、层和位号，保留未豁免说明并转义板上文本',()=>{
  const ir=annotateKicadBoard(parse(tie.replace('NT1','"<NT1>"')));
  const html=buildHtmlReport(ir,null,buildConnectivity(ir));
  assert.match(html,/异网直接接触（2 对）/);
  assert.match(html,/无网名封装铜图形（3 对）/);
  assert.equal(html.match(/局部铜形对照/g).length,5);
  assert.match(html,/网络桥外/);
  assert.match(html,/F\.Cu/);
  assert.match(html,/所有线索均未豁免/);
  assert.match(html,/&lt;NT1&gt;/);
  assert.ok(!html.includes('<NT1>'));
  assert.ok(!html.includes('NaN'));
});

test('F179 未确认的覆铜在离线报告单列，正逆序都能找到目标，不能当成短路或消失',()=>{
  const {ir}=parse(`(zone (net 1) (layer B.Cu)
    (filled_polygon (pts (xy 0 0) (xy 5 0) (xy 5 5) (xy 0 5))))
    (footprint X (layer B.Cu) (at 3 3)
      (pad 1 smd circle (size 0.4 0.4) (at 0 0) (layers B.Cu) (net 2)))`);
  for (const board of [ir,{...ir,prims:[...ir.prims].reverse()}]) {
    const conn=buildConnectivity(board);
    assert.equal(conn.summary.shorts,0);
    assert.equal(conn.contactReview.counts.total,0);
    assert.deepEqual(conn.pourInteraction.pendingPairs,[{aUid:1,bUid:2,layers:[2]}]);
    const html=buildHtmlReport(board,null,conn);
    assert.match(html,/覆铜待核（1 对）/);
    assert.match(html,/局部铜形对照/);
    assert.match(html,/未计入短路/);
  }
});

test('F179 千点多边形在局部图仍有连续圆角描边，空心部分不填铜',()=>{
  const pts=Array.from({length:1083},(_,i)=>`(xy ${i/1083*4} 0)`).join(' ');
  const ir=annotateKicadBoard(parse(poly('none').replace('(xy 0 0)',pts)));
  const html=buildHtmlReport(ir,null,buildConnectivity(ir));
  assert.match(html,/<polygon [^>]+fill="none"[^>]+stroke-linejoin="round"/);
  assert.equal(html.match(/局部铜形对照/g).length,2);
});

test('F180 三焊盘夹具仅交换两编号，几何预期和图元身份集合不变',()=>{
  const [one,two]=target.split('|');
  assert.equal(bridgeCases.length,8);
  for(const c of bridgeCases) {
    const normal=bridgeInput(c),alt=bridgeInput({...c,swapped:true});
    assert.equal(alt.text,normal.text.replace(one,'<tmp>').replace(two,one).replace('<tmp>',two));
    assert.equal(bridgeBoard(c),normal.text);
    assert.deepEqual(alt.sweep.findings,normal.sweep.findings);
    assert.equal(normal.gapUm,alt.gapUm);
    assert.deepEqual(normal.ir.prims.map(p=>p.raw.uuid).sort(),alt.ir.prims.map(p=>p.raw.uuid).sort());
    assert.equal(normal.ir.reviewPolygons.length,1);
  }
});

test('F180 UUID 对相同但两端身份已交换时，接触和间距都拒配，原版、逆序和英寸单位仍可核对',()=>{
  for(const c of bridgeCases.filter(x=>x.delta===0.1 || x.delta===0.101)) {
    const [first,third]=target.split('|');
    const same=bridgeInput(c),foreign=bridgeInput({...c,swapped:true});
    const axis=same.expected==='contact'?'contact':'clearance';
    for (const [unit,k] of [['mm',1],['in',25.4]]) {
      const objects=[item(third,(10.6+c.delta)/k,10/k),item(first,10/k,10/k)];
      const v=finding(objects,axis==='contact'?'shorting_items':'clearance');
      const parsed=parseKiCadDrcReport({coordinate_units:unit,violations:[{...v,excluded:true},v]});
      const match=compareWithKiCadDrc(parsed,same),conflict=compareWithKiCadDrc(parsed,foreign);
      assert.equal(match[axis].matched,1);
      assert.equal(match.objectConflicts.length,0);
      assert.equal(conflict[axis].matched,0);
      assert.equal(conflict[axis].rescuedByPos,0);
      assert.equal(conflict[axis].uuidEvidenceConflicts,1);
      assert.equal(conflict.objectConflicts[0].index,1);
      assert.equal(conflict.objectConflicts[0].key,target);
      assert.equal(conflict[axis].onlyKiCad[0].key,target);
      assert.ok(conflict[axis].onlyOurs.includes(target));
    }
  }
});

test('F180 偏心焊盘使用钻孔锚点，1 微米以内的报告舍入不改变结论',()=>{
  const {ir}=parse(tie);
  const p=get(ir,'one');
  p.raw.drillCenter={x:0.23,y:0};
  const compare=x=>review(ir,[['one','two']],[finding([item('one',x,0),item('two',1,0)])]);
  assert.equal(compare(0.2309).contact.matched,1);
  assert.equal(compare(0).contact.matched,0);
  assert.equal(compare(0.232).objectConflicts.length,1);
  assert.equal(compare(undefined).contact.matched,1);
});

test('F180 桥外焊盘的复核提示覆盖已匹配与单方记录，不把走线或无声明的焊盘纳入',()=>{
  const probe=bridgeInput(bridgeCases[0]);
  const [one,two]=target.split('|');
  const row=finding([item(one,10,10),item(two,10.7,10)]);
  const run=(input,violations)=>compareWithKiCadDrc(parseKiCadDrcReport({coordinate_units:'mm',violations}),input);
  const a=run(probe,[row]),b=run(probe,[]);
  assert.deepEqual(a.bridgePadChecks.map(x=>[x.ref,x.matched]),[['NT1',true]]);
  assert.deepEqual(b.bridgePadChecks.map(x=>[x.ref,x.matched]),[['NT1',false]]);
  assert.equal(a.contactReview.counts.tieNeighbor,0);
  assert.equal(b.contactReview.counts.tieNeighbor,1);
  assert.equal(run(bridgeInput({...bridgeCases[0],declared:false}),[row]).bridgePadChecks.length,0);
  assert.equal(review(parse(tie).ir,[['one','external']]).bridgePadChecks.length,0);
});

test('F181 多网络封装铜复核不得被无关声明、第三网、同脚号异网或旧导入摘要掩盖',()=>{
  const r=annotateKicadBoard(parse(legacy));
  delete r.footprintContacts;
  const c=buildConnectivity(r,{topN:0});
  assert.equal(c.summary.multiNetGraphics,1);
  assert.deepEqual(c.multiNetGraphics[0].nets.sort(),['A','B']);
  const extra='(segment (start 0 0) (end 1 0) (width 0.1) (layer F.Cu) (net THIRD) (uuid extra))';
  for(const text of [tie+extra,tie.replace('1, 2','1, 3'),tie.replace('1, 2','2, 2')]) {
    const ir=annotateKicadBoard(parse(text));
    assert.equal(buildConnectivity(ir).summary.multiNetGraphics,1);
    assert.ok(ir.exportMeta.warnings.some(x=>x.includes('NT1')));
  }
  const dup=parse(tie).ir,first=get(dup,'one');
  dup.prims.push({...first,x:9,uid:71,raw:{...first.raw,uuid:'split'}});
  assert.equal(buildConnectivity(dup).summary.multiNetGraphics,0);
  assert.equal(inspect(dup,'one','two'),null);
  dup.prims.at(-1).net='X';
  assert.equal(buildConnectivity(dup).summary.multiNetGraphics,1);
});

test('F181 只有未确认覆铜接触时，HTML 和工作台先显示待核，短路数保留为零',()=>{
  const ir=annotateKicadBoard(parse(`(zone (net 1) (layer B.Cu)
    (filled_polygon (pts (xy 0 0) (xy 5 0) (xy 5 5) (xy 0 5))))
    (footprint X (layer B.Cu) (at 3 3)
      (pad 1 smd circle (size 0.4 0.4) (at 0 0) (layers B.Cu) (net 2)))`));
  const conn=buildConnectivity(ir,{topN:0});
  assert.equal(conn.summary.shorts,0);
  assert.equal(conn.summary.pendingPourContacts,1);
  const html=buildHtmlReport(ir,null,conn);
  assert.ok(html.indexOf('制造铜层待复核')>=0 && html.indexOf('制造铜层待复核')<html.indexOf('class="svgbox"'));
  const model=buildViewModel({ir,conn});
  assert.match(model.conn.contactWarnings[0],/待核覆铜接触.*Gerber/);
  assert.equal(model.conn.summary.pendingPourContacts,1);
});

test('F181 回归单列新增待核接触，旧报告的缺失不能当成零，遗留问题仍提示',()=>{
  const v={project:'P',items:[]};
  const c=(p,g)=>({project:'P',summary:{shorts:0,openNets:0,floating:0,components:1,
    pendingPourContacts:p,multiNetGraphics:g}});
  const diff=(a,b)=>regress(v,v,a,b,{requireConn:true});
  assert.equal(diff(c(0,0),c(1,0)).verdict,'fail');
  assert.equal(diff(c(0,0),c(0,1)).verdict,'fail');
  const equal=diff(c(1,0),c(1,0));
  assert.equal(equal.verdict,'pass');
  assert.ok(equal.warnings.some(x=>x.includes('待核覆铜')));
  assert.equal(diff(c(1,0),c(0,0)).verdict,'pass');
  const missing=diff(c(1,0),c(undefined,0));
  assert.equal(missing.verdict,'incomplete');
  assert.deepEqual(missing.scope.missing,['pendingPourContacts']);
  assert.equal(diff(c(0,1),c(0)).verdict,'incomplete');
  const legacy={...c(undefined,0),pourInteraction:{uncertain:1}};
  assert.equal(diff(c(0,0),legacy).verdict,'fail');
  assert.throws(()=>diff(c(0,0),c(0,'0')),/multiNetGraphics/);
  assert.throws(()=>diff(c(0,0),{...c(0,0),multiNetGraphics:[{}]}),/multiNetGraphics/);
  assert.throws(()=>diff(c(0,0),{...c(1,0),pourInteraction:{uncertain:0}}),/pendingPourContacts/);
});

const islandFixture = `(zone (net 2) (layers F.Cu B.Cu) (uuid zone-b)
  (filled_polygon (layer F.Cu) (pts (xy 0 0) (xy 4 0) (xy 4 4) (xy 0 4)))
  (filled_polygon (layer B.Cu) (pts (xy 6 0) (xy 9 0) (xy 9 4) (xy 6 4))))
  (footprint J (layer F.Cu) (at 2 2)
    (pad 1 thru_hole rect (at 0 0) (size 1 1) (drill 0.3) (layers "*.Cu") (net 2) (uuid j1)))`;
const islandRecord = {type:'isolated_copper',severity:'warning',items:[{uuid:'zone-b'}]};
function checkIsland(ir,violations=[islandRecord],conn=buildConnectivity(ir)) {
  return compareWithKiCadDrc(parseKiCadDrcReport({coordinate_units:'mm',violations}),{ir,conn});
}

test('F182 同区双层，仅底层孤立，原生警告按区关联，保留断网、悬空和间距',()=>{
  const {ir} = parse(islandFixture);
  const conn = buildConnectivity(ir);
  const [open] = conn.opens;
  assert.equal(conn.summary.openNets,1);
  assert.equal(conn.summary.floating,1);
  assert.equal(open.gap.gapMm,3.5);
  assert.match(open.islandNote,/1 块孤立覆铜/);
  assert.match(buildHtmlReport(ir,null,conn),/1 块孤立覆铜/);
  assert.equal(buildViewModel({ir,conn}).conn.opens[0].islandNote,open.islandNote);
  const cmp = checkIsland(ir,[{...islandRecord,excluded:true},islandRecord],conn);
  assert.deepEqual(cmp.isolatedCopper,{reported:1,unlocated:0,candidates:[
    {index:1,uuid:'zone-b',net:'B',uid:2,layers:[2],zoneParts:2},
  ]});
  assert.deepEqual(cmp.unconnected.onlyOurs,['B']);
  assert.equal(cmp.unconnected.kicadItems,0);
  assert.equal(cmp.outOfScope.isolated_copper,2);
  assert.equal(cmp.contact.matched,0);
  assert.equal(cmp.clearance.matched,0);
});

test('F182 多候选、警告重复、无位置依据的层冲突和缺明细均不得猜测原生归属',()=>{
  const {ir}=parse(islandFixture);
  for (const records of [[islandRecord,islandRecord],...[{layer:'F.Cu'},{layer:'x'},{items:[]},
    {items:[{uuid:'zone-b'},{uuid:'j1'}]},{items:[{uuid:'j1'}]},{items:[{uuid:'0'}]}]
    .map(fields=>[{...islandRecord,...fields}])]) {
    const evidence=checkIsland(ir,records).isolatedCopper;
    assert.equal(evidence.unlocated,records.length);
    assert.deepEqual(evidence.candidates,[]);
  }
  assert.equal(checkIsland(ir,[{...islandRecord,layer:'B.Cu'}]).isolatedCopper.candidates.length,1);
  assert.equal(checkIsland(ir,[{...islandRecord,severity:'exclusion'}]).isolatedCopper.reported,0);
  assert.equal(checkIsland(ir,undefined,buildConnectivity(ir,{topN:0})).isolatedCopper.unlocated,1);
  const far = parse(islandFixture.replace('(at 2 2)','(at 22 22)')).ir;
  assert.equal(buildConnectivity(far).opens[0].isolatedFills.length,2);
  assert.equal(checkIsland(far).isolatedCopper.unlocated,1);
});

test('F182 仅报实填铜，同网另有断开的焊盘或主连通体混网时不作整网归因',()=>{
  const pad = net=>`(footprint P (layer F.Cu) (at ${net===1?'3 3':'22 2'})
    (pad 2 smd rect (at 0 0) (size 1 1) (layers F.Cu) (net ${net}) (uuid j2)))`;
  for (const net of [1,2]) {
    const {ir}=parse(islandFixture+pad(net));
    const conn=buildConnectivity(ir);
    assert.equal(conn.opens[0].islandNote,undefined);
    assert.equal(conn.opens[0].isolatedFills.length,1);
    assert.equal(conn.opens[0].parts,net===1?2:3);
  }
  for (const source of ['outline','unknown']) {
    const {ir}=parse(islandFixture);
    ir.prims[1].geometrySource=source;
    assert.equal(buildConnectivity(ir).opens[0].isolatedFills,undefined);
    assert.equal(checkIsland(ir).isolatedCopper.unlocated,1);
  }
});

test('F182 一条区 UUID 映射到多网或非区对象时，不取最后出现的网络',()=>{
  for (const change of [{net:'A'},{kind:'pad',x:2,y:2},{raw:{from:'other',uuid:'zone-b'}}]) {
    const {ir}=parse(islandFixture);
    const conn=buildConnectivity(ir);
    Object.assign(ir.prims[0],change);
    assert.equal(checkIsland(ir,undefined,conn).isolatedCopper.unlocated,1);
  }
});

test('F183 长封装铜的局部小图聚焦焊盘，互换对象后取景不变，毫米标尺与视窗一致',()=>{
  const {ir}=parse(poly().replace('4 0','270 0').replace('4 4','270 4'));
  const [art]=ir.reviewPolygons, pad=get(ir,'corner');
  const images=[contactSvg(ir,art,pad),contactSvg(ir,pad,art)];
  const view=svg=>svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.deepEqual(view(images[0]),view(images[1]));
  for (const svg of images) {
    assert.match(svg,/局部放大/);
    const [x,y,w,h]=view(svg);
    assert.ok(pad.x>x && pad.x<x+w && pad.y>y && pad.y<y+h);
    assert.ok(pad.shapeMm[1]*166/w>38);
    const barPixels=Number(svg.match(/m0 -3h([\d.e+-]+)/)[1]);
    const barMm=Number(svg.match(/>([\d.e+-]+) mm<\/text>/)[1]);
    assert.ok(Math.abs(barPixels*w/166-barMm)<1e-9);
    assert.ok(Math.abs(w/166-h/92)<1e-9);
    assert.match(svg,/<polygon points="10,10 10,-260 14,-260 14,10"/);
  }
});

test('F183 同尺度保留全貌和标尺，预算不足不画残图，负坐标不裁掉接触对象',()=>{
  const {ir}=parse(poly().replace('(at 10 10 90)','(at -10 -10 90)'));
  const [art]=ir.reviewPolygons;
  const pad=get(ir,'corner'), other=get(ir,'inner');
  const svg=contactSvg(ir,pad,other);
  assert.match(svg,/全貌/);
  assert.match(svg,/ mm<\/text>/);
  assert.doesNotMatch(svg,/NaN|Infinity/);
  const [x,y,w,h]=svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  for (const p of [pad,other]) assert.ok(x<p.x && x+w>p.x && y<p.y && y+h>p.y);
  assert.equal(contactSvg(ir,art,pad,[],2),'');
});

test('F184 无网名焊盘与封装铜相接时保留编号、层和封装值，空网名不等于零风险',()=>{
  const ir=annotateKicadBoard(parse(poly().replace('(property Reference X1)','(property Reference X1) (property Value "<桥&1>")')));
  const conn=buildConnectivity(ir,{topN:0});
  assert.equal(conn.summary.shorts,0);
  assert.equal(conn.summary.multiNetGraphics,0);
  assert.equal(conn.summary.unnamedPadContacts,3);
  assert.deepEqual(conn.unnamedPadContacts.map(p=>p.pad).sort(),['1','2','3']);
  assert.ok(conn.unnamedPadContacts.every(p=>p.value==='<桥&1>' && p.padRef==='X1' && p.layer===1));
  const html=buildHtmlReport(ir,null,conn);
  assert.match(html,/有脚号的无网名焊盘接触 3 对/);
  assert.match(html,/封装值 &lt;桥&amp;1&gt;/);
  assert.ok(!html.includes('<桥&1>'));
  assert.match(buildViewModel({ir,conn}).conn.contactWarnings[0],/X1\.1/);
  assert.equal(compare(ir,[]).footprintCopper.graphics[0].value,'<桥&1>');
});

test('F184 无脚号焊盘只保留几何证据，有网名焊盘不混入，无网名风险不能沿用旧摘要',()=>{
  const ir=annotateKicadBoard(parse(poly()));
  ir.prims[0].padNumber='';
  ir.prims[1].net='A';
  ir.prims[2].padNumber=' ';
  const c=buildConnectivity(ir);
  assert.equal(ir.footprintContacts.pairs,3);
  assert.equal(c.summary.unnamedPadContacts,0);
  assert.deepEqual(c.unnamedPadContacts,[]);
  ir.prims[2].padNumber='0';
  const after=buildConnectivity(ir);
  assert.equal(after.summary.unnamedPadContacts,1);
  assert.equal(after.unnamedPadContacts[0].pad,'0');
  const v={project:ir.project,items:[]};
  const change=regress(v,v,c,after,{requireConn:true});
  assert.equal(change.verdict,'fail');
  assert.deepEqual(change.connDiff.unnamedPadContacts,{before:0,after:1});
  delete c.unnamedPadContacts;
  delete c.summary.unnamedPadContacts;
  assert.equal(regress(v,v,c,after,{requireConn:true}).verdict,'incomplete');
  after.summary.unnamedPadContacts=0;
  assert.throws(()=>regress(v,v,c,after),/unnamedPadContacts/);
});

const bridgePad = (x=0.7,y=1.5)=>tie.split('(segment')[0]+`
  (footprint Load (layer F.Cu) (at ${x} 0) (property Reference R6)
    (pad 1 smd rect (at 0 0) (size 1 ${y}) (layers F.Cu) (net 2) (uuid outside)))`;

test('F185 两个焊盘在桥接图形以外有可复算公共点，位置和原判词互相独立',()=>{
  const ir=annotateKicadBoard(parse(bridgePad()));
  const outside=inspect(ir,'one','outside'),pt=outside.outsideGraphic;
  assert.equal(outside.kind,'tieNeighbor');
  assert.deepEqual(pt,inspect(ir,'outside','one').outsideGraphic);
  assert.equal(pt.layer,1);
  assert.ok(pt.marginMm>0);
  assert.ok(Math.hypot(pt.x,pt.y)+pt.marginMm<=0.5);
  assert.ok(Math.abs(pt.x-0.7)+pt.marginMm<=0.5 && Math.abs(pt.y)+pt.marginMm<=0.75);
  assert.ok(Math.abs(pt.y)>=0.15+pt.marginMm);
  assert.equal(inspect(ir,'one','two').outsideGraphic,undefined);
  const raw=finding([item('one',0,0),item('outside',0.7,0)]);
  for(const violations of [[raw],[]]){
    const c=review(ir,[['outside','one']],violations);
    assert.equal(c.contact.matched,violations.length);
    assert.equal(c.contactReview.counts.total,1-violations.length);
    assert.deepEqual(c.bridgePadChecks[0].outsideGraphic,pt);
    if (!violations.length) assert.deepEqual(c.contactReview.rows[0].outsideGraphic,pt);
  }
  const conn=buildConnectivity(ir);
  assert.equal(conn.summary.shorts,1);
  assert.equal(buildViewModel({ir,conn}).conn.outsideGraphic,1);
  const html=buildHtmlReport(ir,null,conn);
  assert.ok(html.includes('桥接图形外的公共铜取样点'));
  assert.match(html,/局部铜形对照"[^>]+max-width:none/);
  assert.ok(html.includes('取样点 ('+pt.x+','+pt.y+') mm'));
});

test('F185 相切、覆盖、误差界和带孔结构不给出桥外点，同层其他图形也要避开',()=>{
  for(const text of [bridgePad(1),bridgePad(0.7,0.1),
    bridgePad().replace('(fill yes)','(fill yes) (stroke (width 1) (type solid))'),
    bridgePad().replace('(pad 1 smd circle','(fp_line (start 0 0) (end 1 0) (width 1.2) (layer F.Cu) (uuid cover)) (pad 1 smd circle')]){
    const e=inspect(parse(text).ir,'one','outside');
    assert.equal(e.kind,'tieNeighbor');
    assert.equal(e.outsideGraphic,undefined);
  }
  for(const attr of [{approxErrMm:1},{approxErrMm:null},{padType:'thru_hole'}]){
    const {ir}=parse(bridgePad());
    Object.assign(get(ir,'outside'),attr);
    assert.equal(inspect(ir,'one','outside').outsideGraphic,undefined);
  }
  const otherLayer=bridgePad().replace('(pad 1 smd circle','(fp_line (start 0 0) (end 1 0) (width 1.2) (layer B.Cu) (uuid lower)) (pad 1 smd circle');
  assert.ok(inspect(parse(otherLayer).ir,'one','outside').outsideGraphic);
});

test('F185 取样点不接受非数值和框外坐标，缺少见证点也保留接触',()=>{
  const {ir}=parse(bridgePad());
  for(const p of [{x:'0" onload="bad',y:0},{x:20,y:0},{x:NaN,y:0}]){
    const image=contactSvg(ir,get(ir,'one'),get(ir,'outside'),[],2600,p);
    assert.doesNotMatch(image,/onload|取样点|NaN/);
    assert.match(image,/局部铜形对照/);
  }
  const c=review(parse(bridgePad(1)).ir,[['one','outside']]);
  assert.equal(c.bridgePadChecks[0].outsideGraphic,undefined);
  assert.equal(c.contact.onlyOurs.length,1);
});

function exclusionExample({ entries=[], violations=[], ir=parse(bridgePad()).ir, copies=1 }) {
  const pair={aUid:get(ir,'one').uid, bUid:get(ir,'outside').uid, state:'contact'};
  const parsed=parseKiCadDrcReport({coordinate_units:'mm', violations});
  const sweep={findings:Array(copies).fill(pair)};
  return compareWithKiCadDrc(parsed,{ir,sweep,contactSettings:{entries}});
}
const excludedPair={...finding([item('outside',0.7,0),item('one',0,0)]),excluded:true};

test('F189 报告明确排除接触，仍保留单方判词、桥外证据及原始报告索引',()=>{
  const other={...finding([item('one',0,0),item('outside',0.7,0)],'clearance'),excluded:true};
  const c=exclusionExample({violations:[other,excludedPair,{...excludedPair,excluded:false,severity:'exclusion'}]});
  assert.equal(c.excludedViolations,3);
  assert.equal(c.contact.matched,0);
  assert.deepEqual(c.contact.onlyOurs,['one|outside']);
  assert.equal(c.contactReview.counts.tieNeighbor,1);
  assert.ok(c.bridgePadChecks[0].outsideGraphic);
  const e=c.contactExclusions;
  assert.equal(e.reported,2);
  assert.equal(e.unlocated,0);
  assert.equal(e.rows.length,1);
  assert.deepEqual(e.rows[0].report.map(v=>[v.index,v.excluded]),[[1,true],[2,true]]);
  assert.deepEqual(e.rows[0].project,[]);
});

test('F189 接触排除、阻焊桥排除与实际警告分开读，工程存过同一对不能代替本次标记',()=>{
  const short='shorting_items|-1132|2241|one|outside';
  const mask='solder_mask_bridge|7|8|outside|one';
  const entries=['clearance|3|4|one|outside',mask,[short,'manual']];
  const c=exclusionExample({entries});
  assert.equal(c.contactExclusions.reported,0);
  assert.equal(c.contact.onlyOurs.length,1);
  const [row]=c.contactExclusions.rows;
  assert.equal(row.key,'one|outside');
  assert.deepEqual(row.project,[{index:2,type:'shorting_items',positionNm:[-1132,2241]}]);
  assert.deepEqual(row.mask,[{index:1,type:'solder_mask_bridge',positionNm:[7,8]}]);
  assert.deepEqual(row.report,[]);
  const both=exclusionExample({entries,violations:[excludedPair,{...excludedPair,excluded:false}]});
  assert.equal(both.contact.matched,1);
  assert.equal(both.contactReview.counts.total,0);
  assert.deepEqual(both.contactExclusions.rows[0].report.map(v=>v.excluded),[true,false]);
  assert.deepEqual(exclusionExample({entries:[mask]}).contactExclusions.rows[0].project,[]);
});

test('F189 旧位置、异层、重复 UUID 和多个扫描候选拒绝关联，坏格式不能伪装成空排除清单',()=>{
  const bad=[null,{},['shorting_items|1|1|one|outside',42],'shorting_items|bad|0|one|outside',
    'shorting_items|1|0|one|one','shorting_items|0|2|one|outside|more','not-a-record'];
  assert.equal(exclusionExample({entries:bad}).contactExclusions.unparsed,bad.length);
  const violations=[{...excludedPair,layer:'B.Cu'},
    {...excludedPair,items:[item('one',0.7,0),item('outside',0,0)]},
    {...excludedPair,items:[item('one',0,0)]},{...excludedPair,layer:'Bogus'}];
  const c=exclusionExample({violations});
  assert.equal(c.contactExclusions.unlocated,violations.length);
  assert.deepEqual(c.contactExclusions.rows,[]);
  const ir=parse(bridgePad()).ir;
  ir.prims.push({...get(ir,'one'),uid:99999});
  for(const change of [{ir},{copies:2}]){
    const e=exclusionExample({...change,violations:[excludedPair],entries:['shorting_items|1|2|one|outside']}).contactExclusions;
    assert.equal(e.unlocated,1);
    assert.deepEqual(e.rows,[]);
  }
});

const parityExample = (records, ir=parse(bridgePad()).ir, pending=true) => {
  const p=parseKiCadDrcReport({coordinate_units:'mm',violations:[],schematic_parity:records});
  const findings=pending ? [{aUid:get(ir,'one').uid,bUid:get(ir,'outside').uid,
    state:'unresolved',geometryState:'contact',unresolvedKind:'pour-geometry'}] : [];
  return compareWithKiCadDrc(p,{ir,sweep:{findings}});
};
const parityConflict = {type:'net_conflict',severity:'warning',description:'net mismatch',
  items:[item('outside',0.7,0)]};

test('F190 原理图网络冲突与待核铜形分别计数，重填消除接触后仍能定位同一焊盘',()=>{
  const records=[{...parityConflict,type:'footprint_symbol_mismatch'},parityConflict,{...parityConflict,excluded:true}];
  const ir=parse(bridgePad()).ir;
  const c=parityExample(records,ir);
  assert.deepEqual(c.pendingPour[0].schematicConflicts,[1]);
  assert.deepEqual(c.contactReview.rows[0].schematicConflicts,[1]);
  assert.equal(c.contactReview.counts.pendingPour,1);
  const p=c.schematicParity;
  assert.equal(p.reported,3);
  assert.equal(p.excluded,1);
  assert.equal(p.netConflicts,1);
  assert.equal(p.unlocated,0);
  assert.deepEqual(p.byType,{net_conflict:1,footprint_symbol_mismatch:1});
  assert.deepEqual(p.rows[0].relatedKeys,['one|outside']);
  assert.equal(p.excludedRows.length,1);
  assert.equal(p.excludedRows[0].index,2);
  assert.equal(p.excludedRows[0].pad,undefined);
  assert.equal(p.rows[0].pad.uuid,'outside');
  assert.equal(p.rows[0].pad.pin,'1');
  assert.equal(p.rows[0].index,1);
  assert.equal(p.rows[0].description,'net mismatch');
  const after=parityExample(records,ir,false);
  assert.equal(after.contactReview.counts.total,0);
  assert.deepEqual(after.schematicParity.rows[0].pad,p.rows[0].pad);
  assert.deepEqual(after.schematicParity.rows[0].relatedKeys,[]);
});

test('F190 原理图冲突缺少唯一锚点或层矛盾时保留原判词，不猜测引脚',()=>{
  const choices=[{layer:'B.Cu'}, {layer:'unknown'}, {items:[item('outside',3,4)]},
    {items:[{uuid:'outside'}]}, {items:[item('missing',0.7,0)]},
    {items:[item('outside',0.7,0),item('one',0,0)]}, {items:[]}];
  const c=parityExample(choices.map(change=>({...parityConflict,...change})));
  assert.equal(c.schematicParity.netConflicts,choices.length);
  assert.equal(c.schematicParity.unlocated,choices.length);
  assert.ok(c.schematicParity.rows.every(r=>!r.pad));
  assert.ok(!c.contactReview.rows[0].schematicConflicts);
  assert.ok(!c.pendingPour[0].schematicConflicts);
  const ir=parse(bridgePad()).ir;
  ir.prims.push({...get(ir,'outside'),uid:999});
  assert.equal(parityExample([parityConflict],ir).schematicParity.unlocated,1);
});

test('F190 同一桥外接触已严格匹配也要提示网络冲突，英寸按报告单位换算',()=>{
  const ir=parse(bridgePad()).ir;
  const inv=1/25.4;
  const parsed=parseKiCadDrcReport({coordinate_units:'in',
    violations:[finding([item('outside',0.7*inv,0),item('one',0,0)])],
    schematic_parity:[{...parityConflict,items:[item('outside',0.7*inv,0)]}]});
  const findings=[{aUid:get(ir,'one').uid,bUid:get(ir,'outside').uid,state:'contact'}];
  const c=compareWithKiCadDrc(parsed,{ir,sweep:{findings}});
  assert.equal(c.contact.matched,1);
  assert.equal(c.contactReview.counts.total,0);
  assert.deepEqual(c.bridgePadChecks[0].schematicConflicts,[0]);
  assert.equal(c.schematicParity.unlocated,0);
  assert.deepEqual(c.schematicParity.rows[0].relatedKeys,['one|outside']);
});

const splitPad=`(footprint Header (layer F.Cu) (at 10 10) (property Reference U9)
  (pad 3 smd custom (at 0 0) (size 0.01 0.01) (layers F.Cu) (net 1 A) (uuid island)
    (options (anchor circle))
    (primitives (gr_rect (start 0.02 -0.5)(end 1 0.5)(width 0)(fill yes)))))`;
const reconnect=`(segment (start 10 10)(end 10.4 10)(width 0.1)(layer F.Cu)(net 1)(uuid tie))`;

test('F193 同一自定义焊盘的分离铜块不共用电气节点，报告保留原始图元和真实间隙',()=>{
  const {ir}=parse(splitPad);
  const c=buildConnectivity(ir,{full:true}), [r]=c.splitPads;
  assert.deepEqual([c.summary.prims,c.summary.realized,c.summary.components,c.summary.splitPads,c.summary.openNets],[1,1,2,1,1]);
  assert.deepEqual([r.ref,r.pin,r.net,r.gapMm,r.boardComponents],['U9','3','A',0.015,[0,1]]);
  assert.deepEqual(r.pieces.map(x=>[x.indices,x.component]),[[[0],0],[[1],1]]);
  assert.deepEqual(c.components.map(g=>g.uids),[[r.uid],[r.uid]]);
  const [o]=c.opens;
  assert.deepEqual([o.prims,o.parts,o.gap.gapMm,o.gap.fix,o.gap.mechanism],[1,2,0.015,null,'split-pad']);
  assert.equal(splitRecords(ir,c).records[0].padGroups,2);
  const html=buildHtmlReport(ir,null,c);
  assert.match(html,/U9\.3/);
  assert.match(html,/局部铜形对照/);
  assert.match(html,/整板仍分成 2 块/);
  assert.match(buildViewModel({ir,conn:c}).conn.contactWarnings[0],/1 个在已建模的整板铜上仍分离/);
  assert.deepEqual(buildConnectivity(ir,{topN:0}).splitPads,c.splitPads);
});

test('F193 外部走线使铜块重新连通，不豁免焊盘告警，不重复统计接触，删线可检出',()=>{
  const {ir}=parse(splitPad+reconnect);
  const c=buildConnectivity(ir,{full:true});
  assert.deepEqual([c.summary.splitPads,c.summary.openNets,c.summary.contactPairs,c.summary.shorts],[1,0,1,0]);
  assert.deepEqual(c.splitPads[0].boardComponents,[0]);
  assert.deepEqual([c.components[0].size,c.components[0].kinds.pad,c.components[0].uids.length],[2,1,2]);
  assert.equal(splitRecords(ir,c).records.length,0);
  assert.match(buildHtmlReport(ir,null,c),/经板上其他铜相连/);
  const before=connectionSignature(ir);
  ir.prims=ir.prims.filter(p=>p.kind==='pad');
  const diff=diffSignature(before,connectionSignature(ir));
  assert.equal(diff.unchanged,false);
  assert.equal(diff.lostConnections.length,1);
  assert.deepEqual(diff.lostConnections[0].terminals,[String(ir.prims[0].uid),ir.prims[0].uid+'@1']);
});

test('F193 焊盘内部连接按几何传递，反序、相切、近接和多块不相交分别核对',()=>{
  const within=splitPad.replace('(primitives','(primitives (gr_line (start 0 0) (end 0.4 0) (width 0.1))');
  const {ir}=parse(within);
  assert.equal(buildConnectivity(ir).summary.splitPads,0);
  ir.prims[0].partsAbsMm.reverse();
  assert.equal(buildConnectivity(ir).summary.splitPads,0);
  for(const [x,n] of [[0.005,0],[0.0050005,0],[0.005002,1]]) {
    assert.equal(buildConnectivity(parse(splitPad.replace('0.02 ',x+' ')).ir).summary.splitPads,n);
  }
  const many=parse(splitPad.replace('(primitives','(primitives (gr_rect (start -2 -1)(end -1 1)(width 0)(fill yes))')).ir;
  const [p]=buildConnectivity(many).splitPads;
  assert.deepEqual([p.gapMm,p.pieces.length,p.boardComponents.length],[0.015,3,3]);
});

test('F193 无网焊盘的两块铜各接不同网不会凭空桥接，两块同时碰同一异网只算一对',()=>{
  const ir=parse(splitPad.replace('(net 1 A)','')+
    '(segment (start 9 10)(end 10 10)(width 0.01)(layer F.Cu)(net 1)(uuid left))'+
    '(segment (start 10.2 10)(end 11.3 10)(width 0.1)(layer F.Cu)(net 2)(uuid right))').ir;
  const a=buildConnectivity(ir);
  assert.deepEqual([a.summary.shorts,a.summary.components,a.summary.contactPairs],[0,2,2]);
  const b=buildConnectivity(parse(splitPad+reconnect.replace('(net 1)','(net 2)')).ir);
  assert.deepEqual([b.summary.shorts,b.summary.contactPairs,b.contactReview.rows.length],[1,1,1]);
});

test('F193 原生焊盘告警按唯一 UUID、位置、层、单位和排除状态挂接，保留未关联判词',()=>{
  const {ir}=parse(splitPad);
  const row=(x=10,y=10)=>({...finding([item('island',x,y)],'padstack_invalid'),layer:'F.Cu'});
  const review=(violations,unit='mm')=>compareWithKiCadDrc(
    parseKiCadDrcReport({coordinate_units:unit,violations}),{ir,conn:buildConnectivity(ir)}).padstack;
  const yes=review([{...row(),excluded:true},row(),{...row(),severity:'exclusion'}]);
  assert.deepEqual([yes.reported,yes.linked,yes.rows[0].index,yes.unlocated.length,yes.excluded.length],[1,1,1,0,2]);
  assert.equal(review([row(10/25.4,10/25.4)],'in').linked,1);
  for(const bad of [row(10.02),{...row(),layer:'B.Cu'},{...row(),layer:'bad'},
    {...row(),items:[item('island',null,10)]},{...row(),items:[item('unknown',10,10)]},
    {...row(),items:[item('island',10,10),item('other',10,10)]}]) {
    const r=review([bad]);
    assert.deepEqual([r.linked,r.rows[0].index,r.unlocated.length],[0,null,1]);
  }
  assert.equal(review([row(),row()]).unlocated.length,2);
  ir.prims.push({...ir.prims[0],uid:88});
  assert.equal(review([row()]).linked,0);
});

test('F193 新增分离焊盘时回归失败，旧报告未覆盖时不可据零放行',()=>{
  const {ir}=parse(splitPad+reconnect), after=buildConnectivity(ir);
  const before=buildConnectivity(parse(splitPad.replace('0.02 ','0.005 ')+reconnect).ir);
  const v={project:ir.project,items:[]};
  const diff=()=>regress(v,v,before,after,{requireConn:true});
  assert.equal(diff().verdict,'fail');
  assert.deepEqual(diff().connDiff.splitPads,{before:0,after:1});
  delete before.splitPads;
  delete before.summary.splitPads;
  assert.equal(diff().verdict,'incomplete');
  after.summary.splitPads=0;
  assert.throws(diff,/splitPads/);
});

test('F196 同号端子只接受完整、独立、相交的本组铜形，保留原短路和每对证据',()=>{
  const pad=nc.replace('(pad 4 smd',`(pad 4 thru_hole circle (at 0 1) (size 0.45 0.45) (drill 0.2) (layers *.Cu)
    (net "unconnected-(J301-R2-Pad4)_2") (pinfunction R2) (pintype passive+no_connect) (uuid second))
  (pad 4 smd`);
  const calc=s=>buildConnectivity(parse(s).ir,{topN:0});
  const c=calc(pad);
  assert.equal(c.summary.shorts,1);
  assert.deepEqual(c.shorts,[]);
  assert.equal(c.contactReview.counts.ncPad,2);
  const [t]=c.contactReview.terminals;
  assert.deepEqual([t.ref,t.pin,t.pinFunction,t.pairs,t.uuids,t.decision],
    ['J301','4','R2',2,['ring','second','smd'],undefined]);
  for (const s of [
    pad.replace('at 0 1','at 0 5'),
    pad+'(segment (start 0 0) (end 3 0) (width 0.15) (net 2) (layer F.Cu) (uuid extra))',
    pad+'(segment (start 0 0) (end 3 0) (width 0.15) (layer F.Cu) (uuid extra))',
    pad.replace('(pad 4 smd','(fp_line (start 0 0) (end 0 1) (layer F.Cu) (width 0.1) (uuid extra)) (pad 4 smd'),
    nc.replace('at 0.775 0.5','at 1.25 0'),
  ]) assert.deepEqual(calc(s).contactReview.terminals??[],[]);
});
