// CopperLedger · 工程导入器（在 EDA 编辑器命令空间内运行）
//
// 用途：把**导出包**（`.epro2`）变成编辑器能真正加载的工程（`.eprj3`）。为什么需要这一步见 F86：
// `.epro2` 打开后 `dmt_*` 全返回空（没有工程上下文），DRC 这种画布层服务调不到；
// 而 `.eprj3` 工程 8 秒就能出 DRC。
//
// 只做两件事：读文件字节 → 导入成"离线客户端本地路径"工程。不改任何已有工程。
//
// 入参（`__CLI__.args`）：
//   uri        导出包绝对路径（**必须在本机工程根内**，`sys_FileSystem` 不认根外路径，F87）
//   folderPath 导入目标文件夹（离线客户端本地路径）
//   fileFormat 'eprj3' | 'eprj2'（默认 eprj3）

const A = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) ? __CLI__.args : {};
const out = { ok: true };

let file = null;
try {
  file = await eda.sys_FileSystem.readFileFromFileSystem(A.uri);
} catch (e) {
  return { ok: false, error: '读取失败：' + String(e?.message ?? e) };
}
if (!file) {
  return {
    ok: false,
    error: '读不到文件（返回 undefined）：`sys_FileSystem.readFileFromFileSystem` 只认**工程根内的绝对路径**，'
      + '把导出包放到 `getProjectsPaths()` 里的目录下再试',
  };
}
out.file = { name: file.name, size: file.size };
try {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  out.magic = Array.from(head).map((b) => b.toString(16).padStart(2, '0')).join(' ');
} catch { /* 魔数只是辅助信息 */ }

try {
  // `importOption` 是枚举的**值**：'ImportDocument' / 'ImportDocumentExtractLibraries' / 'ExtractLibraries'。
  // 默认 'ImportDocument'；F103 要验证的是"这个选项会不会把原理图一起带进来"——
  // 如果只带 PCB，那"导入工程里没有原理图文档"就不是客户端限制，而是我们自己选错了选项。
  out.importOption = String(A.importOption ?? 'ImportDocument');
  out.imported = await eda.sys_FileManager.importProjectByProjectFile(
    file,
    'EasyEDA Pro',
    { importOption: out.importOption },
    { operation: 'Offline Client Local Path', folderPath: A.folderPath, fileFormat: A.fileFormat ?? 'eprj3' },
  ) ?? null;
} catch (e) {
  return { ok: false, error: '导入失败：' + String(e?.message ?? e), file: out.file };
}
if (!out.imported?.uuid) return { ok: false, error: '导入返回空工程属性', file: out.file };
return out;