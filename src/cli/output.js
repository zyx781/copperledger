import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

// 已存在的文件还需比对文件标识，防止硬链接、符号链接把输出指回输入。
// 两个新输出也可能经由不同的目录别名指向同一路径。
function fileIdentity(path) {
  let current = resolve(path);
  const stat = statSync(current, { bigint: true, throwIfNoEntry: false });
  const tail = [];
  while (!stat && dirname(current) !== current) {
    tail.unshift(basename(current));
    current = dirname(current);
    if (statSync(current, { throwIfNoEntry: false })) break;
  }
  const full = resolve(realpathSync.native(current), ...tail);
  return {
    name: process.platform === 'win32' ? full.toLowerCase() : full,
    id: stat?.ino ? `${stat.dev}:${stat.ino}` : null,
  };
}

// 允许复用已有的结果路径。对所有输出一起预检，避免 repair 只写完一半。
export function canWriteOutputs(inputs, ...outputs) {
  if (!outputs.some(Boolean)) return true;
  try {
    const sources = inputs.filter(Boolean).map(fileIdentity);
    const targets = [];
    for (const path of outputs.filter(Boolean)) {
      const target = fileIdentity(path);
      const same = f => f.name === target.name || (target.id && f.id === target.id);
      if (sources.some(same)) {
        console.error(`输出不能覆盖输入文件，请指定其他路径（${path}）。`);
        return false;
      }
      if (targets.some(same)) {
        console.error(`多个输出不能使用同一个文件，请分别指定路径（${path}）。`);
        return false;
      }
      targets.push(target);
    }
    return true;
  } catch (e) {
    console.error('无法核对输入与输出路径，未写入文件。' + e.message);
    return false;
  }
}
