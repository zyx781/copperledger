import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import { capsule, circle, poly, realizePrim, region, regionContainsPoint, shapeDist } from '../src/verdict/shapes.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { sweepClearance } from '../src/verdict/sweep.js';
import { classifyRings } from '../src/ir/pcbdoc.js';

const rect = (x0, y0, x1, y1) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

test('环分类：一个外壳里的小环是洞，不是独立铜岛（F22）', () => {
  const shell = classifyRings([rect(-10, -10, 10, 10), rect(-2, -2, 2, 2), rect(5, 5, 7, 7)]);
  assert.equal(shell.length, 1);
  assert.equal(shell[0].holes.length, 2);
});

test('环分类：互不包含的环是多个独立铜岛', () => {
  const shell = classifyRings([rect(-10, -10, -5, -5), rect(5, 5, 10, 10)]);
  assert.equal(shell.length, 2);
  assert.equal(shell[0].holes.length, 0);
  assert.equal(shell[1].holes.length, 0);
});

test('环分类：带洞的铜岛与独立铜岛混合时，洞归属最小外壳', () => {
  const outer = rect(-10, -10, 10, 10);
  const island = rect(20, 20, 30, 30);
  const islandHole = rect(22, 22, 24, 24);
  const outerHole = rect(-2, -2, 2, 2);
  const shells = classifyRings([outer, island, islandHole, outerHole]);
  assert.equal(shells.length, 2);
  const big = shells.find((s) => s.shell === outer);
  const small = shells.find((s) => s.shell === island);
  assert.deepEqual(big.holes, [outerHole]);
  assert.deepEqual(small.holes, [islandHole]);
});

test('区域：洞里的点不是铜，外壳里的点是铜', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-2, -2, 2, 2)]);
  assert.equal(regionContainsPoint(r, { x: 8, y: 8 }), true);
  assert.equal(regionContainsPoint(r, { x: 0, y: 0 }), false, '洞里的点必须判成没有铜');
  assert.equal(regionContainsPoint(r, { x: 20, y: 0 }), false);
});

test('区域间距：焊盘落在外壳内的洞里 → 正间距 = 到洞边界的距离', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  // 圆心在洞中心，半径 1 → 到洞边界 3 − 1 = 2
  const d = shapeDist(r, circle({ x: 0, y: 0 }, 1));
  assert.ok(Math.abs(d - 2) < 1e-6, `期望 2，实际 ${d}`);
});

test('区域间距：焊盘压在铜上（不在任何洞里）→ ≤0', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const d = shapeDist(r, circle({ x: 7, y: 7 }, 1));
  assert.ok(d <= 0, `期望 ≤0，实际 ${d}`);
});

test('区域间距：完全在外壳外 → 正间距等于到外壳边界的距离', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const d = shapeDist(r, circle({ x: 15, y: 0 }, 1));
  assert.ok(Math.abs(d - 4) < 1e-6, `期望 4，实际 ${d}`);
});

test('区域间距：跨越洞边界（一半在铜一半在洞）→ ≤0，不能算成"在反焊盘里"', () => {
  const r = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const d = shapeDist(r, circle({ x: 3, y: 0 }, 1)); // 正好骑在洞边界上
  assert.ok(d <= 0, `期望 ≤0，实际 ${d}`);
});

test('回归：把洞当铜填上会得到完全相反的结论（这正是 F22 修掉的错）', () => {
  const withHole = region([rect(-10, -10, 10, 10)], [rect(-3, -3, 3, 3)]);
  const wrong = poly(rect(-10, -10, 10, 10)); // 洞被填实
  const p = circle({ x: 0, y: 0 }, 1);
  assert.ok(shapeDist(withHole, p) > 0);
  assert.ok(shapeDist(wrong, p) <= 0);
});

test('实化：有洞的覆铜实化成 region，没洞的仍是单多边形', () => {
  const base = { id: 'p1', net: 'GND', layerIds: [1], locked: false };
  const a = realizePrim({ ...base, kind: 'pour', poly: rect(-10, -10, 10, 10), holes: [rect(-1, -1, 1, 1)] }, [1, 2]);
  assert.equal(a.shapes[0].type, 'region');
  const b = realizePrim({ ...base, kind: 'pour', poly: rect(-10, -10, 10, 10) }, [1, 2]);
  assert.equal(b.shapes[0].type, 'poly');
});
const notch206=[[-5,-5],[5,-5],[5,5],[1,5],[1,-2],[-1,-2],[-1,5],[-5,5]].map(([x,y])=>({x,y}));
const dense206=pts=>pts.flatMap((a,i)=>Array.from({length:32},(_,j)=>{
  const b=pts[(i+1)%pts.length];
  return {x:a.x+(b.x-a.x)*j/32,y:a.y+(b.y-a.y)*j/32};
}));

test('F206 凹洞两侧的端点都在洞内，胶囊中段或多边形边横穿铜时仍须报接触',()=>{
  const outside=rect(-9,-9,9,9);
  for (const h of [notch206,dense206(notch206)]) {
    const r=region([outside],[h]);
    for (const s of [capsule({x:-3,y:0},{x:3,y:0},0.1),poly(rect(-3,0,3,0.2)),
        region([rect(-3,0,3,0.2)],[rect(-2.5,0.05,-2,0.1)])]) {
      assert.ok(shapeDist(r,s)<=0);
      assert.ok(shapeDist(s,r)<=0);
    }
  }
});

test('F206 凹洞内按整条边量到凹角的间隙，旋转、反向和边索引不改变结果',()=>{
  for (const angle of [0,0.4,1.57,3.4]) {
    const c=Math.cos(angle),s=Math.sin(angle);
    const tr=({x,y})=>({x:c*x-s*y+13,y:s*x+c*y-7});
    for (const hole of [notch206,dense206(notch206).reverse()]) {
      const r=region([rect(-9,-9,9,9).map(tr)],[hole.map(tr)]);
      const p=poly(rect(-3,-3,3,-2.5).map(tr));
      const line=capsule(tr({x:-3,y:-2.5}),tr({x:3,y:-2.5}),0.1);
      assert.ok(Math.abs(shapeDist(r,p)-0.5)<1e-9);
      assert.ok(Math.abs(shapeDist(line,r)-0.4)<1e-9);
    }
  }
});

test('F206 两区域完整嵌套时双向扣除反焊盘，越界与相切仍为接触',()=>{
  const outer=region([rect(-10,-10,10,10)],[rect(-4,-4,4,4)]);
  for (const w of [3,3.999,4,4.001]) {
    const inner=region([rect(-w,-w,w,w)],[rect(-1,-1,1,1)]);
    const d=shapeDist(outer,inner);
    assert.equal(d,shapeDist(inner,outer));
    if (w<4) assert.ok(Math.abs(d-(4-w))<1e-10);
    else assert.ok(d<=0);
  }
  const both=region([rect(-3,-3,3,3),rect(5,5,6,6)],[rect(-1,-1,1,1)]);
  assert.ok(shapeDist(outer,both)<=0);
});

test('F206 孔外垫环落入带洞的填充区仍有间距，孔内小铜岛与铜环保持分离',()=>{
  const p={kind:'pad',padType:'np_thru_hole',x:0,y:0,shapeMm:['ELLIPSE',6,6,0],layerIds:[1],raw:{npthRadiusMm:1.5}};
  const ring=realizePrim(p,[1]).shapes[0];
  const outer=region([rect(-10,-10,10,10)],[rect(-4,-4,4,4)]);
  const inner=region([rect(-0.5,-0.5,0.5,0.5)],[rect(-0.2,-0.2,0.2,0.2)]);
  assert.ok(Math.abs(shapeDist(ring,outer)-1)<1e-9);
  assert.ok(Math.abs(shapeDist(inner,ring)-(1.5-Math.SQRT1_2))<0.00012);
});

test('F206 间距和连通共同验证凹洞穿铜与两区嵌套，未确认填充仍然待核',()=>{
  const zone=(poly,holes)=>({kind:'pour',net:'A',geometrySource:'filled',poly,holes,layerIds:[1]});
  const plate=zone(rect(-10,-10,10,10),[notch206]);
  const line={kind:'track',net:'B',width:0.2,layerIds:[1],points:[{x:-3,y:0},{x:3,y:0}]};
  const board=(...ps)=>({layers:[{id:1,kind:'copper'}],prims:ps.map((p,i)=>({...p,uid:i+1,id:'item'+i}))});
  const scan=ir=>sweepClearance(ir,{}, {assumedRequiredMm:0.2});
  for (const ir of [board(plate,line),board(line,plate)]) {
    assert.equal(scan(ir).counts.contact,1);
    assert.equal(buildConnectivity(ir).summary.shorts,1);
  }
  const pending=board({...plate,geometrySource:'unknown'},line);
  assert.equal(scan(pending).stats.pourUnresolved,1);
  assert.equal(buildConnectivity(pending).summary.shorts,0);
  const inner={...zone(rect(-3,-3,3,3),[rect(-1,-1,1,1)]),net:'B'};
  const ring=board(zone(rect(-10,-10,10,10),[rect(-3.1,-3.1,3.1,3.1)]),inner);
  assert.equal(buildConnectivity(ring).summary.shorts,0);
  assert.equal(scan(ring).findings[0].gapMm,0.1);
  assert.equal(scan(ring).findings[0].state,'violation');
});

test('F206 案例 7 的 AGND 两区完整位于 GND 避空内，均有 0.45974 mm 净距',()=>{
  const src=new URL('../cases/case7-seeded12/ir.json',import.meta.url);
  const ir=JSON.parse(readFileSync(src,'utf8'));
  const get=(uid,id,net)=>{
    const p=ir.prims.find(t=>t.uid===uid);
    assert.deepEqual([p.id,p.net,p.layerIds],[id,net,[16]]);
    const [zone]=realizePrim(p,[16]).shapes;
    assert.equal(zone.type,'region');
    return zone;
  };
  const gnd=get(2474,'e87','GND');
  for (const agnd of [get(2469,'e2','AGND'),get(2473,'e14','AGND')]) {
    assert.ok(Math.abs(shapeDist(gnd,agnd)-0.45974)<1e-8);
    assert.equal(shapeDist(gnd,agnd),shapeDist(agnd,gnd));
  }
});

test('F207 同一记录里洞中有岛、岛上再开窗，顺序和绕向均不影响铜形', () => {
  const [o,h,i,v] = [10,8,5,3].map(k=>rect(-k,-k,k,k));
  for (const rings of [[o,h,i,v],[i,o,v,h].map(z=>z.slice().reverse())]) {
    const result = classifyRings(rings);
    assert.deepEqual(result.map(t=>[Math.abs(t.shell[0].x),t.holes.map(u=>Math.abs(u[0].x))]), [[10,[8]],[5,[3]]]);
    const [base,island] = result.map(t=>region([t.shell],t.holes));
    assert.equal(shapeDist(base,island),3);
    assert.equal(regionContainsPoint(island,{x:4,y:0}),true);
    assert.equal(regionContainsPoint(island,{x:1,y:0}),false);
  }
});

test('F207 并列的两个孔各有一个岛，旁边一块铜不参与扣洞', () => {
  const outer = rect(0,0,20,10), left = rect(1,1,9,9), right = rect(11,1,19,9);
  const i = rect(2,2,8,8), j = rect(12,2,18,8), loose = rect(30,0,31,1);
  const shells = classifyRings([outer,left,right,i,j,loose]);
  assert.deepEqual(shells.map(t=>t.shell),[outer,i,j,loose]);
  assert.deepEqual(shells.map(t=>t.holes),[[left,right],[],[],[]]);
});

test('F208 多孔区域筛选后仍精查凹形边界和跨孔铜，反向测距一致', () => {
  const holes=Array.from({length:80},(_,i)=>rect(1,i*4+1,4,i*4+3));
  const cut=[{x:1,y:81},{x:4,y:81},{x:4,y:83},{x:3,y:83},
    {x:3,y:82},{x:2,y:82},{x:2,y:83},{x:1,y:83}];
  holes[20]=cut;
  const outer=rect(0,0,5,321), r=region([outer],holes);
  const across=capsule({x:1.5,y:82.5},{x:3.5,y:82.5},.1);
  assert.ok(shapeDist(r,across)<=0);
  for (const i of [0,8,20,34,55,79]) {
    const p={x:1.5,y:4*i+1.5}, s=circle(p,.125);
    assert.equal(shapeDist(r,s),.375);
    assert.equal(shapeDist(s,r),.375);
    assert.equal(regionContainsPoint(r,p),false);
    assert.equal(regionContainsPoint(r,{x:2,y:4*i+3.5}),true);
  }
  assert.equal(regionContainsPoint(r,{x:2.5,y:82.5}),true);
  assert.equal(regionContainsPoint(r,{x:1.5,y:82.5}),false);
});

test('F208 分桶前后孔边界、极薄间隙及多外壳结论一致，重新实化独立建索引', () => {
  const holes=Array.from({length:16},(_,i)=>rect(1,2*i,3,2*i+1));
  const shells=[rect(0,-1,5,32),rect(8,1,11,3)];
  const all=region(shells,holes);
  for (let i=0;i<holes.length;i++) {
    const local=region(shells,[holes[i]]);
    for (const y of [2*i,2*i+1]) for (const dy of [-.0002,-1e-7,0,1e-7,.0002]) {
      const p={x:2,y:y+dy}, s=circle(p,.0001);
      assert.equal(regionContainsPoint(all,p),regionContainsPoint(local,p));
      assert.equal(shapeDist(s,all),shapeDist(s,local));
    }
  }
  const p={x:2,y:4.5};
  assert.equal(regionContainsPoint(all,p),false);
  assert.equal(regionContainsPoint(region(shells,holes.slice(4)),p),true);
  assert.equal(shapeDist(circle({x:10,y:2},.5),all)<0,true);
});
