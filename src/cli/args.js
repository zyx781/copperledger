/**
 * 命令行参数解析——**唯一实现**。
 *
 * 为什么要有这个文件：`src/cli/*.js` 原来各自抄了一段 6 行的解析循环
 * （`--k v` 取值、否则置 true），谁也没做校验。于是在 18 条命令里，"参数写错"的默认
 * 后果是**当作没写**：
 *
 *   copperledger verdict ir.json --drc drc.json --fail-on rael    → 退出码 0（门禁没开，但打绿）
 *   copperledger verdict ir.json --drc drc.json --out             → 写出一个名叫 `true` 的文件
 *   copperledger verdict ir.json --drc drc.json --jsn             → 打人类可读文本，退出码 0
 *   copperledger cases --jsn                                      → 同上
 *
 * 这三种都属于项目明令禁止的那一类："把没做到写成做到"（F25/F32/F49/F59/F60/F104）。
 * 门禁参数拼错尤其致命——它把"检查没跑"变成"检查通过"，而这正是 CI 存在的意义所在。
 *
 * 现在的规则（与 `tools/bench.mjs` 的 B01/B02 修法同一条思路）：
 *   1. 每条命令声明自己认识的参数：开关（`bool`）、取值（`value`）、枚举值（`enum`）；
 *   2. 未知参数 → 退出码 2，并给出最接近的名字；
 *   3. 取值的参数没给值（到末尾、或后面紧跟另一个 `--x`）→ 退出码 2，不再冒充 `true`；
 *   4. 枚举参数的值不在清单里 → 退出码 2，并列出合法值（**不会退化成"门禁关闭"**）；
 *   5. 开关后面跟 `=值` → 退出码 2；
 *   6. `--k=v` 写法支持（值是 v，不会被当成位置参数）。
 *
 * 退出码语义沿用全仓约定：2 = 没跑起来，不是通过（见 `docs/acceptance.md` E9 与 README）。
 */

/** 参数错误。`code` 恒为 2：参数问题属于"没跑起来"，不属于结论。 */
export class ArgError extends Error {
  /**
   * @param {string} message 说清发生了什么
   * @param {string} [hint] 说清"这不会退化成通过"
   */
  constructor(message, hint) {
    super(message);
    this.name = 'ArgError';
    this.code = 2;
    this.hint = hint ?? null;
  }
}

const EMPTY_SPEC = { bool: [], value: [], enum: {} };

/**
 * Levenshtein 距离（只用于给"你可能是想写 X"的建议，不参与任何判定）。
 * @param {string} a
 * @param {string} b
 */
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

/**
 * 在候选里找最像的一个。阈值 `max(2, floor(len/3))`：最常见的拼错是**相邻字母对调**
 * （`rael`→`real` 在纯 Levenshtein 下是 2，一处对调），所以下限必须是 2；
 * 而 `zzz`→`real/any` 的距离都是 3，不会被硬猜成某一个。
 * @param {string} input
 * @param {string[]} candidates
 * @returns {string|null}
 */
export function closest(input, candidates) {
  const bare = (s) => s.replace(/^-+/, '');
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = editDistance(bare(input), bare(c));
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (best === null) return null;
  const limit = Math.max(2, Math.floor(bare(best).length / 3));
  return bestD <= limit ? best : null;
}

/**
 * 解析命令行。
 *
 * @param {string[]} argv 命令后面的全部参数（不含命令名）
 * @param {{bool?: string[], value?: string[], enum?: Record<string, string[]>}} [spec]
 *   参数名都带前导 `--`（`'--json'`）。`enum` 的键同时也是"取值参数"。
 * @param {{cmd?: string}} [opts]
 * @returns {{_: string[]} & Record<string, string|true>}
 * @throws {ArgError}
 */
export function parseArgs(argv, spec = EMPTY_SPEC, opts = {}) {
  const s = { ...EMPTY_SPEC, ...spec };
  const cmd = opts.cmd ? `copperledger ${opts.cmd}` : 'copperledger';
  const bool = new Set([...(s.bool ?? []), '--help', '-h']);
  const value = new Set(s.value ?? []);
  const enums = s.enum ?? {};
  const known = [...new Set([...bool, ...value, ...Object.keys(enums)])].sort();

  /** @type {{_: string[]} & Record<string, any>} */
  const a = { _: [] };

  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];

    // `--` 之后全部当位置参数（文件名里带 `--` 时唯一的写法）
    if (t === '--') {
      a._.push(...argv.slice(i + 1));
      break;
    }
    // 单横线短参数（`-v`）也当参数：旧实现只认 `--`，于是文档里写的 `cases -v`
    // **从来没生效过**（被当成位置参数丢掉）。负数（`-1`）仍按位置参数/取值处理。
    const isFlag = t.length > 1 && t.startsWith('-') && !/^-\d/.test(t);
    if (!isFlag) {
      a._.push(t);
      continue;
    }

    // `--k=v` / `-k=v`
    let name = t;
    let inline = null;
    const eq = t.indexOf('=');
    if (eq > 1) {
      name = t.slice(0, eq);
      inline = t.slice(eq + 1);
    }
    const key = name.replace(/^-+/, '');

    if (bool.has(name)) {
      if (inline !== null) {
        throw new ArgError(
          `${name} 是开关，不接受值（收到 "${t}"）`,
          `${name} 只要写在那里就生效；要传值请换用取值参数。`,
        );
      }
      a[key === 'h' ? 'help' : key] = true;
      continue;
    }

    if (value.has(name) || Object.hasOwn(enums, name)) {
      let v = inline;
      if (v === null) {
        const next = argv[i + 1];
        // 旧实现把这种情况记成 `true`：`--out` 会写出一个名叫 `true` 的文件，
        // `--drc` 会去读名叫 `true` 的文件。这里直接拒绝。
        if (next === undefined || (next.length > 1 && next.startsWith('-') && !/^-\d/.test(next))) {
          throw new ArgError(
            `${name} 需要一个值，但后面没有（${next === undefined ? '已到参数末尾' : `紧跟的是 ${next}`}）`,
            `旧版会把这种情况当成 true 并继续跑（比如 --out 写出一个名叫 true 的文件）。现在按参数错误处理。`,
          );
        }
        v = next;
        i++;
      }
      if (v === '') {
        throw new ArgError(`${name} 的值是空的（"${name}="）`, '空值会让下游按默认路径跑，与不写无法区分。');
      }
      const allowed = enums[name];
      if (allowed && !allowed.includes(v)) {
        const sug = closest(v, allowed);
        throw new ArgError(
          `${name} 只接受 ${allowed.join(' / ')}，收到 "${v}"${sug ? `（是不是想写 "${sug}"？）` : ''}`,
          '值非法时的退出码是 2，不是 0 —— 拼错的门禁不会退化成"通过"。',
        );
      }
      a[key] = v;
      continue;
    }

    const sug = closest(name, known);
    throw new ArgError(
      `未知参数 ${name}${sug ? `（是不是想写 ${sug}？）` : ''}`,
      `${cmd} 认识的参数：${known.join(' ')}`,
    );
  }

  return a;
}

/**
 * 解析并打印错误：命令里用这一层，避免每条命令各写一遍 try/catch。
 *
 * @param {string[]} argv
 * @param {{bool?: string[], value?: string[], enum?: Record<string, string[]>}} spec
 * @param {{cmd?: string, usage?: string}} [opts]
 * @returns {{ok: true, a: Record<string, any>} | {ok: false, code: 2}}
 */
export function readArgs(argv, spec, opts = {}) {
  try {
    const a = parseArgs(argv, spec, opts);
    // `--help` 对所有命令一视同仁：打用法，退出 0（不因为没有位置参数报输入错误）
    if (a.help === true) {
      console.log(`用法：${opts.usage ?? 'copperledger <command> [options]'}`);
      return { ok: false, code: 0 };
    }
    return { ok: true, a };
  } catch (e) {
    if (!(e instanceof ArgError)) throw e;
    console.error(`参数错误：${e.message}`);
    if (e.hint) console.error(`  ${e.hint}`);
    if (opts.usage) console.error(`  用法：${opts.usage}`);
    console.error('  退出码 2：这是"没跑起来"，不是"通过"。');
    return { ok: false, code: 2 };
  }
}
