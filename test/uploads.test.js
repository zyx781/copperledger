/**
 * 上传目录生命周期（`.cl-ui/`）的测试。
 *
 * 这一层的风险不是"功能不对"，而是"删错东西"——上传的是用户的设计资料。
 * 所以测试的重点是**边界**：只删自己命名的会话目录、只按 mtime 判断、不碰散落文件。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { usage, pruneUploads, clearUploads, sessionUsage, dirBytes } from '../src/web/uploads.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cl-uploads-'));
  const uploads = join(root, '.cl-ui');
  await mkdir(uploads, { recursive: true });

  const oldSession = join(uploads, 'aaaaaaaaaaaa');
  await mkdir(oldSession);
  await writeFile(join(oldSession, 'ir.json'), Buffer.alloc(1000, 1));

  const freshSession = join(uploads, 'bbbbbbbbbbbb');
  await mkdir(freshSession);
  await writeFile(join(freshSession, 'ir.json'), Buffer.alloc(2000, 2));

  // 不是我们命名的东西：不能碰
  await writeFile(join(uploads, 'notes.txt'), 'keep me');
  await mkdir(join(uploads, 'not ours!'));
  await writeFile(join(uploads, 'not ours!', 'x.txt'), 'keep me too');

  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600 * 1000);
  await utimes(oldSession, tenDaysAgo, tenDaysAgo);

  return { root, uploads, oldSession, freshSession };
}

test('usage：只统计自己命名的会话目录', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const u = usage(f.uploads);
  assert.equal(u.sessions, 2);
  assert.equal(u.bytes, 3000);
  assert.deepEqual(u.names.sort(), ['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
});

test('pruneUploads：只删过期会话，不碰新会话、散落文件与外来目录', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const r = pruneUploads(f.uploads, { maxAgeMs: 7 * 24 * 3600 * 1000 });
  assert.deepEqual(r.removed, ['aaaaaaaaaaaa']);
  assert.equal(r.bytesFreed, 1000);
  assert.equal(await dirBytes(f.freshSession), 2000);
  assert.equal(statSync(f.uploads + '/notes.txt').size, 7);
  assert.equal(statSync(f.uploads + '/not ours!/x.txt').size, 11);
});

test('clearUploads：清空全部会话，但保留散落文件与外来目录', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  assert.deepEqual(sessionUsage(f.uploads, 'bbbbbbbbbbbb'), { files: 1, bytes: 2000 });
  const r = clearUploads(f.uploads);
  assert.deepEqual(r.removed.sort(), ['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
  assert.equal(r.bytesFreed, 3000);
  assert.equal(usage(f.uploads).sessions, 0);
  assert.equal(statSync(f.uploads + '/notes.txt').size, 7);
  assert.equal(statSync(f.uploads + '/not ours!/x.txt').size, 11);
});