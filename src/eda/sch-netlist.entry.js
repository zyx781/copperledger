// CopperLedger · 从编辑器取"引擎自己算的网表"（原理图侧的第二把尺子）
//
// 为什么要它：`copperledger schematic` 的四层对账（位号/引脚编号/引脚网络/网络划分）全是我们
// 自己从记录流重建的，**没有外部尺子**。PCB 侧有引擎 DRC 当第二把尺子（F1），原理图侧一直没有。
// 引擎的 `sch_ManufactureData.getNetlistFile()` 能导出网表文件，正好当这把尺子。
//
// 入参（`__CLI__.args`）：
//   netlistType  网表格式（枚举**值**：'JLCEDA' / 'Protel2' / 'PADS' / ...，不是成员名）
//   maxChars     返回文本上限（默认 400000，避免把几 MB 塞进 IPC 返回值）
//   fileName     导出文件名（默认 netlist.txt）
const A = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) ? __CLI__.args : {};
const out = { ok: true, warnings: [] };

const proj = await (async () => {
  try { return await eda.dmt_Project?.getCurrentProjectInfo?.() ?? null; } catch { return null; }
})();
// 工程树就绪是"能读到文档清单"的前提（本机硬规则第 2 条里的第三条屏障）
if (proj?.uuid) {
  try { await eda.dmt_Project.waitForReady?.(proj.uuid); } catch (e) { out.warnings.push('waitForReady 失败：' + String(e?.message ?? e)); }
}
// 等图纸一致：读网表属于"派生结果"，必须先等文档一致（本机硬规则第 2 条）
try {
  await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: A.timeoutMs ?? 60_000 });
} catch (e) {
  out.warnings.push('waitForAllDocsConsistent 失败：' + String(e?.message ?? e));
}

const type = String(A.netlistType ?? 'JLCEDA');
let file = null;

// 图纸清单（诊断用）：没打开任何图页时，某些导出接口会返回 undefined
// 注意类名是 `dmt_Schematic`（不是 `dmt_Sch`）。API 不存在 ≠ 工程里没有原理图，
// 这两种情况必须分开报，否则又会写出"没读到 = 没有"（F25/F32/F49/F59/F60 的老毛病）。
let schListOk = false;
// 先确认这一类到底存不存在：`eda.dmt_Schematic?.getAllSchematicPagesInfo?.()` 用可选链，
// 类名写错时**不会抛错**，只会安静地返回 undefined——那会被误读成"工程里没有原理图"。
// （F103：导入出来的工程里明明有 `.esch2` 文件。）
out.apiProbe = {
  hasDmtSchematic: typeof eda.dmt_Schematic === 'object' && eda.dmt_Schematic !== null,
  dmtKeys: Object.keys(eda).filter((k) => /sch/i.test(k)).slice(0, 20),
  methodNames: out_apiMethodNames(),
};
function out_apiMethodNames() {
  try {
    const proto = Object.getPrototypeOf(eda.dmt_Schematic ?? {});
    return Object.getOwnPropertyNames(proto).filter((k) => /schematic|page/i.test(k)).slice(0, 20);
  } catch { return []; }
}
try {
  // 三个查询都试（F103：`getAllSchematicPagesInfo` 在导入工程上返回 undefined，
  // 但同一个类里还有 `getAllSchematicsInfo` / `getCurrentSchematicInfo`，语义不同不能互相替代）
  const tries = {};
  const safe = async (name) => {
    try { return await eda.dmt_Schematic?.[name]?.(); } catch (e) { return { __err: String(e?.message ?? e) }; }
  };
  tries.getAllSchematicsInfo = await safe('getAllSchematicsInfo');
  tries.getAllSchematicPagesInfo = await safe('getAllSchematicPagesInfo');
  tries.getCurrentSchematicInfo = await safe('getCurrentSchematicInfo');
  out.apiProbe.tries = Object.fromEntries(Object.entries(tries).map(([k, v]) => [k,
    v === undefined ? 'undefined' : (v && v.__err ? 'ERR ' + v.__err : `${Array.isArray(v) ? 'array(' + v.length + ')' : typeof v}`)]));
  const schs = tries.getAllSchematicsInfo;
  let list = null;
  if (Array.isArray(schs)) list = schs;
  else if (tries.getAllSchematicPagesInfo && Array.isArray(tries.getAllSchematicPagesInfo)) list = tries.getAllSchematicPagesInfo;
  schListOk = Array.isArray(list);
  out.schematics = list ? list.map((s) => ({ uuid: s?.uuid ?? s?.id ?? null, name: s?.name ?? s?.title ?? null, parent: s?.schematicUuid ?? null })) : null;
  if (!schListOk) out.warnings.push(`原理图清单没读到（三个查询都试过：${JSON.stringify(out.apiProbe?.tries ?? {})}）——**没读到不是没有**`);
} catch (e) {
  out.warnings.push('getAllSchematicPagesInfo 失败：' + String(e?.message ?? e));
}
out.schematicListAvailable = schListOk;

/**
 * 取网表。三个已知前提都会让它返回 `undefined`，所以这里逐步摸：
 *   ① 必须打开过原理图图页（不能只有 PCB 页）；
 *   ② 网表格式要传**枚举值**（'JLCEDA' / 'Protel2' / ...），成员名会 INVALID_PARAM；
 *   ③ 工程里得真有原理图数据。
 */
async function tryNetlist(kind) {
  try {
    const f = await eda.sch_ManufactureData.getNetlistFile(String(A.fileName ?? 'netlist.txt'), kind);
    return f ?? null;
  } catch (e) {
    out.warnings.push(`getNetlistFile(${kind}) 抛错：${String(e?.message ?? e)}`);
    return null;
  }
}

file = await tryNetlist(type);

if (!file && A.autoOpen !== false) {
  // 先打开第一张原理图页，再试
  const docs = out.schematics ?? [];
  const first = docs.find((d) => d && d.uuid) ?? null;
  if (first) {
    try {
      const tab = await eda.dmt_EditorControl.openDocument(first.uuid);
      if (tab) await eda.dmt_EditorControl.waitForDocumentReady(tab, 60_000);
      out.openedSchematic = first;
      try { await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 30_000 }); } catch { /* 继续 */ }
      file = await tryNetlist(type);
    } catch (e) {
      out.warnings.push('打开原理图页失败：' + String(e?.message ?? e));
    }
  } else if (schListOk) {
    out.warnings.push('工程里确实没有原理图图页（清单是数组但为空）——那就不可能有原理图网表');
  } else {
    out.warnings.push('图纸清单读不到（API 在这个工程上返回 undefined），**不能**据此断言"没有原理图"——没读到不是没有');
  }
}

if (!file && A.tryAllTypes !== false) {
  for (const kind of ['JLCEDA', 'Protel2', 'PADS', 'EasyEDA']) {
    if (kind === type) continue;
    const f = await tryNetlist(kind);
    if (f) { file = f; out.usedType = kind; break; }
  }
}

// 兜底：另一个入口（文档里标了 deprecated，但实现路径不同，值得试）
if (!file) {
  try {
    const alt = await eda.sch_Netlist?.getNetlist?.(type);
    if (alt) {
      out.altApi = 'sch_Netlist.getNetlist';
      if (typeof alt === 'string') {
        out.netlistType = type; out.text = alt.slice(0, Number(A.maxChars ?? 400_000));
        out.chars = alt.length; out.lines = alt.split('\n').length; out.head = alt.slice(0, 1200);
        out.ok = true;
        return out;
      }
      file = alt;
    }
  } catch (e) {
    out.warnings.push('sch_Netlist.getNetlist 抛错：' + String(e?.message ?? e));
  }
}

if (!file) return { ...out, ok: false, error: `getNetlistFile 返回 undefined（试过 ${type} 及常见格式）` };

let text = '';
try {
  if (typeof file.text === 'function') text = await file.text();
  else if (typeof file === 'string') text = file;
  else if (file.content) text = String(file.content);
  else out.warnings.push('拿到的对象既不是 File 也没有 content 字段：' + Object.prototype.toString.call(file));
} catch (e) {
  out.warnings.push('读文件内容失败：' + String(e?.message ?? e));
}

out.netlistType = out.usedType ?? type;
out.fileName = file?.name ?? null;
out.rawKind = Object.prototype.toString.call(file);
out.chars = text.length;
out.lines = text ? text.split('\n').length : 0;
out.head = text.slice(0, 1200);
out.text = text.slice(0, Number(A.maxChars ?? 400_000));
out.project = proj ? { name: proj.name ?? null, uuid: proj.uuid ?? null } : null;
out.ok = true;
return out;