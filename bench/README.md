# bench/ · 评测集

> 评审意见说得很直接：「`bench/README.md` 只有格式与待办，没有 `labels-200.jsonl`」。
> 这一版把能诚实做的那部分落地了，并把做不到的部分写成明确的计划，而不是一句"待办"。

## 现在有什么

| 文件 | 内容 | 状态 |
|---|---|---|
| `labels-controlled.jsonl` | **15 条**受控标注：case3-seeded 的 4 条植入缺陷 + 3 条正常样本，case7-seeded12 的 3 条植入缺陷 + 5 条正常样本（来源为 `seed.json` 的植入参数，与判定实现无关） | ✅ 可用 |
| `labels-reviewed-preliminary.jsonl` | **200 条**真实板判词的单审预标注（`tools/prelabel-real.mjs`；assistant-preaudit，含 158 个 real 类标签 + 42 条 unclear，split 全是 dev，覆盖 18 块板）。**不是人工双审，不能用于宣称 M3 准确率**，只是给人工复核的起点 | ⚠️ 待人工复核 |
| `../tools/bench.mjs` | 评测器：算 recall / precision / **真实缺陷被豁免率** / 误报率 / 未裁定率，逐条列证据 | ✅ 可用 |

跑法：

```bash
node tools/bench.mjs                                  # 受控集基线（15 条，人读）
node tools/bench.mjs --json                           # 机器读（可直接 JSON.parse）
node tools/bench.mjs --labels labels.jsonl            # 评测人工复核集（label-sheet 导出的格式）
node tools/bench.mjs --labels f.jsonl --json          # 机器读复核集
```

**退出码**：0 通过｜1 安全门禁失败（有真实缺陷被豁免 / 误报 / 漏检）｜2 入参或输入文件问题。
`--labels` 指向不存在的文件**就退出 2**，绝不悄悄退回默认受控集（评审 B02 的原问题）。
未知参数、`--dir` 缺值、`--k=v` 写法同样退出 2——这个工具不猜。

两种标签格式都收，读的时候归一化，不替人补标签：

| 格式 | 在哪 | 关键字段 |
|---|---|---|
| 受控集（老） | `bench/labels-controlled.jsonl` | `expect: real/clean`、`position`、`toleranceMm`、`provenance` |
| 复核集（新） | `bench/label-sheet.html` 导出 | `label`（五类 + unclear）、`positionMm`、`reviewers` |
| 夹具（随仓库提交） | `bench/fixtures/labels-reviewed-sample.jsonl` | 故意含一条"真实缺陷被误豁免"，用来验证门禁会红 |

`label` → 期望类别的映射写在 `tools/bench.mjs` 的 `LABEL_TO_EXPECT` 里：
`real-short / real-clearance / hole-spacing / board-edge` → 真实；`same-net-contact / engine-noise` → 正常；
`unclear` → **不进任何分母**（它是有效答案，不是弃权）。

复核集的报告长这样（`--labels bench/fixtures/labels-reviewed-sample.jsonl`）：

```
人工复核集评测（4 条：3 正 / 1 负）
  recall 66.7%   precision 100.0%
  真实缺陷被豁免 1（安全关键，必须为 0）
按 split（带 Wilson 95% 区间）: dev n=3 recall 100%[34–100%] / holdout n=1 recall 0%[0–79%]
混淆矩阵（人标 → 工具判）: 1 real-short → same-net-contact  …
逐条: FAIL rev-waived [holdout] real → waived same-net-contact 实测 -0.001 mm
→ 退出码 1
```

当前结果（可复算）：

```
受控标注集评测（15 条：7 正 / 8 负）
  recall            100.0%
  precision         100.0%
  真实缺陷被豁免     0（安全关键，必须为 0）
  真实缺陷未裁定     0
  正常样本误报       0
```

### 这份标注集为什么不算"自己出题自己判"

- 标签来自 `src/eda/seed.entry.js` / `seed2.entry.js` 的**植入参数**与 `cases/case3-seeded/seed.json`，
  在工具写出来之前就固定了；
- 每条标注都带 `provenance`（哪次植入、哪个文件）与 `split`（dev / holdout）；
- 评测器只拿标签去**查**工具输出，不参与判定逻辑。

### 这份标注集的局限（写在代码里）

1. 样本量 15 条。它回答"能不能做对"，不回答"统计上多准"（报告里每个比例都带 Wilson 95% 区间，
   小样本区间仍很宽——这正是"别外推"的意思）。
2. `holdout` 目前只是划分标记：没有一次真正"标签定完就不再调参"的采集流程。
3. 只覆盖间距类与短路类；未覆盖多层、带洞覆铜跨洞、断路、Gerber 制造侧。

## 双人独立试标（F158）

原来的 40 条示例表展示了工具分类，适合练习。真实试标采用两个独立的离线页面。
需要本机已有 `datasets/engine-drc` 的同板 IR 和 DRC 文件，原始报告不随 Git 仓库分发。

```bash
node tools/label-pilot.mjs
node tools/label-pilot.mjs --compare labels-A.jsonl labels-B.jsonl
```

第一条命令在 `out/pilot-<批次>/` 生成 A、B 两页。两人各用一页，独立填写代号、判断和理由，完成后导出各自的 JSONL。
页面隐藏工具分类和归因，展示引擎读数、规则、两侧图元及孔。看不清网络意图或需要周边工程信息时选“看不清”并写明原因。
进度保存在本机浏览器，批次和评审页分别存储。评审代号只用来检查重复，不能证明人员身份。

第二条命令重新核对同批次记录，按 ID 配对，统计原始一致数和 Cohen κ（将“看不清”当作一个类别）。
输出 `comparison-*.jsonl`，意见不一致时 `label` 留空。第三人复制文件后对这些行填写最终 `label` 和 `adjudicated`，
例如 `{"by":"C","label":"unclear"}`。保留两人的原始判断和理由。完成后执行
`node tools/label-check.mjs resolved.jsonl --require-labels --strict`，再用 `node tools/bench.mjs --labels resolved.jsonl`。

试标按工具类别和板分层，限定于能绘制两个对象、0.05 mm 邻域内只有一条判词的样本。
当前从 11 块板取 50 条，覆盖间距、孔间距和疑似引擎噪声。全部标为 dev，不能当作独立留出集或跨板准确率。

## 正式真实工程标注集（200 条，仍需人工复核）

评审给的排期是 12/15–12/28 完成。计划（与 `docs/roadmap.md` 对齐）：

| 步骤 | 做法 | 通过的判据 |
|---|---|---|
| 抽样 | 按板分层：4 层板 / 2 层板 / 大铜面积板 / 多板文档各取 1–2 块 | 板级多样性有据可查（每块板写清来源与授权） |
| 试标 | 先标 50 条，双人独立标注，算 Kappa | Kappa ≥ 0.8 才继续扩样 |
| 扩样 | 扩到 200 条，争议项单列 `disputed.jsonl` | 争议率 < 10% |
| 留出 | 抽取 40 条（20%）标完即封存，不参与任何调参 | 留出集指标单独报，与开发集分开 |
| 复算 | `tools/bench.mjs --labels bench/labels-200.jsonl` | 误报率、豁免误放行率、未裁定率、混淆矩阵全部可复算 |

在人工复核集建立之前，**不宣称**任何跨工程的准确率数字。README 与 2000 字简述里也只写
受控案例的结论（"15 条受控标注全部判对、真实缺陷被豁免 0"）。

**2026-12-16 的进展与边界**：`tools/prelabel-real.mjs` 从 35 份真实板报告里按类别抽了 200 条，
按固定预审规则填了 `label`/`why`/`reviewers: assistant-preaudit`，存成
`labels-reviewed-preliminary.jsonl`。它是单审、规则派生（且没有 clean 类负例），
`tools/bench.mjs --labels bench/labels-reviewed-preliminary.jsonl` 的 100% 只是自洽检查，
**不是** M3 的人工准确率；要把 200 条升级为正式复核集，还需要两名独立人工标注并裁决不一致项。

## 抽样与校验工具（2026-12 新增）

「要 200 条」这句话如果没有工具，永远只会停在计划里。现在有两件工具把它变成流程：

```bash
# 1) 抽样：从带 DRC 判词的来源里分层抽几何判词（确定性：同 seed 同结果）
node tools/pick-labels.mjs --target 40            # → bench/candidates.jsonl
node tools/pick-labels.mjs --target 40 --json     # 机器读：可用量 / 抽中量 / 缺口
node tools/pick-labels.mjs --target 40 --proportional   # 想看"真实分布"时用；默认是每类保底

# 2) 校验：候选文件不能当标注集；标注集必须过 schema
node tools/label-check.mjs bench/candidates.jsonl                  # 通过（40 条未标）
node tools/label-check.mjs bench/candidates.jsonl --require-labels  # 失败：label 为空
node tools/label-check.mjs bench/labels-controlled.jsonl --require-labels  # 通过（15 条已标）
```

**来源有两层**（F88）：`cases/*/{ir,drc}.json`（随仓库提交）与
`datasets/engine-drc/*.{ir,drc}.json`（`node tools/corpus-drc.mjs` 从语料真板跑出来的，
已 gitignore）。只靠前一层，池子永远只有 6 条；接上后一层，可标池子 **186** 条、候选 40 条满额
（2026-12-11：**24** 块真实板 / 1355 条判词 / 1313 条几何判词；其中 1138 条是 `Hole × Hole` 钻孔间距，
IR 不建模孔位 → 不进池，见 F98。这是旧池子，**2026-12-16 补采后尚未重抽候选**。）

**判词级样本是语料阶梯的最后一层，不是语料总量**（F118 / F140）：
`87` 个登记来源（37 `.epro2` + 50 `.kicad_pcb`）→ 全部下载且 sha256 校验 → `37` 个 `.epro2` 里
`36` 块能产出 IR（`jlc-reuseblock-a3967` 是空板）。2026-12-16 在 4.1.123 半离线客户端补跑后，
**35 块原板有引擎 DRC 判词：旧 24 块 1355 条 + 新增 11 块 1817 条 = 3172 条**；
`oshwhub-tspi3m` / `oshwhub-sample3` 的原板 UUID 未被客户端导入保留，其**客户端另版 2 份 5 条单列**
（`out/alt/`，不计入 35 块 / 3172 条，见 F140）。把"旧 24"读成"语料只有 24 块"是这一栏最常见的误读。

**1355 必须按类拆开引用（F111）**：`1355 = 1313 几何类 + 42 连通/网表类`
（`connectivity` 32 + `netlist-mismatch` 10，实测分布：`unexplained 1180 / real-clearance 45 / real-short 36 /
board-edge 32 / connectivity 32 / same-net-contact 20 / netlist-mismatch 10 / engine-noise 0`）。
这 42 条落在**导入的板**上，而导入工程没有可信的网表绑定（58 个焊盘实例里 0 个带网络名）——
离线通道能报是因为走线还留着网络名，在线通道对同一块板直接报 0，**0 与"没查"不可区分**。
所以：几何类数字可以当板子的真值引用；连通类只能写"某通道观测 + `copperledger conn` 独立重建佐证"。

**配额口径**：默认 `balanced` —— 每类先保底 `floor(target/类数)`，余量按池子大小补。
不这么做的后果在 2026-12-11 实测过：池子是 35% unexplained / 29% clearance / 27% short / 9% contact，
按比例抽 40 条会给 `same-net-contact` 只剩 3 条，而 M3 是**逐类**指标，n=3 估不出准确率。
现在 40 条抽出来是 **8/8/8/8/8**（五类均分；`board-edge` 池子从 4 条涨到 32 条之后不再需要"给多少抽多少"，F98）。

**两条不许进池的**（写进代码，不靠自觉）：
空 IR（图元 <10，离线通道没读出板）与"一对图元都没配上"的 `unexplained`
（如 H610 的 998 条 `Hole × Hole` 间距判词——孔不是我们的独立几何，见 F88）。

**规模基准另开一份**：`node tools/bench-scale.mjs --md docs/perf-scale.md`
（1 千 / 1 万 / 10 万图元跑 conn + verdict + drcstats，含一次真 CLI 全程；F100）。
它测的是**判定链**，和 `tools/ui-bench.mjs` 的渲染层基准互补。

## 怎么标（M3 的人工步骤，40 分钟可做完）

```bash
node tools/pick-labels.mjs --target 40     # 抽样：bench/candidates.jsonl（五类均分 8/8/8/8/8）
node tools/label-sheet.mjs                 # 渲染成 bench/label-sheet.html（自包含，双击就能看）
# 两个人各自用浏览器打开它 → 逐条看图 → 选标签 + 写一句理由 + 填代号 → 点「导出 labels.jsonl」
node tools/label-check.mjs labels-A.jsonl --require-labels   # 校验格式与枚举
node tools/label-check.mjs labels-A.jsonl --other labels-B.jsonl   # 算两人一致率
```

标注表长什么样（`bench/label-sheet.html`，40 条候选）：左边一张 20×20 mm 的局部图，
走线/焊盘/过孔/覆铜**按网络着色**，判词位置打红十字，关联图元加粗；右边是实测值、要求值、
误差界与引擎原话。口径只有一句：**你只判「这条判词在几何上成立吗」，不猜工具想让你选什么；
看不清就选「看不清」，那是有效答案。**

两人标完才算 M3 有数字——池子够、候选够、表够看，都不能替代"人来判"（`docs/acceptance.md` M3，F102）。

候选行长这样（`label` / `why` / `reviewers` / `split` 留给人填）：

```json
{"id":"case3-seeded#real-short#001","case":"case3-seeded","cls":"real-short","errorType":"Safe Spacing",
 "positionMm":{"x":61.944,"y":-5.763},"measuredMm":0,"requiredMm":0.102,"epsMm":1e-9,
 "primA":{"uid":67,"kind":"track","net":"GND"},"primB":{"uid":68,"kind":"track","net":"VCC_3.3V"},
 "evidence":"异网接触：GND × VCC_3.3V，实测净间距 -0.0000 mm……",
 "label":null,"why":null,"reviewers":[],"split":"unlabeled"}
```

规则写在工具里，不靠自觉：

- **只抽几何判词**（real-short / real-clearance / same-net-contact / engine-noise / unexplained）。
  连通性 / 网表不一致不是"这条判词是不是噪声"的问题，混进来会把 M3 的分母搞脏；
- **确定性抽样**：同一输入同一 seed 必须给出同一批 id，否则评测集会自己漂移；
- `--strict` 要求每条至少 **2 位评审**；两人不一致必须 `adjudicated`（谁裁决、裁成什么），
  工具会报双人一致率；
- 数量不够就**如实报缺口**。

**当前的实际缺口（不是计划）**：仓库里带 DRC 的案例只产出 **6 条**几何判词（case3 的受控实验），
`--target 40` 会报 `缺口 34 条`。要补足，必须先给更多真实板跑 DRC（客户端或 KiCad 通道），
再把候选喂给两个人标——**不能**把连通性判词或合成夹具混进来充数。

## 格式

`labels-*.jsonl`，一行一条：

```json
{"id":"diff-005","case":"case3-seeded","expect":"real","cls":"real-clearance","position":{"x":61.944,"y":-2.238},"nets":["GND","VCC_3.3V"],"gapMm":0.05,"toleranceMm":0.1,"provenance":"人工植入（seed.entry.js）","split":"dev","why":"间距 0.05mm < 规则 0.102mm"}
```

- `expect`: `real`（应判为真实违规）| `clean`（应无违规）
- `cls`: 期望分类；`clean` 时为 `null`
- `position` + `toleranceMm`: 查哪一片邻域
- `provenance`: 标签从哪来（**必填**，没有来源的标签不接受）
- `split`: `dev` | `holdout`
