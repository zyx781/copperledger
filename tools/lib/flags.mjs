#!/usr/bin/env node
/**
 * `tools/*.mjs` 的参数解析（与 `src/cli/args.js` 同一条规则，只是给独立脚本用）。
 *
 * 为什么单独一份：`tools/` 里的脚本多为一次性普查，作者习惯直接
 * `args.indexOf('--file')` + `args[idx + 1]`。这个写法有两个坑，而且都**不会报错**：
 *
 *   node tools/path-tokens.mjs --file        # 用户以为只查一块板
 *     → `--file` 后面没值，`only` 变成 undefined，脚本**静默扫全语料**并打"全部通过"
 *   node tools/probe-nan.mjs --family        # 同上
 *     → `family` 变成 undefined，等于"不过滤"，`--family xyz` 拼错也照样报"0 个非有限包围盒"
 *
 * 这两条正好撞在项目最忌讳的那一类上：**把"没按你说的检查"写成"检查通过"**
 * （F25/F32/F49/F59/F60/F104/F105）。所以工具侧也统一：参数写错 → 退出 2（没检查），不冒充通过。
 */

/** @param {string} s */
const bare = (s) => String(s).replace(/^-+/, '');

/**
 * Levenshtein 距离，只用于"可能是想写 X"的建议。
 * @param {string} a
 * @param {string} b
 */
function dist(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * @param {string} input
 * @param {string[]} candidates
 * @returns {string|null}
 */
function closest(input, candidates) {
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = dist(bare(input), bare(c));
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (best === null) return null;
  return bestD <= Math.max(2, Math.floor(bare(best).length / 3)) ? best : null;
}

/**
 * 校验参数集合：未知参数直接退出 2，并打印最接近的合法写法。
 * @param {string[]} argv
 * @param {{bool?: string[], value?: string[], script: string, usage?: string}} spec
 */
export function assertKnown(argv, spec) {
  const known = [...(spec.bool ?? []), ...(spec.value ?? [])];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('-') || t === '-' || /^-\d/.test(t)) continue;
    const name = t.includes('=') ? t.slice(0, t.indexOf('=')) : t;
    if (known.includes(name) || name === '--help' || name === '-h') continue;
    const sug = closest(name, known);
    console.error(`参数错误：未知参数 ${name}${sug ? `（是不是想写 ${sug}？）` : ''}`);
    console.error(`  ${spec.script} 认识的参数：${known.join(' ')}`);
    if (spec.usage) console.error(`  用法：${spec.usage}`);
    console.error('  退出码 2：这是"没跑起来"，不是"通过"。');
    process.exit(2);
  }
}

/**
 * 取一个取值参数。**给了名字却没给值 → 退出 2**，绝不退化成"没写"。
 * @param {string[]} argv
 * @param {string} name 带前导 `--` 的完整名字
 * @param {{script: string, usage?: string}} spec
 * @returns {string|undefined}
 */
export function flagValue(argv, name, spec) {
  const i = argv.indexOf(name);
  if (i < 0) {
    // 支持 `--name=value`
    const pref = `${name}=`;
    const hit = argv.find((t) => t.startsWith(pref));
    if (hit) return hit.slice(pref.length) || exitEmpty(name, spec);
    return undefined;
  }
  const v = argv[i + 1];
  if (v === undefined || (v.startsWith('-') && !/^-\d/.test(v))) {
    console.error(`参数错误：${name} 需要一个值，但后面没有（${v === undefined ? '已到参数末尾' : `紧跟的是 ${v}`}）`);
    console.error('  旧写法会把这种情况当成"没写"，于是脚本静默扫全语料并按全部通过打绿。');
    if (spec.usage) console.error(`  用法：${spec.usage}`);
    console.error('  退出码 2：这是"没跑起来"，不是"通过"。');
    process.exit(2);
  }
  return v;
}

/** @param {string} name @param {{usage?: string}} spec */
function exitEmpty(name, spec) {
  console.error(`参数错误：${name} 的值是空的（"${name}="）`);
  if (spec.usage) console.error(`  用法：${spec.usage}`);
  console.error('  退出码 2：这是"没跑起来"，不是"通过"。');
  process.exit(2);
}
