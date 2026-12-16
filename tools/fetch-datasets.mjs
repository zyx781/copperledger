#!/usr/bin/env node
/**
 * 下载外部板卡语料（`datasets/manifest.json` → `datasets/cache/`）。
 *
 *   node tools/fetch-datasets.mjs            # 下载缺的，校验已有文件的 sha256
 *   node tools/fetch-datasets.mjs --update-hashes   # 把实际 sha256 回填到 manifest（确认版本用）
 *   node tools/fetch-datasets.mjs --list     # 只列清单与本地状态
 *
 * 纪律：
 *   · 板文件**不进仓库**（体积 + 许可证），只把 URL 与 sha256 钉在清单里；
 *   · 下载后必须核对 sha256；清单里为 null 时只提示"未固定版本"，不当作通过；
 *   · 网络不通就报错退出，不伪造数据。
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const topology = process.argv.slice(2).includes('--topology');
if(topology && process.argv.includes('--extended')) throw Error('请选择一个样本清单');
const extended = topology || process.argv.slice(2).includes('--extended');
const MANIFEST = join(ROOT, topology?'datasets/topology.json':extended ? 'datasets/extended.json' : 'datasets/manifest.json');
const CACHE = join(ROOT, topology?'out/verify-v2/topology':extended ? 'out/wide/cache' : 'datasets/cache');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** 每种格式的本地文件名后缀（文件不随仓库分发，命名必须能反推格式） */
const EXT_OF = { kicad_pcb: '.kicad_pcb', epro2: '.epro2', epru: '.epru' };
const extOf = (src) => EXT_OF[src.format ?? 'kicad_pcb'] ?? `.${src.format}`;

async function download(url) {
  // 优先用 Node 自带 fetch（读 NODE_USE_ENV_PROXY / HTTPS_PROXY 的新版本会走代理）
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    // 退路：curl（Windows 自带；经代理时需 --ssl-no-revoke，否则 schannel 可能因吊销检查离线而失败）
    const tmp = join(CACHE, `.dl-${Date.now()}.tmp`);
    try {
      execFileSync('curl', ['-sSL', '--ssl-no-revoke', '-o', tmp, url], { stdio: 'inherit' });
      const buf = readFileSync(tmp);
      if (!buf.length) throw new Error('curl 得到空文件');
      return buf;
    } catch (e2) {
      throw new Error(`fetch 与 curl 都失败：${e.message} / ${e2.message}`);
    } finally {
      try { if (existsSync(tmp)) rmSync(tmp); } catch { /* 忽略清理失败 */ }
    }
  }
}

const args = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
if (extended && (args.includes('--update-hashes') || manifest.sources.some(s =>
  !/^(?:ext|probe)-[a-z0-9-]+$/.test(s.id) || s.format !== 'kicad_pcb' || !/^[a-f0-9]{64}$/.test(s.sha256) ||
  !/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[\da-f]{40}\/.+\.kicad_pcb$/.test(s.url)))) {
  throw new Error('扩展集只接受固定版本的公开 KiCad 文件，禁止自动更新哈希');
}
mkdirSync(CACHE, { recursive: true });

let changed = false;
const rows = [];
for (const src of manifest.sources) {
  const dest = join(CACHE, src.id + extOf(src));
  let buf = null;
  let downloaded = false;
  if (existsSync(dest) && !args.includes('--refresh')) {
    buf = readFileSync(dest);
  } else if (args.includes('--list')) {
    rows.push({ id: src.id, state: '本地缺少文件', bytes: 0 });
    continue;
  } else if (src.acquirer) {
    // 没有 HTTP 直链的语料（oshwhub 的工程文件只能经编辑器客户端 API 取，见 F59）：
    // 不假装能下载，也不当作校验失败——如实说"缺文件且需要客户端"。
    rows.push({ id: src.id, state: `需要编辑器客户端取件（${src.acquirer}）`, bytes: 0 });
    continue;
  } else {
    try {
      buf = await download(src.url);
      if (extended && sha256(buf) !== src.sha256) throw new Error('SHA-256 不匹配，未写入');
      writeFileSync(dest, buf);
      downloaded = true;
    } catch (e) {
      rows.push({ id: src.id, state: `下载失败（${e.message}）`, bytes: 0 });
      continue;
    }
  }
  const digest = sha256(buf);
  let state;
  if (!src.sha256) {
    state = '未固定版本（清单里 sha256 为空）';
    if (args.includes('--update-hashes')) { src.sha256 = digest; changed = true; state = '已回填 sha256'; }
  } else if (src.sha256 === digest) {
    state = downloaded ? '已下载并校验通过' : '校验通过';
  } else {
    state = `校验失败：清单 ${src.sha256.slice(0, 12)}… ≠ 实际 ${digest.slice(0, 12)}…`;
  }
  rows.push({ id: src.id, state, bytes: buf.length, digest });
}

if (args.includes('--list')) {
  for (const r of rows) console.log(`${r.id.padEnd(26)} ${String(r.bytes).padStart(9)} B  ${r.state}`);
  if (!rows.length || rows.some(r => r.state !== '校验通过')) process.exitCode = 2;
  process.exit();
}

for (const r of rows) console.log(`${r.id.padEnd(26)} ${String(r.bytes).padStart(9)} B  ${r.state}`);
if (changed) {
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log('\n已把 sha256 回填到 datasets/manifest.json（请把这次改动一起提交，版本才算钉住）');
}
const bad = rows.filter((r) => r.state.includes('失败'));
if (bad.length) {
  console.error(`\n${bad.length} 个文件有问题。网络不通时请先配代理；不要用空文件冒充数据。`);
  process.exitCode = 1;
} else {
  console.log(`\n就绪：${rows.filter((r) => !r.state.includes('失败')).length}/${rows.length} 块板，缓存在 ${CACHE}`);
  void statSync;
}
