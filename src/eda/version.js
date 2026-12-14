/**
 * 从 `lceda-pro --help` 的输出里读版本（F123）。
 *
 * 为什么不是 `lceda-pro --version`：**那不是合法开关**——实测返回
 * `UNKNOWN_FLAG: Unknown global flag: --version`。版本在 `--help` 的第一行：
 *   `JLCEDA Pro 4.1.123.e61f456f`
 * 这个函数只认这一种写法，认不出就返回 null（不猜版本号）。
 */
export function parseLcedaVersion(helpText) {
  const m = /JLCEDA Pro\s+(\S+)/.exec(String(helpText ?? ''));
  if (!m) return null;
  return { product: 'JLCEDA Pro', version: m[1].replace(/[,:;]+$/, '') };
}
