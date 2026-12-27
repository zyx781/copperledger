# 案例

**一条命令跑完全部案例，不需要 EDA 会话，不需要自备工程：**

```bash
node bin/copperledger.js cases
node bin/copperledger.js cases -v     # 展开每项断言
```

9 个案例目录对应 9 组输入。第 10 项是复用 Case 3 与 Case 1 的跨案例回归。
通过数和断言总数见[事实表](../docs/facts.md)。

`case6-sch` 直接用合成的 `project.epro2` 检查原理图与 PCB。
其余目录提供 `ir.json`，其中 Case 1、3、4、7 还提供 `drc.json`。
可在各目录的 `case.json` 中逐项查看输入和预期结果。

---

## case1-driver · 四层驱动板（原始备份，未布通）

- 规模：504 焊盘 / 66 走线 / 2 过孔 / 1 覆铜，四层
- 引擎判词 428 条，其中 427 条未连接、1 条网表不一致
- **真实违规 0**：板上本来就没布通，未连接是正确结论，不是工具缺陷
- 用途：验证 ① IR 零丢失导出；② 不该报真实违规时保持 0（不臆造）

## case2-sic · 碳化硅大电流降压数控模块（真实工程，纯离线读入）

- 输入：一份"导出工程"得到的 `.epro2`（2.5 MB / 1027 份文档 / 8 块 PCB），
  用 `copperledger import` **不经编辑器**读出规模最大的那块 PCB
- 规模：221 器件 / 1324 走线 / 745 段圆弧走线（离散成 2002 段）/ 287 过孔 /
  48 块覆铜（75 个环 → 48 个外壳 + 27 个洞）/ 118 网络 / 4302 个图元
- 离线通道要自己把封装实例化成焊盘，三个不敢猜的量都用与判定无关的独立测量反推：
  旋转旋向 95.6% vs 55.0%、底层镜像 y 100% vs x 11.5%、
  圆弧旋向用"覆铜绝不跨越异网铜"锁定（跨越 63 → 0）
- 板框：这个 PCB 文档里有 **5 个轮廓**（1 块主板 160×96mm + 4 块附板），板外焊盘 **0**
- 连通重建：177 连通体 / **1 短路** / 15 网络未连接 / **0 悬空**
- 电气隔离（`elec` + `elec.json`，要求值由配置显式声明）：

| 域对 | 实测最近铜间距 | 要求 | 结论 |
|---|---|---|---|
| HV ↔ SGND | 0.3513 mm | 1.0 mm（声明值） | **breach** |
| HV ↔ CTRL | 0.3082 mm | 1.0 mm（声明值） | **breach** |
| PGND ↔ SGND | 0.1927 mm | 0.152 mm（板内规则矩阵） | pass |
| PGND ↔ CTRL | 0.3492 mm | 0.152 mm（板内规则矩阵） | pass |

- 三个可讲的事实：**一个文档里有 5 个板框轮廓**（1 块主板 160×96mm + 4 块附板；
  只取第一条会把 34 个附板焊盘误报成"板框外"，修正后为 0，见 findings F27）、
  **A0 × A3 一处 163 图元的桥接**、**覆铜填充结果的内环是反焊盘**
  （把洞当铜填，200V 焊盘会"陷进" PGND 覆铜 8 mm，见 findings F22）
- 用途：证明判定可以完全脱离编辑器；也证明"只跑连通只看不出"的建模错误，
  电气隔离判词能顶出来

## case3-seeded · 受控实验板

在 case1 的真实板上，往空白区域植入 6 对已知边缘间距的平行走线，
再在覆铜上横穿一条同网走线。植入脚本见 `src/eda/seed.entry.js` 与 `seed2.entry.js`。

| 植入项 | 网络 | 边缘间距 | 期望 | 实测归因 |
|---|---|---|---|---|
| diff-overlap | GND × VCC_3.3V | 0.00 mm | real-short | ✅ real-short（−0.0000 mm） |
| diff-005 | GND × VCC_3.3V | 0.05 mm | real-clearance | ✅ 实测 0.0500 < 要求 0.1020 |
| diff-009 | GND × VCC_3.3V | 0.09 mm | real-clearance | ✅ 实测 0.0900 < 要求 0.1020 |
| diff-015 | GND × VCC_3.3V | 0.15 mm | 引擎不报 | ✅ 未报（> 要求值） |
| same-overlap | GND × GND | 0.00 mm | 引擎不报 | ✅ 未报（同网豁免） |
| same-005 | GND × GND | 0.05 mm | 引擎不报 | ✅ 未报（同网豁免） |
| pour-edge-short | L_A × VM | 0.00 mm | real-short | ✅ real-short（−0.0010 mm） |

最后那条是意外收获：覆铜边缘压着一个 `VM` 网络的焊盘，同网走线横穿时把它碰到了。
它混在 439 条未连接判词里，只看总数完全看不见。

**两条 `unexplained` 是如实的**：引擎还报了两条 `L_A × $1N850` 间距违规（err452/err453），
在那个坐标邻域里同时存在同网重叠走线与异网接触，多对图元都能解释判词、且给出不同分类，
所以工具保持"未裁定"而不是挑一个说法（R01，见 `docs/findings.md` F30）。
真实缺陷本身仍由 err454 独立检出。

## case4-pfc · PFC 电源板（真实工程，经编辑器导出 + 真实 Gerber 对账）

- 规模：2448 个铜图元 / 1586 过孔 / 329 焊盘 / 31 块覆铜 / 67 网络 / 双面
- 引擎判词 67 条（66 未连接，其中 64 条是"Copper Region(Filled)"= 悬空的填充铜岛）
- **真实违规 0**；连通重建结果：73 连通体 / 0 短路 / 2 网络未连接 / 0 悬空
- 这一案例的最大价值是**暴露并修正了本工具最危险的建模错误**：
  第一版把覆铜轮廓当成填充铜，结果把 33 个网络判成同一个短路（详见 findings F15）
- 它也是唯一带 DRC 判词通道的大板案例，与 case2-sic（离线通道、无 DRC）互补
- **也是唯一带真实 Gerber 的案例**（`gerber.zip` 是编辑器一键导出的原包，204 KB）：

| 对账项 | 结果 |
|---|---|
| 板框尺寸（`.GKO` ↔ IR outline，**双向**） | 120.00×145.00 mm @0,0，Δ宽 0 Δ高 0，原点偏移 0.000 mm |
| 层 1 焊盘+过孔 ↔ Gerber flash | 329+1586=**1915** ↔ **1915**，差 0 |
| 层 2 焊盘+过孔 ↔ Gerber flash | 132+1586=**1718** ↔ **1718**，差 0 |
| 版图铜都能在 Gerber 里找到对应 | **2393 / 2393（100%）**，配不上 0 |
| 版图铜被 Gerber 完整覆盖 | 2393 个图元 / 54083 个采样点，层 1、层 2 均 **100%**，覆盖不足 0 |
| 制造输出里没有多余的跨网连接 | Gerber 156 个连通体，贴到网络的 68 个，**没有一个同时含两个网络** |
| Gerber 铜落在 IR 铜范围内 | 通过 |
| 铜面积 | **只报数不判定**：覆铜被导出成"区域 + 细光圈描边"，描边在 IR 里没有对应物（F24/F26） |

「覆盖」那一条是 2026-12 外部评审（R14）之后加的：**"贴上了"只证明碰到过，不证明整段都在**。
一条 10 mm 的走线只导出 1 mm 也能贴上（`matched=1/1`、100%），但厂里就是断的。
覆盖率沿线每 0.2 mm 采样，判定容差 0.02 mm（用于吸收导出器对光圈尺寸的舍入，
实测最大 0.0009 mm；用 0 容差会造出 179 个假报警）。

「制造输出里没有多余的跨网连接」是这一栏最值钱的一条：Gerber 没有网络名，把版图的
网络名按**真正接触**贴上去之后，156 个连通体里没有一个是跨网的——与版图侧"0 短路"的结论互为印证。

## case5-mech · 机制夹具（合成，只验机制）

`tools/make-fixture-mech.mjs` 合成 29 个图元 / 15 个网络。
下表列出故意设置的断口，另有短路、孤立过孔和正常连接对照。

| 网络 | 设计断口 | 期望类别 | 期望机制 | 净间距 |
|---|---|---|---|---|
| `N_END` | 走线端点停在焊盘外 0.05 mm | `pad-unreached` | `track-endpoint` | 0.05 |
| `N_BREAK` | 两段同网走线之间 0.05 mm | `near-miss` | `route-break` | 0.05 |
| `N_TRACKVIA` | 走线没够到同网过孔（0.1） | `near-miss` | `track-via-gap` | 0.1 |
| `N_VIAVIA` | 两个同网过孔相距 0.7（0.1 缝） | `near-miss` | `via-via-gap` | 0.1 |
| `N_NOWIRE` | 两块同网焊盘，中间没有任何铜 | `not-routed` | `no-wire-on-net` | 4 |
| `N_PAD2PAD` | 一块焊盘接着线，另一块孤零零 | `not-routed` | `pad-to-pad` | 2 |
| `N_SPLIT` | 同网铜皮被切成两岛（0.2） | `near-miss` | `pour-split`（F74） | 0.2 |
| `N_POURGAP` | 铜皮边界没盖到同网焊盘（4.5） | `not-routed` | `pour-unreached:pad` | 4.5 |
| `N_MICRO` | 同网走线差 0.005（低于 0.01 微缝阈值） | `microgap` | `route-break` | 0.005 |
| `N_MISSVIA` | 两段同网走线分处上下层、端点重合 | `missing-via` | `missing-via`（F75） | 跨层，无同层值 |
| `N_ANTIPAD` | 同网覆铜在焊盘周围避让，辐条未接通 | `not-routed` | `pour-antipad`（F96） | 0.8 |

另有一个真短路（`N_SHORT_A × N_SHORT_B` 交叉）和一个孤立过孔。
`N_OK` 是负向对照：焊盘 + 走线连上了，不该出现在断口里。

**它不能用来算检出率或准确率**——几何是设计值，不是真实板。那类数字必须来自
真实板（见 `docs/acceptance.md` M3）。

改这块板的方式：改 `tools/make-fixture-mech.mjs`，跑 `node tools/make-fixture-mech.mjs --write`，
再改 `case.json` 的期望值（**先想清楚该是多少，再看输出**）。
`test/mech-fixture.test.js` 会检查仓库里的 `ir.json` 与生成器逐字节一致，手改会被抓。

## case6-sch · 原理图↔PCB 分歧夹具（合成，只验机制）

**这块工程不是真实设计**：`tools/make-case6-sch.mjs` 合成 1 块 PCB（4 个器件）+ 1 页原理图
（5 条位号）+ 2 个封装 + 2 个符号，四类分歧各放一处，验证 `schematic` 四条链路
（位号 / 引脚编号 / 引脚网络 / 划分）一起跑时数字不许漂移。

| 分歧 | 放法 | 期望 |
|---|---|---|
| 改名 | `C1.2` 原理图 `GND_OLD`，PCB `GND` | 引脚网络 1 条分歧；改名配对 1 组 |
| 互换 | `R2.1/2` 原理图 `C/B`，PCB `B/C` | 2 条分歧 + 1 处 `multi-label` 分裂 |
| 漏件 | `D1` 只有原理图有 | 位号 `mismatch`，`missingInPcb: ["D1"]` |
| 匿名网 | `U1.1/U1.2` 导线直连无网标，PCB 分在 `A`/`D` | 2 个未命名引脚 + `schBodySpansNets` 分裂 |

稳定数字（`cases/case6-sch/case.json` 里逐条钉住）：位号 `mismatch`、引脚编号 `pass`（比较 4）、
引脚网络 8 比较 / 3 分歧 / 3 组改名且 3/3 一边倒、划分 10 比较 / 6↔6 网络 /
`multiLabel 1 · mixedAnonymous 1 · anonymousOnly 0 · schBodySpansNets 2`。

**反向门禁已实测**：把 `classifySplit` 改成"一律 multi-label"，`cases` 立刻
`FAIL 分裂归因 multiLabel 期望 1，实际 2` / `FAIL 分裂归因 mixedAnonymous 期望 1，实际 0`，
当时的 7 项检查中有 1 项失败。

它同样**不能用来算准确率**（合成工程），只守机制。改夹具的方式：改生成器 →
`node tools/make-case6-sch.mjs` → 先想清楚期望值再改 `case.json`。

## case7-seeded12 · 前板受控植入

在真实工程的前板上设置 12 项检查，覆盖间距临界值、异网重叠、同网接触、断口、微缝、过孔未连和网表不一致等情形。
[植入清单](case7-seeded12/seed.json)与[期望值](case7-seeded12/case.json)可按项目名核对。

- 判词中应有 1 条 `real-short`、2 条 `real-clearance`。连通重建必须且只能检出 `$2N15165` 与 `$2N15174` 构成的跨网连通体，另识别出 1 处 `track-via-gap`。原板 GND 与 AGND 的两对区域净距均为 0.45974 mm，见 F206。
- 网表不一致使用全局计数。引擎给出的坐标为 (0, 0)，不能用它指认具体焊盘。
- 板内没有足够的空白区域，部分植入位于板框外。这组检查只验证处理机制。

## case8-analyzer · 跨域直连与载流检查

以 `oshwhub-b10` 的真实板几何为基础，直接在 IR 中植入两类问题。
[隔离配置](case8-analyzer/elec.json)下，HV 与 SGND 应判为 `shorted`。
[载流配置](case8-analyzer/current.json)下，CL_PWR 应判为 `over`。
新增的跨域连接并入已有短路体，仅比较短路体总数会漏掉这处变化。

## case9-multilayer · 四层板跨层连通（合成）

[期望值](case9-multilayer/case.json)覆盖 4 层、10 段走线和 2 个过孔。
通孔跨四层、正常内层走线都应连通。内层 0.05 mm 断口产生 1 处 `route-break`。
盲孔未到目标层、不同层端点重合但缺过孔，合计产生 2 处 `missing-via`。

## 跨案例回归（case1 ⇐ regress ⇐ case3）

Case 3 对应植入缺陷后的状态，Case 1 对应移除这些缺陷后的状态。下列命令在仓库根目录独立复算两个通道，输出文件写入 `out/case-regression/`。
两次 `conn` 都会因未连接网络退出 1，并写出连通报告。检查文件已生成后继续对照。若退出 2，先排查输入。

```bash
node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --out out/case-regression/v3.json
node bin/copperledger.js verdict cases/case1-driver/ir.json --drc cases/case1-driver/drc.json --out out/case-regression/v1.json
node bin/copperledger.js conn cases/case3-seeded/ir.json --out out/case-regression/c3.json
node bin/copperledger.js conn cases/case1-driver/ir.json --out out/case-regression/c1.json
node bin/copperledger.js regress --before out/case-regression/v3.json --after out/case-regression/v1.json --conn-before out/case-regression/c3.json --conn-after out/case-regression/c1.json --require-conn --fail-on introduced
```

判词对照应显示修好 4、新增 0、未变 428、分类改变 0。连通对照应显示短路 2 → 0、
未连接网络 91 → 91、悬空图元 8 → 0。`PASS` 表示这次对照没有发现新增违规或连通退化。
板上仍有 91 个未连接网络。

---

## 第三方自建案例（欢迎 PR）

```
cases/<your-case>/
├─ case.json     元数据 + 期望值
├─ ir.json       copperledger ir（或 copperledger import）的产出
└─ drc.json      copperledger drc 的产出（可选；离线通道没有）
```

`case.json` 格式：

```json
{
  "name": "my-board",
  "title": "一句话说明这块板是什么",
  "source": "嘉立创EDA专业版 <版本> / copperledger ir + drc",
  "note": "已知有什么问题、这个案例想验证什么",
  "inputs": { "ir": "ir.json", "drc": "drc.json" },
  "expected": {
    "prims": 0,
    "byKind": { "track": 0, "via": 0, "pad": 0, "pour": 0 },
    "exportMeta": { "copperLayers.0": 1 },
    "engineViolations": 0,
    "counts": { "real-short": 0, "real-clearance": 0, "same-net-contact": 0,
                "engine-noise": 0, "unexplained": 0,
                "connectivity": 0, "netlist-mismatch": 0 },
    "realCount": 0,
    "mustFind": [
      { "id": "G1", "cls": "real-short", "nets": ["A", "B"],
        "position": { "x": 12.34, "y": -5.67 },
        "why": "为什么这里必须判成短路" }
    ],
    "mustNotReport": [
      { "id": "N1", "cls": "real-clearance",
        "position": { "x": 12.34, "y": 6.78 }, "toleranceMm": 0.1,
        "why": "为什么这里不该出现该分类（必须给 position 与 cls，否则按失败处理）" }
    ],
    "toleranceMm": 0.05
  },
  "conn": { "expect": { "shorts": 0, "openNets": 0, "floating": 0 } },
  "reconcile": {
    "gerber": "gerber.zip",
    "expect": { "verdict": "pass", "checks": 9, "coverageMin": 0.99,
                "flashCounts": [ { "layer": 1, "flashes": 1915 } ] },
    "why": "硬约束：板框双向、每层 flash 数 ↔ 焊盘+过孔数、Gerber 铜落在 IR 铜范围内、覆盖率、跨网连接"
  },
  "regressBefore": "可选：把哪个案例当作 before",
  "regressExpect": { "fixed": 0, "introduced": 0, "unchanged": 0, "verdict": "pass" }
}
```

没有 DRC 通道时把 `"inputs": { "drc": null }`，`cases` 会跳过判词类断言，
只核对 `byKind` / `exportMeta` / `conn` 这些结构类期望——**不会假装做了 DRC**。

`mustFind` 里的 `position` 用 **mm**，`toleranceMm` 默认 0.05。
只要 pos 与目标 clas 对得上就算命中，不要求坐标逐位相同。

`mustNotReport` 现在**会真的去查输出**（2026-12 评审 R15）：给定 `position` 与 `cls`，
在该邻域内出现同类判词即判失败；**规格不全也按失败处理**，不允许"声明即通过"。

**只能提交 `ir.json`**（几何与网络，不含商业机密）。请不要提交 `.eprj*` 工程文件，
也不要提交含他人设计的板子。
