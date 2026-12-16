import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { assertKnown } from './flags.mjs';

export function inputError(message) {
  console.error('输入错误：' + message);
  process.exit(2);
}

/** 采集、批跑、打包共用。拼错筛选条件或只读开关时，不能扩大实际执行范围。 */
export function engineOptions(argv, spec) {
  assertKnown(argv, spec);
  const options = { help: { type: 'boolean', short: 'h' } };
  for (const key of spec.bool) options[key.slice(2)] = { type: 'boolean' };
  for (const key of spec.value) options[key.slice(2)] = { type: 'string', multiple: key === '--only' };
  try {
    const { values, positionals, tokens } = parseArgs({
      args: argv, options, tokens: true, allowPositionals: !!spec.input,
    });
    if (values.help) {
      console.log(spec.usage);
      process.exit(0);
    }
    if (spec.input && positionals.length !== 1) inputError(spec.usage);
    const seen = new Set();
    for (const t of tokens) {
      if (t.kind !== 'option') continue;
      if (seen.has(t.name) && t.name !== 'only') inputError('--' + t.name + ' 重复指定');
      seen.add(t.name);
      if (t.value !== undefined && !t.value.trim()) inputError('--' + t.name + ' 缺值');
      if (['limit', 'timeout', 'project-wait'].includes(t.name)) {
        if (!/^[1-9]\d*$/.test(t.value) || !Number.isSafeInteger(Number(t.value))) {
          inputError('--' + t.name + ' 需要正整数');
        }
        values[t.name] = Number(t.value);
      }
    }
    return { ...values, _: positionals };
  } catch (e) {
    inputError(e.message + '\n用法：' + spec.usage);
  }
}

export function selectedBoards(manifestPath, { only = [], family }) {
  try {
    const { sources } = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const boards = sources.filter(s => s.format === 'epro2' && (!family || family === s.family));
    const ids = new Set(boards.map(s => s.id));
    if (ids.size !== boards.length) inputError('清单里有重复的板 ID');
    for (const id of ids) {
      if (typeof id !== 'string' || !/^[\w-][\w.-]*$/.test(id)) inputError('无效板 ID ' + id);
    }
    for (const id of only) {
      if (!ids.has(id)) inputError('--only 未匹配到板 ' + id);
    }
    if (!boards.length) inputError('清单中没有匹配的 epro2' + (family ? '，--family ' + family : ''));
    return only.length ? boards.filter(s => only.includes(s.id)) : boards;
  } catch (e) {
    inputError('无法读取清单 ' + manifestPath + '，' + e.message);
  }
}
