/**
 * 支撑矩阵：这个工具**实际**能判什么、判到哪一步、哪些地方明确不判。
 *
 * 存在的理由很直接：审查 §5 指出"全板重新判定 ≠ 所有违规都排除了"。
 * 只要报告里出现了"全板"两个字，读者就会默认它覆盖全部规则——所以必须有一份
 * 机器可读的清单跟着结论一起输出，而不是写在文档里靠自觉。
 *
 * 四档状态（与审查一致）：
 *   supported    已实现，且有测试与案例证明
 *   partial      实现了但有限制（限制写在 limits 里，不许省略）
 *   unsupported  明确没做
 *   unresolved   当前输入/证据不足以可靠裁定（例如规则要求值未知的网络对）
 */

export const SUPPORT_STATUS = ['supported', 'partial', 'unsupported', 'unresolved'];

/**
 * @typedef {Object} SupportEntry
 * @property {string} id
 * @property {string} area
 * @property {string} status
 * @property {string} note
 * @property {string[]} [limits]
 * @property {string[]} [evidence]
 */

/** @type {SupportEntry[]} */
export const SUPPORT = [
  {
    id: 'clearance.same-layer',
    area: '同层异网铜间距',
    status: 'supported',
    note: '全板扫描 + 三段判定（safe/violation/unresolved）',
    evidence: ['src/verdict/sweep.js', 'src/verdict/decision.js', 'test/decision.test.js', 'test/repair-gates.test.js'],
    limits: [
      '要求值只从已有判词的对象关联里学；学不到的网络对按 unresolved 处理，不套默认间距',
      '未覆盖跨层/孔壁/板边/丝印/阻焊规则（见下面各条）',
    ],
  },
  {
    id: 'clearance.cross-layer',
    area: '跨层铜间距 / 过孔孔壁到铜',
    status: 'unsupported',
    note: '只做同层二维投影；过孔按贯通柱处理但没有孔壁间距规则',
    limits: ['盲孔/埋孔未建模', '孔到铜及全板孔壁扫描未覆盖，仅复核已报告的普通通孔对'],
  },
  {
    id: 'clearance.hole-spacing',
    area: '普通过孔钻孔间距',
    status: 'partial',
    note: '同板离线判词按两个过孔 ID、钻孔直径、位置和报告距离交叉复核，同网不豁免',
    limits: ['仅复核已有 Hole × Hole 判词，不对整板做钻孔扫描', '不覆盖盲埋孔、异形钻孔或缺少实测孔径的对象'],
  },
  {
    id: 'clearance.spacing-review',
    area: '带原始对象编号的间距复核',
    status: 'partial',
    note: '按同板路径计算泪滴、覆铜结果、内电层、开槽及孔边间距。空网名保留几何与跨网接触索引',
    limits: ['仅限已有报告和能唯一定位的对象，无法推断设计网名或验证加工意图', '精度分歧、开槽与网络待查项不豁免'],
  },
  {
    id: 'clearance.board-edge',
    area: '板边到铜',
    status: 'partial',
    note: '按已有板边判词和板框轮廓核算，缺少板框时保留未裁定',
  },
  {
    id: 'clearance.silkscreen-mask',
    area: '丝印压焊盘 / 阻焊开窗',
    status: 'unsupported',
    note: '丝印与阻焊层不参与判定',
  },
  {
    id: 'arc.approximation',
    area: '圆弧折线化的误差界',
    status: 'partial',
    note: '弦高误差解析可算，已逐图元带入 approxErrMm 并参与三段判定',
    limits: [
      '折线化仍是生产路径；解析弧距（src/geom/arc.js）目前只用于对拍与将来替换',
      '历史 IR（无 approx 字段）按生成方式兜底：弧走线 0.4mm、路径多边形 0.01mm',
    ],
    evidence: ['src/geom/arc.js', 'test/arc.test.js', 'docs/findings.md F41'],
  },
  {
    id: 'arc.analytic-geometry',
    area: '解析弧距（点/线/圆/弧）',
    status: 'supported',
    note: '与一维极小化参考实现双向对拍通过（1200 组随机）',
    evidence: ['src/geom/arc.js', 'test/arc.test.js'],
    limits: ['尚未接入生产判定路径（性能与积分路径未评估）'],
  },
  {
    id: 'connectivity.geometric',
    area: '几何连通重建（pad/via 端子级）',
    status: 'partial',
    note: '对象级比较：同一网络端子的连通关系集合、跨网合并',
    limits: [
      '覆铜只有轮廓（outline）时不参与合并 → 涉及它的连接关系为 unresolved',
      '过孔视为贯通全部铜层',
      '接触判定用 1e-6 容差，未把图元近似误差并入接触判定（保守方向偏"算接触"）',
    ],
    evidence: ['src/verdict/connsig.js', 'src/verdict/connect.js', 'test/connsig.test.js'],
  },
  {
    id: 'connectivity.split-attribution',
    area: '连通分歧的逐条归因',
    status: 'supported',
    note: '对每个"同一网络被拆成两组"的网络，量最近同网铜的净间隙，分五类：未布线 / 走线没走到焊盘 / 微米级缝隙 / 可疑间隙 / 引擎缺陷',
    limits: [
      '只覆盖"连通重建 ↔ 设计者网表"这一条链，不涉及间距规则',
      'microgap 判据是几何量级（≤10µm）；它说明"铜没连上"，不说明设计者是否有意',
      '三族 57 块板的 435 个焊盘级分歧已全部归因（0 例 contact-separated）；但归因不等于准确率',
      '跨层断口（同层无可比形状对）只能报 null，不能当成 0 mm 或"已排除"',
    ],
    evidence: ['tools/attribute-splits.mjs', 'datasets/split-attribution.json', 'docs/findings.md F52', 'docs/findings.md F54'],
  },
  {
    id: 'connectivity.gap-diagnosis',
    area: '断口的逐条诊断（差多少 / 哪一类 / 在哪）',
    status: 'supported',
    note: '连通重建对每个被拆开的网络给出断口诊断：microgap（≤10µm）/ missing-via（跨层端点重合）/ pad-unreached（孤立焊盘）/ near-miss（≤0.2mm 可疑带）/ not-routed / contact-separated',
    limits: [
      'gapMm 是精确形状距离，但只在"组对最近"的意义上成立：一个网络被拆成多组时，报的是最靠前那几组之间的断口',
      'missing-via 只比 track 折点与 via 中心，不比铜块投影——用投影会造出成片假"缺过孔"（F55 坑二）',
      '只看铜几何：不给"应该连到哪里"的建议，也不判断设计意图',
    ],
    evidence: ['src/verdict/connect.js', 'test/gapdiag.test.js', 'docs/findings.md F57'],
  },
  {
    id: 'verdict.quantification',
    area: '判词的量化画像（构成 / 余量 / 空间）',
    status: 'supported',
    note: 'drcstats 把判词做成三个维度的分布：按类别·errorType·规则·网络计数、按"实测÷要求值"的余量分档、按网格的空间热点与每 1000mm² 密度',
    limits: [
      '量化不引入新判定：全部数字来自 classifyViolations 已算好的本地实测间距',
      '统计不是门禁：退出码恒 0（输入错误才 2），失败判定要用 verdict --fail-on real',
      '空间热点只是统计，元件密集区天然判词多，不能当作"这块区域设计有问题"的结论',
      '密度需要板框面积（IR outline 多边形鞋带公式），IR 没有板框时 per1000mm² 为 null',
    ],
    evidence: ['src/verdict/drcstats.js', 'src/cli/drcstats.js', 'test/drcstats.test.js', 'docs/findings.md F58'],
  },
  {
    id: 'connectivity.routed-subset',
    area: '布通率门槛（一致率的两套分母）',
    status: 'supported',
    note: '判"设计者是否真的布通了这个网络"，据此把一致率分成 agreementAll 与 agreementRouted 两套分母。已布通用严格口径（全部焊盘与同网走线净距 ≤10µm 且层匹配），与孤儿率的 0.05mm 宽松口径分开',
    limits: [
      '只看同网走线/过孔，不看覆铜——靠覆铜连通的网络应在"覆铜依赖"桶里；判据是"这个网络任何一个图元是覆铜"或"焊盘所在连通体含覆铜"，两者都不成立时该网络照旧计入分母（F59 第五节原先把 liangshan-pai 的 AGND 记成此种情况，F61 复核后确认该网络没有覆铜，是当时文档写错了）',
      '只回答"有没有走线够到焊盘"，不回答"布得对不对"（间距/串扰/回流都不在内）',
      '两个阈值刻意不同：孤儿率 0.05mm（这块板有没有开始布）、已布通 10µm（真的接触了）',
      '分母的前提是"这个网络的焊盘都在场"：焊盘覆盖率 < 100% 的板（无 Footprint 属性的器件），缺的焊盘不会以"未连接"出现，见 F61',
    ],
    evidence: ['src/verdict/intent.js', 'test/intent.test.js', 'tools/dataset-scan.mjs', 'docs/findings.md F55'],
  },
  {
    id: 'repair.minimal-edit',
    area: '受约束修复（平移 / 收窄）',
    status: 'partial',
    note: 'G1–G7 七道闸，任何一闸失败即拒绝并记录原因',
    limits: [
      '只搜索质心方向与四个轴向、固定步长；搜索空间内没找到不等于不存在解',
      '不改变布线拓扑（不拆线、不加过孔）',
      '规则要求值未知的对象对无法规划（unrepairable）',
    ],
    evidence: ['src/verdict/repair.js', 'test/repair-gates.test.js'],
  },
  {
    id: 'evidence.integrity',
    area: '证据包完整性校验',
    status: 'supported',
    note: '逐段 SHA-256 + 清单摘要 + 输入指纹',
    evidence: ['src/evidence/pack.js', 'src/evidence/hash.js', 'test/evidence.test.js'],
  },
  {
    id: 'evidence.recomputation',
    area: '证据包独立复算',
    status: 'supported',
    note: '包内嵌规范化输入，任何机器可重跑判定（可选连修复规划）并逐条比对',
    limits: ['复算复现的是"同一份输入下的同一套算法"，不验证输入本身是否正确'],
    evidence: ['src/evidence/pack.js', 'test/evidence.test.js'],
  },
  {
    id: 'evidence.external-drc',
    area: '外部 DRC 交叉验证（KiCad 官方 DRC 当第二条尺子）',
    status: 'partial',
    note: '读 `kicad-cli pcb drc --format json` 的报告，与我们的间距扫描/连通重建**逐对象对账**：'
      + '接触轴零假设（shorting_items vs 我们的 contact）、间距轴需要显式给要求值、'
      + '未连接轴按网络名对齐；配对优先按图元 uuid，缺 uuid 时按几何兜底且单独计数',
    limits: [
      '**端到端还没跑过**：开发机没装 KiCad，工具按设计退出 2（"没检查"不是"通过"）。'
        + '解析器与对账逻辑有 13 项单测，字段来源是 KiCad 源码 rc_json_schema.h + CLI 文档，不是猜的',
      '间距轴的要求值在 .kicad_pro 的网络类里，单文件 .kicad_pcb 没有 → 必须显式给 --required（默认 0.2 mm），'
        + '这个值不是从板子里读出来的，输出里每次都写明',
      'KiCad 判词里 type 不属于 clearance/shorting_items/tracks_crossing 的（courtyard/孔壁/差分对长度等）'
        + '不参与对账，只逐类计数上报',
      '未连接轴粒度不同（KiCad 是对象对、我们是网络名），只作定性对照',
      '本工具不替人下"通过"结论：分歧数原样输出，自动判定会把"需要人看"变成"已经看过"',
    ],
    evidence: ['src/evidence/kicadDrc.js', 'src/evidence/drcCompare.js', 'tools/kicad-drc.mjs', 'test/kicad-drc.test.js', 'docs/findings.md F66'],
  },
  {
    id: 'format.epro2-native',
    area: '嘉立创EDA 原生离线工程（.epro2 / .epru）',
    status: 'supported',
    note: '专业版导出包直接读，没有格式转换这一层；官方样本 6 块板实测通过',
    limits: [
      '只认 .epro2/.epru；编辑器私有工程（.eprj2，SQLite + 加密历史）不碰',
      '包内没有 PCB 文档的工程（例如只含复用模块）解析结果为 0 图元，按"不适用"处理，不算通过',
      '焊盘靠"器件 → Footprint 属性 → 封装文档"这条链实例化：链断了（器件没有 Footprint 属性、或封装里找不到对应 padId）焊盘就生成不出来。IR 会给出焊盘覆盖率（实际/声明）并出 warning，但**补不回来**——实测官方 H610 有 604/1060 个器件、1477/6529 个焊盘属于这种（见 F61）',
    ],
    evidence: ['src/ir/project.js', 'src/ir/pcbdoc.js', 'tools/dataset-scan.mjs', 'docs/datasets.md'],
  },
  {
    id: 'format.eprj3',
    area: 'V3 离线工程格式（.eprj3）',
    status: 'partial',
    note: 'eprj3 目录里的文档源文件（pcb/*.epcb2、sch/*.esch2）就是记录流，可直接读；单文件 .eprj3（folder 清单）与目录索引不解析',
    limits: [
      '把 .eprj3 当记录流读会得到 0 份文档（坏行 126–385）——这不是"零违规"，是"没读"；必须明确报错',
      '实测官方 X86 主板：epro2 打包版与 eprj3 目录里的 pcb/PCB.epcb2 给出完全一致的图元构成（48931 个图元 / 1104 个网络）',
      '样本与 sha256 记在 datasets/manifest.json 的 knownGaps.eprj3',
    ],
  },
  {
    id: 'geom.copper-poly',
    area: '铜层多边形（POLY）',
    status: 'supported',
    note: '铜层上的 POLY 按带网络的铜多边形建模（与覆铜结果同一实化路径）',
    limits: [
      '板框层/丝印层/机械层的 POLY 不参与铜几何（板框由 outline 单独处理）',
      'POLY 的拓扑（自相交、挖洞）未做修复，按原始顶点序闭合',
    ],
    evidence: ['src/ir/pcbdoc.js', 'test/pcbdoc.test.js', 'docs/findings.md F47'],
  },
  {
    id: 'geom.keepout',
    area: '禁布区 / 禁铺铜区（REGION）',
    status: 'partial',
    note: 'PROHIBIT + COPPER 的区域已建模，`keepout` 命令判"覆铜有没有落进去"（在区域内部打网格采样判定）',
    limits: [
      '只认 PROHIBIT 且 prohibitType 含 COPPER；实测该语义是"禁止铺铜"——走线/过孔/焊盘默认不判（--scope all 可判，但语义未确认）',
      '约束区（CONSTRAINT）、禁过孔/禁器件语义未建模',
      '采样判定不是精确多边形求交：小于步长（默认 0.05mm）的擦边可能漏判 → 只能用于"发现违规"，不能反证"没有违规"',
      '实测官方 ESP32S31 报 10 处覆铜落在禁铺区内（GND×5 等），RA6E2 为 0',
    ],
    evidence: ['src/ir/pcbdoc.js', 'src/verdict/keepout.js', 'test/keepout.test.js', 'docs/findings.md F53'],
  },
  {
    id: 'format.kicad-pcb',
    area: 'KiCad .kicad_pcb（转换通道）',
    status: 'partial',
    note: '走线/弧/过孔/焊盘/filled_polygon 都能读；器件位置两种写法（(at …) 与 2026 起的 (transform …)）都支持',
    limits: [
      'custom 焊盘按"部件并集"建模（F64）：锚点形状 + 各图元 + 线宽描边，语料 77/77 全部建成（429 个部件）；gr_bbox/gr_vector 是 proxy 不出铜',
      '梯形焊盘按 `(rect_delta)` 建四角（F68，公式取自 KiCad specctra_export.cpp）；两根轴同时非零时拒绝并计数（文档写明只有一根轴非零才合法）',
      '(fill no) 的闭合图形（环，需要减运算）、gr_curve（贝塞尔）、多边形顶点里嵌 arc、填充的 gr_arc（扇形）未建模，按原因计数并出 warning；语料 0 例',
      '(transform … (scale …)) 镜像/缩放器件整器件跳过并计数（镜像轴语义未验证，不许猜）',
      '不含非铜层图形、多板框拼接、盲埋孔区分（过孔按贯通处理）',
    ],
    evidence: ['src/ir/kicadpcb.js', 'src/verdict/shapes.js', 'test/kicadpcb.test.js', 'test/custompad.test.js', 'docs/findings.md F50 / F63 / F64'],
  },
  {
    id: 'scale.large-board',
    area: '万级图元的规模表现',
    status: 'partial',
    note: '44550 图元（官方 H610）连通重建 82 s、间距扫描 39 s；加覆铜边索引前分别是 97 s / 49 s（F62）',
    limits: [
      '连通重建近似随图元数超线性增长；网格 cell、候选裁剪、大多边形的边索引是主要杠杆',
      '覆铜填充结果可以有几万顶点（KiCad 两块 3 万点）；裸实现是 O(顶点数) 逐边遍历，单次"覆铜 ↔ 焊盘"距离 50 ms。加边索引后 1.6 ms，结论逐位不变（F62）',
      '仍然只有"十几万图元能跑完"的量级：H610 一块板 2 分钟，交互式使用还不够',
    ],
    evidence: ['tools/dataset-scan.mjs', 'docs/datasets.md'],
  },
  {
    id: 'verdict.engine-judgement',
    area: '对引擎判词的归因（六类）',
    status: 'partial',
    note: '关联靠类型 + 共层 + 引擎 minDistance 确认对象对；`board-edge` 用 IR 的 outline 轮廓独立量距（F95）',
    limits: [
      '召回上界 = 引擎判词范围（本工具不替代发现，自建内核只做第一级）',
      '多个对象对给出不同分类时保持 unexplained',
    ],
    evidence: ['src/verdict/classify.js', 'test/classify.test.js'],
  },
  {
    id: 'schematic.pcb-consistency',
    area: '原理图 ↔ PCB 网表一致性（W5）',
    status: 'unsupported',
    note: '尚未实现；方案见 docs/plan-v3 的 W5 窄范围说明',
  },
  {
    id: 'ai.hypothesis',
    area: 'AI 假设生成（W6）',
    status: 'unsupported',
    note: '尚未实现；一旦实现，AI 只能提出可检验假设，几何判定仍由确定性内核完成',
  },
];

/**
 * 机器可读的支撑矩阵。
 * @param {{only?:string[]}} [opts] 只取这些 id
 */
export function supportMatrix(opts = {}) {
  const rows = (opts.only?.length ? SUPPORT.filter((s) => opts.only.includes(s.id)) : SUPPORT).map((s) => ({ ...s }));
  const counts = { supported: 0, partial: 0, unsupported: 0, unresolved: 0 };
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return {
    version: 'support-matrix/1',
    counts,
    rules: rows,
    note: '结论只在这些状态的范围内成立：supported/partial 可以引用，unsupported 与 unresolved 一律不许当通过',
  };
}

/**
 * 给报告的一句话摘要（必须跟着 verdict/repair 输出，避免"全板 = 全都查过了"的误读）。
 */
export function supportSummary() {
  const m = supportMatrix();
  const sup = m.rules.filter((r) => r.status === 'supported').length;
  const par = m.rules.filter((r) => r.status === 'partial').length;
  const un = m.rules.filter((r) => r.status === 'unsupported').length;
  return `规则覆盖：supported ${sup} 项 / partial ${par} 项 / unsupported ${un} 项——"全板复检"只在其覆盖范围内成立`;
}