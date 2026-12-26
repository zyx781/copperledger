/**
 * 2026-12-08 外部评审（《铜账项目检查与参赛安排建议》）15 项已复现缺陷的**反向回归**。
 *
 * 评审给的复现脚本断言的是"缺陷存在"；这里把每一条**反向**写成"缺陷不再存在"，
 * 于是这 15 条从"观察"变成"门禁"：任何人把它们改回来，CI 立刻红。
 *
 * 编号与评审报告一致（R01…R15），每条测试名都写清"旧行为是什么、新契约是什么"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { createBoard, validateIR } from '../src/ir/schema.js';
import { classifyViolations } from '../src/verdict/classify.js';
import { regress } from '../src/verdict/regress.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { checkIsolation } from '../src/verdict/elec.js';
import { checkCurrent } from '../src/verdict/current.js';
import { reconcile, layerOfFile } from '../src/gerber/reconcile.js';
import { readGerberSource } from '../src/cli/reconcile.js';
import { parseGerber } from '../src/gerber/parse.js';
import { summarizeGerber } from '../src/gerber/measure.js';
import { validateDrcInput, identityWarnings, fingerprint } from '../src/verdict/inputs.js';
import { listZipEntries, readZipEntry, crc32 } from '../src/ir/zip.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BIN = resolve(ROOT, 'bin', 'copperledger.js');

const layers = [1, 2].map((id) => ({ id, name: String(id), kind: 'copper' }));
const board = (prims, extra = {}) => createBoard({ project: 'review-fixture', layers, prims, ...extra });
const track = (uid, net, y, layer = 1) => ({ uid, id: `t${uid}`, kind: 'track', net, width: 0.1, layerIds: [layer], points: [{ x: 0, y }, { x: 2, y }] });
const pad = (uid, net, x, y) => ({ uid, id: `p${uid}`, kind: 'pad', net, x, y, rotation: 0, layerIds: [1], shapeMm: ['RECT', 0.2, 0.2, 0] });
const violation = (opts = {}) => ({
  errorType: 'Safe Spacing', ruleName: 'spacing', layerIds: [1],
  position: { x: 1 / 0.0254, y: 0.075 / 0.0254 },
  obj1Type: 'Track', obj2Type: 'Track', obj1: 't1', obj2: 't3',
  clearance: 0.102 / 0.254, minDistance: 0.05 / 0.254, ...opts,
});

// ---------------------------------------------------------------- R01
test('R01 同网干扰图元不得掩盖异网间距违规（旧行为：自动归为可豁免）', () => {
  const ir = board([track(1, 'A', 0), track(2, 'A', 0.02), track(3, 'B', 0.15)]);
  const r = classifyViolations(ir, { violations: [violation()] });
  const it = r.items[0];
  assert.notEqual(it.cls, 'same-net-contact', '不能因为附近有更近的同网走线就豁免');
  assert.equal(it.cls, 'real-clearance');
  assert.equal(it.measuredMm, 0.05, '实测间距由本地几何给出');
  assert.deepEqual([it.primA.net, it.primB.net], ['A', 'B'], '必须关联到异网那一对');
});

test('R01b 多个对象对给出不同分类 → 保持 unexplained，不按可豁免处理', () => {
  // 两条同网走线互相重叠（-0.25），异网走线也与它们接触：三对都能解释引擎的 0
  const ir = board([track(1, 'A', 0), track(2, 'A', 0.02), track(3, 'B', 0.02)]);
  const r = classifyViolations(ir, { violations: [violation({ minDistance: 0 })] });
  const it = r.items[0];
  assert.equal(it.cls, 'unexplained');
  assert.equal(it.association.agree, false);
  assert.ok(it.alternatives.length >= 2, '必须把候选列出来');
  assert.match(it.evidence, /无法唯一对应/);
});

// ---------------------------------------------------------------- R02
test('R02 不同铜层的重合图元不能作为同层短路证据', () => {
  const ir = board([track(1, 'A', 0, 1), track(2, 'B', 0, 2)]);
  const r = classifyViolations(ir, { violations: [violation({ layerIds: [1, 2] })] });
  assert.equal(r.items[0].cls, 'unexplained');
  assert.match(r.items[0].evidence, /共享铜层/);
});

// ---------------------------------------------------------------- R03
test('R03 未裁定 → 真实违规必须让回归门禁失败', () => {
  const item = (cls) => ({ cls, rule: 'spacing', errorType: 'Safe Spacing', positionMm: { x: 1, y: 1 } });
  const r = regress({ items: [item('unexplained')] }, { items: [item('real-short')] });
  assert.equal(r.verdict, 'fail');
  assert.equal(r.diff.becameReal, 1);
  assert.deepEqual(r.transitions.unexplained, { 'real-short': 1 }, '转移矩阵要能一眼看完');
});

test('R03b 真实 → 未裁定在严格模式下不算修好', () => {
  const item = (cls) => ({ cls, rule: 'spacing', errorType: 'Safe Spacing', positionMm: { x: 1, y: 1 } });
  const r = regress({ items: [item('real-short')] }, { items: [item('unexplained')] });
  assert.equal(r.verdict, 'fail');
  assert.equal(r.diff.becameUnresolved, 1);
  const loose = regress({ items: [item('real-short')] }, { items: [item('unexplained')] }, null, null, { strict: false });
  assert.equal(loose.verdict, 'pass', '宽松模式允许，但 scope.strict=false 要写在报告里');
  assert.equal(loose.scope.strict, false);
});

// ---------------------------------------------------------------- R04
test('R04 新增连通短路必须纳入门禁；缺通道时结论必须标明范围', () => {
  const empty = { items: [] };
  const cb = { summary: { shorts: 0, openNets: 3, floating: 0, components: 10 } };
  const ca = { summary: { shorts: 1, openNets: 3, floating: 0, components: 10 } };
  const r = regress(empty, empty, cb, ca);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.diff.connRegressions, 1);
  assert.match(r.failures.join('；'), /连通退化/);

  const openGrew = regress(empty, empty, cb, { summary: { shorts: 0, openNets: 4, floating: 0, components: 10 } });
  assert.equal(openGrew.verdict, 'fail', '断网变多同样是退化');

  const noConn = regress(empty, empty);
  assert.equal(noConn.scope.connectivity, false);
  assert.equal(regress(empty, empty, null, null, { requireConn: true }).verdict, 'incomplete');
});

// ---------------------------------------------------------------- R05
test('R05 无效 DRC 输入必须退出 2，不能当成"没有违规"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-r05-'));
  const irPath = join(dir, 'ir.json');
  const drcPath = join(dir, 'drc.json');
  writeFileSync(irPath, JSON.stringify(board([track(1, 'A', 0)])));
  writeFileSync(drcPath, '{}');
  const p = spawnSync(process.execPath, [BIN, 'verdict', irPath, '--drc', drcPath, '--fail-on', 'real', '--json'], { encoding: 'utf8' });
  assert.equal(p.status, 2, '退出码必须是 2（输入错误），不是 0');
  assert.match(p.stderr, /输入校验失败/);
});

test('R05b DRC 输入契约：截断、未完成采集、缺 position 都要被拒', () => {
  assert.ok(validateDrcInput({}).length > 0);
  assert.ok(validateDrcInput({ violations: 'x' }).length > 0);
  for (const fields of [{ kicad_version: '10.0.9' }, { unconnected_items: [] }]) {
    assert.match(validateDrcInput({ ...fields, violations: [] }).join(), /KiCad.*kicad-drc/);
  }
  assert.ok(validateDrcInput({ violations: [], totalCount: 3 }).length > 0, '截断要拦');
  assert.ok(validateDrcInput({ violations: [], drcState: 'running' }).length > 0, '未完成采集要拦');
  assert.ok(validateDrcInput({ violations: [{ errorType: 'Safe Spacing', position: { x: null, y: 0 } }] }).length > 0);
  assert.equal(validateDrcInput({ violations: [], totalCount: 0, drcState: 'failed' }).length, 0);
});

test('F166 编辑器和离线板号都参与核对，名称与采集时间差仅作提醒', () => {
  const drc = { ok: true, pcb: { uuid: 'A' }, drcState: 'failed', violations: [] };
  for (const exportMeta of [{ docUuid: 'B' }, { pcb: { uuid: 'B' } }]) {
    assert.match(validateDrcInput(drc, { exportMeta }).join(), /UUID 不一致/);
  }
  const ir = { exportMeta: { docUuid: 'A' }, exportedAt: '2026-12-08T04:33:52.370Z' };
  assert.deepEqual(validateDrcInput(drc, ir), []);
  assert.match(validateDrcInput({ ...drc, drcState: ' Running ' }).join(), /采集未完成/);
  assert.deepEqual(identityWarnings(ir, { checkedAt: 1796704343611 }), []);
  for (const stamp of [1796704343611, '1796704343611', '2026-12-08T04:32:23.611Z']) {
    assert.match(identityWarnings({ exportedAt: '2026-12-08T08:00:00Z' }, { checkedAt: stamp }).join(), /相差/);
  }
});

// ---------------------------------------------------------------- R06
test('R06 IR 校验必须拒绝非数值坐标，并给出字段路径', () => {
  const b = board([track(1, 'A', 0)]);
  b.prims[0].points[0].x = null;
  const errs = validateIR(b);
  assert.ok(errs.length > 0);
  assert.match(errs[0], /points\[0\]/);

  const b2 = board([pad(1, 'A', 0, 0)]);
  b2.prims[0].x = Number.NaN;
  assert.ok(validateIR(b2).some((m) => /prims\[0\]/.test(m)));

  const b3 = board([{ uid: 1, id: 'p', kind: 'pour', net: 'A', layerIds: [1], poly: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }]);
  assert.ok(validateIR(b3).some((m) => /≥ 3 点/.test(m)));
});

// ---------------------------------------------------------------- R07
test('R07 实际填充覆铜上的异网接触必须判成短路（旧行为：一律跳过）', () => {
  const pour = {
    uid: 1, id: 'pour', kind: 'pour', net: 'A', layerIds: [1],
    poly: [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }],
    holes: [], raw: { from: 'POURED' },
  };
  const b = board([pour, pad(2, 'B', 0, 0)]);
  b.exportMeta = { channel: 'epro2-offline' };
  const r = buildConnectivity(b);
  assert.ok(r.summary.shorts >= 1, '填充铜压住异网焊盘就是真短路');
  assert.equal(r.pourInteraction.bridged, 1);
  assert.equal(r.pourInteraction.geometrySources.filled, 1);
});

test('R07b 覆铜**轮廓**仍不得当作铜合并（F15 不能被 R07 推翻）', () => {
  const pour = {
    uid: 1, id: 'pour', kind: 'pour', net: 'A', layerIds: [1],
    poly: [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }],
  };
  const b = board([pour, pad(2, 'B', 0, 0)]);
  b.exportMeta = { channel: 'editor' };
  const r = buildConnectivity(b);
  assert.equal(r.summary.shorts, 0);
  // 焊盘整体落在轮廓内 → 记为"可能是反焊盘"，只记录不给结论（F15）
  assert.equal(r.pourInteraction.insideAntipad, 1);
  assert.equal(r.pourInteraction.bridged, 0);
  assert.equal(r.pourInteraction.samples[0].geometrySource, 'outline');
});

// ---------------------------------------------------------------- R08
test('R08 多点走线必须按每段实化，拐点处要能连通', () => {
  const t = track(1, 'A', 0);
  t.points = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }];
  const r = buildConnectivity(board([t, pad(2, 'A', 2, 0)]));
  assert.equal(r.summary.openNets, 0, '不能用首尾弦线代替折线');
  assert.equal(r.summary.components, 1);
});

// ---------------------------------------------------------------- R09
test('R09 经第三方铜的传递短接必须被 elec 检出', () => {
  const b = board([
    pad(1, 'A', 0, 0),
    pad(2, 'B', 2, 0),
    { uid: 3, id: 't', kind: 'track', net: '', width: 0.1, layerIds: [1], points: [{ x: 0, y: 0 }, { x: 2, y: 0 }] },
  ]);
  const r = checkIsolation(b, {
    domains: { PRIMARY: ['A'], SECONDARY: ['B'] },
    isolation: [{ between: ['PRIMARY', 'SECONDARY'], requiredMm: 1 }],
  });
  assert.equal(r.isolation[0].verdict, 'shorted');
  assert.ok(r.isolation[0].connectivity.crossDomainComponents >= 1);
  assert.equal(r.metric, 'copper-clearance-2d', '术语要写清是二维铜间距，不是完整安规间隙');
});

// ---------------------------------------------------------------- R10
test('R10 内层 Gerber 编号按 14+k 映射（编辑器内层 1 = 15）', () => {
  assert.equal(layerOfFile('inner.G1'), 15);
  assert.equal(layerOfFile('inner.G2'), 16);
});

// ---------------------------------------------------------------- R11
test('R11 板框只判单向包含的时代结束：尺寸必须双向一致', () => {
  const b = createBoard({ outline: { poly: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] } });
  const small = { name: 'board.GKO', summary: { bbox: { minX: 10, minY: 10, maxX: 20, maxY: 20 } } };
  const r = reconcile(b, [small], { crossCheck: false });
  assert.equal(r.verdict, 'mismatch');
  assert.equal(r.checks[0].ok, false);

  // 缺 IR 板框 → 无法判定，不能算通过
  const noIrOutline = reconcile(createBoard({}), [small], { crossCheck: false });
  assert.equal(noIrOutline.checks[0].ok, null);
  assert.equal(noIrOutline.verdict, 'incomplete');
});

// ---------------------------------------------------------------- R12
function pfcReconcile(mutate = () => null) {
  const ir = JSON.parse(readFileSync(resolve(ROOT, 'cases/case4-pfc/ir.json'), 'utf8'));
  const sources = readGerberSource(resolve(ROOT, 'cases/case4-pfc/gerber.zip'));
  const gs = sources.map((f) => {
    const text = mutate(f) ?? f.text;
    const parsed = parseGerber(text);
    return { name: f.name, parsed, summary: summarizeGerber(parsed) };
  });
  return { ir, gs };
}

test('R12 不支持的制造语义（SR 步进重复）不得让对账通过', () => {
  const { ir, gs } = pfcReconcile((f) => (f.name.toUpperCase().endsWith('.GTL') ? '%SRX2Y1I20J0*%\n' + f.text : f.text));
  const r = reconcile(ir, gs);
  assert.notEqual(r.verdict, 'pass', '解析器点名了不支持的语义，就不能说"已核对"');
  assert.equal(r.verdict, 'incomplete');
  assert.equal(r.unsupportedSemantics.length, 1);
  assert.match(r.unsupportedSemantics[0].items.join(' '), /SR/);

  // policy=fail 时直接 mismatch，policy=ignore 时才允许放过
  assert.equal(reconcile(ir, gs, { unsupportedPolicy: 'fail' }).verdict, 'mismatch');
  assert.equal(reconcile(ir, gs, { unsupportedPolicy: 'ignore' }).verdict, 'pass');
});

// ---------------------------------------------------------------- R13
test('R13 逐层铜厚覆盖必须生效（旧行为：声明了但读不到）', () => {
  const b = board([track(1, 'A', 0)]);
  const cfg = { currents: [{ net: 'A', amp: 1 }], thicknessOz: 1 };
  const one = checkCurrent(b, cfg).results[0];
  const four = checkCurrent(b, { ...cfg, copperThicknessOzByLayer: { 1: 4 } }).results[0];
  const unrelated = checkCurrent(b, { ...cfg, copperThicknessOzByLayer: { 2: 4 } }).results[0];
  assert.notEqual(one.riseC, four.riseC, '4 oz 的温升必须变');
  assert.ok(four.riseC < one.riseC);
  assert.equal(four.thicknessOz, 4);
  assert.equal(unrelated.riseC, one.riseC, '覆盖不相关层不应有影响');
});

// ---------------------------------------------------------------- R14
test('R14 局部重叠不等于完整制造对应：删掉 90% 的走线必须被查出', () => {
  const layers1 = [{ id: 1, name: '1', kind: 'copper' }];
  const t = { uid: 1, id: 't', kind: 'track', net: 'A', layerIds: [1], width: 0.2, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] };
  const b = createBoard({
    project: 'fx', layers: layers1, prims: [t],
    outline: { poly: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] },
  });
  const prefix = '%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,0.2*%\nD10*\n';
  const files = [
    { name: 'top.GTL', text: prefix + 'X0Y0D02*X1000000Y0D01*M02*' },
    { name: 'board.GKO', text: prefix + 'X0Y0D02*X20000000Y0D01*X20000000Y20000000D01*X0Y20000000D01*X0Y0D01*M02*' },
  ].map((f) => { const parsed = parseGerber(f.text); return { name: f.name, parsed, summary: summarizeGerber(parsed) }; });

  const r = reconcile(b, files);
  assert.equal(r.verdict, 'mismatch');
  const covCheck = r.checks.find((c) => c.name.includes('完整覆盖'));
  assert.ok(covCheck && covCheck.ok === false, '覆盖率检查必须失败');
  assert.ok(r.crossCheck.coverage.coverage < 0.2, `覆盖率应远低于阈值，实际 ${r.crossCheck.coverage.coverage}`);
  assert.equal(r.crossCheck.coverage.offenders.length, 1);
  // 而"贴上了"这一项仍然是 100%：这正是 R14 说的"重叠不代表覆盖"
  const joinCheck = r.checks.find((c) => c.name.includes('都能在 Gerber 里找到对应'));
  assert.equal(joinCheck.ok, true);
});

test('R14b 真实工程的覆盖率必须接近 100%（否则说明容差或判据错了）', () => {
  const { ir, gs } = pfcReconcile();
  const r = reconcile(ir, gs);
  assert.equal(r.verdict, 'pass', JSON.stringify(r.checks.filter((c) => c.ok === false)));
  const cov = r.crossCheck.coverage;
  assert.ok(cov.irPrimsChecked > 2000);
  assert.ok(cov.coverage >= 0.999, `实测覆盖率 ${cov.coverage}`);
  assert.equal(cov.lowCoveragePrims, 0);
});

// ---------------------------------------------------------------- R15
test('R15 mustNotReport 必须真的查输出：把已知违规写进禁止列表 → 案例 FAIL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-r15-'));
  const caseDir = join(dir, 'cases', 'probe');
  mkdirSync(caseDir, { recursive: true });
  for (const f of ['ir.json', 'drc.json']) {
    copyFileSync(resolve(ROOT, 'cases/case3-seeded', f), join(caseDir, f));
  }
  const meta = JSON.parse(readFileSync(resolve(ROOT, 'cases/case3-seeded/case.json'), 'utf8'));
  const known = meta.expected.mustFind[0]; // 一条确实被检出的真实短路
  writeFileSync(join(caseDir, 'case.json'), JSON.stringify({
    name: 'negative-check-probe',
    inputs: meta.inputs,
    expected: { mustNotReport: [{ id: known.id, cls: known.cls, position: known.position, toleranceMm: 0.05 }] },
  }));
  const p = spawnSync(process.execPath, [BIN, 'cases', '--dir', join(dir, 'cases'), '--json'], { encoding: 'utf8' });
  assert.equal(p.status, 1, '负向断言不成立时必须退出 1');
  const rep = JSON.parse(p.stdout);
  assert.equal(rep.ok, false);
  assert.match(rep.results[0].checks[0].detail, /负向断言不成立/);
});

test('R15b 负例规格不完整时也必须失败，不能默认通过', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-r15b-'));
  const caseDir = join(dir, 'cases', 'probe');
  mkdirSync(caseDir, { recursive: true });
  for (const f of ['ir.json', 'drc.json']) {
    copyFileSync(resolve(ROOT, 'cases/case3-seeded', f), join(caseDir, f));
  }
  writeFileSync(join(caseDir, 'case.json'), JSON.stringify({
    name: 'vague-negative',
    inputs: { ir: 'ir.json', drc: 'drc.json' },
    expected: { mustNotReport: [{ id: 'vague', why: '没说坐标也没说类别' }] },
  }));
  const p = spawnSync(process.execPath, [BIN, 'cases', '--dir', join(dir, 'cases'), '--json'], { encoding: 'utf8' });
  assert.equal(p.status, 1);
  assert.match(JSON.parse(p.stdout).results[0].checks[0].detail, /负向断言|规格不完整/);
});

// ------------------------------------------------- 附加：输入指纹与 zip 加固
test('附加：输入指纹稳定，与键序无关（用于"这份结论对应这份输入"）', () => {
  const a = { x: 1, y: [1, 2, { z: 'a' }] };
  const b = { y: [1, 2, { z: 'a' }], x: 1 };
  assert.equal(fingerprint(a), fingerprint(b));
  assert.notEqual(fingerprint(a), fingerprint({ x: 2, y: [1, 2, { z: 'a' }] }));
});

test('附加：zip 读取校验 CRC 与长度，损坏数据必须报错而不是继续跑', () => {
  const buf = readFileSync(resolve(ROOT, 'test/fixtures/mini.epro2'));
  const entries = listZipEntries(buf);
  assert.ok(entries.length >= 2);
  const epru = entries.find((e) => e.name.endsWith('.epru'));
  const data = readZipEntry(buf, epru);
  assert.equal(data.length, epru.size);
  assert.equal(crc32(data), epru.crc32, 'CRC 与中央目录一致');

  // 篡改压缩数据 → CRC 或长度必须报错
  const broken = Buffer.from(buf);
  const p = epru.localOffset + 30 + Buffer.byteLength(epru.name);
  broken[p + 10] = broken[p + 10] ^ 0xff;
  assert.throws(() => readZipEntry(broken, epru), /CRC32|不符|解压失败/);

  // 篡改中央目录声明的长度 → 解压后长度校验必须报错
  const lie = { ...epru, size: epru.size + 100 };
  assert.throws(() => readZipEntry(buf, lie), /与中央目录声明/);
});
