/**
 * 网表指纹的**判定**部分（纯函数，无 EDA 依赖）。
 *
 * 为什么要单独抽出来（F116）：`engine-drc --online` 以前只在 `No Connection`+`Netlist Error` 都为 0 时
 * 打一句"不可区分"的提示。F115 实测之后我们知道判据不在计数上，而在**网表本身有没有绑定**：
 * 导入的板两条通道的 PCB 网表都是 0 网络 / 只有一行表头，于是"0 条 No Connection"是没查，
 * 而不是都连上了。这个判定必须能被单测钉住，否则它又会退化成"看起来对"的经验。
 *
 * 判定只用三个读数（都由 `netlist.entry.js` 取回）：
 *   netNames       `pcb_Net.getAllNetName()` 的长度
 *   nonEmptyLines  网表文本的非空行数
 *   chars          网表文本字符数
 *
 * 三态：
 *   'bound'   网络名 > 0 且网表有正文（≥2 个非空行）→ 引擎有网表可查，连通类判词可比
 *   'empty'   网络名 0 且网表只有表头（≤1 个非空行）→ **没查**，连通类判词不可比
 *   'partial' 两者矛盾（例如有网络名但导出空、或网表有正文但网络名读不到）→ 不下结论
 */

/**
 * @param {{netNames?: number|null, nonEmptyLines?: number|null, chars?: number|null}} f
 * @returns {{state:'bound'|'empty'|'partial', comparable:boolean, reason:string}}
 */
export function judgeNetlistBinding(f = {}) {
  // 注意：`Number(null) === 0`，直接把 null 当 0 会把"没读到"读成"空"——那正是本项目最忌讳的那种错。
  const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const names = num(f.netNames);
  const lines = num(f.nonEmptyLines);
  const chars = num(f.chars);
  const hasNames = Number.isFinite(names) ? names > 0 : null;
  const hasBody = Number.isFinite(lines) ? lines > 1 : null;

  if (hasNames === null || hasBody === null) {
    return {
      state: 'partial',
      comparable: false,
      reason: '网络名或网表行数没读到（**没读到不是没有**）：连通类判词不可比',
    };
  }
  if (hasNames && hasBody) {
    return {
      state: 'bound',
      comparable: true,
      reason: `PCB 网表有 ${names} 个网络 / ${lines} 行（${chars} 字符）——引擎有网表可查`,
    };
  }
  if (!hasNames && !hasBody) {
    return {
      state: 'empty',
      comparable: false,
      reason: 'PCB 网表是空的（0 个网络名、只有表头）——`No Connection`=0 是"没查"，不是"都连上了"',
    };
  }
  return {
    state: 'partial',
    comparable: false,
    reason: `读数互相矛盾（网络名 ${names} / 非空行 ${lines}），不下结论：连通类判词不可比`,
  };
}
