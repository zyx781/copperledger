/**
 * 规范化 JSON 与哈希。
 *
 * 目的只有一个：让"同一份内容"在任何机器上算出同一个指纹。
 * 因此：键按字典序排序、数字用最短往返表示（`Number.prototype.toString` 本身即最短往返）、
 * 不含时间戳与路径。证据包的完整性校验与复算比对都建立在这个函数上。
 */

import { createHash } from 'node:crypto';

/**
 * 规范化序列化（键排序、去空白）。
 * @param {any} v
 * @returns {string}
 */
export function canonicalJson(v) {
  if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(String(v));
}

/**
 * @param {any} v
 * @returns {string} 64 位十六进制
 */
export function sha256Hex(v) {
  const s = typeof v === 'string' ? v : canonicalJson(v);
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** 把一个对象变成 `{digest, size}` 的可比对摘要 */
export function digestOf(v) {
  const s = canonicalJson(v);
  return { digest: sha256Hex(s), bytes: Buffer.byteLength(s, 'utf8') };
}