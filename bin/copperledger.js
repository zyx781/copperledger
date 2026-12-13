#!/usr/bin/env node
import { main } from '../src/cli/index.js';

// 退出码语义的最后一道闸：
//   0 = 跑完了、结论是通过
//   1 = 跑完了、结论是不通过（门禁命中）
//   2 = **没跑起来**（输入/参数/环境问题）
//
// 所以进程内部抛出的异常绝不能用 1 出去：Node 默认把未捕获异常记成退出码 1，
// 于是"工具自己崩了"和"这条判词没通过"在 CI 里变成了同一个信号。这里统一改成 2，
// 并且明说"这不是不通过"，让日志读者不用去猜。
let code;
try {
  // 故障注入出口：只给 `test/cli-exit-codes.test.js` 证明"崩溃走 2"用。
  // 正常运行时该环境变量不存在，这行等价于什么都不做。
  if (process.env.CL_FAULT_INJECT === '1') throw new Error('注入的内部故障（CL_FAULT_INJECT=1）');
  code = await main(process.argv.slice(2));
} catch (e) {
  console.error(`内部错误：${e?.message ?? e}`);
  if (e?.stack) console.error(e.stack.split('\n').slice(1, 6).join('\n'));
  console.error('  退出码 2：这是"工具没跑起来"，**不是**"检查不通过"。请把上面的栈当缺陷上报。');
  code = 2;
}

// 命令没写返回值时保持旧行为（0）；写了非整数则按"工具出错"记 2。
process.exitCode = code === undefined ? 0 : (Number.isInteger(code) ? code : 2);
