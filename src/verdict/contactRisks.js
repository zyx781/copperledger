// 待人工核对的几何风险只做门禁和提示，不计入已确认的短路连通体。
// 老报告可能只有 pourInteraction.uncertain。缺一项时保留未知。
export const contactLabels = {
  pendingPourContacts:'待核覆铜接触',
  multiNetGraphics:'未解释的跨网封装铜图形',
};

export function reviewCounts(conn) {
  return {
    pendingPourContacts:conn?.summary?.pendingPourContacts ?? conn?.pourInteraction?.uncertain,
    multiNetGraphics:conn?.summary?.multiNetGraphics,
  };
}

export function contactWarnings(conn) {
  const {pendingPourContacts:p,multiNetGraphics:g}=reviewCounts(conn);
  const notes=[];
  if (p) notes.push(`有 ${p} 对待核覆铜接触。原文件直接导出时可能保留异网重叠，请在副本重填并核对最终 Gerber。`);
  if (g) {
    const refs=[...new Set((conn.multiNetGraphics??[]).map(x=>x.ref || x.uid))].slice(0,8);
    notes.push(`有 ${g} 个跨网封装铜图形无法由同组桥脚解释${refs.length?'（'+refs.join('、')+'）':''}。请核对封装、网表与实际铜层。`);
  }
  return notes;
}
