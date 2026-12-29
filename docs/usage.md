# 使用手册 · CopperLedger

> 面向三种人：想 30 秒验证它能不能跑的**评委**、想把它接进自己工程的**硬件工程师**、想接进 CI 的**自动化脚本**。
> 所有命令的输出都是本仓库实测原文，不是示意。设计依据见 [design.md](design.md)，实证见 [findings.md](findings.md)，边界见 [acceptance.md](acceptance.md)。

---

## 0. 环境

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 20（实测 20 / 22 / 24 全绿） | `node -v` |
| 依赖 | **零** | `npm ls` 为空；不需要 `npm install` |
| 构建 | **零** | 纯 ESM，clone 即跑 |
| 编辑器 | **可选** | 只有 `ir` / `drc` 两条命令需要嘉立创EDA 客户端在线；其余全离线 |

```bash
git clone https://github.com/zyx781/copperledger && cd copperledger
node -v                       # ≥ v20
node bin/copperledger.js      # 打印命令表
```

不想 clone 也能读结论：`docs/facts.md`（脚本生成的事实表）、`docs/acceptance.md`（验收表）、`docs/review-2026-12-closure.md`（外部评审 15 项收口）。

---

## 1. 三十秒：它是活的

```bash
node bin/copperledger.js selftest          # 几何与单位核心
node bin/copperledger.js units --check     # DRC 单位换算回归
node bin/copperledger.js cases             # 九个案例 + 跨案例回归
```

实测：

```
22/22 通过                                    ← selftest
推断 0.254000365 mm（期望 0.254），最大相对误差 0.000001437     ← units --check
样本 4 组 → PASS：换算口径与既有结论一致
10/10 个案例通过；断言 179/179                  ← cases
```

三条都是**离线**的：不装编辑器、不联网、不需要工程文件。CI 里就是这个组合（见第 8 节）。
测试中有一项依赖 `datasets/cache`。缺少语料时该项会跳过，注册数见 [事实表](facts.md)，通过数和跳过数以本机输出为准。

---

## 2. 输入从哪来：三条通道

判定系统吃两样东西：**IR**（版图规范化中间表示：图元 + 网络 + 叠层 + 规则）和 **DRC 报告**（引擎原始判词）。
本节的 DRC 指嘉立创判词。KiCad 原生 JSON 走[独立对照入口](kicad-native.md)，请勿交给嘉立创的 --drc 参数。

为输出选择独立文件名。命令会检查输入与输出是否指向同一文件，包含硬链接和默认路径。
冲突时退出 2，原文件保留。`repair --out` 写方案，`--apply` 写修后 IR，两者也要分开。
已有的普通输出文件仍可能被更新。若要保留历次结果，请为每次复核新建目录。

### 2.1 编辑器通道（有客户端时）：手把手

**前置**：命令行能调到客户端，且有一个窗口在跑。

```bash
lceda-pro --help          # 能打印版本就说明 CLI 在 PATH 上
lceda-pro doctor          # connected:true 表示有编辑器在跑；false 就先手动开一下客户端
```

**第 1 步：找到工程文件**

`.eprj2` 是单文件工程，默认在工程根下（`Documents\LCEDA-Pro\projects\`）。
不知道在哪就问客户端自己：

```bash
lceda-pro session list    # 已经打开的窗口会在这里列出 path
```

> 建议先复制一份再判定（`copy` 到任意工作目录），尤其工程本身重要时：
> 客户端打开工程会写它自己的历史记录，本工具只是读者，但没必要冒这个险。

**第 2 步：一条命令拿版图**

```bash
node bin/copperledger.js ir --open "D:/work/小车驱动板.eprj2" --out 版图.json
```

实测输出（V4.1.123，真实四层板）：

```
已打开工程会话：a613d13d-…            ← 会话 id，后面 --session 复用它
IR 已写出：…/版图.json
  工程      PCB1
  板框面积  6000.5 mm²   包围盒 58.3,-80.5 → 137.5,-4.7
  层        12（铜层 4）
  网络      101
  零丢失对拍（引擎 getAll → IR）:
    ok   track  引擎 66     IR 66
    ok   via    引擎 2      IR 2
    ok   pad    引擎 504    IR 504
    ok   pour   引擎 1      IR 1
提示：本命令打开的工程会话 … 还在，用完可关：
  lceda-pro session close --session <id> --destroy
```

`零丢失对拍` 全部 `ok` 才说明"引擎里有多少图元，IR 里就有多少"；出现 `FAIL` 说明适配器漏了东西，此时不要继续判定。

**第 3 步：一条命令拿 DRC 判词**

```bash
node bin/copperledger.js drc --open "D:/work/小车驱动板.eprj2" --out 报错.json
# 状态 failed，总数 428，判词 428 条
# 按 errorType: No Connection 427 / Netlist Error 1
```

`drc` 只负责**采集**：引擎说什么就记什么，一条都不解释。解释是 `verdict` 的事。

**第 4 步：复用会话（可选，省一次开窗）**

```bash
node bin/copperledger.js ir  --session <id> --out 版图.json
node bin/copperledger.js drc --session <id> --out 报错.json
```

用 `--session` 比反复 `--open` 快得多，也不会一个工程堆出一排窗口。

**参数**：`--pcb UUID` 指定板子（多板工程）、`--name 显示名`、`--timeout 毫秒`、
`--headless`（不显示窗口）、`--project-wait 毫秒`（等工程树就绪的时长，默认 30000）、
`drc --close`（关掉这条命令自己打开的会话）。
默认 `--open` 留下的会话不会自动关闭，用完按提示 `lceda-pro session close --session <id> --destroy`。

采集期间请保持目标板激活。支持读取画布标识的客户端会在采集前后核对板号和标签页。
大板的 `ir` 导出结果自动无损压缩传输，磁盘上仍为普通 JSON。若客户端缺少压缩功能或压缩后仍超过
单次返回上限，请导出 `.epro2` 再用 `import` 读取。离线结果需另配同板、同版的 DRC 才能做判词归因。

编辑器导出按板框层的闭环和可拼合端点重建轮廓，保留弧线的离散误差和原始路径。
若旧报告出现跨过整块 PCB 的异常斜边，请从原工程重新导出 IR。旧 IR 可能只保留了错位的坐标。

**工程文件必须是 `.eprj` / `.eprj2` / `.eprj3`**（F86 实测）：`.epro2` 导出包编辑器"能打开"，
但 `dmt_*` 系列 API 一律返回空、工程树等 60 s 也不就绪——它不是慢，是**没有工程上下文**。
`.epro2` 请走离线通道 `copperledger import`（下一节）。同一块设计要跑 DRC 又要离线 IR 时，
两边必须来自**同一个工程**（`.eprj*` 跑 DRC、`.epro2` 导出跑 import），否则 ir 与 drc 对不上号。

**只有 `.epro2` 怎么办**（F87）：`tools/engine-drc.mjs` 会自动把它导入成工程再跑 DRC：

```bash
node bin/copperledger.js import 板.epro2 --out ir.json                  # ① 离线 IR（选哪块板）
node tools/engine-drc.mjs 板.epro2 --board-of ir.json --out drc.json    # ② 同一块板的引擎 DRC
node bin/copperledger.js verdict ir.json --drc drc.json --out v.json    # ③ 归因
```

**一批板要跑怎么办**（F120）：`tools/batch-engine-drc.mjs` 只做循环与续跑，单块逻辑仍调上面那条：

```bash
node tools/batch-engine-drc.mjs --dry-run                         # 先看计划，不碰客户端
node tools/batch-engine-drc.mjs --family oshwhub-user --limit 3    # 试三块
node tools/batch-engine-drc.mjs                                    # 全跑（幂等：已有判词的自动跳过）
```

它按 `datasets/manifest.json` 挑 `.epro2`，每块写成 `datasets/engine-drc/<id>.drc.json`，
已有且能解析出判词总数的跳过（`--force` 重跑，半截文件必须重跑），
每块跑完立刻往 `_batch-log.jsonl` 追加一行，中断可续。
**它要在装了客户端的机器上跑**：本机客户端是 ONLINE 模式，一条导入会往云工程里堆 8 份删不掉的 PCB 文档
（F115），所以补判词要换机器——`--dry-run` 在本机就能出计划。
打包带走、目标机步骤、带回后核对：一条龙见 [`runbook-offline-drc.md`](runbook-offline-drc.md)
（`node tools/pack-offline-drc.mjs` 出 13 块板的包，122.5 MB）。

`--board-of ir.json` 是硬约束：它读 IR 的 `exportMeta.docUuid` 指定板，并在 DRC 结束后核对
引擎实际跑的那块板，不一致直接退出 3。多板工程里两边**各自默认挑板**（引擎挑第一块、离线挑图元最多的），
不指定就会拿 "6 条判词" 去归因 "另一块板"（b1 上实测踩到过）。

**在真实板上做受控植入**（P1-2b，F89）：

```bash
node tools/seed-real.mjs 板.epro2 --doc <PCB_UUID> --required 0.127 \
     --out cases/case7-seeded12 --name case7-seeded12
```

它做四件事：导入成工程 → 打开 PCB → 植入已知几何（异网间距/重叠、同网重叠、断口、微缝、间距临界 + 负例）
→ 同一会话里跑引擎 DRC；IR 走**离线 import 再并入植入图元**（引擎侧 `ir --session` 在导入工程上
拿不到板框，见 F89）。
`--required` 是**该板自己的**最小异网间距（从规则里读，别猜），给了才会植"临界上下各 5 µm"那一对。
`seed.json` 记下每条的设计值；`cases` 会逐条对照"该落的类别 / 不该被报"。

**这一步最容易踩的坑**：`ir --open` / `drc --open` 报 `工程内没有 PCB`。
先看错误原文——本版区分三种（F86 起）：

- `这个会话没有工程上下文（dmt_* 全部返回空）` → 你打开的是 `.epro2` 导出包；换成 `.eprj*`，或走离线通道；
- `工程树在 30000 ms 内没就绪，读不到 PCB` → 慢机器/大工程，加 `--project-wait 120000`；
- `工程内没有 PCB（工程树已就绪，但一块板都没有）` → 这个工程真的只有原理图，没有 PCB。

（这一条是 F40：早期版本把"还没装载完"直接说成"没有 PCB"，和"空 DRC 当成没有违规"是同一种错误。）

### 2.2 离线通道（没有客户端，CI 也能跑）

**第 0 步：先从客户端导出一个包**

在嘉立创EDA专业版里打开工程 → 工程树上**右键工程节点 → 导出 → 导出工程**，
得到一个 `ProPrj_<工程名>_<日期>.epro2`（客户端自己命名的，认扩展名就行）。
这个包是 zip，里面是一条明文记录流 `*.epru`，所以能纯离线读。

```bash
node bin/copperledger.js import 工程.epro2 --list          # 这包里有几份文档、几块 PCB
node bin/copperledger.js import 工程.epro2 --all           # 全部板子一次盘点（构成/焊盘/覆铜/短路…）
node bin/copperledger.js import 工程.epro2 --out ir.json   # 导出规模最大的那块
node bin/copperledger.js import 工程.epro2 --doc UUID --out ir.json   # 指定板子
```

`--list --json` 的 `boards` 保留原始文档，`selectableBoards` 按 UUID 列出可选板号和文档数。
`--all` 与 `--doc` 对每个板号选用相同的图元文档，不把备份拼到一起。缺少板号的文档会单独提示。
工程中未解析的行可能来自其他板。所选板的 `exportMeta.teardropsModeled` 统计已建模的铜层闭合泪滴，`teardropsSkipped` 非零时须逐项核查。嘉立创 Gerber 中完整的 `TearDrop` 标记组独立核对数量和面积。未建模的槽孔填充另行计数。
KiCad 和嘉立创导入时的提示随 IR 保存在 `exportMeta.warnings`，再次生成报告时仍可查看。

一份真实导出包（2.5 MB，8 块板）的 `--list` 实测节选（省略文档数和名称列）：

```
工程      ProPrj_碳化硅大电流降压数控模块_77_2026-12-08
容器      zip（碳化硅大电流降压数控模块_7_7.epru，2.5 MB）
文档      1027 份（uuid 重复 0，坏行 5）
文档类型  DEVICE=468  SYMBOL=333  FOOTPRINT=187  SCH_PAGE=10  BOARD=9  SCH=9  PCB=8 …

可选 PCB（8 个板号，8 份原始文档）:
  uuid                              记录   器件  走线  弧   过孔  焊盘  覆铜  网络
  d24036f6e22354354d2e057be8c19a08  9554   221  1324  745  287   26    48    118
  5f6e272d2aea72273e9729b552272ff6  7274   216  1169    0  198    0    20    124
  10d027534ac7a71f937adc8a5a73cdb2  5981   262     0    0    0    0     0    139   ← 262 器件，一根线都没布
  …
```

第三行列出 262 个器件，走线数为 0。可以用 `--all` 进一步核对连通状况。

`--all` 的盘点表是它最实用的入口：一眼能看出哪块板值得判定。实测样本 8 块板、最大 4302 图元、最小 70 图元，其中一块 262 器件但一根线都没布。

> 离线通道没有 DRC（引擎不参与），所以 `import` 出来的 IR 只能走 `conn` / `elec` / `current` / `reconcile`，不能走 `verdict`。

### 2.3 仓库自带案例（不用准备任何文件）

```
cases/case1-driver/   四层驱动板（原始备份，未布通）        ir.json + drc.json + elec.json + current.json
cases/case2-sic/      碳化硅大电流降压数控模块（真实工程）   ir.json（纯离线读入）
cases/case3-seeded/   受控实验板：在真实板上植入已知间距的走线矩阵
cases/case4-pfc/      PFC 电源板（真实工程 + 真实 Gerber）
cases/case5-mech/     断口机制夹具（合成 29 图元：9 类机制各一处）
cases/case6-sch/      原理图 ↔ PCB 夹具（合成 .epro2：改名/互换/漏件/匿名网）
cases/case7-seeded12/ 真实板 oshwhub-b1 上的 12 条受控植入（断口/微缝/临界间距/网表）
cases/case8-analyzer/ 真实板 oshwhub-b10：跨域直连 + 载流不足
cases/case9-multilayer/ 四层板夹具（合成几何，只验分层语义）
```

---

## 3. 工作流 A：这块板到底该不该信（判词归因）

先检查板号和采集状态。编辑器导出的 IR 用 `exportMeta.pcb.uuid`，离线导入用 `exportMeta.docUuid`。
与 DRC 的 `pcb.uuid` 冲突，或报告明确标记采集失败时，`verdict`、`drcstats`、`repair` 和 `pack` 均退出 2。
`drcState=failed` 仍可能是一份成功采集的违规清单。板号缺失或相同时，要另外核对设计版本。

```bash
node bin/copperledger.js verdict cases/case1-driver/ir.json \
       --drc cases/case1-driver/drc.json --out v1.json
```

实测输出（节选）：

```
判词归因：PCB1（4 ms）
  引擎判词 428 条（totalCount 428，状态 failed）
  输入指纹 IR 1253949e7b417597 / DRC bb4816af4adef9e1

  real-short         0
  real-clearance     0
  same-net-contact   0
  engine-noise       0
  unexplained        0
  connectivity       427   （非几何类，需另行裁决）
  netlist-mismatch   1   （非几何类，需另行裁决）

  真实违规（需处理）  0
  可豁免              0
```

五个几何类别：

| 类别 | 含义 | 门禁 |
|---|---|---|
| `real-short` | 异网铜实测接触/重叠 | **拦** |
| `real-clearance` | 异网铜实测净间距 < 规则要求 | **拦** |
| `same-net-contact` | 同网铜重叠（正常设计意图） | 放行 |
| `engine-noise` | 引擎报了，但本地几何找不到对应物 | 放行 |
| `unexplained` | 邻域里有多对图元都能解释、且分类不一致 | **默认不拦，但会明说"未裁定"** |

`connectivity` / `netlist-mismatch` 是非几何类（引擎的连通性/网表判词），本工具不替你裁决，只计数。

**参数**

| 参数 | 作用 |
|---|---|
| `--drc F` | DRC 报告路径（默认 `drc.json`） |
| `--out F` | 落盘完整报告（含每条判词的证据与图元对） |
| `--json` | stdout 输出 JSON |
| `--tol N` | 关联容差，默认 `0.002` mm |
| `--fail-on real` | 有真实违规 → 退出码 1（CI 门禁语义） |
| `--fail-on any` | 连 `unexplained` 一起拦 |

**退出码**：`0` 无真实违规 · `1` 有真实违规（`--fail-on`） · `2` **输入本身有问题**。
`2` 是刻意区分的：空 DRC `{}`、字段缺失、IR 不是合法 IR，一律退出 2 并打印字段路径——
把"我没读懂输入"说成"没有违规"是最坏的一种失败，所以它不会被算成通过。

### DRC 的量：`drcstats`（判词到底长什么样）

`verdict` 回答"这 428 条里哪几条是真的"，`drcstats` 回答"这 428 条**长什么样子**"——
是均匀铺满全板（系统性问题），还是挤在几个网络/几平方厘米里（局部设计问题）？

```bash
node bin/copperledger.js drcstats ir.json --drc drc.json [--grid 10] [--top 10] [--out stats.json] [--json]
```

实测（`cases/case3-seeded`，真实引擎判词 446 条）：

```
DRC 量化画像：PCB1（7 ms）
  引擎判词    446
  取得判词    446（几何类 6 / 非几何类 440）
  几何复核    支持 4 / 否定 0 / 未裁定 2

余量（实测 ÷ 要求值；样本 6）:
  已接触（实测 ≤ 0）        4  ████████████████████████
  25–50%                    1  ██████
  75–90%（临界）            1  ██████
  最小 -2.4902 / p10 -2.4902 / 中位 -0.0033 / p90 0.6863

空间（10 mm 网格）：占用 3 格，前 3 格占 100.0%，密度 1 条/1000 mm²
      3 条 @ (80, -20)

单网络 Top（一条判词记到它涉及的两个网络上）:
  $1N850     4 条   最差余量 -0.355999 mm
  GND        3 条   最差余量 -0.101999 mm

最危险（按 实测 − 要求 升序，负数=已经不够）:
  L_A  × VM        实测 -0.001 / 要求 0.152001   余量 -0.153001 mm  @ 87.122,-18.542  [real-short]
```

三个维度：

| 维度 | 看什么 | 怎么用 |
|---|---|---|
| **构成** | 按类别 / `errorType` / 规则 / 网络计数与占比 | 一眼看出"这 428 条其实只有 3 种病" |
| **余量** | `实测 ÷ 要求值` 的分档直方图 + 中位数 | 区分"擦边 90–100%"和"整个贴在一起"——前者改一刀就好，后者是布错层 |
| **空间** | 网格热点 + 每 1000 mm² 密度 | 前 3 格占 100% ⇒ 局部问题；密度均匀 ⇒ 规则/流程问题 |

**为什么按比值分档**：不同规则的要求值差一个数量级（0.102 mm vs 0.5 mm），
拿绝对值分档会把小间距规则全塞进第一档，看起来像"全都擦边"。

**它不做门禁**：统计没有"通过/不通过"，退出码恒 0（输入有问题才 2）。
需要门禁请用 `verdict --fail-on real`。而且**量化不引入新判定**——
所有数字来自 `verdict` 那条链已经算好的本地实测间距。

---

## 3B. 规则自洽：要求间距与铺铜回退量（F3 / F11）

判词本身干净，不代表规则是对的。铺铜与异网铜之间会按**回退量**退让（实测 0.254 mm），
所以 `Copper/Plane Zone` 那一格的要求值必须与它一致：

- 要求 **小于** 回退量 → 覆铜边界永远满足要求，规则形同虚设（**假豁免窗口**：
  调小它只会让 DRC 变干净，不会让板变安全，F3：0 → 未连接数从 40 假降到 30）；
- 要求 **大于** 回退量 → 边界必然报违规（**会误报**，F3：0.3 → 1311 条）。

```bash
node bin/copperledger.js rules cases/case3-seeded/drc.json
#   铺铜回退量  0.254 mm
#   自洽区间    [0.253, 0.255] mm（建议 0.254）
#   检查格数    26（涉及 Copper/Plane Zone 的要求值：0.254）
#   结论        自洽：要求值与铺铜回退量一致
```

门禁：`--fail-on unsafe`（假豁免或会误报都退出 1）。
读不到规则快照时结论是 `unknown`——**不拿默认值冒充自洽**（`--fail-on any` 会拦）。

> F3 的三组对照（0 / 0.2 / 0.3）固化成 `test/rules.test.js`，改回"永远 pass"就会红。

---

## 3C. 原理图 ↔ PCB：位号 / 引脚编号 / 引脚网络 / 网络划分

判词归因回答"这块板本身对不对"，回答不了"**原理图改了、PCB 忘了同步**"。
这条从工程文件里直接比两侧的位号：

```bash
node bin/copperledger.js schematic 工程.epro2
# 原理图 ↔ PCB 位号一致性：<工程名>
#   PCB 文档    <uuid>（1060 个器件实例）
#   原理图      34 页 / 1094 条位号记录（去重 1060；另有 1892 个电源符号无位号）
#   结论        一致：位号集合相同
```

三态结论：

| 结论 | 含义 | 退出码 |
|---|---|---|
| `pass` | 两侧位号集合（按大写归一）相同 | 0 |
| `mismatch` | 有"原理图有、PCB 没有"或反之；PCB 侧位号重复也算 | 1（加 `--fail-on mismatch`） |
| `unknown` | 一侧读不到位号 / 多板工程无法按板对齐 | **2**（"没读到"不是"通过"） |

两条已验证的坑（F76）：

- **多单元符号不是重复位号**：CPU1 在原理图上拆成几个单元，记录里会出现多次；
  PCB 侧一个重复都没有。现在按"同一器件"合并，PCB 侧重复仍然报错。
- **多板工程不硬比**：`jlc-ra6e2` 有 4 个 PCB 文档 + 2 页原理图，一套图对应哪块板
  从文件结构无法唯一确定 → `unknown`。

边界：**位号集合** → **引脚编号集合**（见下）→ **引脚网络**（按名字）→ **网络划分**（不看名字）。
封装名是否对应（`Footprint` 名 vs 符号封装字段）仍未做。
`--json` 给出两侧缺件清单、重复清单、多单元清单、引脚级分歧与划分分裂；`--out FILE` 同时落盘。

### 再深一层：引脚编号（符号几脚 ↔ 焊盘几个编号）

位号对上了，封装仍可能选错。`schematic` 顺带比每个器件的**引脚编号集合**：

```
引脚编号    一致（比较 384 个器件，跳过 595 个无编号焊盘的）
warn: 797 个无网络焊盘参与编号匹配；其中编号在符号里找不到的按机械/安装焊盘容忍，不判不一致
```

口径（F77）：

- 多单元符号按位号取并集；
- **无网络焊盘照常参与匹配**（连接器/调试口常有未接的脚）；只有"符号里找不到且没有网络"
  的编号才按机械/安装焊盘容忍；
- PCB 侧没有焊盘的器件记 `skipped`。**这一项要和焊盘覆盖率一起读**：
  H610 有 604 个器件没有 `Footprint` 属性，焊盘压根没进 IR（覆盖率 77.4%），
  它们不是"一致"，是"没覆盖"。

### 再深一层：引脚网络（按名字）与网络划分（不看名字）

两侧都有网名的引脚会逐脚比对；匿名网（没起名字的引脚直连）交给"划分"层核对：

```
引脚网络    一致（比较 885 个引脚；未命名 526、悬空 52、网名冲突 0）
网络划分    一致（比较 1098 个引脚；原理图 432 个网络 ↔ PCB 432 个网络）
原理图网络  495 个命名网络（其中跨页 70 个）、匿名连通体 261 个；未命名引脚 526（含 106 个接在悬空线上）
```

口径（F78 / F79 / F80 / F82）：

- 连通体：`LINE(lineGroup=WIRE)` **端点重合**、同组 `ATTR key=NET` 命名、
  电源符号（无位号 + `Global Net Name`）作为网名源。
  **"线压中段"默认不算连通**：实测 6 块工程里没有一处非它不成立，反而会把"画在一起但没接"的线
  焊成一个网（esp32s31 网名冲突 1→11，F82）；`contacts:'pin'|'all'` 只留给对照实验；
- **网名是项目级的**：H610 上 495 个网名有 70 个跨页出现，每个网名落到 PCB 都是唯一一个网络
  （495/495），所以 `页|网名` 不是独立网络，按名字跨页合并（F79）；
- 引脚变换：先按 `isMirror` 取局部 x 负号，再旋转 `-rotation`，取引脚锚点
  （标定：98.6% → 99.44%，见 F78）；
- `未命名` = 接了导线但没有网标（H610 的 526 个里，420 个是两端都落在引脚上的匿名网，
  106 个位于带悬空线端的连通体上）；`悬空` = 没接导线；`网名冲突` = 一个连通体上多个标签。
  这三类**不计入按名字的一致**，但也不判不一致——它们是"没比到名字"；
- **划分层**：不看名字，只看"哪些引脚连在一起"。原理图一个连通体在 PCB 上被拆成 ≥2 个网络
  （`schSplit`）、或 PCB 一个网络在原理图上被拆成 ≥2 个连通体（`pcbSplit`）都判 `mismatch`。
  H610 上两侧都是 432 个网络、双向分裂都是 0——匿名网第一次被真正检查到了（F80）。

**多板工程按位号命中率选板**（F81）：命中率 ≥90% 且领先次优 ≥10 个百分点才认，否则四条链路一并
`unknown`（退出码 2），JSON 里带 `unknownReason` / `boardPick`。
实测：esp32s31 命中 291/292 → 认板；ra6e2 四块板位号完全相同 → 不认；b1 最高只有 107/145 → 不认。

**名字分歧先看形状**（F83）：不一致时输出"原理图 → PCB"配对统计。一边倒的配对（一个原理图网名只对应
一个 PCB 网名）是**系统性改名**，不是接错线：

```
引脚网络    不一致 108 个（比较 766 个引脚；未命名 141、悬空 23、网名冲突 1）
    名字分歧形状：63 组"原理图→PCB"配对，其中 57/60 个原理图网名只对应一个 PCB 网名（一边倒=系统性改名，不是接错线）
    前几组：SYSTEM_I2C_SCL → FUSB303_SCL（5 脚）；OTG_D+ → ESP32S31_USB_DP（4 脚）…
```

**分裂要归因，不要笼统报数**（F85）：`pcbSplit` 每条都带类别——

- `multi-label`：同一块铜在原理图上有 ≥2 个不同网名（改名没清干净）；
- `mixed-anonymous`：一个网名 + 若干匿名连通体（有一段没标名字）；
- `anonymous-only`：整条网没有网标。

```
分裂归因：同一铜网两个网名 52、网名+匿名体 0、全匿名 0
PCB AGND → 原理图上有 2 个网名：AGND / AUDIO_PA_PVDD_SW（同一铜网两个名字）
```

（早先版本把 `ELE_PLACEHOLDER` 当层次块、把 `Reuse Block` 空属性当"复用块实例"，
据此把分裂降级成 `unknown`——那条理由是错的，已删除，见 F85。）

**反向门禁**：`cases/case6-sch` 是一个合成的 `.epro2`（1 块 PCB + 1 页原理图），
把改名 / 互换 / 漏件 / 匿名网四类分歧各放一处，`copperledger cases` 逐条对照 21 个数字。
把 `classifySplit` 改坏，`cases` 立刻从 7/7 掉到 6/7（已实测）。

---

## 连通报告里的制造铜层待核项

发现短路、断网、悬空图元、待核覆铜接触或未解释的跨网封装铜时，`conn` 返回 1 并写出报告。后两项单列在 `summary.pendingPourContacts` 和 `summary.multiNetGraphics`。即使短路为 0 也要看这两项。缺失的检查不能按 0 处理。实际样本和重填步骤见 [默认 Gerber 与重填副本](kicad-native.md#f181-默认导出的覆铜与待核接触)。

## 4. 工作流 B：证明修复没有引入回归

这是本项目的中心主张：**修好一条 DRC，不等于可以把它当成修好了。**

```bash
# 1) 修前 / 修后各判一次
node bin/copperledger.js verdict cases/case1-driver/ir.json --drc cases/case1-driver/drc.json --out v-before.json
node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --out v-after.json

# 2) 各建一次连通（可选，但强烈建议）
node bin/copperledger.js conn cases/case1-driver/ir.json  --out c-before.json
node bin/copperledger.js conn cases/case3-seeded/ir.json  --out c-after.json

# 3) 对照
node bin/copperledger.js regress --before v-before.json --after v-after.json \
       --conn-before c-before.json --conn-after c-after.json \
       --require-conn --fail-on introduced
```

实测输出（节选，故意用"原始板 vs 植入缺陷板"当反例）：

```
  修好（真实违规消失）   0
  新增真实违规           4   ← 门禁看这一项
  判词未变               428
  可豁免项增减           +0 / -0
  未裁定（unexplained）  2
...
结论：FAIL —— 见上面的失败理由
```

门禁判定不是"新增数 > 0 就红"这么粗，它按**分类转移矩阵**看：

- 任何类别 → `real-*`：**FAIL**（新增真实违规）
- `real-*` → 任何非真实类别：**不算修好**（这是最容易被当成"修好了"的作弊路径）
- 连通短路数、未连接网络数增加：**FAIL**（判词干净但铜被连错，`--conn-before/--conn-after` 才能看到）
- 要求了连通通道却没给：`INCOMPLETE`，退出码 2，**不能当作通过**

### 顺带会看到的一个新指标：同网微缝隙（`microgaps`）

`conn` 现在会单独报"同一网络的两块铜只差几微米"（F52）：

```
  短路      2
  未连接网络 4
  同网微缝隙 1（≤10µm：网表说连通、铜没连上，见 F52）

同网微缝隙（同一网络的两块铜只差几微米，DRC 不查同网间距 → 会一路绿灯到打样）:
  P212   0.853 µm  track#e107 ↔ pad#e109/e3   @ 138.285,-64.568
```

它回答的是一个平时没人查的问题：**网表说这根网络是通的，铜真的连上了吗。**
实测官方板上存在 0.853 µm 与 5.613 µm 两例，两处图元都是精确几何（不是我们的近似误差）。
只报"确实没连上"的那些：同一网络里本来就连通的相邻段（例如一段圆弧离散出的连续 capsule）
间距也是微米级，但那是噪声，不报。异网仍按 1e-6 mm 严格判接触——这个阈值只用于同网。

### 断网不再只是一个数字：每条都带断口诊断（F57）

以前 `conn` 只能说"未连接网络 91 个"。现在每个被拆开的网络都带一行诊断——**差多少、属于哪一类、现场在哪**：

```
  断网分类   走线没走到焊盘 4 / 可疑间隙 1 / 未布线 86

未连接网络（同一网络被拆成多个连通体，按规模排序；每条带断口诊断）:
  $1N847      2 段 /  12 图元   pad-unreached    0.19558 mm        @ 77.6961,-22.7051   11@76.5867,-23.876  1@78.5419,-21.8643
  VM         18 段 /  38 图元   not-routed       2.457628 mm       @ 81.8896,-23.2054   21@91.1771,-19.5516  …
```

| 类别 | 判据 | 你该做什么 |
|---|---|---|
| `microgap` | 同层最近距离 ≤ 10 µm | **打样就是开路**：铜只差几微米，DRC 不查同网间距 |
| `missing-via` | 同层量不出断口，但两条走线**端点坐标重合**、分属不同层 | 换层处少放了一个过孔 |
| `pad-unreached` | ≤ 0.2 mm 且最近一侧是孤立焊盘 | 走线没走到焊盘（未布通的最后一步） |
| `near-miss` | ≤ 0.2 mm 但两侧都已有铜接着 | 可疑带：可能我们算错，也可能设计者故意留空隙，**人工看** |
| `not-routed` | 其余 | 版图上这两处之间没有可连的铜（未布线 / 靠覆铜 / 待飞线） |
| `contact-separated` | 同层距离 ≤ 1e-6 mm | **我们的 bug**：铜已贴住却被拆成两组，请直接报 issue |

`gapMm` 是精确形状距离（先按包围盒间隙挑候选，再实算 `shapeDist`），不是包围盒近似；
`null` 只表示"同层没有任何可比形状对"（纯跨层断口），**不是 0 mm**。

> 判据与语料归因工具（`tools/attribute-splits.mjs`）同源，常量都在 `src/verdict/shapes.js`：
> `MICROGAP_MM=0.01` / `NEAR_MISS_MM=0.2` / `MISSING_VIA_TOL_MM=0.001`。

**参数**

| 参数 | 作用 |
|---|---|
| `--before F` / `--after F` | 两个 `verdict` 报告（必需） |
| `--conn-before F` / `--conn-after F` | 两份 `conn` 报告必须成对提供。单边、错传或缺少连通计数均退出 2，不生成对照报告 |
| `--require-conn` | 缺连通通道 → `INCOMPLETE` + 退出码 2 |
| `--loose` | 恢复旧宽松口径（真实→可豁免不算失败）；报告里会写明 `scope.strict=false` |
| `--fail-on introduced` | `pass`→0 / `fail`→1 / `incomplete`→2 |
| `--json` / `--out F` | 同上 |

同一版的判词报告和连通报告应由同一份 IR 生成。`report` 对照输入 IR 的指纹，`regress` 分别检查修前、修后各自的两份报告。指纹冲突时退出 2。历史报告缺少指纹时，只能排查工程名和图元数是否冲突，同时提示无法确认版本。

报告里有 `stableDigest`（去掉 `generatedAt`/`inputs` 的指纹），可以直接写进 CI 基线做"结论有没有漂移"的比对。

---

## 4B. 工作流 B2：给修复建议（`repair`）+ 证据包（`pack` / `verify`）

`regress` 只回答"你改完有没有改坏"，改什么还得人来想。`repair` 往前走一步：**给出改法，并且当场证明它没改坏**。

```bash
node bin/copperledger.js repair cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json \
     [--apply patched.json] [--local-radius 8] [--max-move 5] [--max-items 20] [--no-conn]
```

每条候选都要过**七道闸**（顺序即执行顺序，任何一闸失败都会被拒绝并记录原因）：

| 闸 | 查什么 | 只做这一层时能说什么 |
|---|---|---|
| G1 身份映射 | 图元数量、被移动集合、点集长度、洞数量 | 对不上 → `unresolved`，不许沿用旧判词 |
| G2 局部筛选 | 被移动图元邻域内**新增**的接触/不足 | 通过 ≠ 结论，只是"初筛没红" |
| G3 全板复检 | 整块板重新扫同层异网间距 | 这是**唯一终审** |
| G4 对象级连通 | pad/via 端子的连通关系**集合**（不是计数） | 断连/跨网合并 → 拒绝 |
| G5 分类转移 | 基线每条判词重新分类，逐条核对 | 出现无法解释的转移 → 拒绝 |
| G6 组合复检 | 全部采纳后再跑一遍 G3+G4，并逐条确认目标仍被修好 | 失败 → 回退并记录原因 |
| G7 证据 | 每闸结果、搜索空间、规则覆盖、输入指纹、算法版本 | 缺证据 → 不许 accepted |

状态机：`generated → locally_validated → globally_validated → accepted`。加 `--no-conn` 时
G4 不跑，候选**只能停在 locally_validated**，不会进入 accepted。

`unrepairable` 的含义是"**在已搜索的候选空间与预算内**没找到满足全部闸门的方案"，
报告会一并给出搜索空间（方向、步长、上限、邻域半径）和试过的候选，**不是**"数学上不存在解"。

### 证据包：让不信你的人能自己算一遍

```bash
# 打包（内嵌规范化输入 + 参数 + 算法版本 + 结论 + 逐条证据 + 摘要）
node bin/copperledger.js pack cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json \
     --with-repair --out ev.json

# 校验：① 完整性（逐段 SHA-256）② 独立复算（用包内输入重跑判定并逐条比对）
node bin/copperledger.js verify ev.json
```

```
证据包：ev.json
  格式          copperledger-evidence/1
  ① 完整性验证  通过（10 段比对）
  ② 独立复算    一致（11 项比对）
  结论          通过
```

普通证据包复算 8 项，核对算法版本、分类计数、逐条判词、全板扫描统计与规则范围。
加 `--with-repair` 还会对照规划数量、目标对象对和修复细节，包括改法、验证记录与组合结果。
清单必须逐段对应实际内容。漏项、重复项、摘要或字节数不符时，完整性检查失败，复算不执行。
导入警告保存在包内 `inputs.ir` 的 `exportMeta` 中。
`--no-recompute` 只验证完整性，独立复算显示“已跳过”，成功时结论为“仅完整性通过”。校验结论仅针对包内输入，仍需核实来源与版本。
若旧包因缺少板框或复核几何而无法复算，需用原始 IR 和 DRC 重新打包。
`pack --json` 输出含完整路径和实际文件字节数的回执，完整证据仍写入 `--out` 指定的文件。
算法版本不一致时默认拒绝（`--allow-version-mismatch` 才继续）。

---

## 4C. 外部语料：87 个来源、36 块真实板怎么复现（判"我们准不准"）

自有板只有 4 块，说不了"准不准"。语料分四族，**同一套判定内核**：

| family | 是什么 | 通道 |
|---|---|---|
| `jlc-official` | 嘉立创EDA 官方样本工程（`.epro2` 离线导出包，6 块可判） | **原生**，无格式转换 |
| `oshwhub-user` | 立创开源硬件平台用户工程（`.epro2`，24 块有引擎 DRC 判词 + 12 块只做离线连通） | **原生** |
| `kicad-demo` | KiCad 官方 demo（`.kicad_pcb`，17 块可判 + 1 块 0 图元） | 转换通道 |
| `kicad-qa` | KiCad 官方 QA 板（边角语义，29 块可判 + 3 块 0 图元） | 转换通道 |

```bash
node tools/fetch-datasets.mjs                                    # 下载 + 校验 sha256（87 块 / 157 MB，缓存在 datasets/cache/，已 gitignore）
node tools/fetch-datasets.mjs --list                             # 87 个来源的 sha256 逐条"校验通过"
node tools/dataset-scan.mjs --family jlc-official                # 只跑官方原生语料
node tools/dataset-scan.mjs --json datasets/scan-report.json --md datasets/scan-table.md
node tools/dataset-scan.mjs --only jlc-h610 --sweep-cap 60000    # 单块；放开间距扫描的图元上限
node tools/probe-nan.mjs                                         # 复扫"非有限坐标"的图元（F50 的守门人）
```

它的判据是**设计者网表**：板文件里每段铜都带 `netName`，所以能反问
"同一网络的两个焊盘，被我们判成连通了吗"。这不是 DRC 判词，也不是准确率——
`docs/datasets.md` 里逐条写了这些数字能说什么、不能说什么。

> 一块板跑崩了不会带走整轮扫描：`dataset-scan` 会把它记成该板的 `error` 并继续，
> 汇总里单独报"失败 N 块"。这个行为是 F51 修出来的，有测试钉住。

---

## 4D. 禁布区检查（`keepout`）：铜有没有落进禁铺区

```bash
node bin/copperledger.js import board.epro2 --out ir.json   # 或 ir --session …
node bin/copperledger.js keepout ir.json                    # 默认只判覆铜（语义=禁铺铜）
node bin/copperledger.js keepout ir.json --scope all        # 连走线/过孔/焊盘一起判（语义未确认）
node bin/copperledger.js keepout ir.json --out keepout.json --step 0.02
```

实测（官方 `jlc-esp32s31`）：

```
禁布区检查：jlc-esp32s31（6790 ms）
  区域      99（声明 99 个，含多边形可判 99）
  受检图元  137（无几何 0）
  违规      10  按类型 {"pour":10}
  涉及网络  GND×5  TG28_VSYS×3  $15N74×1  TG28_VBUS×1

违规明细（铜落在禁布区内）:
  pour  GND    区域 PROHIBIT  层 [2]  98/658 点在内  @ 15.858,28.979
  …
```

三条使用纪律：

1. **默认只判覆铜**。`prohibitType=COPPER` 实测语义是"禁止铺铜"——改成"全铜"判，
   同一块正常出货的板会报 181 条违规且其中 31 条是整颗焊盘在区域内，那是语义误读，不是板子坏了。
2. **结论只能往"发现违规"方向用**。判定是在区域内部打网格采样（默认步长 0.05mm），
   小于步长的擦边可能漏判，所以"0 违规"不等于"一定合规"。
3. 区域来自工程里的 `PROHIBIT` 记录；`CONSTRAINT` 约束区尚未建模，别把它当成禁布区已覆盖。

---

## 5. 工作流 C：制造对账（版图 ↔ Gerber）

### 设计者复核单

```bash
node bin/copperledger.js reconcile board.json --gerber fab.zip --out raw.json --handoff handoff.html
node bin/copperledger.js reconcile board.json --gerber fab.zip --responses reply.json --out reviewed.json --handoff resumed.html
```

技能的 `review` 也会生成 `handoff.html`，可加 `--responses reply.json` 读回。制造对账列出未裁定项、原始差异和具体跨网焊盘。技能复核列出待核铜层、未裁定的 DRC 和网表、约束问题。明确违规仍看主报告。没有生成问题不表示整板通过。

只把对应板的单页交给提交人。页面包含板形、部分位置、网络名与检查证据，离线运行。填写人可选符合设计意图、需要修改、资料不足，或保持待确认。导出 JSON 后回传，关闭前请保存。回执格式为 `copperledger-handoff-v1`，与旧版固定语料复核和 `--bridge-review` 文件分开。仅在同版输入、问题编号、顺序和证据一致时读取，失败退出 2。报告的 `handoff.receipt` 保留填写人自述与逐项备注，不验证身份。原始告警和检查退出码保留，资料不足仍须补证。公开样本没有原作者依据时保持待确认。

### 单独记录跨网焊盘意图

嘉立创工程离线导入后，运行 `copperledger reconcile board.json --gerber fab.zip --out raw.json`。如存在无网焊盘跨网接触，将 `raw.json` 中的 `crossCheck.bridgeReview.template` 单独另存为 `decisions.json`。仅在用户确认该焊盘的所有相邻接触符合设计意图后，将该行 `decision` 改为 `"intended"`，其余保留 `null`。运行 `copperledger reconcile board.json --gerber fab.zip --bridge-review decisions.json --out reviewed.json`，查看 `crossCheck.bridgeReview` 的确认数。旧版导入缺少工程指纹时需重新导入。清单或输入不符时退出 2。确认只解释接触，原始告警与退出码保留。

**第 0 步：从客户端导出 Gerber**

在 PCB 编辑器里打开「制造 / 导出」菜单，导出 Gerber（zip 打包），得到一个 `Gerber_*.zip`。
一份真实导出里是这些文件（认扩展名，各版本菜单措辞可能不同）：

```
Gerber_TopLayer.GTL      Gerber_BottomLayer.GBL     Gerber_BoardOutlineLayer.GKO
Gerber_TopSolderMaskLayer.GTS / .GBS                Gerber_TopSilkScreenLayer.GTO / .GBO
Drill_PTH_Through.DRL    Drill_PTH_Through_Via.DRL  PCB下单必读.txt …
```

```bash
node bin/copperledger.js reconcile cases/case4-pfc/ir.json --gerber cases/case4-pfc/gerber.zip
```

对账可读 ZIP 或解包目录。嘉立创原生 4.5 格式绝对毫米坐标、等比例且未旋转镜像时，程序从同一 PCB 的 `exportMeta.canvasOriginMm` 恢复板坐标。只加一次画布原点，光圈局部几何不变。导出层坐标声明不一致时重新按同一设置导出。旧 IR 缺原点时先重新导入。

`viaDrills` 记录嘉立创专业版 4.1.123、生成器 0.3 的过孔表核对结果。请保留同目录的 `Drill_PTH_Through_Via.DRL`，选公制 4:5、绝对坐标。读取器逐孔检查孔心、孔径和重复次数，单独报告等径安装孔的闪绘。没有这份文件时，普通铜层核对不提供钻孔结论。仅凭钻孔表不能确认孔壁电气连接。焊盘孔、非金属化孔和其他钻孔格式不在此项内。

铜层上的文字和图片需复核实际铜形。已声明的原生 Text、Image 组可在 `layers[].gerber.graphics` 查看。它们单独统计，能读取的正片仍参与制造侧连通分析。未确认的负片擦除不推断连接。没有保存填充结果的覆铜也列为待核，先保留原始文件，再用独立副本核对重铺影响。

`trackLines` 单列嘉立创直线与制造走线的核对。查看 `missing`、`widthDifferences` 和 `ambiguous`。即使采样点落在铜上，独立走线记录也可能缺失。请按原板对象 ID 核对实际载入情况，不能按某个线长阈值删去原始线段。

`cutouts` 对照多层 FILL 槽孔。请保留 `Gerber_BoardOutlineLayer.GKO` 与 `Drill_NPTH_Through.DRL`。板框文件中的已核实槽孔路径只在计算外框尺寸时分离。圆槽也可以在同目录的非金属化钻孔表中定位，不据此确认整张 NPTH 表。旧 IR 只有槽孔总数时请重新导入。版图只闭合了部分外框时，即使尺寸相合也记为待核。

`layers[].gerber.padRegions` 记录嘉立创 Pad 组中导出为 G36 的多边形焊盘。程序按层逐个核对完整轮廓，唯一对应后才从应有 D03 数和待核覆铜面积中扣除。原始闪绘数和区域总面积保留。

内电层 `PLANE` 的 `exportMeta.planes` 列出已建模区域、孔数和 `pendingLayers`。原生 `PlaneZone` 的每个擦除孔须完全位于所属正片中，且不能抹去其他铜形。对账逐块检查外形和所属的孔。普通文字擦除、跨区减铜或缺失极性切换时，整板制造连通对照 `crossCheck` 留空，检查 `unsupportedSemantics`。原始版图连通仍可独立运行。

以下是 PFC 样例的输出。

```
ok   板框尺寸（Gerber .GKO ↔ IR outline，双向）  Gerber 120.00×145.00mm vs IR 120.00×145.00mm，Δ宽 0 Δ高 0
ok   层 1：焊盘+过孔 ↔ Gerber flash          IR 1915（焊盘 329 + 过孔 1586）vs Gerber 1915，差 0
ok   层 2：焊盘+过孔 ↔ Gerber flash          IR 1718（焊盘 132 + 过孔 1586）vs Gerber 1718，差 0
ok   对账：版图铜都能在 Gerber 里找到对应      2393 / 2393（100%）
ok   对账：制造输出里没有多余的跨网连接        Gerber 156 个连通体，没有一个同时含两个网络
ok   对账：版图铜被 Gerber 铜完整覆盖          2393 图元 / 54083 采样点，覆盖率 100%
结论：对账通过
```

它在问的问题是：**你在版图里判成两个网络的铜，厂里会不会连成一体。**

| 参数 | 作用 |
|---|---|
| `--coverage-min 0.99` | 每个图元逐层采样的命中率下限，默认 0.98 |
| `--unsupported unknown\|fail\|ignore` | 遇到未支持的擦除、模板外光圈宏、步进重复或负像时的处理策略（默认 `unknown` → 结论 `incomplete`） |
| `--tol N` | 尺寸容差 mm |
| `--json` / `--out F` | 同上 |

KiCad 使用 `kicad` 命令生成的 IR，先按文件属性、层序和原始坐标对齐，逐一核对制造输出焊盘网名，再比较实际铜形。见 [单板操作](kicad-native.md#f191-第-37-对的制造文件对照) 与 [支持的光圈宏](kicad-native.md#f192-用制造铜形回查-51-对)。

> 覆盖率要留 **0.02 mm 容差**：导出器光圈舍入最大 0.0009 mm，零容差在这块真实板上造了 179 个假报警。
> "碰上了"和"覆盖全"是两件事：一条 10 mm 走线只导出 1 mm，前者 100%、后者 11.8%。所以两者分开算（这是外部评审 R14 的产物）。

---

## 6. 工作流 D：电气与载流，以及给人看的报告

```bash
node bin/copperledger.js elec    cases/case1-driver/ir.json --config cases/case1-driver/elec.json
node bin/copperledger.js current cases/case1-driver/ir.json --config cases/case1-driver/current.json
node bin/copperledger.js report  cases/case3-seeded/ir.json --verdict v3.json --conn c1.json --out report.html
```

`elec` 实测：`ok POWER ↔ GND 最近 0.1996 mm / 要求 0.102 mm`——域怎么划、要求多少距离**由配置声明**，工具不猜；跨域连通用全板连通重建判断（能抓到经第三方铜的传递短接）。
`current` 实测：`L_A 0.3 A → 温升 0.854 ℃` 合格，`OVER $1N850 1 A → 13.183 ℃` 超限并按 IPC-2221 给出至少需要多宽。

- 两个命令都带 `--fail-on breach` / `--fail-on over` 做门禁（超限时退出码 1，实测如此）。
- **假设段落必须和结论一起读**：`elec` 只算同层二维净间距，不做爬电距离/槽孔/三维电气间隙；`current` 是 IPC-2221 公式的工程近似，不做电-热仿真。
- `report` 生成**单文件 HTML**（实测 121.9 KB，零外部依赖），可以直接发给评委或贴进 issue。

---

## 7. 看报告：`report` 与 `site`

终端输出适合自己看，不适合给别人看。两种网页，都是**单文件、零外部资源、双击即开**：

| 命令 | 给谁看 | 内容 |
|---|---|---|
| `report` | 你手上这块板 | 一块板的板图 + 判词分布 + 逐条明细 |
| `site` | 评委 / 同事 / 未来的自己 | 全部案例的总览 + 每个案例一页 |

```bash
# 一块板
node bin/copperledger.js report 版图.json --verdict 判定.json --conn 连通.json --out 报告.html

# 全部案例（仓库自带，不需要任何工程文件）
node bin/copperledger.js site --out site
```

实测：

```
站点已写出：…/copperledger/site/index.html
  页面      10 个（1 张总览 + 9 个案例），共 3045 KB
  断言      179/179
  ok   case1-driver     判词    0 条（非几何 428）  真实 0  待复核 0
  ok   case2-sic        判词    0 条（非几何 0）    真实 0  待复核 0
  ok   case3-seeded     判词    6 条（非几何 440）  真实 4  待复核 2
  ok   case4-pfc        判词    0 条（非几何 67）   真实 0  待复核 0
  ok   case5-mech       判词    0 条（非几何 0）    真实 0  待复核 0
  ok   case6-sch        判词    0 条（非几何 0）    真实 0  待复核 0
  ok   case7-seeded12   判词    5 条（非几何 26）   真实 3  待复核 0
  ok   case8-analyzer   判词    0 条（非几何 0）    真实 0  待复核 0
  ok   case9-multilayer 判词    0 条（非几何 0）    真实 0  待复核 0
```

打开：

```bash
file:///D:/新建文件夹/copperledger/site/index.html
```

> 仓库里已经带了一份生成好的 `site/`，clone 下来直接双击 `site/index.html` 就能看。

**总览页有什么**

1. 一行 KPI：案例数、期望值断言通过率、几何判词、真实违规、未裁定、非几何判词；
2. **判词构成堆叠条**：每行一个案例，每一段一个类别（红=真实短路，橙=间距不足，品红=板边间距不足，黄=未裁定）。
   堆叠条只画八类几何判词，方便看清少量真实违规。
   非几何判词单独用一行小字交代；
3. **案例 × 类别矩阵**：数字 + 热力底色，一眼看出哪个案例的哪一类最多；
4. 案例卡片：板图缩略图（板框 + 覆铜 + 焊盘点）+ 关键数字 + 断言通过数。

**案例详情页有什么**

板图与判词分布（悬停看坐标与证据）、判词构成、逐条明细表（按严重度排序）、
电气域间距、载流温升、制造对账结果，以及**这个案例的全部期望值断言**（每条的期望值与实际值）。

**为什么页面上的数字可信**

页面不重算任何判词：判词归因、连通重建、电气、载流、对账全部复用 `copperledger cases`
同一条代码路径（`evaluateCases`），所以网页上的"179/179"和命令行跑出来必然是同一个数——
"网页另算一套"是这类交付物最常见的翻车点。CI 里还有一步会生成站点并检查
**页数正确**且**零外部引用**（不引 CDN、不引字体、不引图表库）。

---

## 7B. 自己查：工作台 `ui`

`report` 与 `site` 是**只读的成品**：结论提前算好，页面不能改筛选、不能换板。
要现场查一块板、点开每一条判词的原始证据、把自己的工程拖进来，用工作台：

```bash
node bin/copperledger.js ui            # 默认 http://127.0.0.1:4318
node bin/copperledger.js ui --open     # 顺手打开浏览器
node bin/copperledger.js ui --port 8080 --dir cases
node bin/copperledger.js ui --clean    # 清空本机上传目录 .cl-ui/（默认 7 天后自动清过期会话）
```

`cases`、`site` 和 `ui` 先使用 `--dir` 指定的目录。省略时优先读当前目录下的 `cases/`，若不存在则使用随包案例。
相对输入与输出路径始终相对调用目录。指定了错误路径或本地案例库为空时，工具会报错。
`ui --power` 需要另行准备[电源样本](power-review.md)。没有样本时会提示并退出 2。

工作台能做四件事（每件都对应一条 CLI 能力，界面不重算判定）：

| 界面动作 | 背后发生什么 | 等价命令 |
|---|---|---|
| 点左侧案例 | 读 `cases/<slug>/ir.json` + `drc.json` → 判词归因 → 连通重建 | `verdict` + `conn` |
| 拖入 `ir.json` + `drc.json` | 同一套判定，输入换成你上传的文件 | `verdict ir.json --drc drc.json` |
| 拖入 `*.epro2` / `*.kicad_pcb` | 离线生成 IR；没有 DRC 判词时只做连通重建 | `import` / `kicad` + `conn` |
| 点「导出报告 / 判词 JSON / 断口 CSV / 证据包」 | 服务端用同一份分析对象现生成 | `report` / `verdict --out` / `pack` |
| 「对照」页选两版跑一次 | 判词 diff + 连通 diff，给 PASS / FAIL；也可切「上传两版」用自己的板 | `regress --before A --after B` |

**界面上有什么**

- 板图（面包屑：铜层可开关、滚轮缩放、拖拽平移）：真实违规红点、间距不足橙点、未裁定黄点，
  蓝方块是未连接网络的分段位置，虚线红圈是短路连通体；
- 右侧检查器：选中一条判词后给出**实测净间距、要求值、引擎报的值、误差区间、判定状态、
  两个图元的 uid / 网络 / 层**，以及那句人可读的证据；「断口」页给每个未连接网络的
  断口机制与修复方向（几何下界）；「断言」页是这个案例的期望值断言逐条结果；
- 下方明细表：按严重度排序，可搜证据 / 网络 / 图元 / 坐标，可换排序；
- 顶栏 KPI 可点，等价于按类别筛选。

**边界（写进实现，不只是口号）**

- 服务只监听 `127.0.0.1`，不做局域网分发；
- 全程只读：上传文件落在仓库根的 `.cl-ui/`（已 gitignore），不写回任何工程、不碰 EDA；
- 前端不重算任何几何：所有数字来自 `/api/analyze` 返回的视图模型，与 `verdict` 同一份代码路径；
- 断口列表按规模只列前若干条，但**总数单独给出**（`summary.openNets`），不把"没列出来"写成"没有"。

**接口**（便于二次开发；都返回 JSON）

```
GET  /api/health
GET  /api/library                      案例库 + 真实跑出来的断言结果
POST /api/analyze  {slug} | {upload}   返回视图模型（board + verdict + conn）
POST /api/upload?name=文件名&session=ID 原始字节上传（多文件同 session 落同一目录）
GET  /api/export/:id/report.html|verdict.json|model.json|opens.csv
```

> 想改界面：`src/web/public/` 下三个文件（`index.html` / `app.css` / `app.js`），
> 没有构建步骤，改完刷新即可。视图模型的字段说明在 `src/web/model.js` 顶部。

---

## 8. 接进 CI

最小门禁（离线，无客户端）：

```yaml
- run: node --test                                                   # 992 条单测（71 个文件）
- run: node bin/copperledger.js selftest
- run: node bin/copperledger.js cases
- run: node bin/copperledger.js site --out site                # 静态站点能生成（页数/零外链在 CI 里另查）
- run: node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --fail-on real
- run: node tools/facts.mjs --check                                  # 文档里的数字有没有漂
- run: node tools/bench.mjs                                          # 受控标注集：真实缺陷被豁免必须为 0
```

回归门禁（两版工程对比）：

```yaml
- run: node bin/copperledger.js regress --before ci/baseline-verdict.json --after out/verdict.json \
       --conn-before ci/baseline-conn.json --conn-after out/conn.json --require-conn --fail-on introduced
```

本仓库的 `.github/workflows/ci.yml` 就是这么写的（node 20/22/24 × ubuntu/windows），
其中包括一条**反向断言**：把 DRC 换成 `{}` 必须退出 2，防止"空输入被判通过"回归。

---

## 9. 当库用

判定核心都是纯函数，可以绕开 CLI：

```js
import { classifyViolations, CLASSES } from './src/verdict/classify.js';
import { validateDrcInput } from './src/verdict/inputs.js';

if (validateDrcInput(drc).length) throw new Error('输入不合法，不是"没有违规"');
const r = classifyViolations(ir, drc, { tolMm: 0.002 });
console.log(r.realCount, r.counts.unexplained);
```

模块划分：`src/ir/`（IR + 单位 + 导出包）、`src/geom/`（几何与网格索引）、`src/verdict/`（连通/归因/回归/电气/载流）、`src/gerber/`（RS-274X 与对账）、`src/report/`。

---

## 10. 常见坑

1. **DRC 报告值不是 mm**。它是 10 mil 基准的单位：`0.40157 → 0.1020 mm`。用 `units --drc 0.40157` 换算，别手除。
2. **IR 里坐标统一 mm**。PCB/封装内部用 mil，`import`/`ir` 已归一；自己拼 IR 时给 mm，否则 `validateIR` 会按字段路径报错。
3. **`.epro2` 是明文**：zip 里是 `.epru` 记录流。所以它能在没有客户端时读——也所以**里面有原始工程数据，往外发之前看一眼**。
4. **Windows PowerShell 管道会打碎中文，也会打乱退出码**。捕获输出请重定向到文件再读：
   `node bin/copperledger.js cases > out.txt 2>&1`，然后看 `$LASTEXITCODE`。
   `ir --open` / `drc --open` 会把"已打开工程会话：…"写到 stderr，PowerShell 把它当错误、
   连成功路径也可能显示成 exit 1——真实的 0 要按上面那样读。
5. **`--json` 是给机器的**，stdout 只有 JSON；人读的输出带假设段落，别把它当噪声删了。
6. **`verdict` 需要 IR + DRC 两样**。只有 `.epro2` 时走 `import` + `conn`/`elec`/`current`/`reconcile`，别硬套 `verdict`。
7. **`report` 的 HTML 是自包含的**，但链进 HTML 的数据来自你给的 JSON；重跑要重新生成，不会自动更新。

---

## 11. 它做不到什么（读结论前先读这段）

1. **DRC 通道的召回率上界 = 引擎 DRC 的召回率**。它裁决判词、揭穿豁免，不替代发现。
2. 不做电路拓扑正误判断、不做电-热-EMI 场仿真。
3. 电气判词只覆盖同层二维净间距、跨域连通、载流三类；域与要求距离由配置声明。
4. 对象关联有边界：同一邻域多对图元都能解释且分类不一致时，结论是 `unexplained`——不裁定、不豁免。
5. `units --check` 是固定样本回归，不做实时测量，所以**不能**替代版本漂移报警。
6. 编辑器内层 `.G<n> → 14+n` 已用 X86-PC 四层板复核。KiCad 按物理层顺序和文件属性核对，见 [制造对账](kicad-native.md#f192-用制造铜形回查-51-对)。
7. Gerber 覆盖率为采样点命中率，走线步长不超过 0.2 mm，采样容差 0.02 mm。该比例不能证明线段连续或面积完全一致。

完整清单与每条的证据强度见 [acceptance.md](acceptance.md)。
