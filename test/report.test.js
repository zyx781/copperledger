import test from 'node:test';
import assert from 'node:assert/strict';

import { boardSvg, buildHtmlReport } from '../src/report/html.js';

const IR = {
  project: 'Sample',
  layers: [{ id: 1, name: 'Top', kind: 'copper' }],
  nets: [{ name: 'GND' }, { name: 'VCC' }],
  outline: {
    kind: 'outline',
    poly: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }],
  },
  prims: [
    { uid: 1, kind: 'track', net: 'GND', layerIds: [1], width: 0.254, points: [{ x: 1, y: 1 }, { x: 10, y: 1 }] },
    { uid: 2, kind: 'track', net: 'VCC', layerIds: [1], width: 0.254, points: [{ x: 1, y: 2 }, { x: 10, y: 2 }] },
    { uid: 3, kind: 'pour', net: 'GND', layerIds: [1], poly: [{ x: 12, y: 2 }, { x: 18, y: 2 }, { x: 18, y: 8 }, { x: 12, y: 8 }] },
  ],
};

const VERDICT = {
  realCount: 2,
  items: [
    { cls: 'real-short', errorType: 'Safe Spacing', positionMm: { x: 5, y: 1.5 }, evidence: '异网接触 -0.01mm' },
    { cls: 'real-clearance', errorType: 'Safe Spacing', positionMm: { x: 8, y: 1.5 }, evidence: '间距 0.05 < 0.102' },
    { cls: 'same-net-contact', errorType: 'Safe Spacing', positionMm: { x: 3, y: 1.5 }, evidence: '同网' },
    { cls: 'engine-noise', errorType: 'Safe Spacing', positionMm: { x: 4, y: 1.5 }, evidence: '实测已满足' },
    { cls: 'unexplained', errorType: 'Safe Spacing', positionMm: { x: 6, y: 1.5 }, evidence: '找不到图元对' },
  ],
};

const CONN = {
  summary: { components: 3, shorts: 0, openNets: 1 },
  opens: [{ net: 'VCC', parts: 2, components: [{ id: 1, size: 2, position: { x: 5, y: 2 } }] }],
};

// 带断口机制与修复方向的连通结果（F69/F71）：报告里要能直接看出"差多少、往哪挪"
const CONN_MECH = {
  summary: {
    components: 4, shorts: 0, openNets: 2,
    openMechanisms: { 'track-endpoint': 1, 'pour-unreached:pad': 1 },
  },
  opens: [
    {
      net: 'VCC', parts: 2, prims: 7,
      gap: {
        verdict: 'pad-unreached', mechanism: 'track-endpoint',
        mechanismNote: '同网走线的端点停在焊盘外一点点，差一步没够到',
        gapMm: 0.152, where: { x: 12.34, y: 5.67 },
        fix: { mm: 0.152, from: { x: 0, y: 1 }, toward: { x: 0, y: 0 }, actionable: true },
      },
    },
    {
      net: 'GND', parts: 3, prims: 21,
      gap: {
        verdict: 'pad-unreached', mechanism: 'pour-unreached:pad',
        mechanismNote: '同网铜皮的边界离该图元还有距离（断口另一侧是 pad）',
        gapMm: 0.0142, where: { x: 3, y: 4 },
        fix: { mm: 0.0142, from: { x: 3, y: 4 }, toward: { x: 3, y: 4.014 }, actionable: false },
      },
    },
  ],
};

test('报告是完整 HTML 且单文件（无外部资源）', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<svg[^>]+viewBox=/);
  assert.ok(!/src="http/.test(html), '不应引用外部脚本');
  assert.ok(!/<link[^>]+href=/.test(html), '不应引用外部样式表');
  assert.match(html, /<\/html>\s*$/);
});

test('图元都画出来了：走线、覆铜、板框、判词标记', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.equal((html.match(/<circle/g) ?? []).length, VERDICT.items.length, '每条判词一个标记');
  assert.ok((html.match(/<line/g) ?? []).length >= 2, '走线应被绘制');
  assert.ok((html.match(/<path/g) ?? []).length >= 2, '覆铜与板框应是 path');
  assert.ok((html.match(/<rect/g) ?? []).length >= 2, '未连接标记 + 背景');
});

test('板框外的违规和断口仍在图内，非几何判词不会改变取景', () => {
  const items = [{ cls: 'real-clearance', positionMm: { x: -5, y: 18 } }];
  const conn = { opens: [{ components: [{ position: { x: 24, y: -4 } }, {}] }] };
  const opts = { width: 420, height: 260 };
  const svg = boardSvg(IR, { items }, conn, opts);
  const [, x, y] = svg.match(/<circle cx="([\d.-]+)" cy="([\d.-]+)"/);
  assert.ok(+x >= 6 && +x <= 414 && +y >= 6 && +y <= 254);
  const [, left, top] = svg.match(/<rect x="([\d.-]+)" y="([\d.-]+)" width="8"/);
  assert.ok(+left >= 0 && +left <= 412 && +top >= 0 && +top <= 252);
  const extra = { cls: 'connectivity', positionMm: { x: 999, y: 999 } };
  assert.equal(boardSvg(IR, { items: [...items, extra] }, conn, opts), svg);
});

test('统计栏数字与输入一致', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, />1<\/b> 真实短路/);
  assert.match(html, />1<\/b> 间距不足/);
  assert.match(html, />1<\/b> 同网接触（可豁免）/);
  assert.match(html, />1<\/b> 引擎噪声（可豁免）/);
  assert.match(html, />1<\/b> 未裁定/);
  assert.match(html, />1<\/b> 未连接网络/);
  // 头部另有一个真实违规合计
  assert.match(html, /真实违规 <b>2<\/b>/);
});

test('每条标记带 title，可看逐条证据', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, /<title>real-short Safe Spacing @5,1\.5/);
  assert.match(html, /异网接触 -0\.01mm/);
});

test('没有 verdict / conn 时也能出图（只画板）', () => {
  const html = buildHtmlReport(IR, null, null);
  assert.match(html, /<svg/);
  assert.equal((html.match(/<circle/g) ?? []).length, 0);
  assert.match(html, /未提供 DRC 判词报告.*未提供连通报告/);
  assert.doesNotMatch(html, /判词 0|没有未连接网络|没有判词条目|<b>0<\/b>/);
});

test('单通道报告区分缺少数据和实测为零，并保留来源提醒', () => {
  const html = buildHtmlReport(IR, null, CONN);
  assert.match(html, /未提供 DRC 判词报告/);
  assert.match(html, /<b>0<\/b> 连通重建短路/);
  assert.doesNotMatch(html, /真实短路|没有判词条目/);
  const v = buildHtmlReport(IR, { ...VERDICT, warnings: ['请核对<版本>'] }, null);
  assert.match(v, /未提供连通报告/);
  assert.match(v, /请核对&lt;版本&gt;/);
  assert.doesNotMatch(v, /没有未连接网络|<b>0<\/b> 未连接网络/);
});

test('未连接总数取自摘要，明细被截断时不报告为零', () => {
  const summary = { ...CONN.summary, openNets: 91 };
  for (const opens of [CONN.opens, []]) {
    const html = buildHtmlReport(IR, null, { summary, opens });
    assert.match(html, /共 91 个网络/);
    assert.ok(html.includes(`仅附 ${opens.length} 条明细`));
    assert.doesNotMatch(html, /没有未连接网络/);
  }
});

test('HTML 特殊字符被转义（工程名里的尖括号不会破坏结构）', () => {
  const ir2 = { ...IR, project: '<script>alert(1)</script>' };
  const html = buildHtmlReport(ir2, null, null);
  assert.ok(!html.includes('<script>alert(1)</script>'), '工程名必须被转义');
  assert.ok(html.includes('&lt;script&gt;'));
});

test('断口机制与修复方向出现在报告里（F69/F71）', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN_MECH);
  // 机制名与那句人话都要在：光有名字，看报告的人还是不知道"这是哪种断"
  assert.match(html, /track-endpoint/);
  assert.match(html, /差一步没够到/);
  assert.match(html, /pour-unreached:pad/);
  // 修复方向：几何下界 + 从哪到哪
  assert.match(html, /0\.152 mm　<span class="muted">\(0, 1\) → \(0, 0\)<\/span>/);
  // 微缝要标出来，且只有那一条（表格里一处；汇总那句里只有说明文字，不带 <b>）
  assert.equal((html.match(/<b>·微缝<\/b>/g) ?? []).length, 1, '只有 14.2µm 那条该标微缝');
  // 汇总：可给方向 2 条，其中 1 条是微缝
  assert.match(html, /能给修复方向 2 条，其中 1 条净间距 &lt; 0\.05 mm/);
  // 机制分布 chip 总数要对得上
  assert.match(html, /track-endpoint <b>1<\/b>/);
  assert.match(html, /pour-unreached:pad <b>1<\/b>/);
});

test('断口表：没有机制信息时不编（老数据兼容）', () => {
  const html = buildHtmlReport(IR, VERDICT, CONN);
  assert.match(html, /VCC/);
  assert.match(html, /同层无可比形状对|—/);
  assert.ok(!html.includes('·微缝'), '没有 fix 就不该出现微缝标记');
});
