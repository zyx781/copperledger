# CopperLedger · 硬件工程可信判定与对账系统

> DRC 报的 428 条判词里，真正需要处理的几何违规可能只有 0 条。这个工具判断**该信哪一条**，
> 并证明修复**没有引入回归**。

`#嘉立创EDA AI生态热身赛`

**零依赖 · 零构建 · 离线分析不改动原始 PCB**

### 用 Codex 复核一块板

在 Git 克隆目录中用 Node.js 20 或更高版本运行以下命令。第一条演示如何生成单文件报告，第二条创建可离线使用的技能包。

```bash
node skills/copperledger/scripts/copperledger.mjs review --demo
node tools/build-skill.mjs
```

将 `out/copperledger-skill.zip` 中的整个 `copperledger` 目录解压到 `~/.codex/skills/`，自定义了 `CODEX_HOME` 时放入其 `skills/` 子目录。新开会话后试用「用 $copperledger 复核这份 PCB，给我短路、断网和需要人工确认的项目，附 HTML 报告」。

[技能说明](skills/copperledger/SKILL.md)包含单板复核、双版本对照和证据复算方法。技能包自带程序及公开案例，运行只需 Node.js。构建时从 Git 的当前提交提取程序和案例，另外读取本地技能入口。不会打包工程缓存或工作台上传记录。

### 电源工作台

Windows 可双击 `打开电源工作台.cmd`，或在本目录运行 `node bin/copperledger.js ui --power --open`。
从 GitHub 克隆的仓库自带离线案例。运行 `node bin/copperledger.js ui --open`，选 `case3-seeded` 可查看短路与间距违规。
电源工程样本需要额外的本地文件。完整包可加载 3 个嘉立创样本，另可按清单下载 5 个 KiCad 样本。装好 KiCad 样本后，选择「PD Brick · 三种功率级」，点 L2 查看两侧换流路径与焊盘。
[封装原点、空网名焊盘和 KiCad 复测](docs/recheck.md)提供最新复算方法。完整工作区可直接打开 `out/verify-v4/index.html`。上一轮见[同板对象与钻孔复核](docs/cross-check.md)。
筛查值可在命令行配置。[使用方法与实测边界](docs/power-review.md)

[跨板验证记录](docs/validation-matrix.md)包含 87 份原始样本、13 份独立存放的扩展样本和三组嘉立创引擎对照。

### 离线 DRC 交接

如果使用包含 `offline-drc-bundle/` 的完整包，可在项目根目录运行以下只读检查。

```bash
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --dry-run
node tools/batch-engine-drc.mjs --check
```

第一条按交接清单核对工程和 IR 文件的 SHA-256，列出计划。第二条检查全库的报告与板号，
有报告缺失或不合格时退出 3。两条命令均不启动 EDA。实际采集会导入工程，在线导入可能新增云端文档。
详见[离线 DRC 执行手册](docs/runbook-offline-drc.md)和[本次修改记录](docs/findings.md#f125--离线批跑的选板范围与报告完整性)。

已有采集结果时，可直接查看[逐板复核清单](docs/drc-quant.md#逐板复核清单)。在有本地语料的工作区运行
`node tools/drc-quant.mjs --md out/drc-quant.md`，会同时生成 `out/drc-quant.json`。
按 `pendingItems` 里的 `board` 和 `violationIndex` 可回查原始判词，`verdict` 保留复算依据。
可用 `--dir` 选择子集。工具逐份核对报告与同名 IR，统计范围仅覆盖目录中已有的报告。
如已备齐待复核板的原始工程，运行 `node tools/drc-quant.mjs --projects datasets/cache --md out/drc-quant.md`。
工具会按语料清单校验哈希，重建同板几何，并给空网焊盘附上[原理图引脚证据](docs/drc-quant.md#同板工程复核)。

查看[设计者复核问题](docs/drc-quant.md#需要设计者确认的-4-个问题)。在有完整语料的机器上生成可填写的离线复核单：

```bash
node tools/drc-quant.mjs --projects datasets/cache --md out/drc-quant.md --review out/design-review.html
```

打开 `out/design-review.html`，点击定位图编号或对象名查看局部图，再点图中感兴趣的位置放大，复点还原。
用图层开关分开查看板框与槽，或焊盘与相邻铜面、走线。粉色圆圈标出引擎报告位置，重合的标记只画一次。
展开表格可查看每条原始下标、板上坐标与间距。关闭前点击“导出复核记录 JSON”，
页面不自动保存。下次可点击“导入复核记录 JSON”继续填写。输入意见与现有内容冲突时会先询问，取消可保留草稿。
“已填写”只表示该项有文字。工具不会把意见自动转成豁免，也不会改写原板。

也可以从同一组报告和工程重新生成带意见的复核单：

```bash
node tools/drc-quant.mjs --projects datasets/cache --review out/design-review-resumed.html --responses out/copperledger-design-review.json
```

两种方式都按板名和报告下标匹配，再逐项比对原始对象、问题和来源证据。若原单使用了 `--projects`，重建时也要提供相同工程。
旧版 v1 记录可以回导。证据变动、重复或遗漏会整份拒绝。带意见的 HTML 和导出的 JSON 都含本地复核内容，请妥善保管。

真实工程的噪声识别评测另有[双人独立试标流程](bench/README.md)。在备有同板报告的机器上运行
`node tools/label-pilot.mjs` 生成两份试标页，收回后按原始判词配对，并把分歧留给第三位评审。

### 从源码运行

```bash
git clone https://github.com/zyx781/copperledger.git
cd copperledger
node bin/copperledger.js selftest     # 几何与单位自检，不需要任何工程文件
node --test                           # 全部单元测试
node bin/copperledger.js cases        # 全部案例与断言，全部离线
```

<!-- facts:start -->
<!-- 本块由 tools/facts.mjs 生成，请勿手改 -->
- 版本 v0.1.0
- 命令 23/23 已实现
- 单元测试 **732** 项（70 个文件；通过与否由 CI 的 node --test 保证）
- 自检 **22/22** 通过
- 案例 **10** 个、断言 **178/178** 通过
- DRC 基准单位 0.254000365 mm（残差 0.000001437）
<!-- facts:end -->

不需要 `npm install`，不需要 `npm run build`，不需要打开 EDA。

**评委入口**：想直接验数字，看 [`docs/evidence.md`](docs/evidence.md)（每个数字一条命令）；
想一眼看全部计数，看 [`docs/facts.md`](docs/facts.md)（脚本生成，不接受手改）；
想看结论怎么来的，看 [`docs/summary-2000.md`](docs/summary-2000.md)；
想看踩过的坑，看 [`docs/findings.md`](docs/findings.md)；
想看一次真实的外部检查怎么被逐条收口（15 条复现缺陷 → 0 条可复现），看
[`docs/review-2026-12-closure.md`](docs/review-2026-12-closure.md)；
想知道接下来做什么、按什么顺序、怎么算做完，看
[`docs/next-steps-2026-12.md`](docs/next-steps-2026-12.md)。

---

## 为什么需要它

PCB 设计完成后，"这块板对不对"完全依赖 DRC。但 DRC 的输出**不是证据，是判词**：
它给规则名、一个坐标、和一对查不到的对象 id，不给"为什么"。

当判词里有大比例噪声时，人和 AI 都会做错事：

- **人**：全选 → 删除 → 重画，丢掉原有设计意图
- **AI Agent**：把几百条全当真，去"修"那些假的，把好板改坏

仓库内**可复现**的两个基线（每个数字对应 `docs/evidence.md` 里的一条命令）：

| 案例 | 引擎判词 | 确认的几何违规 | 说明 |
|---|---|---|---|
| `case1-driver` 四层驱动板（原始备份） | **428** | **0** | 427 条"未连接" + 1 条"网表不一致"——这块板本来就没布通，未连接是**正确结论** |
| `case4-pfc` PFC 电源板（真实工程） | **67** | **0** | 66 条"未连接" + 1 条网表错误；其中大量是"悬空的填充铜岛" |

第一条是最反直觉的：**428 条判词里没有一条需要处理的几何违规**。判词的条数不等于缺陷的条数。

> 实验室里还有一个更强的对照（自动布线后的一版：290 条判词，其中 142 条是"覆铜-走线"类，
> 把四层铺铜全部删掉后重测**仍是 142 条**，逐条复核后真实 35 条）。那一版**不在仓库里**，
> 所以不作为可复现主张引用——把不可复现的数字写进 README，正是本项目最反对的做法。

---

## 核心主张

会计有三本账。本项目的三份材料是（注意"声明"指的是 **PCB 文档里的网络声明**，不是原理图网表）：

| | 内容 | 是什么 |
|---|---|---|
| **声明** | PCB 焊盘→网络映射（`PAD_NET` / `net` 字段） | 设计者认为这块铜属于哪个网 |
| **实物** | PCB 铜几何（走线 / 过孔 / 焊盘 / 覆铜填充） | 铜实际怎么连 |
| **判词** | DRC 违规列表 | 引擎认为哪里有问题 |

> 原理图网表与 PCB 的一致性走**独立入口** `copperledger schematic`（不混进"三源"）：
> 位号集合 + 引脚编号 + 引脚网络（按名字 885 脚 / 按划分 1098 脚，H610 双向零分裂），
> 见 `docs/usage.md` 3C 与 F76–F81。多板工程给 `unknown`，不按板硬对。

三者都可能错。本项目做两件事：

1. **逐条复核**。把几何违规、可豁免、待复核和非几何问题分开。对几何判词给出实测间距、归一化的要求值和关联图元等证据。无法唯一归因时保留 `unexplained`，交由设计者复核。
2. **对照修复前后**。比较两版判词，列出已修好、新增和分类变化的项目。再提供两份连通报告，可同时检查短路和未连接网络是否增加。

---

## 命令

> 逐条用法、参数、退出码、常见坑：[**docs/usage.md**](docs/usage.md)。
>
> 只想看结果？在本地打开 [**site/index.html**](site/index.html)，从总览进入各个案例页，
> 查看断言结果和可用的判词证据。浏览时请保留整个 `site/` 目录。
>
> 想自己动手查？跑 `node bin/copperledger.js ui` 起一个本地工作台：选案例或拖入自己的板，
> 在板图上点标记看每一条判词的实测间距、误差区间和两个图元，导出报告 / 判词 JSON / 断口 CSV。
> 界面只绑 `127.0.0.1`、只读、零依赖，见 [docs/ui.md](docs/ui.md)。

![案例总览](docs/img/site-index.png)

![判词工作台](docs/img/ui-workbench.png)

```
✔ import      离线读工程导出包（.epro2）生成 IR          （已实现）
✔ ir          导出规范化 IR（图元 / 网络 / 叠层 / 规则）  （已实现）
✔ drc         采集 DRC 原始判词与规则表（不解释）        （已实现）
✔ conn        从铜几何独立重建连通性                  （已实现）
✔ keepout     禁布区检查：铜有没有落在禁铺区里        （已实现）
✔ verdict     判词归因、豁免、CI 门禁                 （已实现）
✔ regress     两版工程判词对照                        （已实现）
✔ elec        电源域隔离距离与跨域直连检测            （已实现）
✔ current     载流能力（IPC-2221 温升估算）           （已实现）
✔ report      单文件 HTML 报告（可直接给评委看）      （已实现）
✔ site        全部案例 → 静态网页（总览 + 每案例一页）（已实现）
✔ ui          本地判词工作台（选案例 / 上传板 / 点开证据 / 导出）（已实现）
✔ rules       规则自洽：要求间距 vs 铺铜回退量的「假豁免窗口」（已实现）
✔ schematic   原理图 ↔ PCB 一致性（位号 / 引脚编号 / 引脚网络 / 划分）（已实现）
✔ units       DRC 报告值的单位归一化 + 换算回归自检    （已实现）
✔ cases       跑全部案例并对照期望值（不需要 EDA）    （已实现）
✔ selftest    几何与单位核心自检                      （已实现）
✔ reconcile   制造对账（PCB 网络声明 / 铜几何 / Gerber）（已实现）
```

另有两个不进 CLI 的辅助脚本（CI 里都跑）：

```
node tools/facts.mjs --check   文档里的数字是否与实测一致（docs/facts.md 由它生成）
node tools/bench.mjs           受控标注集评测（15 条，真实缺陷被豁免必须为 0）
node tools/count-chars.mjs docs/summary-2000.md   提交简述字数（上限 2000）
```

### 完全不装编辑器也能跑（离线通道）

```bash
# 一份"导出工程"得到的 .epro2，直接读出 IR
node bin/copperledger.js import 工程.epro2 --list          # 先看这包里有哪些 PCB
node bin/copperledger.js import 工程.epro2 --all           # 8 块板一次读完，给一张盘点表
node bin/copperledger.js import 工程.epro2 --out ir.json   # 再导出规模最大的那块
```

`--all` 的盘点表一眼就能看出哪块板值得判定（本样本 8 块板，最大 4302 图元、
最小 70 图元；其中一块 262 器件但**一根线都没布**）：图元构成、焊盘、覆铜与洞、
板框外焊盘、板框尺寸、短路/未连接/悬空数，以及"这块板没有板框"这类结构问题的提示。

`.epro2` 是 zip，里面是**明文记录流**（`*.epru`），所以这条通道零依赖、零会话、
CI 可跑。离线通道要自己把封装实例化成焊盘，用到三个不敢猜的量（角度正负号、
底层镜像轴、圆弧旋向）——本仓库不猜，用与判定无关的独立测量反推，
并把打分表一起打印出来（见 `docs/findings.md` F20）。

### 制造对账（PCB 网络声明 / 铜几何 / 制造输出）

```bash
# 拿编辑器一键导出的 Gerber（zip 或解包目录都行）与 IR 对
node bin/copperledger.js reconcile cases/case4-pfc/ir.json --gerber cases/case4-pfc/gerber.zip
#   ok   板框尺寸（Gerber .GKO ↔ IR outline，双向）  Gerber 120.00×145.00mm vs IR 120.00×145.00mm，Δ宽 0 Δ高 0
#   ok   层 1：焊盘+过孔 ↔ Gerber flash          IR 1915（焊盘 329 + 过孔 1586）vs Gerber 1915，差 0
#   ok   层 2：焊盘+过孔 ↔ Gerber flash          IR 1718（焊盘 132 + 过孔 1586）vs Gerber 1718，差 0
#   ok   对账：版图铜都能在 Gerber 里找到对应      2393 / 2393（100%）
#   ok   对账：制造输出里没有多余的跨网连接        Gerber 156 个连通体，没有一个同时含两个网络
#   ok   对账：版图铜被 Gerber 铜完整覆盖          2393 图元 / 54083 采样点，覆盖率 100%
#   结论：对账通过（另有 incomplete 状态：不支持的制造语义 / 缺板框时不报通过）
```

硬约束六条：板框**双向**一致、每层 flash 数 ↔ 焊盘+过孔数、Gerber 铜落在 IR 铜范围内、
版图铜都能在 Gerber 里找到对应（"碰到过"）、**版图铜被 Gerber 完整覆盖**（整段都在）、
制造输出里没有多余的跨网连接。

> "碰上了"和"覆盖全"是两件事：一条 10 mm 走线只导出 1 mm，前者 100%、后者 11.8%。
> 后者是 2026-12 外部评审给的 R14，现在两者分开算。

**制造输出侧的连通重建**是这里信息量最大的一步：Gerber 没有网络名，把版图的网络名贴上去，
就能问出"版图判为不同网络的铜，厂里是不是连成了一体"。实测 156 个连通体里
贴到网络的 68 个，**没有一个同时含两个网络**——与版图"0 短路"的结论一致。

**面积只报数不判定**——编辑器把覆铜导出成"区域填充 + 细光圈描边"（实测 7526 段、
平均段长 0.32 mm、总长 2445 mm，与 62 个覆铜区域周长 2576 mm 同量级），
那些描边在 IR 里没有对应物，硬比会得出"导出器漏了一半铜"的错误结论（详见 findings F24/F26）。

### 一条命令跑完所有案例（离线）

```bash
node bin/copperledger.js cases
node bin/copperledger.js cases -v     # 查看每条断言及其结果
```

`cases` 读取 9 个案例目录，再执行 1 项跨案例回归。断言总数见[事实表](docs/facts.md)。
除 `case6-sch` 直接读取合成工程 `project.epro2` 外，其余案例都附有 `ir.json`。
需要复核引擎判词的案例还附有 `drc.json`。整个流程无需启动 EDA 或下载额外工程。

### 现在就跑得起来的三个

```bash
# 1) 从正在打开的 EDA 会话导出 IR（工程内部单位 → 统一 mm）
node bin/copperledger.js ir --session <会话ID> --out ir.json

# 1b) 或者：不装编辑器，直接读工程导出包
node bin/copperledger.js import 工程.epro2 --out ir.json

# 2) DRC 报告的 clearance 字段并不是 mm —— 换算验证
node bin/copperledger.js units --drc 0.40157
#   → DRC 报告值 0.40157 → 0.1020 mm

# 3) 用四组实测数据反推 DRC 的基准单位
node bin/copperledger.js units --check
#   → 推断 0.254000 mm（期望 0.254），最大相对误差 1.4e-6
#   → PASS：DRC 报告值以 10 mil 为单位归一化
```

`ir` 的输出自带零丢失对拍：

```
零丢失对拍（引擎 getAll → IR）:
  ok   track  引擎 66     IR 66
  ok   via    引擎 2      IR 2
  ok   pad    引擎 504    IR 504
  ok   pour   引擎 1      IR 1
多边形缩放推断: mil→mm（bbox 比 1.10，尝试 mil→mm）
```

`conn` 从铜几何自己重算一遍连通性（不信任声明的网表）：

```
连通重建：PCB1（18 ms）
  图元      573（实化 573，未实化 0）
  连通体    481
  具名网络  101

  短路      0
  未连接网络 91
  悬空图元   0
  无名连通体 0
```

关键自检：**66 条走线全部落在多图元连通体内，solo 走线 0 条** ——
说明接触判定没有漏。最大连通体样本：`L_A` = 覆铜 1 + 焊盘 5 + 走线 5（覆铜连通生效）；
`$1N847` = 走线 6 + 过孔 2 + 焊盘 3（过孔跨层桥接生效）。

`verdict` 把每条判词判成"该不该信"，`regress` 再把两个版本 diff 开：

```
回归对照
  before  PCB1  判词 446  真实 4
  after   PCB1  判词 428  真实 0

  修好（真实违规消失）   4
  新增真实违规           0   ← 门禁看这一项
  判词未变               428
  分类改变               0

结论：PASS —— 没有新增真实违规
```

反方向（把一个干净状态改成有缺陷的状态）会得到 `新增 4` 与退出码 1。
**"修好了"和"没改坏"是两件事**——这个工具两件都证明。

`elec` 再补上 DRC 管不到的那一类：电源域之间的隔离。域划分与要求值是显式输入
（从网络名猜一次/二次侧会猜错，安规判错一次就是事故）：

```json
{
  "domains":   { "POWER": ["+5V", "VM", "VCC_3.3V"], "GND": ["GND"] },
  "isolation": [ { "between": ["POWER", "GND"], "requiredMm": 0.102 } ]
}
```

```
  ok   POWER ↔ GND   最近 0.1996 mm / 要求 0.102 mm
       最近铜间距 0.1996 mm ≥ 要求 0.102 mm
       @100.3732,-44.2112  层 1
```

结论分三态 + 一个"不知道"：`shorted`（两域铜已连通）/ `breach`（不足）/
`pass` / `unknown`（没给要求值——不当成通过）。

---

## 已实测的引擎行为

完整记录与复现步骤见 [docs/findings.md](docs/findings.md)。摘要：

| # | 事实 | 危害 |
|---|---|---|
| F1 | DRC 的 `clearance` 字段以 **0.254 mm（10 mil）** 为单位归一化，不是 mm | 照报告值改安全间距，实测整板违规从 300 涨到 **2828** |
| F2 | DRC 返回的对象 id 与图元 id 属**两套命名空间**，查不到 | 违规无法定位到具体图元 |
| F3 | 铺铜回退量与「安全间距 / Copper·Plane Zone」绑定在同一格 | 设成 0 → 铺铜灌满，未连接数 40 假降到 30（短路被藏起来） |
| F4 | 改规则或改铺铜参数后**必须重铺**，否则 DRC 数字不可信 | 同一工程：不重铺 319 条，重铺 300 条 |
| F6 | 142 条「覆铜-走线」删光铺铜后不变（历史实验，样本不在仓库） | 提示"判词不可直接采信"，但不作为可复现主张 |
| F7 | 「网表声明连通、铜上实际不连通」真实存在（已检出 7 例） | 首板点不亮的典型成因 |

> 这些结论基于**嘉立创 EDA 专业版 4.1.123**。版本变化可能失效，
> `units --check` 会自动报警。

---

## 验收表

完整版见 [docs/acceptance.md](docs/acceptance.md)。当前进度：

| 目标 | 状态 |
|---|---|
| 零依赖、零构建、clone 即跑 | ✅ |
| `node --test` 全绿（计数见 [docs/facts.md](docs/facts.md)，脚本生成） | ✅ |
| `selftest` 22 项全绿 | ✅ |
| 单位基准自检（残差 <1e-5） | ✅ |
| IR 导出 + 图元零丢失对拍 | ✅ 编辑器通道按引擎计数对拍 |
| 离线读工程导出包（不装编辑器） | ✅ 按客户端自带 `format validate` 对拍 |
| 连通重建 | ✅ 真实工程与受控案例，含断口机制和四层板跨层检查 |
| 外部语料（嘉立创、OSHWHub、KiCad demo 与 QA） | 87 个来源中 82 块可分析，5 份不适用。7358 个不依赖覆铜的网络中有 100 个分歧，详见[扫描范围](docs/datasets.md) |
| 判词归因（Case 3） | ✅ 2 处短路、2 处间距不足，另有 2 条判词保留待复核 |
| 与 KiCad 官方 DRC 逐对象对账 | [原生对照](docs/kicad-native.md)覆盖 63 份可比板，30 份仍有单方或未配对记录。另有 18 组受控走线测试及[历史复测](docs/recheck.md) |
| 历史实验 290 → 35/255 | ⛔ 样本不在仓库，不作为可复现主张 |
| 受控评测 `node tools/bench.mjs` | ✅ 7 条植入缺陷均命中，8 条负例均未误报。真实工程准确率待[独立标注](bench/README.md) |
| 回归对照（修好 4 / 新增 0 / 未变 428） | ✅ |
| 电气判词（域隔离 / 载流） | ✅ |
| 覆铜填充结果的反焊盘（洞）建模 | ✅ findings F22 |
| 单文件 HTML 报告 | ✅ |
| 制造对账（板框双向 / flash / 覆盖率 / 跨网连接） | ✅ findings F24 / F37 |
| 外部评审 15 条缺陷收口（0/15 可复现） | ✅ [`review-2026-12-closure.md`](docs/review-2026-12-closure.md) |

---

## 离线案例与预期结果

| 案例 | 内容 | 用途 |
|---|---|---|
| **Case 1** 四层驱动板（原始备份） | 573 图元（504 焊盘 / 66 走线 / 2 过孔 / 1 覆铜），引擎报 428 条 | 428 条判词 → 真实 0 条：判词条数 ≠ 缺陷条数 |
| **Case 2** 碳化硅大电流降压数控模块 | 真实工程导出包，221 器件 / 1324 走线 / 745 圆弧 / 287 过孔 / 48 覆铜；**纯离线读入** | 证明不装编辑器也能判定；发现该文档有 5 个板框轮廓（多板文档），并抓到 1 处 163 图元的真实桥接 |
| **Case 3** 受控实验板 | 在 Case 1 上植入走线矩阵，检查异网与同网接触 | 确认 4 条几何违规，另有 2 条判词无法唯一归因，保留 `unexplained` |
| **Case 4** PFC 电源工程 | 4 页原理图 + PCB，2448 图元；唯一带**真实 Gerber** 的案例 | 暴露并修正"把覆铜轮廓当填充铜"的建模错误；三源对账 + 覆盖率检查 |
| **Case 5** 机制夹具（合成） | 29 图元 / 15 网络，模拟不同断口和正常连接 | 区分走线断开、过孔未连、覆铜避让等原因 |
| **Case 6** 原理图与 PCB（合成） | 改名、引脚互换、漏件、匿名网 | 找到 PCB 缺少的 D1 和 3 处引脚网络分歧 |
| **Case 7** 前板受控植入 | 在真实工程中设置 12 项检查，部分几何位于板框外 | 检出 1 处短路、2 处间距不足，并识别过孔未连 |
| **Case 8** 电源分析器受控植入 | 在真实板的 IR 上设置跨域直连和载流不足 | 识别 HV 与 SGND 短接，CL_PWR 载流估算超限 |
| **Case 9** 四层板（合成） | 通孔、盲孔、内层断路、跨层无过孔 | 3 个未连接网络，分别归因为 1 处走线断口和 2 处缺过孔 |
| **跨案例回归** | 以 Case 3 为修复前、Case 1 为修复后 | 修好 4 条，新增 0 条，未变 428 条，短路从 2 处降至 0 处 |

案例说明见 [cases/README.md](cases/README.md)。

---

## 外部语料：87 个来源、82 块可判板，一条命令复现

自有板只有 4 块，不足以支撑任何关于"准不准"的说法。所以语料分四族跑，**同一套判定内核、同一张表**：

| 样本组 | 可分析板 | 图元 | 不依赖覆铜的网络 | 分歧 | 其中已布线网络 | 已布线网络分歧 |
|---|---:|---:|---:|---:|---:|---:|
| `jlc-official` | 6 | 101857 | 2131 | 16 | 1951 | 0 |
| `oshwhub-user` | 30 | 93040 | 2809 | 5 | 2603 | 1 |
| `kicad-demo` | 17 | 32480 | 1320 | 62 | 1153 | 1 |
| `kicad-qa` | 29 | 11139 | 1098 | 17 | 517 | 3 |
| 合计 | 82 | 238516 | 7358 | 100 | 6224 | 5 |

2026-12-26 的[全量扫描](datasets/scan-table.md)中，5 份不适用的样本未计入分母。
分歧表示几何连通重建和设计网表对同一网络给出了不同结果。未经逐项复核，不能将这些计数换算成准确率。
KiCad 封装旋转修正的历史对照见 [F65](docs/findings.md)。

最硬的一条：官方 6 层主板（H610，44550 图元、5052 焊盘、6646 过孔）里
**859 个"不依赖覆铜"的网络，几何连通重建与设计者网表 100% 一致**。

> 但这块板的焊盘**只读到 5052 / 声明 6529（覆盖率 77.4%）**：604 个器件没有 `Footprint` 属性，
> 它们的焊盘整批没进 IR（F61）。所以这句 100% 覆盖的是已进 IR 的焊盘子集。
> 36 块可分析的 .epro2 板中有 21 块焊盘覆盖不全。逐板覆盖率见[扫描表](datasets/scan-table.md)。

换板子立刻抓出七个缺陷（[docs/findings.md](docs/findings.md) F46–F60），六个已修并加了防回归测试：
板框画在板框层的普通 POLY 被整块丢掉、铜层 POLY 从没建模、
**KiCad 2026 换的 `(transform …)` 器件位置写法让整块板焊盘坐标全成 NaN**、
一块坏板把整轮扫描打停、文档 uuid 重复把整板焊盘吃成 0、
以及**两个读不懂的路径记号（`CARC`/`CIRCLE`）静默吃掉圆形铜、202 个禁布区和一整块板框**。
剩下一个如实记为不支持：eprj3 目录索引。

```bash
node tools/fetch-datasets.mjs                      # 按 manifest 下载 + 校验 sha256（87 个来源）
node tools/dataset-scan.mjs --family jlc-official  # 只跑官方语料，出表
node tools/path-tokens.mjs                          # 记号覆盖门禁：有没有路径被静默丢弃
```

口径、局限与逐板数据：[docs/datasets.md](docs/datasets.md)。

---

## 关键设计决策

| 决策 | 理由 |
|---|---|
| **零运行时依赖** | 评委不需要 `npm install`、不需要网络 |
| **纯 ESM，零构建** | 没有构建步骤，`node bin/copperledger.js` 直接可用 |
| **全流程只读** | 首版不向工程写回任何修改，消除误改风险 |
| **两条真相入口，一个 IR** | 编辑器通道（`ir`）与离线通道（`import`）产出同一种 IR，下游完全不知道数据从哪来 |
| **判定只引用 `uid`** | DRC 的对象 id 不可查（F2），必须自己生成稳定序号 |
| **短路/接触/包含统一为"净间距 ≤ 0"** | 同一套数值比较，减少分支与漏判 |
| **不敢猜的量用不变量反推** | 圆弧旋向、器件旋转、镜像轴都有打分表与实验记录（F20），而不是写死一个"看图示"的约定 |

详见 [docs/design.md](docs/design.md)。

---

## 局限（先说清楚）

1. **DRC 通道的召回率上界 = 引擎 DRC 的召回率**。它裁决判词，不替代发现；离线通道没有 DRC，只做几何/连通/电气。
2. 不判断电路拓扑选型是否正确。
3. 不做电-热-EMI 场仿真；载流为 IPC-2221 公式的工程近似。
4. 电气判词只覆盖**同层铜的二维净间距**与跨域连通、载流三类；**域怎么划、要求多少距离由配置声明**，
   也不做爬电路径/槽孔/三维电气间隙——那需要完整安规建模，本版不声称做到。
5. 泪滴、槽孔填充、无 POURED 结果的覆铜本版不建模，数量在导入报告里如实列出。
6. 覆铜区域之间的间距只比外壳、忽略洞，可能低估；该口径写进 `conn` 与 `elec` 的 assumptions。
7. **对象关联有边界**：引擎对象 id 与图元 id 是两套命名空间（F2）。同一坐标邻域里若有多对图元
   都能解释一条判词且分类不一致，结论是 `unexplained`——不裁定、也不豁免。
8. `units --check` 是**固定样本的换算回归**，不做实时测量，因此不能替代版本漂移报警。
9. 内层 Gerber `.G<n> → 14+n` 依据编辑器约定，**没有内层板样本实测**。
10. 覆盖率是下界估计（0.2 mm 采样 + 0.02 mm 容差），不是解析证明。

---

## 目录结构

```
bin/copperledger.js      命令行入口（无 shebang 依赖问题，纯 ESM）
src/geom/                几何原语：向量、距离、多边形、均匀网格索引
src/ir/                  IR 定义、单位归一化、工程导出包读取（zip + 记录流 + PCB 实例化）、输入校验辅助
src/verdict/             连通重建、判词归因、回归对照、电气、载流、输入契约（inputs.js）
src/gerber/              RS-274X 解析、面积、转图元、连通、覆盖率、对账
src/report/              单文件 HTML 报告 + 静态站点（style/报告页/站点页共用一套 CSS 与配色）
src/web/                 本地判词工作台：视图模型（model.js）+ 零依赖 HTTP 服务 + 前端三件套
src/cli/                 命令分发与 selftest
test/                    node:test 单元测试（零测试框架依赖）
test/fixtures/           合成 .epro2 夹具（1 KB，端到端覆盖离线通道）
test/review-2026-12.test.js  外部评审 15 项缺陷的**反向**回归（改回去就红）
tools/                   夹具生成器、字数校验、事实表生成（facts.mjs）、受控评测（bench.mjs）
docs/                    usage（操作手册）/ findings（实证 F1–F40）/ design / acceptance / roadmap / submission / facts（生成）
cases/                   离线案例、期望值和跨案例回归配置
site/                    由 `copperledger site` 生成的静态网页（可直接双击打开）
bench/                   受控标注集（labels-controlled.jsonl + 评测口径）
```

---

## 开发进度

见 [docs/roadmap.md](docs/roadmap.md)。每周结束都有一个能被评委跑起来的产物。

## 许可

MIT。实证结论与设计思路欢迎任何人复用与反驳——推翻 F1/F6 也算贡献。
