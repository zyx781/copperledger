// CopperLedger · DRC 采集器（在 EDA 编辑器命令空间内运行）
//
// 只做两件事：把 DRC 原始判词原样取回来，把当前规则表原样取回来。
// 不做任何解释——归因与归一化全部交给上层（可离线复算、可被评审复现）。

// 入参：`lceda-pro invoke` 把 `--args` 暴露成 `__CLI__.args`（不是全局 `args`）。
// 两个都读：早先只读 `args`，于是 `--project-wait` / `--pcb` 全程没生效，超时值一直是默认 30000（F86）。
const A = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args)
  ? __CLI__.args
  : (typeof args !== 'undefined' && args ? args : {});
const out = { ok: true, warnings: [], argsReceived: Object.keys(A) };

// 前置一：等工程树就绪（F40：CLI open 之后 DMT 树还没装载完，
// 立刻枚举 PCB 会拿到空数组，被误判成"工程内没有 PCB"）
const waitProjectTree = async (timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  let uuid = null;
  try { uuid = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid ?? null; } catch { /* ignore */ }
  if (typeof eda.dmt_Project.waitForReady === 'function') {
    try { if (await eda.dmt_Project.waitForReady(uuid, timeoutMs)) return true; } catch { /* ignore */ }
  }
  while (Date.now() < deadline) {
    try { if ((await eda.dmt_Pcb.getAllPcbsInfo())?.length) return true; } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
};
const projectWaitMs = A.projectWaitMs ?? 30000;
out.treeReady = await waitProjectTree(projectWaitMs);

// 前置二：打开并激活目标 PCB（F9）
let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
// 工程树返回 ready 时，大工程可能仅加载了部分 PCB。等待指定 UUID 出现，禁止按名称猜板。
if (A.pcbUuid && pcbs.length && !pcbs.some(p => p.uuid === A.pcbUuid)) {
  const deadline = Date.now() + Math.min(projectWaitMs, 10000);
  while (Date.now() < deadline) {
    try {
      const direct = await eda.dmt_Pcb.getPcbInfo(A.pcbUuid);
      if (direct?.uuid === A.pcbUuid) { pcbs = [...pcbs, direct]; break; }
    } catch { /* 继续用工程树枚举核对 */ }
    await new Promise(r => setTimeout(r, 500));
    pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
    if (pcbs.some(p => p.uuid === A.pcbUuid)) break;
  }
}
if (!pcbs.length) {
  // 区分两种"读不到 PCB"（F86）：工程树没就绪 vs **这个会话根本没有工程上下文**。
  // 后者是 `.epro2` 导出单文件的常态：编辑器能"打开"它，但 DMT 系列 API 一律返回空，
  // 等多久都不会就绪——写成"加大 --project-wait"会让人白等。
  let hasCtx = false;
  try { hasCtx = !!(await eda.dmt_Project.getCurrentProjectInfo()); } catch { /* ignore */ }
  out.hasProjectContext = hasCtx;
  if (!hasCtx) {
    return {
      ok: false,
      error: '这个会话没有工程上下文（dmt_* 全部返回空）：`.epro2` 导出单文件在编辑器里打不开成工程；'
        + 'DRC 通道需要 .eprj / .eprj2 / .eprj3 真工程（F86）。`.epro2` 请走离线通道 `copperledger import`。',
      diagnostics: { hasProjectContext: false, projectWaitMs, argsReceived: out.argsReceived },
    };
  }
  return {
    ok: false,
    error: out.treeReady
      ? '工程内没有 PCB（工程树已就绪，但一块板都没有）'
      : `工程树在 ${projectWaitMs} ms 内没就绪，读不到 PCB（可用 --project-wait 加大）`,
    diagnostics: { hasProjectContext: true, projectWaitMs, argsReceived: out.argsReceived },
  };
}
const target = A.pcbUuid ? pcbs.find((p) => p.uuid === A.pcbUuid) : pcbs[0];
if (!target) return { ok: false, error: '找不到指定的 PCB: ' + A.pcbUuid +
  '，客户端列出 ' + pcbs.map(p => p.name + ' (' + p.uuid + ')').join(' / ') };

const tabId = await eda.dmt_EditorControl.openDocument(target.uuid);
if (!tabId) return { ok: false, error: 'openDocument 返回空' };
if (!(await eda.dmt_EditorControl.waitForDocumentReady(tabId, A.readyTimeoutMs ?? 90000))) {
  return { ok: false, error: 'PCB 文档未就绪' };
}
out.pcb = { uuid: target.uuid, name: target.name, tabId };
// 引擎按当前画布读取。读前和读后核对焦点，避免把另一块板的结果标成目标板。
const checkFocus = async () => {
  if (typeof eda.dmt_SelectControl?.getCurrentDocumentInfo !== 'function') return true;
  try {
    const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    return active?.uuid === target.uuid && active.tabId === tabId;
  } catch { return false; }
};
if (!await checkFocus()) return { ok: false, error: '当前画布与目标 PCB 不一致或无法确认，停止采集' };

// 1) DRC 判词
let drc = null;
try {
  drc = await eda.pcb_Drc.checkDetailed({ includeGroups: false });
} catch (e) {
  return { ok: false, error: 'DRC 调用失败：' + String(e?.message ?? e) };
}
out.drcState = drc?.state ?? null;
out.totalCount = drc?.totalCount ?? null;
out.checkedAt = drc?.checkedAt ?? null;
if (!Array.isArray(drc?.violations)) {
  return { ok: false, error: 'DRC 未返回 violations 明细，无法确认判词数量' };
}
out.violations = drc.violations;

// 2) 规则表
let rules = null;
try {
  const cfg = await eda.pcb_Drc.getCurrentRuleConfiguration();
  rules = cfg ?? null;
} catch (e) {
  out.warnings.push('读取规则失败: ' + String(e?.message ?? e));
}
out.rules = rules;

// 3) 判词类型分布，方便先看形状
const byRule = {};
const byErrorType = {};
const byObjTypes = {};
for (const v of out.violations) {
  const k = String(v.ruleName ?? '') + ' | ' + String(v.errorType ?? '');
  byRule[k] = (byRule[k] ?? 0) + 1;
  byErrorType[String(v.errorType ?? '')] = (byErrorType[String(v.errorType ?? '')] ?? 0) + 1;
  const pair = `${v.obj1Type ?? '?'}×${v.obj2Type ?? '?'}`;
  byObjTypes[pair] = (byObjTypes[pair] ?? 0) + 1;
}
out.byRule = byRule;
out.byErrorType = byErrorType;
out.byObjTypes = byObjTypes;

// 4) 前若干条的原始字段（含 null 判定），用于确认字段语义
out.samples = out.violations.slice(0, 8).map((v) => ({
  ruleName: v.ruleName,
  errorType: v.errorType,
  layerIds: v.layerIds,
  position: v.position,
  obj1Type: v.obj1Type,
  obj2Type: v.obj2Type,
  obj1: v.obj1,
  obj2: v.obj2,
  clearance: v.clearance,
  minDistance: v.minDistance,
  explanation: v.explanation,
  globalIndex: v.globalIndex,
  keys: Object.keys(v),
}));

if (!await checkFocus()) return { ok: false, error: '采集期间画布发生变化或无法确认目标 PCB，丢弃本次结果' };
out.ok = true;
return out;
