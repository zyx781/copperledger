#!/usr/bin/env node
/**
 * 从 oshwhub 列表 API 里挑"真实个人作者"的 pro 工程当候选（S5）。
 *   node tools/_pick-oshwhub.mjs [--pages 6] [--limit 12]
 * 过滤：publish=true、owner 不是官方团队、名字不像官方开发板。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36';
const argOf = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const PAGES = argOf('--pages', 6);
const LIMIT = argOf('--limit', 12);

const OFFICIAL = /(立创|嘉立创|EDA课程|课程案例|JLC|easyeda)/i;
const BOARDY = /(开发板|核心板|评估板|扩展板|底板|模组|最小系统)/;

const cands = [];
for (let page = 1; page <= PAGES; page++) {
  const url = `https://oshwhub.com/api/project?page=${page}&size=20&origin=pro`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) { console.error(`page ${page} → ${res.status}`); continue; }
  const j = await res.json();
  const arr = j.result?.projects ?? [];
  for (const x of arr) {
    const owner = x.owner?.nickname ?? '';
    if (!x.publish) continue;
    if (OFFICIAL.test(owner)) continue;
    if (BOARDY.test(x.name ?? '')) continue;
    cands.push({ uuid: x.uuid, name: x.name, owner, path: x.path, page });
  }
  await new Promise((r) => setTimeout(r, 200));
}

console.log(`候选 ${cands.length} 个（个人作者、非开发板、已发布）：`);
for (const c of cands.slice(0, LIMIT)) {
  console.log(`  ${c.uuid}  ${String(c.name).slice(0, 30).padEnd(32)} @${c.owner}  p${c.page}`);
}
console.log('\nJSON：');
console.log(JSON.stringify(cands.slice(0, LIMIT).map((c) => ({ uuid: c.uuid, name: c.name, owner: c.owner, path: c.path })), null, 1));