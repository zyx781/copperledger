/**
 * 最小 ZIP 读取器（只读、零依赖）。
 *
 * 需要它的唯一理由：嘉立创 EDA 的工程导出包 `.epro2` 是一个 zip，里面装着
 * `*.epru` 记录流与一张缩略图。为了能**不装编辑器、不连会话**直接读工程，
 * 这里自己实现 zip 的中央目录解析，压缩数据交给内置 `node:zlib`。
 *
 * 支持：store（0）与 deflate（8）两种压缩方法 —— 这是 EDA 导出包实际会用到的全部。
 * 不支持 zip64、加密、分卷；遇到就报错，不静默产出错数据。
 *
 * ## 输入加固（评审意见"解析与性能加固待补"）
 *
 * 读别人的压缩包 = 读一段不受控的字节。本模块做三件事：
 *   1. **CRC32 校验**：解压后再核对，压缩流被改过/损坏不会被当成正常数据继续跑；
 *   2. **解压后长度校验**：与中央目录声明的 `size` 不一致即报错（防 zip 炸弹的第一道闸）；
 *   3. **资源配额**：条目数、单条目与总量上限，超限直接拒绝而不是把内存吃满。
 * 这些都是"宁可报错也不猜"的同类要求。
 */

import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const CEN_SIG = 0x02014b50;

/** 默认资源配额 */
export const ZIP_LIMITS = {
  maxEntries: 20000,
  maxEntryBytes: 256 * 1024 * 1024,   // 单条目解压后 256 MB
  maxTotalBytes: 512 * 1024 * 1024,   // 全部解压后 512 MB
};

/** CRC32 表（表驱动，与写入端同算法） */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

/**
 * @param {Buffer} buf
 * @returns {number}
 */
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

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
 * @param {{maxEntries?:number}} [limits]
 * @returns {ZipEntry[]}
 */
export function listZipEntries(buf, limits = {}) {
  const maxEntries = limits.maxEntries ?? ZIP_LIMITS.maxEntries;
  if (!isZip(buf)) throw new Error('不是 zip（缺少 PK\\x03\\x04 头）');
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('找不到 zip 的 EOCD 目录');

  // zip64 的定位器紧挨在 EOCD 之前；本实现不支持，明确报错而不是给出半截结果
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === EOCD64_LOCATOR_SIG) {
    throw new Error('不支持 zip64（工程导出包不应出现；若出现请反馈样本）');
  }

  const count = buf.readUInt16LE(eocd + 10);
  if (count > maxEntries) throw new Error(`zip 条目数 ${count} 超出上限 ${maxEntries}（拒绝解析）`);
  let p = buf.readUInt32LE(eocd + 16);
  /** @type {ZipEntry[]} */
  const out = [];
  let declaredTotal = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) {
      throw new Error(`中央目录第 ${i} 条损坏（offset ${p}）`);
    }
    const flags = buf.readUInt16LE(p + 8);
    if (flags & 0x1) throw new Error('不支持加密 zip 条目');
    const method = buf.readUInt16LE(p + 10);
    const crc32Value = buf.readUInt32LE(p + 16);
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
    if (size > (ZIP_LIMITS.maxEntryBytes)) {
      throw new Error(`条目 ${name} 解压后 ${size} 字节超出上限 ${ZIP_LIMITS.maxEntryBytes}`);
    }
    declaredTotal += size;
    if (declaredTotal > ZIP_LIMITS.maxTotalBytes) {
      throw new Error(`zip 解压总量超出上限 ${ZIP_LIMITS.maxTotalBytes} 字节（疑似压缩炸弹）`);
    }
    out.push({ name, size, compressedSize, method, localOffset, crc32: crc32Value });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * 取出一个条目的原始字节，并校验 CRC 与长度。
 *
 * @param {Buffer} buf
 * @param {ZipEntry} entry
 * @returns {Buffer}
 */
export function readZipEntry(buf, entry) {
  const p = entry.localOffset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== 0x04034b50) throw new Error(`条目 ${entry.name} 的本地头损坏`);
  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new Error(`条目 ${entry.name} 的数据区越过文件末尾`);
  const rawData = buf.subarray(start, end);
  let out;
  if (entry.method === 0) out = Buffer.from(rawData);
  else if (entry.method === 8) {
    try {
      out = inflateRawSync(rawData, { maxOutputLength: ZIP_LIMITS.maxEntryBytes });
    } catch (e) {
      throw new Error(`条目 ${entry.name} 解压失败（压缩数据已损坏或被修改）：${e?.message ?? e}`);
    }
  } else throw new Error(`条目 ${entry.name} 使用不支持的压缩方法 ${entry.method}`);

  // 解压后长度 + CRC 双向校验：压缩流被改过、被截断、或被伪造成"炸弹"都会在这里停住
  if (out.length !== entry.size) {
    throw new Error(`条目 ${entry.name} 解压后 ${out.length} 字节，与中央目录声明的 ${entry.size} 不符`);
  }
  if (crc32(out) !== entry.crc32) {
    throw new Error(`条目 ${entry.name} CRC32 校验失败（数据已损坏或被修改）`);
  }
  return out;
}

/**
 * 按后缀找条目。
 * @param {ZipEntry[]} entries
 * @param {RegExp} re
 */
export function findEntry(entries, re) {
  return entries.find((e) => re.test(e.name) && e.size > 0) ?? null;
}