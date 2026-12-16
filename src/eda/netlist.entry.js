// CopperLedger · 网表指纹采集器（在 EDA 编辑器命令空间内运行）
//
// 要回答的问题（F110 留下的未定论项）：
//   「连通/网表类判词到底以哪条通道为准？」
//   ——离线通道在 `jlc-full-objects` 上报 16 条 `No Connection`，在线通道报 0 条。
//     0 条既可能是"真的都连上了"，也可能是"根本没查"。判据是：PCB 自己那张网表里有没有引脚绑定。
//     · 有绑定（引脚数 ≈ 焊盘实例数）→ 引擎有东西可查，在线那 0 条可信；
//     · 绑定是空的/只到元件级 → 引擎没东西可查，在线 0 条只是"没查"。
//
// 只读：不改网表、不写文件、不动选中状态。
//
// 每个 API 调用都套一层超时（`withTimeout`）：第一次实测里 `getNetlist`/`getAllNets` 在
// `jlc-full-objects` 这种"全图元"板上直接把整个 invoke 拖到 600 s 超时，而 invoke 是一次性的——
// 不套超时的话，一次挂死就等于"什么都没读到"，还白等 10 分钟。现在挂住的调用会被单独标出来。
//
// 入参（`__CLI__.args`）：
//   pcbUuid     目标 PCB 文档 uuid；缺省取工程里第一块
//   callMs      单个 API 调用的超时（默认 60000）
//   deep        是否调 `getAllNets()`（BETA，可能很大；默认不调）
//   sch         是否读原理图侧网表（默认不读：要打开图页，慢）
//   maxChars    网表文本上限（默认 200000）

const A = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) ? __CLI__.args : {};
const out = { ok: true, warnings: [], calls: [] };

const withTimeout = async (label, fn, ms) => {
  const t0 = Date.now();
  let timer = null;
  try {
    const v = await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`超时 ${ms} ms`)), ms); }),
    ]);
    out.calls.push({ api: label, ok: true, ms: Date.now() - t0 });
    return v;
  } catch (e) {
    out.calls.push({ api: label, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e) });
    out.warnings.push(`${label} 失败：${String(e?.message ?? e)}`);
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
};
const callMs = Number(A.callMs ?? 60_000);

// ---------- 前置一：工程树就绪（F40：CLI open 之后 DMT 树还没装载完，立刻枚举 PCB 会拿到空数组） ----------
const projectWaitMs = Number(A.projectWaitMs ?? 60_000);
out.treeReady = await withTimeout('dmt_Project.waitForReady', async () => {
  const uuid = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid ?? null;
  if (typeof eda.dmt_Project.waitForReady === 'function') await eda.dmt_Project.waitForReady(uuid, projectWaitMs);
  return true;
}, projectWaitMs + 5_000);

/** 轮询等 PCB 列表（只调一次 `getAllPcbsInfo` 会把"还没装载完"读成"工程里没有板"） */
const pollPcbs = async (deadline) => {
  let list = [];
  do {
    list = (await withTimeout('dmt_Pcb.getAllPcbsInfo', () => eda.dmt_Pcb.getAllPcbsInfo(), callMs)) ?? [];
    if (list.length) return list;
    await new Promise((r) => setTimeout(r, 300));
  } while (Date.now() < deadline);
  return list;
};
const pcbs = await pollPcbs(Date.now() + projectWaitMs);
if (!pcbs.length) {
  return {
    ok: false,
    error: out.treeReady
      ? `工程树已就绪但工程内没有 PCB（轮询 ${projectWaitMs} ms）`
      : `工程树在 ${projectWaitMs} ms 内没就绪`,
    warnings: out.warnings,
    calls: out.calls,
  };
}
const target = A.pcbUuid ? (pcbs.find((p) => p.uuid === A.pcbUuid) ?? null) : pcbs[0];
if (!target) return { ok: false, error: '找不到指定的 PCB: ' + A.pcbUuid, warnings: out.warnings, calls: out.calls };

// ---------- 前置二：打开 PCB（PCB_Net 是画布层服务） ----------
const tabId = await withTimeout('dmt_EditorControl.openDocument(PCB)', () => eda.dmt_EditorControl.openDocument(target.uuid), callMs);
if (!tabId) return { ok: false, error: 'openDocument 返回空', warnings: out.warnings, calls: out.calls };
out.ready = await withTimeout('dmt_EditorControl.waitForDocumentReady',
  () => eda.dmt_EditorControl.waitForDocumentReady(tabId, A.readyTimeoutMs ?? 60000), (A.readyTimeoutMs ?? 60_000) + 5_000);
if (out.ready === false) return { ok: false, error: 'PCB 文档未就绪', warnings: out.warnings, calls: out.calls };
out.pcb = { uuid: target.uuid, name: target.name, tabId };

// 绑定会用于补网。读网表前后核对工程及画布，普通指纹模式不要求采集这些信息。
const needIdentity = A.bindings || A.padRefs?.length;
const context = () => withTimeout('核对当前 PCB 和工程',async () => {
  const p = await eda.dmt_Project.getCurrentProjectInfo();
  const d = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  return p?.uuid && d?.uuid===target.uuid && d.parentProjectUuid===p.uuid ? p.uuid : null;
},callMs);
const project = needIdentity ? await context() : null;
if (needIdentity && (!project || !A.pcbUuid || (A.bindings && project!==A.projectUuid)))
  return {ok:false,error:'画布与目标板或所属工程不一致'};
if (A.padRefs?.length) {
  const components = await withTimeout('pcb_PrimitiveComponent.getAll',()=>eda.pcb_PrimitiveComponent.getAll(),callMs);
  if(!Array.isArray(components))return {ok:false,error:'未读取到器件清单'};
  out.padInventory=[];
  for(const c of components){
    const ref=c.getState_Designator();
    if(!A.padRefs.includes(ref))continue;
    const pins=c.getState_Pads();
    if(out.padInventory.some(item=>item.ref===ref))return {ok:false,error:'位号重复 '+ref};
    if(!Array.isArray(pins)||!pins.length||pins.some(p=>p?.padNumber==null||String(p.padNumber).trim()===''))
      return {ok:false,error:'无法读取器件焊盘 '+ref+'，没进 IR，不是没有'};
    out.padInventory.push({ref,id:c.getState_PrimitiveId(),pads:pins.map(p=>({
      num:String(p.padNumber??''),net:String(p.net??''),id:p.primitiveId
    }))});
  }
  if(await context()!==project || A.padRefs.some(x=>!out.padInventory.some(p=>p.ref===x)))
    return {ok:false,error:'画布变化或未匹配全部指定位号'};
}

const asText = async (v) => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  try {
    if (typeof v.text === 'function') return await v.text();
    if (typeof v.content === 'string') return v.content;
  } catch (e) { out.warnings.push('读文本失败：' + String(e?.message ?? e)); }
  return null;
};

// ---------- 一、PCB 侧网表 ----------
out.pcbNet = { names: null, detail: null, netlist: null };
const names = await withTimeout('pcb_Net.getAllNetName', () => eda.pcb_Net.getAllNetName(), callMs);
if (Array.isArray(names)) out.pcbNet.names = { count: names.length, sample: names.slice(0, 12) };
else if (names !== undefined) out.pcbNet.names = { raw: typeof names };

if (A.deep) {
  const all = await withTimeout('pcb_Net.getAllNets', () => eda.pcb_Net.getAllNets(), callMs);
  if (Array.isArray(all)) {
    out.pcbNet.detail = {
      count: all.length,
      keys: all[0] ? Object.keys(all[0]) : [],
      // 只带前 3 条的浅层字段：整份详细结构可能几 MB，塞进 IPC 返回值会把调用拖死
      sample: all.slice(0, 3).map((n) => {
        const o = {};
        for (const k of Object.keys(n ?? {})) {
          const v = n[k];
          o[k] = (v && typeof v === 'object') ? (Array.isArray(v) ? `array(${v.length})` : 'object') : v;
        }
        return o;
      }),
    };
  } else if (all !== undefined) out.pcbNet.detail = { raw: typeof all };
}

// 格式顺序：`Protel2` 先试（300 ms 出结果），`JLCEDA_PRO` 放最后——它在 4.1.123 上对所有板
// 都 ≥60 s 不返回（F115），放前面等于每次白等一分钟。
for (const kind of [...new Set([String(A.netlistType ?? 'Protel2'), 'PADS', 'JLCEDA_PRO'])]) {
  const text = await withTimeout(`pcb_Net.getNetlist(${kind})`, async () => asText(await eda.pcb_Net.getNetlist(kind)), callMs);
  if (text) {
    out.pcbNet.netlist = {
      type: kind, chars: text.length, lines: text.split('\n').length,
      head: text.slice(0, 1500), text: text.slice(0, Number(A.maxChars ?? 200000)),
    };
    break;
  }
}

if (needIdentity && await context()!==project)
  return {ok:false,error:'网表读取期间画布或所属工程变化，拒绝导出绑定'};

// ---------- 二、原理图侧网表（可选） ----------
out.schNet = { docs: null, netlist: null };
if (A.sch) {
  const tries = {};
  tries.all = await withTimeout('dmt_Schematic.getAllSchematicsInfo', () => eda.dmt_Schematic?.getAllSchematicsInfo?.(), callMs);
  tries.pages = await withTimeout('dmt_Schematic.getAllSchematicPagesInfo', () => eda.dmt_Schematic?.getAllSchematicPagesInfo?.(), callMs);
  const list = Array.isArray(tries.all) ? tries.all : (Array.isArray(tries.pages) ? tries.pages : null);
  out.schNet.docs = list ? list.map((s) => ({ uuid: s?.uuid ?? s?.id ?? null, name: s?.name ?? s?.title ?? null })) : null;
  if (!list) out.warnings.push('原理图清单没读到——**没读到不是没有**');
  const first = (out.schNet.docs ?? []).find((d) => d && d.uuid);
  if (first) {
    const t = await withTimeout('dmt_EditorControl.openDocument(SCH)', () => eda.dmt_EditorControl.openDocument(first.uuid), callMs);
    if (t) {
      await withTimeout('dmt_EditorControl.waitForDocumentReady(SCH)', () => eda.dmt_EditorControl.waitForDocumentReady(t, 60_000), 65_000);
      await withTimeout('sch_Document.waitForAllDocsConsistent', () => eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60_000 }), 65_000);
      for (const kind of [String(A.schType ?? 'JLCEDA'), 'Protel2']) {
        const text = await withTimeout(`sch_ManufactureData.getNetlistFile(${kind})`,
          async () => asText(await eda.sch_ManufactureData.getNetlistFile('netlist.txt', kind)), callMs);
        if (text) {
          out.schNet.netlist = {
            type: kind, chars: text.length, lines: text.split('\n').length,
            head: text.slice(0, 1500), text: text.slice(0, Number(A.maxChars ?? 200000)),
          };
          break;
        }
      }
    }
  }
}

out.ok = true;
return out;
