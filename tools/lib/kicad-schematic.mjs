
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseSexpr } from '../../src/ir/kicadpcb.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const children = (node, key) => (node ?? []).filter(n => Array.isArray(n) && n[0] === key);
const value = (node, key) => children(node,key)[0]?.[1];
const incomplete = msg => new Error(msg + '。没进 IR，不是没有。');

function document(file, type) {
  let bytes, roots;
  try {
    bytes = readFileSync(file);
    roots = parseSexpr(bytes.toString('utf8').replace(/^\uFEFF/, ''), { strict:true });
  } catch (error) {
    throw incomplete('无法读取原理图或网表 ' + file + '，' + error.message);
  }
  if (roots.length !== 1 || roots[0]?.[0] !== type) throw incomplete('原理图或网表格式无效 ' + file);
  return { root: roots[0], sha256: hash(bytes) };
}

// 只沿同名主图实际声明的子图取证。凭据中的路径不参与读取。
// 同一子图可多次实例化，只记录一次源文件。未解析的路径不能当成没有子图。
export function schematicTree(board) {
  const { dir, name } = parse(resolve(board));
  const root = join(dir, name + '.kicad_sch'), home = realpathSync.native(dir);
  const files = [], paths = [], seen = new Set(), visiting = new Set();
  function visit(file) {
    if (seen.has(file)) return;
    let actual;
    try { actual = realpathSync.native(file); }
    catch { throw incomplete('找不到声明的主图或子图 ' + file); }
    const rel = relative(home,actual);
    if (visiting.has(actual)) throw incomplete('原理图存在循环引用 ' + file);
    visiting.add(actual);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !/\.kicad_sch$/i.test(actual)) {
      throw incomplete('不能完整核对工程目录以外或旧格式的原理图 ' + file);
    }
    const doc = document(file, 'kicad_sch');
    paths.push(file);
    files.push({ name:relative(dir,file).split(sep).join('/'), sha256:doc.sha256 });
    for (const sheet of children(doc.root,'sheet')) {
      const names = children(sheet,'property').filter(p => /^sheet\s*file$/i.test(p[1]));
      const sub = names[0]?.[2];
      if (names.length !== 1 || typeof sub !== 'string' || !sub.trim()) throw incomplete('子图缺少唯一的 Sheetfile');
      const local = sub.replace(/^\$\{KIPRJMOD\}[/\\]/, () => dir + sep);
      if (local.includes('$' + '{')) throw incomplete('子图路径变量需要先解析 ' + sub);
      visit(resolve(dirname(file),local));
    }
    seen.add(file);
    visiting.delete(actual);
  }
  visit(root);
  return { root, files, paths };
}

// 旧版工程曾正常退出但仅导出空网表。至少需要元件、网络和可回溯的节点。
function inspectNetlist(file, tree) {
  const { root, sha256 } = document(file, 'export');
  const parts = children(children(root,'components')[0],'comp');
  const nets = children(children(root,'nets')[0],'net');
  const counts = new Map(), pins = new Map();
  for (const part of parts) {
    const ref = value(part,'ref');
    if (ref) counts.set(ref,(counts.get(ref) ?? 0)+1);
  }
  for (const net of nets) {
    const name = value(net,'name');
    if (!name) continue;
    for (const node of children(net,'node')) {
      const ref = value(node,'ref'), pin = value(node,'pin');
      if (counts.get(ref) !== 1 || !pin) continue;
      const id = JSON.stringify([ref,pin]);
      pins.set(id,pins.has(id) ? null : name);
    }
  }
  if (![...pins.values()].some(Boolean)) throw incomplete('原理图网表为空或没有可唯一核对的元件引脚');
  return {
    proof: { files:tree.files, netlistSha256:sha256, components:parts.length, nets:nets.length },
    inputs:[...tree.paths, file], netFor:(ref,pin) => pins.get(JSON.stringify([ref,pin])) ?? null,
  };
}

export function exportSchematic(cli, tree, folder) {
  const file = join(folder, 'netlist.net');
  try {
    execFileSync(cli, ['sch','export','netlist','--format','kicadsexpr','--output',file,tree.root],
      { encoding:'utf8', timeout:120000, stdio:['ignore','pipe','pipe'] });
  } catch (err) {
    throw incomplete('KiCad 网表导出失败，' + String(err.stderr || err.message).trim().slice(-500));
  }
  return inspectNetlist(file, tree);
}

export function checkSchematic(board, folder, proof) {
  if (!proof?.files?.length || !proof.netlistSha256) throw new Error('采集凭据缺少原理图或网表记录');
  const tree = schematicTree(board);
  if (!isDeepStrictEqual(tree.files,proof.files)) throw new Error('原理图或子图与采集时不一致');
  const verified = inspectNetlist(join(folder,'netlist.net'),tree);
  if (!isDeepStrictEqual(verified.proof,proof)) throw new Error('配套网表与原理图采集凭据不一致');
  return verified;
}
