import test from 'node:test';
import assert from 'node:assert/strict';

import { indexDocs } from '../src/ir/project.js';

/**
 * F59：oshwhub 真实用户工程里，文档 uuid 重复是常态（`liangshan-pai` 有 688 个），
 * 而且重复的往往是一个空壳副本 + 一个真身。原来无条件保留第一份，
 * 于是器件引用到空封装 → 303 个焊盘实例全部 unresolved → 整板焊盘数归零且不报错。
 */

const doc = (uuid, n, docType = 'FOOTPRINT') => ({
  uuid, docType, records: Array.from({ length: n }, (_, i) => ({ hdr: { type: 'PAD', id: 'ie' + i } })),
});

test('uuid 重复时保留记录更全的那份（空壳在前）', () => {
  const { map, duplicates, replacedWithRicher } = indexDocs([doc('A', 0), doc('A', 4), doc('B', 1, 'PCB')]);
  assert.equal(map.size, 2);
  assert.equal(duplicates, 1);
  assert.equal(replacedWithRicher, 1);
  assert.equal(map.get('A').records.length, 4);
});

test('uuid 重复时保留记录更全的那份（空壳在后）', () => {
  const { map, replacedWithRicher } = indexDocs([doc('A', 4), doc('A', 0)]);
  assert.equal(map.get('A').records.length, 4);
  assert.equal(replacedWithRicher, 0, '真身在前时不需要替换');
});

test('不重复的文档索引不变、重复计数为 0', () => {
  const { map, duplicates, replacedWithRicher } = indexDocs([doc('A', 2), doc('B', 3), doc('C', 1)]);
  assert.equal(map.size, 3);
  assert.equal(duplicates, 0);
  assert.equal(replacedWithRicher, 0);
  assert.equal(map.get('B').records.length, 3);
});

test('没有 uuid 的文档不参与索引（也不计入重复）', () => {
  const { map, duplicates } = indexDocs([{ uuid: '', records: [] }, doc('A', 1)]);
  assert.equal(map.size, 1);
  assert.equal(duplicates, 0);
});