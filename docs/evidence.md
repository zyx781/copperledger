# 数字 → 命令对照表（评委验数用）

> `docs/summary-2000.md` 里出现的每个数字，都能用下面某一条命令在当前仓库里复现。
> 全部命令**不需要装 EDA、不需要网络、不需要 npm install**，只需要 Node ≥ 20。
>
> 约定：一律在仓库根目录执行；`node bin/copperledger.js` 可简写为 `cl`。
> 计数类数字不在这里手写：见 [`facts.md`](facts.md)（由 `tools/facts.mjs` 生成）。

---

## 0. 三十秒验证路径

```bash
node --test                        # 全部单元测试（含 2026-12 评审 15 项的反向回归）
node bin/copperledger.js selftest  # 几何/单位自检
node bin/copperledger.js cases     # 全部案例与断言，全部离线
node tools/facts.mjs --check       # 文档里的数字是否与实测一致
```

四条都通过，说明工具本体与文档是对得上的。下面才是具体数字。

---

## 1. 「428 条判词 / 427 未连接 / 1 网表不一致 / 真实违规 0」

```bash
node bin/copperledger.js verdict cases/case1-driver/ir.json --drc cases/case1-driver/drc.json
```

```
引擎判词 428 条（totalCount 428，状态 failed）
  real-short 0   real-clearance 0   same-net-contact 0   engine-noise 0   unexplained 0
  connectivity 427   netlist-mismatch 1
真实违规（需处理） 0
```

> 输入不合格时这条命令会退出 **2**（不是 0）。想验这一点：
> `echo {} > /tmp/x.json; cl verdict cases/case1-driver/ir.json --drc /tmp/x.json` → 退出码 2，报文说明"这是输入错误"。

## 2. 「clearance 0.40157 → 0.102 mm」与「基准 10 mil，残差 1.4e-6」

```bash
node bin/copperledger.js units --drc 0.40157
# → DRC 报告值 0.40157 → 0.102 mm

node bin/copperledger.js units --check
# → 换算回归自检（固定样本，不做实时测量）：推断 0.254000365 mm（期望 0.254），最大相对误差 0.000001437
```

> 自检的边界写在输出里：它比对四组**硬编码样本**，证明"换算口径没变"，**不读当前客户端版本**，
> 因此不能兑现"版本变化自动报警"（评审意见，见 `docs/findings.md` F39 与 acceptance M8）。

## 3. 「修好 4 / 新增 0 / 判词未变 428 → PASS（判词 + 连通两个通道）」

```bash
cl verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --out out/v-before.json
cl verdict cases/case1-driver/ir.json --drc cases/case1-driver/drc.json --out out/v-after.json
cl conn cases/case3-seeded/ir.json --out out/c-before.json
cl conn cases/case1-driver/ir.json --out out/c-after.json
cl regress --before out/v-before.json --after out/v-after.json \
           --conn-before out/c-before.json --conn-after out/c-after.json --fail-on introduced
```

```
before 判词 446  真实 4
after  判词 428  真实 0
修好 4 / 新增真实违规 0 / 判词未变 428 / 分类改变 0
连通性变化: 短路 2 → 0、未连接网络 91 → 91、悬空图元 8 → 0
通道范围：判词 + 连通
结论：PASS；稳定摘要（去掉时间戳）8d7656487beff375
```

门禁语义（R03/R04 之后）——下面四种都会 FAIL：

```bash
# ① 输入不是 verdict 报告
cl regress --before cases/case1-driver/drc.json --after out/v-after.json      # → 退出 2
# ② 要求连通通道却没给
cl regress --before out/v-before.json --after out/v-after.json --require-conn # → INCOMPLETE（退出 2）
# ③ 同一条判词由 unexplained 变成 real-short（漏判被揭开）→ FAIL
# ④ 连通短路 0→1 → FAIL
```

## 4. 「PFC 板 73 连通体 / 0 短路 / 2 未连接」「碳化硅模块 177 / 1 / 15 / 0」

```bash
node bin/copperledger.js conn cases/case4-pfc/ir.json
node bin/copperledger.js conn cases/case2-sic/ir.json
```

## 5. 「三源对账：1915 = 1915、1718 = 1718，板框 120.00×145.00 mm，覆盖率 100%」

```bash
node bin/copperledger.js reconcile cases/case4-pfc/ir.json --gerber cases/case4-pfc/gerber.zip
```

`gerber.zip` 是编辑器"一键导出 PCB 制版文件"的原包（204 KB），已随仓库提供。

三项硬约束（R11/R14 之后新增或加强）：

- **板框双向**：`120.00×145.00mm @0.0,0.0` vs 同一尺寸，Δ宽 0 Δ高 0，原点偏移 0.000 mm
- **覆盖率**：2393 个有网络的图元 / 54083 个采样点，层 1 与层 2 都是 **100%**，覆盖不足 0 个
- 想验"重叠 ≠ 覆盖"：把顶层铜换成一条短走线（见 `test/review-2026-12.test.js` 的 R14），
  覆盖率掉到 11.8%，对账立刻 mismatch。

## 5b. 「制造输出侧：2393 / 2393 配上，156 个连通体里没有一个是跨网的」

同一条命令的后半段输出：

```
制造输出侧连通重建（Gerber 里没有网络名，网络是从版图贴上去的）:
  Gerber   图元 16042，铜层 1/2，贯通连接 1718，连通体 156
  版图     连通体 73，短路 0
  贴合     有网络的图元 2393，配上 2393，配不上 0（按 F15 排除覆铜轮廓 31 个）
  制造输出里同时含多个网络的连通体：0
```

> ⚠️ 别把「版图 73 vs Gerber 156 个连通体」当成差异：版图覆铜按"只与同网合并"处理，
> 会把大片同网铜并成一体（findings F26）。这一项只比"有没有跨网连接"，不比条数。

## 6. 「200V 一次侧 0.3513 / 0.3082 mm，PGND 与 CTRL 之间 0.3492 mm」

```bash
node bin/copperledger.js elec cases/case2-sic/ir.json --config cases/case2-sic/elec.json
```

⚠️ 这里的**要求值**（1.0 mm、0.152 mm）由 `elec.json` 显式声明：1.0 mm 是本案例声明的
工程取值，0.152 mm 来自这块板自己的规则矩阵（5.9843 mil）。工具不代替安规标准。
报告的 `metric` 字段写的是 `copper-clearance-2d`——**同层铜的二维净间距**，不是完整电气间隙。

## 7. 「受控实验：4 条应检出的全命中，3 条不应报的一条没报」

```bash
node bin/copperledger.js cases -v                        # 看 case3-seeded 的 mustFind / mustNotReport 逐条
node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json
```

`mustNotReport` 现在**真的去报告里找**（R15）。想验"负向断言会失败"：

```bash
# 把一条确实被检出的违规写进禁止列表，cases 必须退出 1
node --test test/review-2026-12.test.js   # 里面的 R15 / R15b 就是这个变异测试
```

## 8. 「碳化硅模块 221 器件 / 1324 走线 / 745 段圆弧 / 287 过孔 / 48 覆铜 / 118 网络 / 4302 图元」

```bash
node bin/copperledger.js conn cases/case2-sic/ir.json --full   # 摘要里带图元构成
```

⚠️ 「8 块 PCB 的完整盘点」需要你手里那份 `.epro2`（仓库里没有这份私有工程）：

```bash
node bin/copperledger.js import 你的工程.epro2 --all
```

盘点表里 `轮廓` 一列是"这份 PCB 文档里有几条 BOARD_OUTLINE"：最大那块板有 **5** 条
（1 块主板 160×96mm + 4 块附板），`板外` 一列因此是 **0**——多板文档里不同板之间不连通是正常的
（findings F27 更正了早先"34 个板框外焊盘"的错误结论）。

那份工程是设计者私有资料，**不进仓库**；仓库里给的是它导出的 `cases/case2-sic/ir.json`
（几何与网络，不含器件型号库）。除了这条，上表所有数字都只需仓库内文件。

## 9. 「单文件 HTML 报告」

```bash
node bin/copperledger.js report cases/case2-sic/ir.json --out out/report.html
# 打开 out/report.html：板图 + 判词标记（红=真实 灰=可豁免 黄=未裁定 蓝=未连接）
```

## 9b. 离线通道端到端（1 KB 合成夹具，不含真实工程内容）

```bash
node tools/make-fixture-epro2.mjs                       # 重新生成 test/fixtures/mini.epro2
node bin/copperledger.js import test/fixtures/mini.epro2 --out out/mini.json
node bin/copperledger.js conn out/mini.json
```

预期：焊盘落点 (10.16,15.24)/(15.24,15.24)、覆铜 1 块 2 片（外壳+洞）、
**2 个连通体 / 0 短路 / 0 未连接 / 0 悬空**——net B 的焊盘与整条走线都在 net A 覆铜的洞里。

> R07 之后这条预期变严格了：覆铜是**填充结果**，按真实铜参与连通。
> 夹具里如果让 net B 的走线从洞里穿出去（早期版本就是），那就是一条真短路——
> 所以夹具本身也改成了几何自洽的版本（见 `tools/make-fixture-epro2.mjs` 顶部说明）。

## 9c. 工作台浏览器冒烟（24 项，需要本机有 Chrome/Edge）

```bash
node tools/ui-probe.mjs           # 自起临时服务（随机端口），跑完自动关
node tools/ui-probe.mjs --json    # 机器读
```

预期：`24/24 通过`。覆盖：首屏载入、按目录逐项核对案例、控制台无异常、KPI、点行→证据面板、搜索、类别筛选、断口页、
断言页、对照 PASS 与跳转、导出按钮、键盘缩放、**16 个自定义焊盘在三种缩放状态下的像素探针**、
无 DRC 案例不伪造判词、关掉 Top 层后标记清零、**上传两版对照（PASS + 跳转）**。

没有浏览器时**退出 2** 并打印"未检查"——与 `kicad-drc.mjs` 同一规则：没跑不等于通过。

## 9d. 工作台性能基线

```bash
node tools/ui-bench.mjs --md docs/perf.md   # 需要本机有 Chrome/Edge；没有则退出 2
```

实测（2026-12-11，本机）：case2 4302 图元 fit+重绘 P95 **2.3 ms**；
合成 10 万图元单帧 P95 **45.8 ms**；首屏 1.6–1.8 s（其中案例库断言约 1.3 s）。
完整表格与口径见 [`perf.md`](perf.md)。

## 12. 「原理图 1060 个位号 = PCB 1060 个器件实例」（F76）

```bash
node bin/copperledger.js schematic test/fixtures/mini.epro2     # 夹具：R1 ↔ R1，退出 0
node bin/copperledger.js schematic datasets/cache/jlc-h610.epro2  # 真实工程（语料按 manifest 下载）
```

夹具预期：`1 页 / 1 条位号记录（去重 1；另有 1 个电源符号无位号）`、`结论 一致`。
H610 预期：`34 页 / 1094 条位号记录（去重 1060）`、`结论 一致`，并给一条
`warn: … 4 个位号出现在多个单元（多单元符号，属正常…）`；
引脚编号一行是 `一致（比较 384 个器件，跳过 595 个无编号焊盘的）`（F77）；
引脚网络一行是 `一致（比较 885 个引脚；未命名 526、悬空 52、网名冲突 0）`（F78）；
网络划分一行是 `一致（比较 1098 个引脚；原理图 432 个网络 ↔ PCB 432 个网络）`，
下一行 `原理图网络 495 个命名网络（其中跨页 70 个）、匿名连通体 261 个；未命名引脚 526（含 106 个接在悬空线上）`
（F79 网名项目级、F80 匿名网按划分核对）。

多板工程按位号命中率选板（F81），认不出就降级：`jlc-esp32s31`（2 块，命中 291/292）会认板并报出
`引脚网络 不一致 108 个`，同屏给出"63 组改名配对、57/60 一边倒"的形状（F83）；
`jlc-ra6e2`（4 块板位号完全相同）与 `oshwhub-b1`（27 块，最高 107/145）预期四条链路 `未裁定`、退出 2。
esp32s31 的划分层另给 `分裂归因：同一铜网两个网名 52、网名+匿名体 0、全匿名 0`（F85）。

## 11. 「规则要求 0.254 = 铺铜回退 0.254」（F3 / F11）

```bash
node bin/copperledger.js rules cases/case3-seeded/drc.json
node bin/copperledger.js rules cases/case4-pfc/drc.json
```

预期：两者都报 `铺铜回退量 0.254 mm`、`自洽区间 [0.253, 0.255]`、`结论 自洽`；
case4 另有一条 `warn: 铺铜回退量不唯一：0 mm / 0.254 mm`（如实报，不取平均）。

把要求值改成 0 / 0.2 / 0.3 会分别得到 `unsafe` / `unsafe` / `false-positive`，
这三组对照由 `test/rules.test.js` 固化（`node --test test/rules.test.js`）。

---

## 13. 「内层 Gerber 的 `.G1` 就是 IR 的第 15 层」——真实导出（F108）

需要一块**有内层**并且能在本机导出的板。语料里官方 X86-PC 是 4 层（`datasets/cache/official/X86-PC-eprj3.zip`）：

```bash
# 1) 展开成文件夹型工程（zip 里就是 .eprj3 + pcb/ + sch/）
node -e "…"   # 或任意解压工具；展开到 datasets/cache/official/x86-unzipped/
# 2) 让编辑器真实导一次 Gerber
node tools/engine-gerber.mjs --project datasets/cache/official/x86-unzipped/X86-PC-eprj3.eprj3 \
     --out datasets/cache/gerber/x86
# 3) 三源对账
node bin/copperledger.js reconcile datasets/engine-drc/jlc-x86.ir.json --gerber datasets/cache/gerber/x86
```

预期（第 2 步）：铜层四个，`Gerber_TopLayer.GTL → 1`、`Gerber_BottomLayer.GBL → 2`、
**`Gerber_InnerLayer1.G1 → 15`、`Gerber_InnerLayer2.G2 → 16`**（14 + k，不是 13 + k）。

预期（第 3 步）：四个铜层的"覆铜填充面积 ↔ Gerber region"比 **0.9993 / 0.9993 / 1.0006 / 1.0004**
（层的面积各不相同：12.9k / 20.9k / 31.2k / 32.0k mm²，错位一格不可能落在 ±1% 内）；
"Gerber 铜落在 IR 铜范围内"四层全 ok（Gerber 按导出原点、IR 按板内坐标，整体平移 43 mm 时按平移比较）。
仍会 FAIL 的是 `焊盘+过孔 ↔ Gerber flash`（这块板用了 6 种本版不支持的光圈宏）——如实留着，不算"通过"。

---

## 14. 「登录模式（ONLINE）也能跑引擎 DRC」（F109 / F110 / F111）

```bash
# 先在客户端 GUI 里建一个临时工程（用完只能回 GUI 删），拿到它的 uuid
node tools/engine-drc.mjs datasets/cache/oshwhub-b12.epro2 \
     --out out/online/b12.drc.json --online --project <临时工程uuid> \
     --stage C:/Users/<你>/Documents/LCEDA-Pro/projects [--pcb <板名>]
```

预期：`4 条 / Safe Spacing 4`——与离线通道（`datasets/engine-drc/oshwhub-b12.drc.json`）逐类相等。
`oshwhub-b4` 5=5（含 `Netlist Error 1`）、`oshwhub-b10` 0=0。

**连通/网表类在导入的板上不可判（F111）**：`jlc-full-objects` 离线 21 条、在线 4 条，差的 17 条全是
`No Connection`/`Netlist Error`；离线那 16 条有独立佐证
（`node bin/copperledger.js conn datasets/engine-drc/jlc-full-objects.ir.json` → 5 个网络 / **3 个未连接网络**），
在线那 0 条与"没查"不可区分。工具会把 `connectivityComparable=false` 写进 JSON 并打印提示。

## 15. 「在线 0 条 No Connection 到底是没查还是都连上了」——网表指纹（F115）

```bash
# 离线通道：导入成本地工程再读（约 75 s，其中 60 s 是 JLCEDA_PRO 格式自己的超时）
node tools/engine-netlist.mjs datasets/cache/jlc-full-objects.epro2 \
     --ir datasets/engine-drc/jlc-full-objects.ir.json --out out/netlist-offline.json
# 在线通道：导入到已有云工程（同 --online 的约束；工程里板多时用 --pcb 点名）
node tools/engine-netlist.mjs datasets/cache/jlc-full-objects.epro2 \
     --online --project <云工程UUID> --stage C:/Users/<你>/Documents/LCEDA-Pro/projects \
     --pcb CBB_TEST --out out/netlist-online.json
```

预期读数（两条通道一致）：`getAllNetName()` = **0**、`getNetlist('Protel2')` = **20 字符 / 1 非空行**
（只有 `PROTEL NETLIST 2.0` 表头，sha1 `3ef75b0a2874…`）。
**对照板**（同一云工程里的 `PCB_Caven_3.14`）= 72 个网络名 / 49236 字符——API 是好的，"空"是真空。

结论：在线通道在导入板上**查不了也补不了**（源网表取不到，`setNetlist` 没有输入），
所以 `jlc-full-objects` 的连通类判词只认离线通道那一次读数 + `copperledger conn` 重建；
几何类判词仍然两边都能对账（F110）。
副作用事实：`pcb_Net.getNetlist('JLCEDA_PRO')` 在 4.1.123 上对所有板都 ≥60 s 不返回，指纹必须用 `Protel2`。

## 16. 连通类"可不可比"是随结果落盘的字段，不是注释（F116）

`tools/engine-drc.mjs --online` 现在会在 DRC 之后**同一个会话**里读一次网表指纹，并按三态判定：

| 三态 | 读数 | 可比 |
|---|---|---|
| `bound` | 网络名 > 0 且网表 ≥2 个非空行 | ✅（此时 `No Connection`=0 是"查过且都连上"） |
| `empty` | 0 个网络名且只有表头 | ❌（0 条 = 没查） |
| `partial` | 读数矛盾或缺失 | ❌（不下结论） |

实测（同一云工程）：`PCB_Caven_3.14` → `bound`（72 网络 / 3222 行）；
`CBB_TEST_4`（导入板）→ `empty`，而它同时报了 1 条 `Netlist Error` —— 旧判据
（`noConn > 0 || netErr > 0`）会把它判成"可比"，这正是最不可比的场景。
判据本体 `src/eda/netlist-fingerprint.js` 有 6 项测试（含 `Number(null) === 0` 的坑）。

### 原理图侧也当不了尺子（F117）

```bash
node bin/copperledger.js schematic datasets/cache/jlc-full-objects.epro2   # 离线，不需要客户端
```

预期：`PCB 4 个器件实例` / `原理图 18 条位号（9 页）` / `最高命中 2/18 —— 不够确定，四条链路一律降级` /
`原理图网络 0 个命名网络、匿名连通体 33`。
所以这块板的原理图与 PCB 不是同一套设计，连通类判词**既没有引擎网表可对，也没有原理图网表可对**——
唯一读数是离线引擎那 21 条 + `conn` 自建重建（F111）。

### 17. 热焊盘普查：13 个孤立焊盘，两套独立几何代码同结论（F119）

```bash
node tools/thermal-census.mjs --dir datasets/engine-drc --top 0 --cross-conn
node tools/thermal-census.mjs datasets/engine-drc/jlc-h610.ir.json --top 5    # 单块 0.5 s
node tools/thermal-census.mjs cases/case5-mech/ir.json --cross-conn           # 夹具：环在、0 辐条、孤立
```

预期（2026-12-14 实测，37 个 IR 文件约 3 分钟）：

| 读数 | 值 |
|---|---|
| 板 / 有覆铜几何 | 37 / **35**（`jlc-reuseblock-a3967` 空板、`jlc-viewer-fulltest` 无覆铜：不是没问题，是没东西可查） |
| 环状同网洞 = 候选 | **79** |
| 环采样结论 | `none` 61 / `insufficient` 18 / `ok` **0** |
| 径向连续性复核后 | ≥1 根真辐条 **9** / 0 根 **70**（别处连着 57、哪儿都没连 **13**） |
| 第二把尺子（连通重建） | 13/13 **孤立**（`size = 1`），无一在最大连通体里 |

两条必须跟着数字一起读的边界：

1. **单半径采样会误报辐条**：b1 的 `e765/e16` 在环半径上数出 2 根（覆盖 86°），
   沿径向走 16 步没有一步贴到焊盘 —— 那段铜是覆铜边界凸起。所以现在每段角弧都要径向全通才算一根。
2. **候选口径排除了正常热焊盘**：合格的四辐条会把洞切成 4 段弧，顶点半径比超过 1.6 → 进不了候选。
   因此"0 个 `ok`"是口径产物，**不能**读成"语料里的热焊盘都不合格"。

### 18. KiCad 两族的口径复核（2026-12-14 复跑，与 F54/F63 的记录一致）

```bash
node tools/dataset-scan.mjs --family kicad-demo --json out/scan-kicad-demo.json
node tools/dataset-scan.mjs --family kicad-qa   --json out/scan-kicad-qa.json
node tools/attribute-splits.mjs --family kicad-demo --json out/attr-kicad-demo.json
node tools/attribute-splits.mjs --family kicad-qa   --json out/attr-kicad-qa.json
```

| 读数 | `kicad-demo` | `kicad-qa` |
|---|---|---|
| manifest 登记 | 18 | 32 |
| 真扫到（有图元） | **17** | **29** |
| `notApplicable`（0 图元，**不记成通过**） | 1（`constraints`，37478 B） | 3（`issue25650` 2209 B、`sliver` 3122 B、`reference-images-load-save`） |
| 纯走线网络 / 分歧 | 694 / **56** → 91.9% | 1029 / **12** → 98.8% |
| 分歧归因 | `not-routed` 56 | `not-routed` 8 + `missing-via` 3 + `pad-unreached` 1 |

这两行 91.9% / 98.8% 与 F63 记录的窄口径（56/694、12/1029）**逐位一致**，宽口径 55.2% / 80.5%
（218/487、189/968）是另一个分母，两组数不能混着引用。
另外：本机没有 `kicad-cli`，所以 `tools/kicad-drc.mjs` 这条第二把尺子在本机是**退出 2 = 没检查**，
不是"通过"（F66 的约定）。




---

## 10. 「自检 / 单元测试 / 案例断言」的计数

不手写，直接看脚本生成的事实表：

```bash
node tools/facts.mjs --check    # 一致则输出当前计数；漂移则退出 1
cat docs/facts.md               # 表格形式
```

---

## 版本绑定

以上数字全部在 **嘉立创EDA专业版 4.1.123.e61f456f / Node 24.21 / Windows** 上实测。
`units --check` 只做换算回归（固定样本），**不检测客户端版本漂移**；
真正的漂移检测需要重新采集样本，见 `docs/roadmap.md`。