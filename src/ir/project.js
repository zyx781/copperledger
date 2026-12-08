/**
 * 工程文件装载：`.epro2`（zip 导出包）/ `.epru`（裸记录流）→ 文档集合。
 *
 * 两种容器同一份载荷。`.eprj2` 这类编辑器私有工程文件虽然也是 SQLite，
 * 但文档内容是加密历史（`history_data.dataStr` 是 base64 密文），
 * 本工具**不碰**它——那是编辑器的私有存储，不是交换格式。
 * 要离线判定，请用编辑器"导出工程"得到 `.epro2`。
 */

import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';

import { findEntry, isZip, listZipEntries, readZipEntry } from './zip.js';
import { parseRecordStream, splitDocuments } from './epru.js';

/**
 * 读一个工程文件。
 *
 * @param {string} filePath
 * @returns {{title:string, container:'zip'|'stream', entry:string, docs:import('./epru.js').Doc[], badLines:number[], sizeBytes:number}}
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

  return { title, container, entry, docs, badLines, sizeBytes: buf.length };
}

/**
 * 文档按 uuid 建索引（同名重复时保留第一份并计入重复数）。
 * @param {import('./epru.js').Doc[]} docs
 */
export function indexDocs(docs) {
  /** @type {Map<string,import('./epru.js').Doc>} */
  const map = new Map();
  let duplicates = 0;
  for (const d of docs) {
    if (!d.uuid) continue;
    if (map.has(d.uuid)) { duplicates++; continue; }
    map.set(d.uuid, d);
  }
  return { map, duplicates };
}