#!/usr/bin/env node
/**
 * oshwhub 端点探测（S5 用，临时工具）。
 *
 *   node tools/_probe-oshwhub.mjs list            # 列表 API 还通不通，拿几个 uuid
 *   node tools/_probe-oshwhub.mjs detail <uuid>   # 详情 API 有哪些字段
 *   node tools/_probe-oshwhub.mjs html <uuid>     # 详情页 HTML 里有没有文件/下载线索
 *   node tools/_probe-oshwhub.mjs url <url>       # 任意 URL 探一发
 *
 * 需要代理时先设 HTTPS_PROXY 与 NODE_USE_ENV_PROXY=1。
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'datasets/cache/oshwhub-probe');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

async function get(url, { raw = false } = {}) {
  const t0 = Date.now();
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: raw ? 'text/html,*/*' : 'application/json,*/*', 'Accept-Language': 'zh-CN,zh;q=0.9' },
    redirect: 'follow',
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type'), url: res.url, bytes: buf.length, ms: Date.now() - t0, body: buf };
}

const save = (name, buf) => {
  mkdirSync(OUT, { recursive: true });
  const p = join(OUT, name);
  writeFileSync(p, buf);
  return p;
};

const mode = process.argv[2] ?? 'list';
const arg = process.argv[3] ?? '';

if (mode === 'list') {
  const url = 'https://oshwhub.com/api/project?page=1&size=12&origin=pro';
  const r = await get(url);
  console.log(`GET ${url}\n  ${r.status} ${r.type} ${r.bytes}B ${r.ms}ms → ${r.url}`);
  save('list.json', r.body);
  let j = null;
  try { j = JSON.parse(r.body.toString('utf8')); } catch { /* 可能是 HTML */ }
  if (!j) { console.log('  不是 JSON，前 400 字：\n' + r.body.toString('utf8').slice(0, 400)); process.exit(0); }
  console.log('  顶层键：' + Object.keys(j).join(', '));
  const arr = j.result?.lists ?? j.result?.list ?? j.data?.list ?? j.lists ?? j.list ?? [];
  console.log(`  条目 ${Array.isArray(arr) ? arr.length : 0}`);
  for (const x of (arr ?? []).slice(0, 6)) {
    console.log(`    ${x.uuid}  ${(x.title ?? x.name ?? '').slice(0, 40)}  pro=${x.isPro ?? x.pro ?? '?'} open=${x.isOpenSource ?? '?'}`);
  }
  if (arr?.[0]) console.log('\n第一条的字段：' + Object.keys(arr[0]).join(', '));
} else if (mode === 'detail') {
  for (const p of ['', '/detail', '/info']) {
    const url = `https://oshwhub.com/api/project/${arg}${p}`;
    try {
      const r = await get(url);
      console.log(`GET ${url}\n  ${r.status} ${r.type} ${r.bytes}B ${r.ms}ms`);
      save(`detail${p.replace(/\//g, '-')}.json`, r.body);
      try {
        const j = JSON.parse(r.body.toString('utf8'));
        console.log('  键：' + Object.keys(j.result ?? j).join(', ').slice(0, 600));
      } catch { console.log('  非 JSON 前 200 字：' + r.body.toString('utf8').slice(0, 200)); }
    } catch (e) {
      console.log(`GET ${url} → ${e.message}`);
    }
  }
} else if (mode === 'html') {
  for (const p of ['', '/pro']) {
    const url = `https://oshwhub.com${p}/${arg}`;
    try {
      const r = await get(url, { raw: true });
      const txt = r.body.toString('utf8');
      console.log(`GET ${url}\n  ${r.status} ${r.type} ${r.bytes}B ${r.ms}ms`);
      save(`page${p.replace(/\//g, '-')}.html`, r.body);
      for (const pat of ['.epro2', '.eprj', 'download', 'oss', 'fileUrl', 'zip', '__NEXT_DATA__', 'window.__', 'sourceFile', 'attachment']) {
        const n = (txt.match(new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length;
        if (n) console.log(`  命中 ${pat}: ${n}`);
      }
    } catch (e) {
      console.log(`GET ${url} → ${e.message}`);
    }
  }
} else if (mode === 'url') {
  const r = await get(arg, { raw: !/api/.test(arg) });
  console.log(`GET ${arg}\n  ${r.status} ${r.type} ${r.bytes}B ${r.ms}ms → ${r.url}`);
  const head = r.body.subarray(0, 300).toString('utf8').replace(/\s+/g, ' ');
  console.log('  前 300 字：' + head);
  const sig = r.body.subarray(0, 4).toString('hex');
  if (r.bytes > 1000) console.log(`  签名 ${sig}（504b0304=zip / 89504e47=png / 425a= bz2）`);
}