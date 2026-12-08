// 实验二：验证引擎在"同网覆铜 × 走线"下的行为
// 目的：造出「覆铜-走线」这一类的判词，看它对同网络是否豁免（F6 的机理验证）
const A = typeof args !== 'undefined' && args ? args : {};
const out = { ok: true };

const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const tabId = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 90000))) {
  return { ok: false, error: 'PCB 未就绪' };
}

const pours = (await eda.pcb_PrimitivePour.getAll()) ?? [];
if (!pours.length) return { ok: false, error: '板上没有覆铜' };
const pour = pours[0];
out.pour = { name: pour.pourName, net: pour.net, layer: pour.layer };

// 取覆铜多边形包围盒（源码数字两两成对）
const srcNums = (() => {
  let src = null;
  try { src = pour.complexPolygon?.getSource?.() ?? pour.complexPolygon; } catch { /* ignore */ }
  if (!Array.isArray(src)) return [];
  const flat = JSON.stringify(src);
  return JSON.parse(flat).flat(5).filter((v) => typeof v === 'number');
})();
let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
for (let i = 0; i + 1 < srcNums.length; i += 2) {
  mnx = Math.min(mnx, srcNums[i]); mxx = Math.max(mxx, srcNums[i]);
  mny = Math.min(mny, srcNums[i + 1]); mxy = Math.max(mxy, srcNums[i + 1]);
}
out.pourBBoxMil = [mnx, mny, mxx, mxy];
if (!Number.isFinite(mnx)) return { ok: false, error: '覆铜多边形解析失败' };

// 在覆铜中部横穿一条同网络走线（y 取中部，x 跨越整个宽度再伸出一点）
const midY = (mny + mxy) / 2;
const x0 = mnx - 100;
const x1 = mxx + 100;
const line = await eda.pcb_PrimitiveLine.create(pour.net, pour.layer, x0, midY, x1, midY, 10, false);
out.track = {
  id: line?.getState_PrimitiveId?.() ?? null,
  net: pour.net, layer: pour.layer,
  from: [x0, midY], to: [x1, midY], widthMil: 10,
};

out.ok = true;
return out;