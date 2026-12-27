import { isDeletedBoard } from '../ir/pcbdoc.js';
import { footprintContacts, footprintSummary, footprintWarning } from '../verdict/kicadContacts.js';

// 将导入时的覆盖范围写进 IR，避免只拿到 IR 的复核人丢失提示。
export function getProjectWarnings(project) {
  const badLines = project.badLines.length;
  const unnamed = project.docs.filter(d => d.docType === 'PCB' && !d.uuid && !isDeletedBoard(d)).length;
  const warnings = [];
  if (badLines) warnings.push(`工程记录流有 ${badLines} 行未解析，无法确定是否影响所选 PCB。没进 IR，不是没有。`);
  if (unnamed) warnings.push(`有 ${unnamed} 份 PCB 文档缺少板号，无法按 UUID 选择或盘点。没进 IR，不是没有。`);
  return warnings;
}

export function annotateProjectBoard(board, project) {
  const m = board.exportMeta;
  m.projectBadLines = project.badLines.length;
  const warnings = getProjectWarnings(project);
  if (m.teardropsSkipped) warnings.push(`所选 PCB 有 ${m.teardropsSkipped} 个泪滴未建模。没进 IR，不是没有。`);
  if (m.slotFillsSkipped) warnings.push(`所选 PCB 有 ${m.slotFillsSkipped} 个槽孔填充未建模。没进 IR，不是没有。`);
  if (m.regions?.skippedNoPath) warnings.push(`所选 PCB 有 ${m.regions.skippedNoPath} 个区域未解析出轮廓。没进 IR，不是没有。`);
  m.warnings = [...new Set([...(m.warnings ?? []), ...warnings])];
  return board;
}

export function annotateKicadBoard({ ir, stats, warnings }) {
  const notes = warnings.map(w => w.replaceAll('**', ''));
  if (ir.reviewLines?.length || ir.reviewPolygons?.length) {
    ir.footprintContacts = footprintSummary(footprintContacts(ir),ir);
    const note=footprintWarning(ir.footprintContacts);
    if (note) notes.push(note);
  }
  if (stats.zonesWithoutFill) {
    notes.push(`${stats.zonesWithoutFill} 个 zone 未提供 filled_polygon，未计入填充铜。请区分禁布区和待填充覆铜。没进 IR，不是没有。`);
  }
  if (stats.pourSemanticsUnresolved) {
    notes.push(`${stats.pourSemanticsUnresolved} 个填充多边形含异网焊盘中心，相关连通性未裁定。`);
  }
  ir.exportMeta = { ...ir.exportMeta, warnings: [...new Set(notes)] };
  return ir;
}
