/**
 * 规则自洽检查（F3 / acceptance F11）：**要求间距**与**铺铜回退量**必须对得上。
 *
 * 为什么这是"必须报出来"的一类问题：
 *
 *   铺铜与外网铜之间会按 `Plane['Copper Zone'].lineClearance`（实测 0.254 mm）退让。
 *   也就是说，覆铜边界处的真实铜间距**恒等于回退量**。而规则表里
 *   `Copper/Plane Zone` 那一行/列的要求值，决定 DRC 会不会报这里的违规：
 *
 *     · 要求值 < 回退量  → 边界永远满足要求，规则形同虚设（**假豁免窗口**）。
 *       调小这个格让 DRC 变干净，实际是把短路藏起来（F3：0 → 未连接 40 假降到 30）。
 *     · 要求值 > 回退量  → 边界必然报违规（**假违规窗口**，F3：0.3 → 1311 条）。
 *     · 两者相等          → 自洽。
 *
 * 所以这里不做"建议一个更好看的数"，只做三件事：把两个量读出来、逐格对比、
 * 给出"自洽区间"和两侧的后果。读不到就报 `unknown`——不拿默认值冒充。
 */

/** 覆铜/平面区在规则矩阵里的行/列名 */
const ZONE_LABEL = 'Copper/Plane Zone';

/** 两个 mm 值是否"相等"（默认 1 µm，远小于工程上会关心的差异） */
const near = (a, b, tol) => Math.abs(a - b) <= tol;

/**
 * 从 DRC 报告的规则快照里读出**间距矩阵**与**铺铜回退量**。
 *
 * DRC JSON 的 `rules.config` 是引擎原样抄下来的：`Spacing` 下每个 group（如
 * "Safe Spacing"）里有若干规则（如 `copperThickness1oz`），每条规则按铜厚分表
 * （`tables['1']`），表里是**下三角**矩阵 + 行列名。
 *
 * @param {any} drc
 * @returns {{
 *   tables: {group:string, rule:string, table:string, rows:string[], cols:string[],
 *            cells:{row:string,col:string,mm:number}[], zoneIndex:{row:number,col:number}}[],
 *   retreats: {model:string, layer:string, mm:number}[],
 *   issues: string[]
 * }}
 */
export function extractRuleSnapshot(drc) {
  const cfg = drc?.rules?.config ?? null;
  const issues = [];
  /** @type {any[]} */
  const tables = [];
  /** @type {{model:string, layer:string, mm:number}[]} */
  const retreats = [];

  if (!cfg) {
    issues.push('DRC 报告里没有 rules.config（离线通道的 drc.json 缺失或被裁掉）');
    return { tables, retreats, issues };
  }

  for (const [group, rules] of Object.entries(cfg.Spacing ?? {})) {
    for (const [ruleName, rule] of Object.entries(rules ?? {})) {
      const row = rule?.row ?? null;
      const col = rule?.column ?? null;
      if (!Array.isArray(row) || !Array.isArray(col)) continue;
      const zoneRow = row.indexOf(ZONE_LABEL);
      const zoneCol = col.indexOf(ZONE_LABEL);
      for (const [table, t] of Object.entries(rule?.tables ?? {})) {
        const content = t?.content;
        if (!Array.isArray(content)) continue;
        const cells = [];
        for (let i = 0; i < content.length; i++) {
          const line = content[i];
          if (!Array.isArray(line)) continue;
          for (let j = 0; j < line.length; j++) {
            if (typeof line[j] !== 'number') continue;
            cells.push({ row: row[i] ?? `#${i}`, col: col[j] ?? `#${j}`, mm: line[j] });
          }
        }
        tables.push({ group, rule: ruleName, table, rows: row, cols: col, cells, zoneIndex: { row: zoneRow, col: zoneCol } });
      }
    }
  }

  // 铺铜回退量：Plane 下所有模型/层里的 lineClearance
  for (const [zoneName, zone] of Object.entries(cfg.Plane ?? {})) {
    if (!/Copper Zone|Plane Zone/i.test(zoneName)) continue;
    for (const [modelName, model] of Object.entries(zone ?? {})) {
      for (const [formName, form] of Object.entries(model?.form ?? {})) {
        for (const layer of Object.keys(form?.data ?? {})) {
          const v = form.data[layer]?.lineClearance;
          if (typeof v === 'number') retreats.push({ model: `${zoneName}/${modelName}/${formName}`, layer, mm: v });
        }
      }
    }
  }

  if (!tables.length) issues.push('规则快照里没有可读的间距矩阵');
  if (!retreats.length) issues.push('规则快照里没有读到铺铜回退量（Plane 的 lineClearance）');
  return { tables, retreats, issues };
}

/**
 * 检查自洽性。
 *
 * @param {ReturnType<typeof extractRuleSnapshot>} snapshot
 * @param {{tolMm?:number}} [opts]
 * @returns {{
 *   verdict:'pass'|'unsafe'|'false-positive'|'unknown',
 *   findings:{kind:'fake-exempt'|'false-positive'|'consistent', row:string, col:string,
 *             requiredMm:number, retreatMm:number, deltaMm:number, note:string}[],
 *   retreatMm:number|null,
 *   safeRangeMm:{min:number,max:number}|null,
 *   suggestedMm:number|null,
 *   stats:{cellsChecked:number, distinctRequiredMm:number[]},
 *   issues:string[]
 * }}
 */
export function checkRuleConsistency(snapshot, opts = {}) {
  const tol = opts.tolMm ?? 0.001;
  const issues = [...(snapshot.issues ?? [])];

  // 回退量取"出现最多的那个值"（同一块板一般只有 0.254；多值说明模型不一致，要报出来）
  const counts = new Map();
  for (const r of snapshot.retreats ?? []) counts.set(r.mm, (counts.get(r.mm) ?? 0) + 1);
  const retreatMm = counts.size
    ? [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
    : null;
  if (counts.size > 1) {
    issues.push(`铺铜回退量不唯一：${[...counts.keys()].map((v) => `${v} mm`).join(' / ')}（取出现最多的 ${retreatMm} mm 做对比，其余值见 retreats）`);
  }

  const findings = [];
  let cellsChecked = 0;
  const requiredValues = new Set();

  for (const t of snapshot.tables ?? []) {
    const zi = t.zoneIndex;
    if (!zi || (zi.row < 0 && zi.col < 0)) continue;
    for (const c of t.cells) {
      const involvesZone = c.row === ZONE_LABEL || c.col === ZONE_LABEL;
      if (!involvesZone) continue;
      cellsChecked++;
      requiredValues.add(c.mm);
      if (retreatMm === null) continue;
      const delta = c.mm - retreatMm;
      if (near(c.mm, retreatMm, tol)) {
        findings.push({
          kind: 'consistent', row: c.row, col: c.col, requiredMm: c.mm, retreatMm, deltaMm: +delta.toFixed(6),
          note: '要求值与回退量一致：边界报与不报都是对的',
        });
      } else if (c.mm < retreatMm) {
        findings.push({
          kind: 'fake-exempt', row: c.row, col: c.col, requiredMm: c.mm, retreatMm, deltaMm: +delta.toFixed(6),
          note: `要求比回退小 ${Math.abs(delta).toFixed(3)} mm：覆铜边界恒有 ${retreatMm} mm，这条规则永远不会触发——调小它只会把短路藏起来（F3）`,
        });
      } else {
        findings.push({
          kind: 'false-positive', row: c.row, col: c.col, requiredMm: c.mm, retreatMm, deltaMm: +delta.toFixed(6),
          note: `要求比回退大 ${delta.toFixed(3)} mm：覆铜边界必然低于要求，会成批报假违规（F3：0.3 → 1311 条）`,
        });
      }
    }
  }

  if (!cellsChecked || retreatMm === null) {
    return {
      verdict: 'unknown',
      findings,
      retreatMm,
      safeRangeMm: null,
      suggestedMm: null,
      stats: { cellsChecked, distinctRequiredMm: [...requiredValues].sort((a, b) => a - b) },
      issues: [...issues, cellsChecked === 0
        ? `规则矩阵里没有 ${ZONE_LABEL} 相关单元格`
        : '没有回退量，无法对比（不拿默认值冒充）'],
    };
  }

  const fake = findings.filter((f) => f.kind === 'fake-exempt');
  const falsePos = findings.filter((f) => f.kind === 'false-positive');
  const verdict = fake.length ? 'unsafe' : falsePos.length ? 'false-positive' : 'pass';

  return {
    verdict,
    findings,
    retreatMm,
    // 自洽区间：只有"等于回退量"是对的；给 ±tol 只是为浮点噪声留余量
    safeRangeMm: { min: +(retreatMm - tol).toFixed(6), max: +(retreatMm + tol).toFixed(6) },
    suggestedMm: retreatMm,
    stats: { cellsChecked, distinctRequiredMm: [...requiredValues].sort((a, b) => a - b) },
    issues,
  };
}