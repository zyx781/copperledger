/**
 * `copperledger pack / verify` —— 证据包与第三方复算。
 *
 * 用法：
 *   copperledger pack <ir.json> --drc drc.json [--out evidence.json] [--with-repair]
 *   copperledger verify <evidence.json> [--no-recompute] [--allow-version-mismatch]
 *
 * 两条命令的语义刻意分开（审查 §4）：
 *   pack     产出证据包（内嵌规范化输入 + 参数 + 算法版本 + 结论 + 逐条证据 + 摘要）
 *   verify   ① 完整性：逐段 SHA-256 与清单摘要；② 复算：用内嵌输入重跑判定并逐条比对
 *
 * 退出码：0 = 全部通过；1 = 校验失败（复算不一致/被篡改/版本不符）；2 = 输入文件问题。
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { validateIR } from '../ir/schema.js';
import { validateDrcInput } from '../verdict/inputs.js';
import { packEvidence, verifyEvidence } from '../evidence/pack.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const PACK_SPEC = {
  bool: ['--json', '--with-repair'],
  value: ['--ir', '--drc', '--out'],
};
const PACK_USAGE = 'copperledger pack <ir.json> --drc drc.json [--out evidence.json] [--with-repair] [--json]';

const VERIFY_SPEC = {
  bool: ['--json', '--no-recompute', '--allow-version-mismatch'],
  value: [],
};
const VERIFY_USAGE = 'copperledger verify <evidence.json> [--no-recompute] [--allow-version-mismatch] [--json]';

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdPack(argv) {
  const p = readArgs(argv, PACK_SPEC, { cmd: 'pack', usage: PACK_USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const irPath = String(a._[0] ?? a.ir ?? 'ir.json');
  const drcPath = a.drc ? String(a.drc) : 'drc.json';
  const outPath = resolve(String(a.out ?? 'evidence.json'));
  if (!canWriteOutputs([irPath, drcPath], outPath)) return 2;

  let ir;
  let drc;
  try {
    ir = JSON.parse(readFileSync(resolve(irPath), 'utf8'));
  } catch (e) {
    console.error(`读不到 IR：${irPath}（${e.message}）`);
    return 2;
  }
  try {
    drc = JSON.parse(readFileSync(resolve(drcPath), 'utf8'));
  } catch (e) {
    console.error(`读不到 DRC：${drcPath}（${e.message}）`);
    return 2;
  }
  const issues = [...validateIR(ir), ...validateDrcInput(drc, ir)];
  if (issues.length) {
    console.error('输入校验失败（退出码 2：这是输入错误，证据包不会生成）:');
    for (const m of issues.slice(0, 20)) console.error('  ' + m);
    return 2;
  }

  const pack = packEvidence(ir, drc, { withRepair: a['with-repair'] === true });
  mkdirSync(dirname(outPath), { recursive: true });
  const data = JSON.stringify(pack, null, 1);
  writeFileSync(outPath, data, 'utf8');

  const bytes = Buffer.byteLength(data, 'utf8');
  if (a.json) {
    console.log(JSON.stringify({ out: outPath, bytes, format: pack.format, inputDigest: pack.inputDigest,
      parts: pack.manifest.parts.length, withRepair: !!pack.parts['results.repair'] }, null, 2));
    return 0;
  }
  console.log(`证据包已写出：${outPath}（${(bytes / 1024).toFixed(1)} KB）`);
  console.log(`  格式 ${pack.format}；输入指纹 ${pack.inputDigest.slice(0, 16)}…；清单 ${pack.manifest.parts.length} 段`);
  console.log(`  内含：判词 ${pack.parts['results.verdict'].items.length} 条、全板扫描 ${pack.parts['results.sweep'].findings ?? pack.parts['results.sweep'].counts.violation + pack.parts['results.sweep'].counts.contact} 处接触/违规、修复规划 ${pack.parts['results.repair'] ? pack.parts['results.repair'].planned + ' 条' : '未包含（加 --with-repair 才打）'}`);
  console.log(`  复算方式：node "${process.argv[1]}" verify "${outPath}"`);
  return 0;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function cmdVerify(argv) {
  const p = readArgs(argv, VERIFY_SPEC, { cmd: 'verify', usage: VERIFY_USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const packPath = String(a._[0] ?? 'evidence.json');
  let pack;
  try {
    pack = JSON.parse(readFileSync(resolve(packPath), 'utf8'));
  } catch (e) {
    console.error(`读不到证据包：${packPath}（${e.message}）`);
    return 2;
  }

  const r = verifyEvidence(pack, {
    recompute: a['no-recompute'] !== true,
    allowVersionMismatch: a['allow-version-mismatch'] === true,
  });

  if (a.json) {
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : 1;
  }

  console.log(`证据包：${packPath}`);
  console.log(`  格式          ${typeof pack?.format === 'string' ? pack.format : '(未知)'}`);
  console.log(`  ① 完整性验证  ${r.integrity.ok ? '通过' : '失败'}（${r.integrity.checks.length} 段比对）`);
  if (r.integrity.tampered.length) console.log(`     被改动：${r.integrity.tampered.join('、')}`);
  if (r.integrity.missingParts.length) console.log(`     缺失：${r.integrity.missingParts.join('、')}`);
  if (r.recomputation.skipped) {
    console.log('  ② 独立复算    已跳过（--no-recompute）——本次只验证完整性，不构成"结论可复算"的证据');
  } else if (r.recomputation.executed === false) {
    console.log(`  ② 独立复算    未执行（${r.integrity.ok ? '算法版本不一致' : '完整性未通过'}）`);
  } else {
    console.log(`  ② 独立复算    ${r.recomputation.ok ? '一致' : '不一致'}（${r.recomputation.checks.length} 项比对）`);
    for (const c of r.recomputation.checks) {
      if (c.ok === false) console.log(`     ✗ ${c.part}` + (c.changed ? ` 差异字段 ${c.changed.join('、')}`
        : 'expected' in c ? ` 期望 ${JSON.stringify(c.expected)} 实际 ${JSON.stringify(c.actual)}` : ''));
    }
  }
  if (r.issues.length) {
    console.log('  问题：');
    for (const m of r.issues) console.log(`    - ${m}`);
  }
  console.log(`  结论          ${!r.ok ? '未通过' : r.recomputation.skipped ? '仅完整性通过' : '通过'}`);
  return r.ok ? 0 : 1;
}
