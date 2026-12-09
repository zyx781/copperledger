#!/usr/bin/env node
/**
 * 抓 oshwhub 前端 JS bundle，把里面出现的 `/api/...` 路径全捞出来（S5 用，临时工具）。
 *
 * 目的：不猜端点，直接从"前端实际调用"里读出所有工程相关接口，
 * 一次判定"有没有工程文件下载端点"。
 *
 *   node tools/_mine-oshwhub-api.mjs [--limit 40]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROBE = join(ROOT, 'datasets/cache/oshwhub-probe');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36';
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : 40;

const page = readFileSync(join(PROBE, 'page.html'), 'utf8');
const scripts = [...page.matchAll(/src="([^"]+\.js[^"]*)"/g)].map((m) => m[1])
  .map((u) => (u.startsWith('//') ? 'https:' + u : u.startsWith('/') ? 'https://oshwhub.com' + u : u));
const uniq = [...new Set(scripts)].slice(0, LIMIT);
console.log(`页面引用脚本 ${scripts.length} 个，取前 ${uniq.length}`);

const apiPaths = new Map(); // path → 出现次数
const hits = []; // 含"下载/文件"语义的上下文

const save = (name, buf) => {
  mkdirSync(PROBE, { recursive: true });
  writeFileSync(join(PROBE, name), buf);
};

let ok = 0;
for (const url of uniq) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) { console.log(`  ${res.status} ${url}`); continue; }
    const txt = await res.text();
    ok++;
    save('js-' + url.split('/').pop().split('?')[0], Buffer.from(txt, 'utf8'));
    for (const m of txt.matchAll(/["'`](\/api\/[A-Za-z0-9_\-/{}$:.]{2,80})["'`]/g)) {
      const p = m[1];
      apiPaths.set(p, (apiPaths.get(p) ?? 0) + 1);
    }
    for (const m of txt.matchAll(/.{80}(?:download|zip|epro2|eprj|ossUrl|fileUrl|sourceFile).{80}/gi)) {
      hits.push({ url, ctx: m[0] });
    }
  } catch (e) {
    console.log(`  ERR ${url} ${e.message}`);
  }
}
console.log(`成功抓取 ${ok} 个脚本，发现 ${apiPaths.size} 个 API 路径`);

const projectish = [...apiPaths.entries()]
  .filter(([p]) => /project/i.test(p))
  .sort((a, b) => b[1] - a[1]);
console.log('\n工程相关 API：');
for (const [p, n] of projectish) console.log(`  ${String(n).padStart(3)} × ${p}`);

const fileish = [...apiPaths.entries()].filter(([p]) => /(download|zip|file|export|attachment|archive|clone|fork)/i.test(p));
console.log('\n文件/下载相关 API：');
for (const [p, n] of fileish.sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)} × ${p}`);

console.log('\n代码里含 download/zip/epro2/ossUrl 的上下文（前 20）：');
for (const h of hits.slice(0, 20)) console.log(`  [${h.url.split('/').pop()}] …${h.ctx.replace(/\s+/g, ' ')}…`);

writeFileSync(join(PROBE, 'api-paths.json'), JSON.stringify([...apiPaths.entries()], null, 1), 'utf8');