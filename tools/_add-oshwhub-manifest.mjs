#!/usr/bin/env node
/**
 * 把 oshwhub 抓下来的 8 块工程写进 datasets/manifest.json（S5）。
 *
 * 与其它 family 的差别：这些文件**没有 HTTP 直链**，只能通过编辑器客户端 API
 * `sys_FileManager.getProjectFileByProjectUuid(uuid)` 取（见 docs/findings.md F59）。
 * 所以条目带 `acquirer`，`url` 指向 oshwhub 的详情 API——那是"来源标识"，不是可下载链接。
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(ROOT, 'datasets/manifest.json');
const CACHE = join(ROOT, 'datasets/cache/oshwhub');

const ENTRIES = [
  {
    id: 'oshwhub-tspi3m', uuid: '2507dcb6e20646e29377e4abd4922bfa', file: 'tspi3m.epro2',
    title: '立创·泰山派3M（RK3576）开发板', owner: '立创开发板',
    note: '669 网络 / 85×57mm，含 560 块覆铜，是这批里最大的一块',
  },
  {
    id: 'oshwhub-liangshan-pai', uuid: '0c46759837334318aa4882d6d37f96fa', file: 'liangshan-pai.epro2',
    title: '立创·梁山派开发板', owner: '立创开发板',
    note: '文档 uuid 重复 688 个（F59 的样本）；PAD_NET 用 4 段式写法',
  },
  {
    id: 'oshwhub-eda-pager', uuid: 'd6f7528f939246efa27ed7e0ba022c6f', file: 'eda-pager.epro2',
    title: 'EDA-Pager 寻呼机', owner: 'EDA课程案例团队',
    note: '包里 4 份 PCB 文档（取记录最多的一份）；容器是 .epru',
  },
  {
    id: 'oshwhub-htx-bench', uuid: '42ad306f7a4042b29946cce0e11eaa6d', file: 'htx-bench.epro2',
    title: 'HTXStudio 手机床', owner: 'HTX工作室',
    note: '个人作者工程，2 层，覆铜 14 块',
  },
  {
    id: 'oshwhub-moji2', uuid: '506988101bcc4bb2b7382420751a0b7b', file: 'moji2.epro2',
    title: 'Moji 2.0 小智 AI 桌面机器人', owner: '阿慕希',
    note: '**板框未解析出（面积 0）**，与 F46 同族待查；图元/焊盘正常',
  },
  {
    id: 'oshwhub-usb-card', uuid: '2ebcd483df5c452db8171cfb9d59d4ad', file: 'usb-card.epro2',
    title: '数字生命卡 USB3.0', owner: 'zerox650',
    note: '走线密度最高的一块（2204 图元里 1839 条走线）',
  },
  {
    id: 'oshwhub-sw3538-pd', uuid: 'dff8db20c1ec4e4c94a0117b038f4699', file: 'sw3538-pd.epro2',
    title: 'SW3538 彩屏桌面充电站', owner: 'fei1554973967',
    note: '540 个焊盘 / 114 网络，电源类板',
  },
  {
    id: 'oshwhub-mocintosh-dock', uuid: '4990d61f134045f4a5ef23cac751fe20', file: 'mocintosh-dock.epro2',
    title: 'Mocintosh 桌面小副屏扩展坞', owner: 'lemon_wifi',
    note: '文档 uuid 重复 443 个；修 F59 前焊盘只有 14 个，修后 713 个',
  },
];

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
manifest.families = manifest.families ?? {};
manifest.families['oshwhub-user'] = 'oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）';

const have = new Set(manifest.sources.map((s) => s.id));
let added = 0;
for (const e of ENTRIES) {
  if (have.has(e.id)) continue;
  const path = join(CACHE, e.file);
  if (!existsSync(path)) { console.error(`缺文件：${path}`); continue; }
  const buf = readFileSync(path);
  manifest.sources.push({
    id: e.id,
    family: 'oshwhub-user',
    format: 'epro2',
    file: e.file,
    url: `https://oshwhub.com/api/project/${e.uuid}`,
    acquirer: 'lceda-pro:sys_FileManager.getProjectFileByProjectUuid',
    projectUuid: e.uuid,
    sha256: createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
    license: 'oshwhub 公开分享工程（作者见 note）；仅本机取证用，不再分发',
    note: `${e.title}（作者 ${e.owner}）—— ${e.note}`,
  });
  added++;
}
manifest.version = 4;
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1) + '\n', 'utf8');
console.log(`新增 ${added} 条；manifest 现在 ${manifest.sources.length} 个来源、version=${manifest.version}`);
console.log('family 统计：' + JSON.stringify(manifest.sources.reduce((a, s) => {
  a[s.family ?? 'kicad-demo'] = (a[s.family ?? 'kicad-demo'] ?? 0) + 1;
  return a;
}, {})));