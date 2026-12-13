// CopperLedger · ONLINE 模式导入器（在 EDA 编辑器命令空间内运行）
//
// 为什么需要它（F109）：`importProjectByProjectFile` 的 `saveTo` 有三种形态，
// 其中 `{ operation: 'Offline Client Local Path' }` **仅离线客户端可用**——ONLINE（已登录）模式下
// 直接报"非离线客户端环境无法调用本接口"。换成 `{ operation: 'Existing Project' }`
// （或 `New Project` + 个人团队 uuid）就能在 ONLINE 模式下导入，导入后的工程可以 open + 跑 DRC。
//
// 另外两条实测约束：
//   1. `sys_FileSystem.readFileFromFileSystem` 只认**工程根内**的绝对路径（F87），所以文件要先放进工程根；
//   2. `dmt_Project.openProject(uuid)` 在**新会话**里对云端工程返回 false；只有在刚导入过它的会话里才 true，
//      所以"导入 → 打开 → 列 PCB"必须在**同一个会话**里做完（本 entry 就是这么做的）。
//
// 入参（`__CLI__.args`）：
//   uri          导出包绝对路径（**必须在工程根内**）
//   projectUuid  已存在的目标工程（临时工程；导入会往里加文档）
//   importOption 'ImportDocument' | 'ImportDocumentExtractLibraries' | 'ExtractLibraries'

const A = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) ? __CLI__.args : {};
const out = { ok: true, steps: [] };
const log = (k, v) => out.steps.push({ k, v: v === undefined ? null : v });

let file = null;
try {
  file = await eda.sys_FileSystem.readFileFromFileSystem(A.uri);
  log('readFile', file ? { name: file.name, size: file.size } : null);
} catch (e) {
  return { ok: false, error: '读取失败：' + String(e?.message ?? e), steps: out.steps };
}
if (!file) {
  return {
    ok: false,
    error: '读不到文件（返回 undefined）：`readFileFromFileSystem` 只认工程根内的绝对路径，先复制进工程根',
    steps: out.steps,
  };
}

try {
  out.imported = await eda.sys_FileManager.importProjectByProjectFile(
    file,
    'EasyEDA Pro',
    { importOption: String(A.importOption ?? 'ImportDocument') },
    { operation: 'Existing Project', existingProjectUuid: A.projectUuid },
  ) ?? null;
  log('imported', out.imported ? { uuid: out.imported.uuid, name: out.imported.friendlyName } : null);
} catch (e) {
  return { ok: false, error: '导入失败：' + String(e?.message ?? e), steps: out.steps };
}
if (!out.imported?.uuid) return { ok: false, error: '导入返回空工程属性', steps: out.steps };

// 打开 + 等就绪 + 列 PCB（同一会话内才有效，见文件头第 2 条）
try {
  log('open', await eda.dmt_Project.openProject(A.projectUuid));
} catch (e) { log('openError', String(e?.message ?? e)); }
try {
  if (typeof eda.dmt_Project.waitForReady === 'function') {
    log('waitReady', await eda.dmt_Project.waitForReady(A.projectUuid, 60_000));
  }
} catch (e) { log('waitError', String(e?.message ?? e)); }
try {
  out.current = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid ?? null;
} catch (e) { log('currentError', String(e?.message ?? e)); }
try {
  out.pcbs = ((await eda.dmt_Pcb.getAllPcbsInfo()) ?? []).map((p) => ({ uuid: p.uuid, name: p.name ?? p.title ?? '' }));
} catch (e) { log('pcbsError', String(e?.message ?? e)); }

// 当前工程不是目标工程时，PCB 列表不可信：明确标出来，别让上层拿别的板去对账（F87 的教训）
if (out.current && out.current !== A.projectUuid) {
  out.warning = `当前工程是 ${out.current}，不是目标工程 ${A.projectUuid}——PCB 列表不可信`;
}
return out;
