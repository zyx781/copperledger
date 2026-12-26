/** 从 Git 已提交的公开运行文件和技能入口生成独立 ZIP，排除本机工程、上传记录和缓存。 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listZipEntries, readZipEntry } from '../src/ir/zip.js';
import { makeZip } from './make-fixture-epro2.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'out', 'copperledger-skill.zip');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
const paths = ['bin/copperledger.js', 'src', 'cases', 'package.json', 'LICENSE'];
if (process.argv.length > 2) throw new Error('用法：node tools/build-skill.mjs');
if (git('diff', '--name-only', 'HEAD', '--', ...paths).length) {
  throw new Error('运行文件有未提交的更改。请先核对版本再从 Git 构建。');
}
const archive = git('archive', '--format=zip', 'HEAD', '--', ...paths);
const entries = ['SKILL.md', 'agents/openai.yaml', 'scripts/copperledger.mjs'].map(name => ({
  name: 'copperledger/' + name,
  data: readFileSync(join(root, 'skills', 'copperledger', name)),
}));
for (const entry of listZipEntries(archive)) {
  const name = entry.name;
  if (name.endsWith('/') || name === 'cases/README.md') continue;
  if (!paths.includes(name) &&
      !/^src\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(js|css|html)$/.test(name) &&
      !/^cases\/case\d+-[\w-]+\/([\w-]+\.json|project\.epro2|gerber\.zip)$/.test(name)) {
    throw new Error(`发现未列入技能分发范围的文件：${name}`);
  }
  entries.push({ name: 'copperledger/scripts/runtime/' + name, data: readZipEntry(archive, entry) });
}
const zip = makeZip(entries);

// 在仓库外解压实际交付的字节，确保缺文件、路径问题和示例回归能阻止发布。
const tmp = mkdtempSync(join(tmpdir(), 'copperledger-skill-'));
try {
  for (const entry of listZipEntries(zip)) {
    const dest = join(tmp, entry.name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readZipEntry(zip, entry), { flag: 'wx' });
  }
  const cli = join(tmp, 'copperledger', 'scripts', 'copperledger.mjs');
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: tmp, encoding: 'utf8' });
  const result = JSON.parse(run('cases', '--json'));
  if (!result.ok || !result.results.length) throw new Error('解压后案例自检失败');
  const demo = JSON.parse(run('review', '--demo'));
  if (!demo.demo || !demo.judgement || !readFileSync(demo.report, 'utf8').includes('<svg')) {
    throw new Error('解压后未生成完整演示报告');
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, zip);
  console.log(`已验证 ${result.results.length} 个离线案例及 HTML 导出，写出 ${output}（${entries.length} 个文件，${zip.length} 字节）。`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
