// 待人工核对的几何风险只做门禁和提示，不计入已确认的短路连通体。
// 老报告可能只有 pourInteraction.uncertain。缺一项时保留未知。
export const contactLabels = {
  pendingPourContacts:'待核覆铜接触',
  pendingPourStrokes:'待核覆铜描边',
  pendingPlaneLayers:'待核内电层',
  multiNetGraphics:'未解释的跨网封装铜图形',
  unnamedPadContacts:'封装铜与无网名焊盘接触',
  splitPads:'自定义焊盘内有分离铜块',
};

export function reviewCounts(conn) {
  return {
    pendingPourContacts:conn?.summary?.pendingPourContacts ?? conn?.pourInteraction?.uncertain,
    pendingPourStrokes:conn?.summary?.pendingPourStrokes,
    pendingPlaneLayers:conn?.summary?.pendingPlaneLayers,
    multiNetGraphics:conn?.summary?.multiNetGraphics,
    unnamedPadContacts:conn?.summary?.unnamedPadContacts,
    splitPads:conn?.summary?.splitPads,
  };
}

export function contactWarnings(conn) {
  const {pendingPourContacts:p,multiNetGraphics:g,unnamedPadContacts:u}=reviewCounts(conn);
  const notes=[];
  if (conn?.summary?.pendingPlaneLayers) notes.push(`有 ${conn.summary.pendingPlaneLayers} 个内电层未确认完整填充，须核对避空和同版制造输出。`);
  if (conn?.summary?.pendingPourStrokes) notes.push(`有 ${conn.summary.pendingPourStrokes} 条待核覆铜描边。热焊盘等处的连通和间距可能变化，请核对同版 Gerber。`);
  if (conn?.summary?.splitPads) {
    const rows=conn.splitPads??[];
    const ids=rows.slice(0,8).map(r=>[r.ref,r.pin].filter(Boolean).join('.')||'#'+r.uid);
    const remain=rows.filter(r=>r.boardComponents?.length>1).length;
    notes.push(`有 ${conn.summary.splitPads} 个自定义焊盘内有分离铜块${ids.length?'（'+ids.join('、')+'）':''}。`+
      (rows.length===conn.summary.splitPads?`其中 ${remain} 个在已建模的整板铜上仍分离。`:'')+
      '请核对锚点、封装和实际铜层，不能直接认定引脚断路。');
  }
  if (p) notes.push(`有 ${p} 对待核覆铜接触。原文件直接导出时可能保留异网重叠，请在副本重填并核对最终 Gerber。`);
  if (g) {
    const refs=[...new Set((conn.multiNetGraphics??[]).map(x=>x.ref || x.uid))].slice(0,8);
    notes.push(`有 ${g} 个跨网封装铜图形无法由同组桥脚解释${refs.length?'（'+refs.join('、')+'）':''}。请核对封装、网表与实际铜层。`);
  }
  if (u) {
    const refs=[...new Set((conn.unnamedPadContacts??[]).map(x=>[x.padRef,x.pad].filter(Boolean).join('.')).filter(Boolean))].slice(0,8);
    notes.push(`封装铜与有脚号的无网名焊盘接触 ${u} 对${refs.length?'（'+refs.join('、')+'）':''}。请核对网络、封装和制造铜层。`);
  }
  const found=conn?.contactReview?.rows?.filter(r=>r.outsideGraphic) ?? [];
  if (found.length) {
    const refs=[...new Set(found.map(r=>r.ref))].slice(0,8);
    notes.push(`有 ${found.length} 对焊盘在已建模的桥接图形外仍有公共铜（${refs.join('、')}）。查看离线报告局部图的红点，核对设计许可范围。`);
  }
  return notes;
}
