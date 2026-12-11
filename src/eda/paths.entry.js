// CopperLedger · 路径查询器（在 EDA 编辑器命令空间内运行）
//
// `sys_FileSystem` 只认**工程根内**的绝对路径（F87），所以工具必须先问客户端"工程根在哪"。
// 只读，不改任何东西。

const out = { ok: true };
try {
  out.projectsPaths = await eda.sys_FileSystem.getProjectsPaths();
} catch (e) {
  return { ok: false, error: 'getProjectsPaths 失败：' + String(e?.message ?? e) };
}
try {
  out.documentsPath = await eda.sys_FileSystem.getDocumentsPath();
} catch { /* 可选 */ }
try {
  out.edaPath = await eda.sys_FileSystem.getEdaPath();
} catch { /* 可选 */ }
return out;