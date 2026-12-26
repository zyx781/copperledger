import {test} from 'node:test';
import assert from 'node:assert/strict';
import {kicadPcbToIr} from '../src/ir/kicadpcb.js';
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
