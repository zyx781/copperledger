/**
 * 在 CLI 会话里导出 Gerber，并把 zip 以 base64 回传（不往工程目录写文件）。
 *
 * 为什么不直接落盘：
 *   - `sys_FileSystem.saveFile` 会弹保存对话框，CLI 无法交互；
 *   - `sys_FileSystem.saveFileToFileSystem(uri, file, name)` 只能写工程根内，
 *     实测传空 uri 直接返回 false（AGENTS 里也记着"没有 force 参数"）。
 * 所以走"带回来自己写"这条路，副作用为零。
 */
const out = { ok: false, steps: [] };
const log = (k, v) => out.steps.push({ k, v: v === undefined ? null : v });

const toBase64 = (bytes) => {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(s);
};

try {
  // 等工程树就绪（F40：CLI open 之后立刻枚举 PCB 会拿到空数组）
  const waitTree = async (timeoutMs) => {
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
  log('treeReady', await waitTree(30000));

  const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
  if (!pcbs?.length) throw new Error('工程里没有 PCB');
  log('pcb', pcbs[0].uuid);

  const tabId = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  if (!tabId) throw new Error('打开 PCB 文档失败');
  if (!(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('文档未就绪');
  log('ready', true);

  const file = await eda.pcb_ManufactureData.getGerberFile(
    'copperledger', false, 'mm', { integerNumber: 4, decimalNumber: 5 },
  );
  if (!file) throw new Error('getGerberFile 返回空');
  log('size', file.size);

  const buf = new Uint8Array(await file.arrayBuffer());
  log('bytes', buf.length);
  out.b64 = toBase64(buf);
  out.ok = true;
} catch (e) {
  out.error = String(e?.message ?? e);
}
return out;