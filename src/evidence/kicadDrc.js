/**
 * 读 KiCad 自己的 DRC 报告（`kicad-cli pcb drc --format json`）。
 *
 * 为什么需要它：本仓库的判定器至今只在**我们自己**的口径里自证——
 * 间距规则那条链（sweep）从来没有第二条独立实现可以对。KiCad 的 DRC 就是那条独立的腿：
 * 同一份 `.kicad_pcb`，它给出"哪两个对象、什么类型、什么严重级"的判词，
 * 我们给出"哪两个对象、净间距多少"。两边能逐对象对上的部分，才算交叉验证。
 *
 * 格式来源（不是猜的）：
 *   · `kicad-cli pcb drc` 的命令行选项：https://docs.kicad.org/10.0/en/cli/cli.html#pcb_drc
 *     （`--format json|report`、`-o`、`--units mm|in|mils`、`--severity-all`、
 *      `--exit-code-violations`（有违规时退出码 5））
 *   · JSON 结构：KiCad 源码 `include/rc_json_schema.h`（doxygen 有全文），
 *     `DRC_REPORT = { $schema, source, date, kicad_version, type:'drc', coordinate_units,
 *                     violations[], unconnected_items[], schematic_parity[],
 *                     included_severities[], ignored_checks[] }`
 *     `VIOLATION  = { type, description, severity, items[{uuid, description, pos{x,y}}],
 *                     pos?, layer?, excluded?, comment? }`
 *
 * 解析原则：**只搬运，不解释**。字段认不出来就放进 `unknown`，不许默认成 0 或空。
 */

/** KiCad 的 `coordinate_units` → mm 系数。认不出的单位直接拒绝，不许当 mm 用。 */
const UNIT_TO_MM = { mm: 1, in: 25.4, mils: 0.0254, mil: 0.0254 };

const posOf = (node) => {
  if (!node || typeof node !== 'object') return null;
  const { x, y } = node;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
};

/**
 * @param {any} report `kicad-cli pcb drc --format json` 解析出来的对象
 * @returns {{source:string, kicadVersion:string, units:string, unitToMm:number|null,
 *            includedSeverities:string[], ignoredChecks:{key:string,description:string}[],
 *            violations:any[], unconnected:any[], schematicParity:any[], unknown:string[]}}
 */
export function parseKiCadDrcReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('不是 kicad-cli 的 DRC 报告：顶层不是对象');
  }
  if (!Array.isArray(report.violations)) {
    throw new Error('不是 kicad-cli 的 DRC 报告：没有 violations 数组（报告里 type=' + String(report.type) + '）');
  }
  // 报告类型认错了（例如把 ERC 报告递进来）必须当场拒绝：
  // 返回"0 条违规"会被下游读成"板子干净"，那正是"没检查当通过"。
  if (report.type !== undefined && String(report.type) !== 'drc') {
    throw new Error(`不是 kicad-cli 的 DRC 报告：type=${String(report.type)}（期望 drc）`);
  }
  const units = typeof report.coordinate_units === 'string' ? report.coordinate_units : '';
  const key = units.toLowerCase();
  const unitToMm = Object.hasOwn(UNIT_TO_MM, key) ? UNIT_TO_MM[key] : null;
  if (report.coordinate_units !== undefined && !unitToMm) {
    throw new Error(`认不出坐标单位 "${units}"：不许当 mm 用（只认 mm / in / mils）`);
  }

  const unknown = [];
  for (const k of ['type', 'source', 'kicad_version', 'coordinate_units']) {
    if (report[k] === undefined) unknown.push(`缺 ${k}`);
  }
  if (report.type !== undefined && report.type !== 'drc') unknown.push(`type=${String(report.type)}（期望 drc）`);

  const norm = (v, sourceIndex) => {
    if (!v || typeof v !== 'object') { unknown.push('violations 里有非对象元素'); return null; }
    const items = Array.isArray(v.items) ? v.items.map((it) => ({
      uuid: typeof it?.uuid === 'string' ? it.uuid : '',
      description: typeof it?.description === 'string' ? it.description : '',
      pos: unitToMm ? posOf(it?.pos) : null,
    })) : [];
    if (!Array.isArray(v.items)) unknown.push('violation.items 不是数组');
    const record = {
      type: String(v.type ?? ''),
      severity: String(v.severity ?? ''),
      description: typeof v.description === 'string' ? v.description : '',
      excluded: v.excluded === true,
      layer: typeof v.layer === 'string' ? v.layer : '',
      pos: unitToMm ? posOf(v.pos) : null,
      items,
    };
    // 比较重复记录时保留注释和扩展字段。常规序列化仍只输出规范化字段。
    return Object.defineProperties(record, {raw:{value:v}, sourceIndex:{value:sourceIndex}});
  };

  const take = (arr, label) => {
    if (arr === undefined) return [];
    if (!Array.isArray(arr)) { unknown.push(`${label} 不是数组`); return []; }
    return arr.map(norm).filter(Boolean);
  };

  return {
    source: String(report.source ?? ''),
    kicadVersion: String(report.kicad_version ?? ''),
    units,
    unitToMm,
    includedSeverities: Array.isArray(report.included_severities)
      ? report.included_severities.map(String) : [],
    ignoredChecks: Array.isArray(report.ignored_checks)
      ? report.ignored_checks.map((c) => ({ key: String(c?.key ?? ''), description: String(c?.description ?? '') }))
      : [],
    violations: take(report.violations, 'violations'),
    unconnected: take(report.unconnected_items, 'unconnected_items'),
    schematicParity: take(report.schematic_parity, 'schematic_parity'),
    unknown,
  };
}

/**
 * KiCad 的违规 `type` 里，哪些对应"同层异网铜之间该有间距"这件事。
 *
 * 只认这三类，其余（hole_clearance / drill_out_of_range / courtyard_overlap /
 * 丝印 / 差分对长度 / skew / 铜箔最小宽度 …）**不在本工具的判定范围内**，单独计数上报——
 * 不许把它们塞进分母，否则"覆盖率"会变成一个没意义的数。
 */
export const KICAD_CLEARANCE_TYPES = new Set(['clearance', 'shorting_items', 'tracks_crossing']);

/** 接触/重叠这一类（不需要任何间距假设就能比的一条轴） */
export const KICAD_CONTACT_TYPES = new Set(['shorting_items', 'tracks_crossing']);

/**
 * 按 `type` 归类 KiCad 判词，并把"我们判不了的类别"如实列出来（不是丢掉）。
 * @param {ReturnType<typeof parseKiCadDrcReport>} parsed
 */
export function classifyKiCadTypes(parsed) {
  const byType = new Map();
  for (const v of parsed.violations) {
    const k = `${v.type}${v.severity ? '/' + v.severity : ''}`;
    byType.set(k, (byType.get(k) ?? 0) + 1);
  }
  const clearance = parsed.violations.filter((v) => KICAD_CLEARANCE_TYPES.has(v.type));
  const outOfScope = parsed.violations.filter((v) => !KICAD_CLEARANCE_TYPES.has(v.type));
  return {
    byType: Object.fromEntries([...byType.entries()].sort((a, b) => b[1] - a[1])),
    clearance,
    outOfScope,
  };
}
