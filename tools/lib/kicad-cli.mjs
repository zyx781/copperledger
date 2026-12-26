import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { basename, delimiter, join, parse, resolve } from 'node:path';
import { KICAD_CLEARANCE_TYPES, parseKiCadDrcReport } from '../../src/evidence/kicadDrc.js';

// 单板与批量归档共用参数顺序。板路径和输出位置另传，归档移动后仍可回放。
export function drcArgs(severity, allTracks, schematicParity = false) {
  return ['pcb', 'drc', '--format', 'json', '--units', 'mm', '--severity-' + severity,
    ...(allTracks ? ['--all-track-errors'] : []), ...(schematicParity ? ['--schematic-parity'] : [])];
}

// .kicad_prl 为界面状态，只防误写。工程与自定义规则按入口名及真实板名都检查。
// 仅记录固定位置的内容摘要。回放绝不按凭据中的文件名读取外部文件。
export function projectInputs(board) {
  // Windows 的 8.3 短目录名、目录联接和符号链接可能通向同一处。
  // 只先展开父目录。若板本身是文件链接，仍要检查入口及目标两侧的同名工程。
  const entry = parse(resolve(board));
  const paths = new Set([join(realpathSync.native(entry.dir), entry.base), realpathSync.native(board)]);
  return [...paths].flatMap((path, index) => {
    const { dir, name } = parse(path);
    return ['.kicad_pro', '.kicad_dru', '.pro', '.kicad_prl'].map(ext => ({
      path: join(dir, name + ext), location: index ? 'target' : 'board', ext,
    }));
  });
}

export function projectSnapshot(board) {
  const files = [];
  for (const { path, location, ext } of projectInputs(board)) {
    if (ext === '.kicad_prl') continue;
    let data;
    try {
      data = readFileSync(path);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error(`无法核对工程或规则文件 ${path}：${error.message}`);
    }
    files.push({ location, name: basename(path), sha256: createHash('sha256').update(data).digest('hex') });
  }
  return { captureVersion: 2, projectFiles: files };
}

export function checkProjectSnapshot(board, proof) {
  if (proof.captureVersion === undefined && proof.projectFiles === undefined) return null;
  if (proof.captureVersion !== 2 || !Array.isArray(proof.projectFiles)) throw new Error('采集凭据的工程文件清单或版本无效');
  const current = projectSnapshot(board);
  if (!isDeepStrictEqual(proof.projectFiles, current.projectFiles)) {
    throw new Error('工程或规则文件与采集时不一致，请还原同版相邻文件或重新采集');
  }
  return current;
}

// 只读本次采集或凭据核对过的唯一 .kicad_pro。旧工程和无凭据回放不猜测排除项。
export function contactSettings(board, capture) {
  const projects = capture.projectFiles;
  if (!projects) return { state: 'unknown' };
  const modern = projects.filter(f => f.name.endsWith('.kicad_pro'));
  if (!modern.length) return { state: projects.some(f => f.name.endsWith('.pro')) ? 'legacy' : 'none' };
  if (modern.length !== 1) return { state: 'ambiguous' };
  const [entry] = modern;
  const match = projectInputs(board).find(f => f.location === entry.location &&
    f.ext === '.kicad_pro' && basename(f.path) === entry.name);
  if (!match) throw new Error('找不到采集时的工程文件');
  const bytes = readFileSync(match.path);
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('工程文件已发生变化');
  let project;
  try {
    project = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { state: 'unreadable' };
  }
  const entries = project?.board?.design_settings?.drc_exclusions;
  return Array.isArray(entries) ? { state: 'read', entries } : { state: 'unavailable' };
}

function executable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 只定位程序，不运行。显式指定的程序无效时不要换用另一版。 */
export function resolveKicadCli() {
  const win = process.platform === 'win32';
  const exe = win ? 'kicad-cli.exe' : 'kicad-cli';
  const unquote = s => s.trim().replace(/^"(.*)"$/, '$1');
  const specified = unquote(process.env.KICAD_CLI ?? '');
  const path = (process.env.PATH ?? '').split(delimiter).map(unquote).filter(Boolean);
  if (specified) {
    const names = win && !/\.exe$/i.test(specified) ? [specified, specified + '.exe'] : [specified];
    const candidates = /[\\/]/.test(specified) ? names : path.flatMap(dir => names.map(name => join(dir, name)));
    const found = candidates.find(executable);
    if (!found) throw new Error(`KICAD_CLI 指向的程序不存在或不可执行：${specified}`);
    return resolve(found);
  }
  const roots = [
    process.env.ProgramFiles || 'C:/Program Files',
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
    process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)',
  ].filter(Boolean);
  const known = win
    ? ['10.0', '9.0', '8.0'].flatMap(v => roots.map(root => join(root, 'KiCad', v, 'bin')))
    : process.platform === 'darwin'
      ? ['/Applications/KiCad/KiCad.app/Contents/MacOS', '/usr/local/bin', '/opt/homebrew/bin']
      : ['/usr/bin', '/usr/local/bin', '/opt/kicad/bin'];
  const found = [...path, ...known].map(dir => join(dir, exe)).find(executable);
  if (!found) throw new Error('找不到 kicad-cli，请用 KICAD_CLI 指定可执行文件，或用 --report 回放已有报告');
  return resolve(found);
}

/** 兼容原生报告省略顶层 type。单板与批量都必须确认报告来源、单位及判词结构。 */
export function validateDrcReport(report, boardName) {
  const parsed = parseKiCadDrcReport(report);
  if (typeof report.source !== 'string' || basename(report.source.replaceAll('\\', '/')) !== boardName) {
    throw new Error('KiCad 报告的源文件名与当前板不符，不能进行同板对照');
  }
  const nonempty = s => typeof s === 'string' && !!s.trim();
  if (!nonempty(report.kicad_version) || !nonempty(report.coordinate_units)
      || !Number.isFinite(parsed.unitToMm) || !Array.isArray(report.unconnected_items)) {
    throw new Error('KiCad 报告缺少有效的 kicad_version、coordinate_units 或 unconnected_items');
  }
  const legacy = /^([89])\./.test(report.kicad_version) && report.included_severities === undefined;
  if (!legacy && (!Array.isArray(report.included_severities) ||
      !report.included_severities.every(nonempty) || !report.included_severities.includes('error'))) {
    throw new Error('KiCad 报告的 included_severities 未包含 error');
  }
  if (report.ignored_checks !== undefined && (!Array.isArray(report.ignored_checks) ||
      report.ignored_checks.some(c => !nonempty(c?.key)))) throw new Error('ignored_checks 无效');
  const ignored = parsed.ignoredChecks.filter(c => KICAD_CLEARANCE_TYPES.has(c.key));
  if (ignored.length) throw new Error('报告明确忽略了待对照规则 ' + ignored.map(c => c.key).join(', '));
  for (const key of ['violations', 'unconnected_items', 'schematic_parity']) {
    if (key === 'schematic_parity' && report[key] === undefined) continue;
    if (!Array.isArray(report[key])) throw new Error('KiCad 报告 ' + key + ' 不是数组，没进 IR，不是没有。');
    for (const [i, row] of report[key].entries()) {
      if (!nonempty(row?.type) || !['error','warning','exclusion','info'].includes(row.severity) || !Array.isArray(row.items)
          || (row.excluded !== undefined && typeof row.excluded !== 'boolean')
          || row.items.some(it => !it || typeof it !== 'object' || Array.isArray(it))) {
        throw new Error(`KiCad 报告 ${key}[${i}] 的 type、severity 或 items 无效`);
      }
    }
  }
  parsed.hasParitySection = Array.isArray(report.schematic_parity);
  parsed.unknown = parsed.unknown.filter(s => s !== '缺 type');
  if (parsed.unknown.length) throw new Error('KiCad 报告字段无效：' + parsed.unknown.join('；'));
  return parsed;
}
