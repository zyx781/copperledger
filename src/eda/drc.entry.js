// CopperLedger · DRC 采集器（在 EDA 编辑器命令空间内运行）
//
// 只做两件事：把 DRC 原始判词原样取回来，把当前规则表原样取回来。
// 不做任何解释——归因与归一化全部交给上层（可离线复算、可被评审复现）。

const A = typeof args !== 'undefined' && args ? args : {};
const out = { ok: true, warnings: [] };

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
const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) ?? [];
if (!pcbs.length) {
  return {
    ok: false,
    error: out.treeReady
      ? '工程内没有 PCB（工程树已就绪，但一块板都没有）'
      : `工程树在 ${projectWaitMs} ms 内没就绪，读不到 PCB（可用 --project-wait 加大）`,
  };
}
const target = A.pcbUuid ? pcbs.find((p) => p.uuid === A.pcbUuid) : pcbs[0];
if (!target) return { ok: false, error: '找不到指定的 PCB: ' + A.pcbUuid };

const tabId = await eda.dmt_EditorControl.openDocument(target.uuid);
if (!tabId) return { ok: false, error: 'openDocument 返回空' };
if (!(await eda.dmt_EditorControl.waitForDocumentReady(tabId, A.readyTimeoutMs ?? 90000))) {
  return { ok: false, error: 'PCB 文档未就绪' };
}
out.pcb = { uuid: target.uuid, name: target.name, tabId };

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
out.violations = drc?.violations ?? [];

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

out.ok = true;
return out;