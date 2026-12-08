/**
 * 最小 ZIP 读取器（只读、零依赖）。
 *
 * 需要它的唯一理由：嘉立创 EDA 的工程导出包 `.epro2` 是一个 zip，里面装着
 * `*.epru` 记录流与一张缩略图。为了能**不装编辑器、不连会话**直接读工程，
 * 这里自己实现 zip 的中央目录解析，压缩数据交给内置 `node:zlib`。
 *
 * 支持：store（0）与 deflate（8）两种压缩方法 —— 这是 EDA 导出包实际会用到的全部。
 * 不支持 zip64、加密、分卷；遇到就报错，不静默产出错数据。
 */

import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const CEN_SIG = 0x02014b50;

/**
 * @typedef {{name:string, size:number, compressedSize:number, method:number,
 *            localOffset:number, crc32:number}} ZipEntry
 */

/**
 * 判断一段字节是否是 zip。
 * @param {Buffer} buf
 */
export function isZip(buf) {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

/**
 * 从尾部找 EOCD。注释最长 65535 字节，所以只需回扫这么远。
 * @param {Buffer} buf
 */
function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

/**
 * 列出 zip 里的条目。
 * @param {Buffer} buf
 * @returns {ZipEntry[]}
 */
export function listZipEntries(buf) {
  if (!isZip(buf)) throw new Error('不是 zip（缺少 PK\\x03\\x04 头）');
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('找不到 zip 的 EOCD 目录');

  // zip64 的定位器紧挨在 EOCD 之前；本实现不支持，明确报错而不是给出半截结果
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === EOCD64_LOCATOR_SIG) {
    throw new Error('不支持 zip64（工程导出包不应出现；若出现请反馈样本）');
  }

  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  /** @type {ZipEntry[]} */
  const out = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) {
      throw new Error(`中央目录第 ${i} 条损坏（offset ${p}）`);
    }
    const flags = buf.readUInt16LE(p + 8);
    if (flags & 0x1) throw new Error('不支持加密 zip 条目');
    const method = buf.readUInt16LE(p + 10);
    const crc32 = buf.readUInt32LE(p + 16);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (size === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`条目 ${name} 使用 zip64 字段，不支持`);
    }
    out.push({ name, size, compressedSize, method, localOffset, crc32 });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * 取出一个条目的原始字节。
 * @param {Buffer} buf
 * @param {ZipEntry} entry
 * @returns {Buffer}
 */
export function readZipEntry(buf, entry) {
  const p = entry.localOffset;
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error(`条目 ${entry.name} 的本地头损坏`);
  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const rawData = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(rawData);
  if (entry.method === 8) return inflateRawSync(rawData);
  throw new Error(`条目 ${entry.name} 使用不支持的压缩方法 ${entry.method}`);
}

/**
 * 按后缀找条目。
 * @param {ZipEntry[]} entries
 * @param {RegExp} re
 */
export function findEntry(entries, re) {
  return entries.find((e) => re.test(e.name) && e.size > 0) ?? null;
}