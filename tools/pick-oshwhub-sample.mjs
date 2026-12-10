#!/usr/bin/env node
/**
 * 从 嘉立创开源广场（oshwhub）抽一批**公开分享的 pro 工程**进抽查库。
 *
 * 为什么要有"抽样规则"而不是"挑好看的"：现在的 8 块用户板是 oshwhub 列表前几页里
 * 人工挑出来的（`docs/datasets.md` §4 第 5 条自己写着"不是随机抽样，不足以谈分布"）。
 * 这个工具把规则写死在代码里，任何人重跑都拿到同一批：
 *
 *   · 只取 `origin=pro` 的公开工程（publish=true）
 *   · 排除官方团队（立创 / 嘉立创 / 课程案例…）与开发板类（它们由官方族覆盖，重复）
 *   · 已在本仓库 manifest 里的 uuid 不重复加
 *   · 候选按 (page, 列表顺序) 排好，按**固定步长**取——不按体积、不按人气挑
 *
 *   node tools/pick-oshwhub-sample.mjs [--pages 12] [--want 10] [--out datasets/cache/_oshwhub-sample.json]
 *
 * 输出：候选清单（含 uuid / 名称 / 作者 / 页面），以及每个的 `sampleIndex`，
 * 供 `acquire` 步骤逐个取件（取件要用客户端 API，见 docs/findings.md F59）。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const args = process.argv.slice(2);
const argOf = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const PAGES = Number(argOf('--pages', 12));
const WANT = Number(argOf('--want', 10));
const OUT = argOf('--out', 'datasets/cache/_oshwhub-sample.json');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';
/** 官方/课程作者：它们由官方族（jlc-official）覆盖，这里排除 */
const OFFICIAL = /(立创|嘉立创|EDA课程|课程案例|JLC|easyeda|oshwhub官方)/i;
/** 开发板/核心板类：同上 */
const BOARDY = /(开发板|核心板|评估板|扩展板|底板|模组|最小系统|邮票孔)/;
/** 超大板：单块解析要几分钟，抽样阶段先避开（与 F59 同一策略） */
const MAX_BYTES = 8 * 1024 * 1024;

const manifest = JSON.parse(readFileSync(join(ROOT, 'datasets/manifest.json'), 'utf8'));
const have = new Set(manifest.sources.map((s) => s.projectUuid).filter(Boolean));

/** @type {{uuid:string,name:string,owner:string,path:string,page:number,index:number}[]} */
const cands = [];
for (let page = 1; page <= PAGES; page++) {
  const url = `https://oshwhub.com/api/project?page=${page}&size=20&origin=pro`;
  let json;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) { console.error(`page ${page} → HTTP ${res.status}`); continue; }
    json = await res.json();
  } catch (e) {
    console.error(`page ${page} → ${e.message}`);
    continue;
  }
  const arr = json.result?.projects ?? [];
  arr.forEach((x, i) => {
    if (!x.uuid || have.has(x.uuid)) return;
    const owner = x.owner?.nickname ?? '';
    const name = String(x.name ?? '');
    if (x.publish === false) return;
    if (OFFICIAL.test(owner) || OFFICIAL.test(name)) return;
    if (BOARDY.test(name)) return;
    cands.push({ uuid: x.uuid, name, owner, path: x.path ?? '', page, index: i });
  });
  await new Promise((r) => setTimeout(r, 150));
}

if (!cands.length) {
  console.error('一个候选都没有：检查网络（oshwhub 列表 API 直连即可）或 --pages');
  process.exit(2);
}

// 系统抽样：固定步长取 WANT 个，起点固定为 0 —— 任何人重跑得到同一批
const stride = Math.max(1, Math.floor(cands.length / WANT));
const picked = [];
for (let i = 0; i < cands.length && picked.length < WANT; i += stride) {
  picked.push({ ...cands[i], sampleIndex: picked.length, stride, pool: cands.length });
}

writeFileSync(join(ROOT, OUT), JSON.stringify({
  generatedAt: new Date().toISOString(),
  rule: {
    source: 'https://oshwhub.com/api/project?page=N&size=20&origin=pro',
    pages: PAGES, want: WANT, stride, pool: cands.length,
    exclude: ['官方/课程作者', '开发板/核心板类', '已在 manifest 的 uuid'],
    note: '按 (page, 列表顺序) 排序后固定步长抽样，不按体积/人气挑选',
  },
  picked,
}, null, 1), 'utf8');

console.log(`候选池 ${cands.length} 个（${PAGES} 页、已排除官方/开发板/已有）；步长 ${stride} → 抽 ${picked.length} 个`);
for (const p of picked) {
  console.log(`  [${p.sampleIndex}] ${p.uuid}  ${p.name.slice(0, 28).padEnd(30)} @${p.owner}  p${p.page}`);
}
console.log(`\n写出 ${OUT}`);
if (existsSync(join(ROOT, OUT))) {
  console.log(`下一步：逐个取件（需要客户端会话，见 docs/findings.md F59）`);
}