/**
 * 命令行参数解析的**反向门禁**：三类"写错参数却打绿"的旧行为，逐条钉死。
 *
 * 背景（F105）：`src/cli/*.js` 原来各自抄一段 6 行解析循环，谁都没校验。于是：
 *
 *   1. `verdict … --fail-on rael`（值拼错）→ 旧版把 `fail-on` 设成 `'rael'`，
 *      两个 `if` 都不命中，**退出码 0**：门禁没开，CI 却打绿。这是最坏的一种失败——
 *      它把"检查没跑"变成"检查通过"，而且日志里只有一句正常的统计。
 *   2. `verdict … --out`（漏了值）→ 旧版记成 `true`，真的写出一个名叫 `true` 的文件。
 *   3. `verdict … --jsn`（开关拼错）→ 旧版当没写，打人类可读文本、退出码 0；
 *      脚本拿 `JSON.parse(stdout)` 去解，报的是"意外的 token"这种与真因无关的错。
 *
 * 现在统一到 `src/cli/args.js`：未知参数、缺值、非法枚举值一律退出码 2（"没跑起来"），
 * 并给出最接近的合法写法。本文件的每一条测试名都写清"旧行为 → 新契约"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs, readArgs, closest, ArgError } from '../src/cli/args.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BIN = resolve(ROOT, 'bin', 'copperledger.js');
const IR = join(ROOT, 'cases', 'case3-seeded', 'ir.json');
const DRC = join(ROOT, 'cases', 'case3-seeded', 'drc.json');

/** @param {string[]} args */
function run(args) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: ROOT });
}

const SPEC = {
  bool: ['--json'],
  value: ['--ir', '--drc', '--out'],
  enum: { '--fail-on': ['real', 'any'] },
};

// ---------------------------------------------------------------- 解析层

test('parseArgs：位置参数 / 开关 / 取值三者分开，取值不会吞掉后面的开关', () => {
  const a = parseArgs(['x.json', '--json', '--drc', 'd.json', '--fail-on', 'real'], SPEC);
  assert.deepEqual(a._, ['x.json']);
  assert.equal(a.json, true);
  assert.equal(a.drc, 'd.json');
  assert.equal(a['fail-on'], 'real');
});

test('parseArgs：`--k=v` 内联取值（旧版会把 `--out=x` 当成名为 `out=x` 的开关，静默丢掉）', () => {
  const a = parseArgs(['--out=v.json', '--drc=d.json', 'y.json'], SPEC);
  assert.equal(a.out, 'v.json');
  assert.equal(a.drc, 'd.json');
  assert.deepEqual(a._, ['y.json']);
});

test('parseArgs：未知参数抛 ArgError，并给出最接近的名字（旧版静默忽略）', () => {
  assert.throws(() => parseArgs(['--jsn'], SPEC), (e) => {
    assert.ok(e instanceof ArgError);
    assert.equal(e.code, 2);
    assert.match(e.message, /未知参数 --jsn/);
    assert.match(e.message, /是不是想写 --json/);
    return true;
  });
});

test('parseArgs：枚举值非法抛 ArgError，提示里必须写清"不会退化成通过"（旧版退出码 0）', () => {
  assert.throws(() => parseArgs(['--fail-on', 'rael'], SPEC), (e) => {
    assert.equal(e.code, 2);
    assert.match(e.message, /只接受 real \/ any/);
    assert.match(e.message, /是不是想写 "real"/);
    assert.match(e.hint, /不是 0/);
    return true;
  });
});

test('parseArgs：取值参数后面没值（到末尾 / 紧跟另一个开关）都报错，不再冒充 true', () => {
  assert.throws(() => parseArgs(['--out'], SPEC), /--out 需要一个值/);
  assert.throws(() => parseArgs(['--out', '--json'], SPEC), /--out 需要一个值/);
  assert.throws(() => parseArgs(['--out='], SPEC), /值是空的/);
});

test('parseArgs：开关后面跟 `=值` 报错（旧版把它当普通键存进去，永远不生效）', () => {
  assert.throws(() => parseArgs(['--json=1'], SPEC), /--json 是开关/);
});

test('parseArgs：`--` 之后全部是位置参数（文件名里带 `--` 时唯一的写法）', () => {
  const a = parseArgs(['--json', '--', '--weird-name.json', 'b.json'], SPEC);
  assert.equal(a.json, true);
  assert.deepEqual(a._, ['--weird-name.json', 'b.json']);
});

test('parseArgs：重复给同一个取值参数，后者胜（与旧行为一致，不制造新错误）', () => {
  assert.equal(parseArgs(['--drc', 'a.json', '--drc', 'b.json'], SPEC).drc, 'b.json');
});

test('parseArgs：`--help` 对所有命令都认；`--version` 不冒充（命令里没有这个概念）', () => {
  assert.equal(parseArgs(['--help'], SPEC).help, true);
  assert.throws(() => parseArgs(['--version'], SPEC), /未知参数 --version/);
});

test('readArgs：`--help` 打用法并退出 0（不再因为缺位置参数报成输入错误）', () => {
  const logs = [];
  const orig = console.log;
  console.log = (s) => logs.push(String(s));
  try {
    const p = readArgs(['--help'], SPEC, { cmd: 'verdict', usage: 'copperledger verdict <ir.json>' });
    assert.equal(p.ok, false);
    assert.equal(p.code, 0);
  } finally {
    console.log = orig;
  }
  assert.match(logs.join('\n'), /用法：copperledger verdict/);
});

test('closest：距离相近才建议，离谱的不硬猜', () => {
  assert.equal(closest('rael', ['real', 'any']), 'real');
  assert.equal(closest('jsn', ['--json', '--drc']), '--json');
  assert.equal(closest('zzz', ['real', 'any']), null);
});

// ---------------------------------------------------------------- 命令层（旧行为 → 新契约）

test('verdict：`--fail-on rael` 退出 2（旧行为：门禁静默失效、退出 0）', () => {
  const p = run(['verdict', IR, '--drc', DRC, '--fail-on', 'rael']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /只接受 real \/ any/);
  assert.doesNotMatch(p.stdout, /真实违规/);
});

test('verdict：`--fail-on real` 仍然真的拦（案例有真实违规 → 退出 1），没有被"修参数"修软', () => {
  const p = run(['verdict', IR, '--drc', DRC, '--fail-on', 'real', '--json']);
  assert.equal(p.status, 1, p.stderr);
  const report = JSON.parse(p.stdout);
  assert.ok(report.realCount > 0, `期望有真实违规，实际 ${report.realCount}`);
});

test('verdict：`--fail-on any` 也接受（枚举是白名单，不是只认 real）', () => {
  const p = run(['verdict', IR, '--drc', DRC, '--fail-on', 'any', '--json']);
  assert.ok(p.status === 0 || p.status === 1, p.stderr);
  assert.doesNotThrow(() => JSON.parse(p.stdout));
});

test('verdict：未知开关 `--jsn` 退出 2（旧行为：打文本、退出 0，JSON 消费方拿到脏输入）', () => {
  const p = run(['verdict', IR, '--drc', DRC, '--jsn']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /未知参数 --jsn/);
});

test('verdict：`--out` 漏值退出 2，且**不会**写出名叫 true 的文件（旧行为会）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-args-'));
  try {
    const p = spawnSync(process.execPath, [BIN, 'verdict', IR, '--drc', DRC, '--out'], {
      encoding: 'utf8',
      cwd: dir,
    });
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /需要一个值/);
    assert.equal(existsSync(join(dir, 'true')), false, '不该生成名为 true 的输出文件');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verdict：`--out=<路径>` 内联写法可用，文件真的写出来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cl-args-'));
  try {
    const out = join(dir, 'v.json');
    const p = run(['verdict', IR, '--drc', DRC, `--out=${out}`, '--json']);
    assert.ok(p.status === 0 || p.status === 1, p.stderr);
    assert.ok(existsSync(out), '内联 --out 没写出文件');
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).project !== undefined, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rules：`--fail-on unsaf` 退出 2（同一条缺陷在第五条命令里的复发点）', () => {
  const p = run(['rules', DRC, '--fail-on', 'unsaf']);
  assert.equal(p.status, 2, p.stdout + p.stderr);
  assert.match(p.stderr, /只接受 unsafe \/ any/);
});

test('current：`--config` 漏值退出 2 且报的是参数错误（旧行为：记成 true，去读名叫 true 的文件）', () => {
  const p = run(['current', IR, '--config']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /--config 需要一个值/);
});

test('elec：未知参数退出 2（`--domain-a` 是合法参数，别把合法参数也拦了）', () => {
  const p = run(['elec', IR, '--config', 'nope.json', '--domainx', 'P']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /未知参数 --domainx/);

  const ok = run(['elec', IR, '--config', 'nope.json', '--domain-a', 'P', '--domain-b', 'S']);
  assert.equal(ok.status, 2, ok.stderr);
  // 走到"读不到输入"这一步，说明参数层放行了合法参数
  assert.match(ok.stderr, /读不到输入/);
});

test('regress：`--require-conn` 是开关，写成 `--require-conn=1` 报错而不是静默当真', () => {
  const p = run(['regress', '--before', 'a.json', '--after', 'b.json', '--require-conn=1']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /--require-conn 是开关/);
});

test('schematic：`--fail-on mismatc` 退出 2（枚举白名单在第六条命令里一致）', () => {
  const p = run(['schematic', 'whatever.epro2', '--fail-on', 'mismatc']);
  assert.equal(p.status, 2);
  assert.match(p.stderr, /只接受 mismatch/);
});
