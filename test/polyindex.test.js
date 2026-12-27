import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withPolygonQueries, buildEdgeIndex, edgeIndexFor, pointDistViaIndex, segDistViaIndex, INDEX_MIN_VERTICES } from '../src/geom/polyindex.js';
import { ptPolyEdgeDist, polyPolyDist, polyBBox, pointInPolygon, polygonBoundaryDistance, polygonClearance } from '../src/geom/poly.js';
import { ptSegDist, segSegDist, EPS } from '../src/geom/dist.js';

/** 确定性伪随机（不引入依赖，也不受 Math.random 影响） */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 造一个"大"多边形：正多边形 + 半径抖动 */
function star(n, cx, cy, r0, jitter, seed = 1) {
  const rand = rng(seed);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const r = r0 * (1 - jitter + rand() * jitter * 2);
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

/** 暴力：点 → 多边形边界 */
function brutePoint(poly, p) {
  let best = Infinity;
  for (let i = 0, n = poly.length; i < n; i++) best = Math.min(best, ptSegDist(p, poly[i], poly[(i + 1) % n]));
  return best;
}

test('边索引：顶点太少时不建（走原路径）', () => {
  const small = star(INDEX_MIN_VERTICES - 1, 0, 0, 10, 0.1);
  assert.equal(edgeIndexFor(small), null);
  assert.equal(pointDistViaIndex(small, { x: 0, y: 0 }), null);
  assert.equal(segDistViaIndex(small, { x: 0, y: 0 }, { x: 1, y: 1 }), null);
});

test('边索引：点 ←→ 多边形距离与逐边遍历逐位一致（随机 400 个查询）', () => {
  const poly = star(2000, 0, 0, 50, 0.05, 7);
  const rand = rng(42);
  let checked = 0;
  for (let i = 0; i < 400; i++) {
    const p = { x: (rand() - 0.5) * 160, y: (rand() - 0.5) * 160 };
    const fast = pointDistViaIndex(poly, p);
    const slow = brutePoint(poly, p);
    assert.ok(Math.abs(fast - slow) <= 1e-12, `点 (${p.x.toFixed(3)},${p.y.toFixed(3)})：索引 ${fast} vs 暴力 ${slow}`);
    checked++;
  }
  assert.equal(checked, 400);
});

test('边索引：查询点在多边形内部时，返回的是到边界的距离（与暴力一致）', () => {
  const poly = star(500, 0, 0, 20, 0.02, 3);
  const inside = { x: 0, y: 0 };
  assert.equal(pointDistViaIndex(poly, inside), brutePoint(poly, inside));
  assert.ok(pointDistViaIndex(poly, inside) > 0);
});

test('边索引：线段 ←→ 多边形距离与逐边遍历一致', () => {
  const poly = star(1500, 0, 0, 40, 0.05, 11);
  const rand = rng(99);
  for (let i = 0; i < 200; i++) {
    const a = { x: (rand() - 0.5) * 140, y: (rand() - 0.5) * 140 };
    const b = { x: a.x + (rand() - 0.5) * 20, y: a.y + (rand() - 0.5) * 20 };
    const fast = segDistViaIndex(poly, a, b);
    // 暴力参考与实现同义：segSegDist（含相交判定）
    let slow = Infinity;
    for (let k = 0, n = poly.length; k < n; k++) {
      const p0 = poly[k];
      const p1 = poly[(k + 1) % n];
      const d = Math.min(
        ptSegDist(a, p0, p1), ptSegDist(b, p0, p1), ptSegDist(p0, a, b), ptSegDist(p1, a, b),
      );
      const inter = segCross(a, b, p0, p1);
      slow = Math.min(slow, inter ? 0 : d);
    }
    assert.ok(Math.abs(fast - slow) <= 1e-12, `线段 (${a.x.toFixed(2)},${a.y.toFixed(2)})-(${b.x.toFixed(2)},${b.y.toFixed(2)})：索引 ${fast} vs 暴力 ${slow}`);
  }
});

function segCross(a, b, c, d) {
  const cr = (o, p, q) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cr(c, d, a);
  const d2 = cr(c, d, b);
  const d3 = cr(a, b, c);
  const d4 = cr(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * 原实现的直译版（bbox 排除 → 顶点包含 → 双重循环 4 次 ptSegDist）。
 * 用它当基准，验证"加了索引之后 polyPolyDist 的结论一个都没变"，包括各个分支。
 */
function originalPolyPolyDist(a, b) {
  const ba = polyBBox(a);
  const bb = polyBBox(b);
  const gap = Math.max(ba.minX - bb.maxX, bb.minX - ba.maxX, ba.minY - bb.maxY, bb.minY - ba.maxY);
  if (gap > 0) return gap;
  if (pointInPolygon(a, b[0]) || pointInPolygon(b, a[0])) return -1e-3;
  let best = Infinity;
  for (let i = 0, n = a.length; i < n; i++) {
    const a0 = a[i];
    const a1 = a[(i + 1) % n];
    for (let j = 0, m = b.length; j < m; j++) {
      const b0 = b[j];
      const b1 = b[(j + 1) % m];
      const d = Math.min(ptSegDist(a0, b0, b1), ptSegDist(a1, b0, b1), ptSegDist(b0, a0, a1), ptSegDist(b1, a0, a1));
      if (d < best) best = d;
      if (best <= EPS) return 0;
    }
  }
  return best;
}

test('边索引：polyPolyDist 与原实现逐位一致（随机 40 组，覆盖 bbox 排除 / 包含 / 求距三个分支）', () => {
  const rand = rng(2024);
  let branches = { gap: 0, contain: 0, dist: 0 };
  for (let i = 0; i < 40; i++) {
    const big = star(600, 0, 0, 30, 0.04, 1000 + i);
    const off = { x: (rand() - 0.5) * 140, y: (rand() - 0.5) * 140 };
    // 小多边形时大时小：小的走索引路径，大的走原路径（两边都大时索引主动退出）
    const nv = rand() < 0.2 ? 200 : 8 + Math.floor(rand() * 30);
    const small = star(nv, off.x, off.y, 4 + rand() * 20, 0.1, 2000 + i);
    const fast = polyPolyDist(big, small);
    const slow = originalPolyPolyDist(big, small);
    if (slow === -0.001) branches.contain++;
    else if (fast === slow && Math.abs(slow - 0) > 1e-12) branches.dist++;
    else branches.gap++;
    assert.equal(fast, slow, `第 ${i} 组（小多边形 ${nv} 点，偏移 ${off.x.toFixed(1)},${off.y.toFixed(1)}）：${fast} vs ${slow}`);
  }
  assert.ok(branches.dist > 0, '至少要有一组真的走到求距分支，否则这条测试没验到索引');
});

test('边索引：包围盒不相交时 polyPolyDist 仍返回包围盒间距（既有口径，索引不介入）', () => {
  const big = star(600, 0, 0, 30, 0.05, 31);
  const far = star(12, 200, 0, 5, 0.1, 33);
  const d = polyPolyDist(big, far);
  const bigMaxX = Math.max(...big.map((p) => p.x));
  const farMinX = Math.min(...far.map((p) => p.x));
  assert.ok(Math.abs(d - (farMinX - bigMaxX)) < 1e-9, `应为包围盒间距 ${farMinX - bigMaxX}，实际 ${d}`);
});

test('边索引：包里对远距离查询不会误判成接近（bbox 先排除）', () => {
  const poly = star(600, 0, 0, 10, 0.02, 13);
  const far = { x: 1000, y: 1000 };
  assert.equal(pointDistViaIndex(poly, far), brutePoint(poly, far));
  assert.ok(pointDistViaIndex(poly, far) > 900);
});

test('边索引：同一个多边形数组只建一次索引（缓存）', () => {
  const poly = star(300, 0, 0, 5, 0.01, 17);
  const a = edgeIndexFor(poly);
  const b = edgeIndexFor(poly);
  assert.equal(a, b);
  assert.ok(a.buckets.size > 0);
});

test('边索引：ptPolyEdgeDist 对大/小多边形给出同一答案（切换阈值处连续）', () => {
  const big = star(INDEX_MIN_VERTICES + 10, 0, 0, 12, 0.03, 21);
  const p = { x: 13, y: 0 };
  assert.ok(Math.abs(ptPolyEdgeDist(big, p) - brutePoint(big, p)) <= 1e-12);
});

test('边索引：buildEdgeIndex 的格与边对应关系可自查（每条边至少进一格）', () => {
  const poly = star(200, 3, -4, 9, 0.1, 23);
  const idx = buildEdgeIndex(poly);
  const seen = new Set();
  for (const list of idx.buckets.values()) for (const e of list) seen.add(e);
  assert.equal(seen.size, poly.length, '每条边都必须至少被索引到一格，否则会漏掉最近边');
});
// F208 用未分组的逐边计算作独立基线，不能调用待测的边索引。
function bruteBoundary(a,b) {
  let d=Infinity;
  for (let i=0;i<a.length;i++) for (let j=0;j<b.length;j++) {
    d=Math.min(d,segSegDist(a[i],a[(i+1)%a.length],b[j],b[(j+1)%b.length]));
    if (d<=EPS) return 0;
  }
  return d;
}

test('F208 大轮廓精算按边分组，嵌套、相交、分离与逐对测量相同', () => {
  for (let i=0;i<16;i++) {
    const a=star(129+i,0,0,10,.13,121+i);
    const b=star(191-i,[0,8,23,0][i%4],[0,2,6,-18][i%4],4,.15,94+i);
    const gap=bruteBoundary(a,b);
    assert.equal(polygonBoundaryDistance(a,b),gap);
    assert.equal(polygonBoundaryDistance(b,a),gap);
    assert.equal(Math.max(0,polygonClearance(a,b)),i%4===0?0:gap);
  }
});

test('F208 闭合边上的近接和相切仍查到，分组与容差临界点连续', () => {
  const wall=[{x:0,y:0},...Array.from({length:150},(_,k)=>({x:4,y:k/149})),{x:0,y:1}];
  const box=g=>[{x:-g,y:.3},...Array.from({length:161},(_,k)=>({x:-2,y:.3+.4*k/160})),{x:-g,y:.7}];
  for (const d of [.25,EPS*20,EPS*1.1,EPS,EPS/2,0,-.01]) {
    const b=box(d), expected=bruteBoundary(wall,b);
    assert.equal(polygonBoundaryDistance(wall,b),expected);
    assert.equal(polygonBoundaryDistance(b,wall),expected);
    if (d===.25) assert.equal(expected,.25);
    if (d<=EPS) assert.equal(expected,0);
  }
});

test('F208 射线候选与直接测边一致，水平边、重复点和反向闭合边保留原容差', () => {
  const a=[{x:-4,y:-2},{x:3,y:-2},{x:3,y:4},{x:1,y:4},
    {x:1,y:0},{x:1,y:0},{x:-1,y:0},{x:-1,y:4},{x:-4,y:4}];
  const inside=(p,points)=>{
    let hits=0;
    for (let i=0;i<points.length;i++) {
      const start=points[i],end=points[(i+1)%points.length];
      if (ptSegDist(p,start,end)<=EPS) return true;
      if ((start.y>p.y)!==(end.y>p.y) && start.x>p.x) hits++;
    }
    return hits%2===1;
  };
  for (const points of [a,a.slice().reverse()]) {
    for (const x of [-5,-4,-1,.5,1,3,4]) for (const base of [-2,0,2,4]) {
      for (const offset of [-2*EPS,-EPS,0,EPS,2*EPS]) {
        const p={x,y:base+offset};
        assert.equal(pointInPolygon(points,p),inside(p,points));
      }
    }
  }
});

test('F217 批量射线与逐边法一致，保留反向、重复顶点、闭合边和临界间距',()=>{
  const direct=(points,p)=>{
    let hit=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=points[i],b=points[j];
      if(ptSegDist(p,b,a)<=EPS)return true;
      if((a.y>p.y)!==(b.y>p.y) && p.x<((b.x-a.x)*(p.y-a.y))/(b.y-a.y)+a.x)hit=!hit;
    }
    return hit;
  };
  const rand=rng(217);
  const box=[];
  for(let i=0;i<80;i++)box.push({x:i,y:0});
  for(let i=79;i>=0;i--)box.push({x:i,y:1});
  for(const pts of [star(128,-4,3,10,.4,7),star(513,2,2,8,.6,9),box,box.slice().reverse()]){
    pts.splice(52,0,pts[52]);
    withPolygonQueries(()=>{
      const check=p=>assert.equal(pointInPolygon(pts,p),direct(pts,p));
      for(let i=0;i<250;i++)check({x:100*rand()-15,y:30*rand()-15});
      for(let i=0;i<pts.length;i+=7){
        const a=pts[i],b=pts[(i+1)%pts.length];
        for(const delta of [-2,-1,0,1,2]){
          check({x:a.x+delta*EPS,y:a.y});
          check({x:(a.x+b.x)/2,y:(a.y+b.y)/2+delta*EPS});
        }
      }
      check({x:-EPS,y:.5});
      check({x:-2*EPS,y:.5});
    });
  }
});

test('F217 同一批次的点、线段到边界精确距离与穷举一致',()=>{
  const rand=rng(141);
  for(const pts of [star(129,0,0,8,.02),star(1153,4,-6,98,.37)]){
    pts[9]=pts[8];
    withPolygonQueries(()=>{
      for(let i=0;i<150;i++){
        const a={x:rand()*360-180,y:rand()*260-130},b={x:a.x+rand()*20,y:a.y-rand()*30};
        const s=i%5?a:pts[i%pts.length];
        const t=i%11?b:s;
        let wanted=Infinity;
        for(let n=0;n<pts.length;n++)wanted=Math.min(wanted,segSegDist(s,t,pts[n],pts[(n+1)%pts.length]));
        assert.equal(segDistViaIndex(pts,s,t),wanted);
        assert.equal(ptPolyEdgeDist(pts,s),brutePoint(pts,s));
      }
    });
  }
});

test('F217 嵌套调用共享本次索引，正常或异常结束后重读已改坐标',()=>{
  const poly=star(256,0,0,4,0),p={x:0,y:0};
  const check=want=>withPolygonQueries(()=>{
    assert.equal(pointInPolygon(poly,p),want);
    assert.equal(ptPolyEdgeDist(poly,p),brutePoint(poly,p));
    withPolygonQueries(()=>assert.equal(pointInPolygon(poly,p),want));
  });
  check(true);
  for(const pt of poly)pt.x+=12;
  assert.throws(()=>withPolygonQueries(()=>{check(false);throw Error('abort');}),/abort/);
  for(const pt of poly)pt.x-=12;
  check(true);
});
