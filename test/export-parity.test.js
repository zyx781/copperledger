/**
 * 出口同源：工作台导出的产物，必须与 CLI 写出的同一份东西**逐字一致**。
 *
 * 为什么值得单独测：UI 走的是"服务端内存对象 → 字符串"，CLI 走的是"文件 → 读回 → 字符串"，
 * 两条路径各有各的序列化/默认值。任何一边改了参数（标题、conn 的 topN、证据包的 withRepair），
 * 用户拿到的就是两份"看起来一样、其实不一样"的报告——这比没有报告更坏。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { classifyViolations } from '../src/verdict/classify.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { buildHtmlReport } from '../src/report/html.js';
import { packEvidence } from '../src/evidence/pack.js';
import { cmdReport } from '../src/cli/report.js';
import { cmdPack } from '../src/cli/pack.js';

const ROOT = resolve(import.meta.dirname, '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** 静音 CLI 的 stdout（测试里只关心它写了什么文件） */
function quiet(fn) {
  const log = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = log; }
}

test('report：工作台路径与 CLI 路径产出逐字节相同的 HTML', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-parity-'));
  try {
    const irPath = join(ROOT, 'cases', 'case3-seeded', 'ir.json');
    const drcPath = join(ROOT, 'cases', 'case3-seeded', 'drc.json');
    const ir = readJson(irPath);
    const drc = readJson(drcPath);

    const verdict = classifyViolations(ir, drc);
    const conn = buildConnectivity(ir, { topN: 20000 });
    const title = `${ir.project} · 判词归因报告`;

    // 工作台路径：server.js 里就是这么调的
    const uiHtml = buildHtmlReport(ir, verdict, conn, { title });

    const vPath = join(dir, 'verdict.json');
    const cPath = join(dir, 'conn.json');
    const oPath = join(dir, 'report.html');
    writeFileSync(vPath, JSON.stringify(verdict));
    writeFileSync(cPath, JSON.stringify(conn));
    const code = quiet(() => cmdReport([irPath, '--verdict', vPath, '--conn', cPath, '--out', oPath, '--title', title]));
    assert.equal(code, 0);
    const cliHtml = readFileSync(oPath, 'utf8');

    assert.equal(cliHtml.length, uiHtml.length, `长度不同：CLI ${cliHtml.length} / UI ${uiHtml.length}`);
    assert.equal(cliHtml, uiHtml);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pack：工作台导出的证据包与 CLI `pack` 的 parts / 摘要一致', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-parity-pack-'));
  try {
    const irPath = join(ROOT, 'cases', 'case3-seeded', 'ir.json');
    const drcPath = join(ROOT, 'cases', 'case3-seeded', 'drc.json');
    const ir = readJson(irPath);
    const drc = readJson(drcPath);

    // 工作台路径：server.js 里就是这么调的
    const uiPack = packEvidence(ir, drc, { withRepair: false });

    const outPath = join(dir, 'evidence.json');
    const code = quiet(() => cmdPack([irPath, '--drc', drcPath, '--out', outPath]));
    assert.equal(code, 0);
    const cliPack = readJson(outPath);

    assert.equal(cliPack.format, uiPack.format);
    // 比"用户拿到的那份 JSON"：文件往返会丢掉值为 undefined 的键，
    // 但序列化结果必须一致（deepEqual 会把这层差异当成不一致，见下）
    assert.equal(JSON.stringify(cliPack.parts), JSON.stringify(uiPack.parts));
    assert.equal(cliPack.digest, uiPack.digest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});