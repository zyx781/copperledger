/**
 * 工程文件装载：`.epro2`（zip 导出包）/ `.epru`（裸记录流）→ 文档集合。
 *
 * 两种容器同一份载荷。`.eprj2` 这类编辑器私有工程文件虽然也是 SQLite，
 * 但文档内容是加密历史（`history_data.dataStr` 是 base64 密文），
 * 本工具**不碰**它——那是编辑器的私有存储，不是交换格式。
 * 要离线判定，请用编辑器"导出工程"得到 `.epro2`。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';

import { findEntry, isZip, listZipEntries, readZipEntry } from './zip.js';
import { parseRecordStream, splitDocuments } from './epru.js';

/**
 * 读一个工程文件。
 *
 * @param {string} filePath
 * @returns {{title:string, container:'zip'|'stream', entry:string, docs:import('./epru.js').Doc[], badLines:number[], sizeBytes:number, sourceSha256:string}}
 */
export function readProjectFile(filePath) {
  const buf = readFileSync(filePath);
  const ext = extname(filePath).toLowerCase();
  let text;
  let container;
  let entry;

  if (isZip(buf)) {
    container = 'zip';
    const entries = listZipEntries(buf);
    const e = findEntry(entries, /\.epru$/i) ?? findEntry(entries, /\.(esch2|epcb2|epan2|json)$/i);
    if (!e) throw new Error(`${filePath}: zip 里找不到 .epru 记录流（条目：${entries.map((x) => x.name).join(', ')}）`);
    entry = e.name;
    text = readZipEntry(buf, e).toString('utf8');
  } else {
    container = 'stream';
    entry = basename(filePath);
    text = buf.toString('utf8');
  }

  const { records, badLines } = parseRecordStream(text);
  const docs = splitDocuments(records);
  const title =
    docs.find((d) => ext === '.epro2' && d.docType === 'META')?.meta?.title ??
    docs.find((d) => d.docType === 'SCH_PAGE')?.meta?.title ??
    basename(filePath, ext);

  return { title, container, entry, docs, badLines, sizeBytes: buf.length, sourceSha256:createHash('sha256').update(buf).digest('hex') };
}

/**
 * 文档按 uuid 建索引。
 *
 * **重复 uuid 在真实工程里是常态**（实测 oshwhub 的 `liangshan-pai` 有 688 个），
 * 而且重复的往往是一个"空壳 / 截断副本"和一个真身。原来无条件保留第一份，
 * 于是器件引用到空封装 → 焊盘实例全部 unresolved → 整板焊盘数归零，且不报错（F59）。
 *
 * 现在保留**记录数最多**的那份：空壳天然记录少。这不是猜语义，只是"两份同名文档里
 * 取内容更全的那个"，并如实把重复数返回给调用方。
 *
 * @param {import('./epru.js').Doc[]} docs
 */
export function indexDocs(docs) {
  /** @type {Map<string,import('./epru.js').Doc>} */
  const map = new Map();
  let duplicates = 0;
  let replacedWithRicher = 0;
  for (const d of docs) {
    if (!d.uuid) continue;
    const prev = map.get(d.uuid);
    if (prev) {
      duplicates++;
      if ((d.records?.length ?? 0) > (prev.records?.length ?? 0)) {
        map.set(d.uuid, d);
        replacedWithRicher++;
      }
      continue;
    }
    map.set(d.uuid, d);
  }
  return { map, duplicates, replacedWithRicher };
}