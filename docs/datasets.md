# 外部板卡语料（用别人的板子检验自己）

> 起因：自有板只有 4 块。四块板能证明"这套判定在这四块板上说得通"，不能证明"它在真实世界里成立"。
> 现在这份语料是：**57 块登记板 / 52 块可判板 / 145349 个图元 / 76.1 MB / 一条命令复现**。
> 板文件不进仓库（体积 + 许可证），只把 URL 与 sha256 钉在 `datasets/manifest.json`；
> 全量结果在 `datasets/scan-report.json` 与 `datasets/scan-table.md`。

---

## 0. 三个 family，三种证据

| family | 输入 | 通道 | 板数（可判） | 它证明什么 |
|---|---|---|---|---|
| **`jlc-official`** | 嘉立创EDA 官方仓库自带 **epro2 离线导出包**（`easyeda/easyeda-viewer/samples/`） | **原生**，没有格式转换 | 7（6） | 我们解析**自己的格式**是不是真的对 |
| `kicad-demo` | KiCad 官方 demo `.kicad_pcb` | 转换（`src/ir/kicadpcb.js`） | 18（17） | 第二条路（外部格式）会不会抖 |
| `kicad-qa` | KiCad 官方 **QA 数据**（`qa/data/pcbnew`） | 转换（同上） | 32（29） | 边角语义：KiCad 自己的回归测试板 |

三族跑的是**同一套**判定内核、同一张表、同一个判据（见 §4）。数字可以并排看，但**不能相加**——
它们回答的是不同问题（见 §4.3）。

数量本身不是目的。**扩量唯一有意义的地方是：新语料能不能打出旧语料打不出的错。**
这一轮打出了两条（F50/F51），都是"以前根本不可能发现"的类型——详见 §2。

---

## 1. 语料清单

### 1.1 嘉立创EDA 官方样本（`jlc-official`，原生通道）

| id | 板 | 铜层 | 图元 | 文件 |
|---|---|---|---|---|
| `jlc-x86` | X86 电脑主板 | 4 | 48910 | `X86-PC.epro2`（27.0 MB） |
| `jlc-h610` | 电脑主板 H610 完整版 | 6 | 44550 | `H610.epro2`（7.0 MB） |
| `jlc-esp32s31` | 立创·Candis ESP32-S31 开发板 | 6 | 5619 | `ESP32S31.epro2`（2.1 MB） |
| `jlc-ra6e2` | RA6E2 开发板（含 232 个泪滴） | 2 | 2361 | `RA6E2.epro2`（1.4 MB） |
| `jlc-full-objects` | 官方"全类型测试工程" | 4 | 185 | `full-objects.epro2`（1.1 MB） |
| `jlc-viewer-fulltest` | 官方 viewer 全项测试工程 | 4 | 184 | `viewer_fulltest.epro2`（0.9 MB） |
| `jlc-reuseblock-a3967` | 复用模块工程（包里没有 PCB 文档） | – | 0 | `ReuseBlock_A3967.epro2`（0.3 MB） |

- 来源 `github.com/easyeda/easyeda-viewer`（Apache-2.0）。
- 这就是专业版"导出工程"产出的那种文件；评委会问的"你们读得懂我们的工程吗"，答案在这张表里。
- `jlc-reuseblock-a3967` 是**故意留在表里的反例**：包里没有 PCB 文档 → 解析结果 0 图元。
  扫描表把它记成"不适用"，**不记成通过**。

### 1.2 KiCad 官方 demo（`kicad-demo`，转换通道）

原有 10 块（ecc83 ×2 / pic_programmer / interf_u / complex_hierarchy / sonde xilinx /
coldfire / stickhub / multichannel / video）+ 本轮新增 8 块：

| 新增 | 特点 |
|---|---|
`cm5_minima` | 6 层、3.4 MB，CM5 载板 |
`multichannel_mixer-unrouted` | 同一块混音器的**未布线版**——天然对照 |
`openair-max` | 4 层、2.4 MB |
`royalblue54L_feather` | **8 层**，本语料层数最多 |
`royalblue54L-nfc-antenna` | 纯天线板（164 图元、1 个连通体） |
`tinytapeout-demo` | 4 层、4.5 MB，教学芯片 demo |
`microwave` | 8 图元极小板（用来验证"极小输入不崩"） |
`constraints` | 只有约束定义、没有铜 → 记"不适用" |

**明确排除的 2 块**：`jetson-agx-thor-baseboard`（80.9 MB）与 `vme-wren`（66.4 MB）。
理由不是"太大不想跑"，而是单块解析 + 连通 + 间距扫描的时长会超过整轮其余 55 块之和；
排除写在 `tools/pick-corpus.mjs` 的规则里（>10 MB 排除并逐块打印），不是手工挑掉的。

### 1.3 KiCad QA 数据（`kicad-qa`，转换通道）

`qa/data/pcbnew` 共 356 块 ≥2 KB 的板。抽样规则写死在 `tools/pick-corpus.mjs`：

- 按文件大小分 4 层（<20 KB / 20–60 KB / 60–200 KB / ≥200 KB），**每层等距抽样**（按索引均匀取，不挑好看的）；
- 小于 2 KB 的占位文件排除（KiCad QA 里真有 29 字节的 fakeboard）；
- 已经在本仓库 manifest 里的不重复加。

这族板子是 KiCad 自己的回归测试板，专门覆盖边角语义：`keepout-disallow`（禁布区）、
`teardrop-arc-anchor`（泪滴）、`net-chains-*`（网络链）、`sliver`、`npth-mask-bridge`、
`odbpp-pad-backdrill`（背钻）、`bad-triangulation-case`……**F50 就是这么来的**。

---

## 2. 语料抓出的缺陷（这才是它最大的价值）

"跑通 52 块板"没有信息量。有信息量的是：**换板子之后我们错在哪。**

| # | 缺陷 | 后果 | 现状 |
|---|---|---|---|
| F46 | 板框画成"板框层上的普通 POLY（`polyType: NORMAL`）"时被整块丢掉 | 板框变 `null`：面积 0、包围盒 n/a、"板框外"统计全部不成立 | **已修** + 测试 |
| F47 | 铜层上的 `POLY`（带 `netName`）从没被建模 | "0 短路 / 100% 一致"只覆盖被建模的那部分铜 | **已修** + 测试 |
| F48 | 禁布区/约束区（`REGION`，`PROHIBIT`/`CONSTRAINT`）完全没建模 | 无法判断铜是否侵入禁布区 | **未实现**，`geom.keepout = unsupported` |
| F49 | `.eprj3`（V3 新离线格式）当记录流读 → 0 份文档 | 看起来像"解析成功、板上没东西" | **partial**：目录里的 `pcb/*.epcb2` 能读，缺目录索引 |
| **F50** | **KiCad 2026 起器件位置写成 `(transform (translate …))`，我们只认 `(at …)`** | **整块板每个焊盘坐标都是 NaN**，连通/一致率全盘失真且不报错（命中 10 块板，最多 532 个焊盘） | **已修** + 测试 |
| **F51** | 一块板的坏几何把整轮 57 块板的扫描打停 | 崩在第一块，前面跑完的结果一个字都没留下 | **已修** + 测试（单块失败隔离） |

F50 的细节值得单说：它不是"某类焊盘没支持"，而是**坐标系换了**。
`undefined + 数 = NaN`，NaN 一路静默流进连通重建与一致率——**不报错、不告警，结论全错**。
这正是"样本够了才发现"的典型：18 块旧语料里没有一块用新写法。
修完后 `tools/probe-nan.mjs` 复扫全部 57 块 → 0 个非有限包围盒。

另外：**同一块板的两种官方分发方式给出同一个 IR**（F49 附带证据）：

| 输入 | 图元 | 走线 | 过孔 | 覆铜 | 焊盘 | 网络 |
|---|---|---|---|---|---|---|
| `X86-PC.epro2`（zip 打包 27 MB） | 48910 | 37634 | 4542 | 246 | 6488 | 1104 |
| `pcb/PCB.epcb2`（eprj3 目录 38.9 MB） | 48910 | 37634 | 4542 | 246 | 6488 | 1104 |

---

## 3. 扫描结果（2026-12-09，本机实测；全量见 `datasets/scan-table.md`）

### 3.1 官方原生通道（`jlc-official`）

```
board                  层   图元     连接体  短路   断网   网表一致   接触对  解析ms  扫描ms
jlc-x86                4   48910   1890    5     32    98.9%    127    4314    12392
jlc-h610               6   44550   2180    9     13    100.0%   90     2386    48271
jlc-esp32s31           6   5619    257     21    24     91.2%   40     173     1807
jlc-ra6e2              2   2361    51      2     4      97.7%   6      44      231
jlc-full-objects       4   185     78      0     3     100.0%   0      15      0
jlc-viewer-fulltest    4   184     78      0     3     100.0%   0      10      1
jlc-reuseblock-a3967   不适用：包里没有 PCB 文档
```

最硬的一条：**H610（44 550 图元、5052 焊盘、6646 过孔）的 859 个纯走线网络，几何连通重建与设计者网表 100% 一致**。

### 3.2 三族汇总

| family | 可判板 | 图元 | 纯走线网络 | 分歧 | 一致率 |
|---|---|---|---|---|---|
| `jlc-official`（原生） | 6 | 101809 | 2126 | 28 | **98.7%** |
| `kicad-demo`（转换） | 17 | 32409 | 487 | 218 | 55.2% |
| `kicad-qa`（转换） | 29 | 11131 | 968 | 189 | 80.5% |
| **合计** | **52** | **145349** | **3581** | **435** | — |

另有 5 块**不适用**（解析结果 0 图元：复用模块包、只有约束定义、只有图片、sliver 空壳等），
以及 **11 块没有"纯走线网络"可判**（一致率记 `-`，**不是 100%**）。

### 3.3 分歧集中在哪（按分歧数排序，前 8）

```
kicad-qa-issue832                        66 / 186     ← QC 板，未布通为主
kicad-interf-u                           50 / 56      ← KiCad demo，历史孤儿率 56%
kicad-demo-multichannel-mixer-unrouted   50 / 51      ← 名字就叫"未布线"：这 50 个分歧是**正确的**
kicad-qa-issue6284                       49 / 175
kicad-qa-odbpp-pad-backdrill             23 / 34      ← F50 修复后才出现（之前焊盘全 NaN）
kicad-demo-openair-max-one-air-max       20 / 46
kicad-demo-cm5-minima                    19 / 113
kicad-demo-tinytapeout                   19 / 35
```

`multichannel-mixer-unrouted` 是个天然的**对照组**：同一台混音器的布线版一致率 35.7%、
未布线版 2.0%——同一个解析器、同一套判定，差异完全来自"设计者有没有布线"。
这条比任何自证都更能说明：**一致率低不自动等于我们错**。

### 3.4 官方 28 个分歧：逐条归因完了（这是"数字"变成"结论"的那一步）

`tools/attribute-splits.mjs` 对每个分歧网络量一遍"最近的两块同网铜之间净间隙"，据此分类：

| 类别 | 判据 | 含义 |
|---|---|---|
| `not-routed` | 间隙 > 0.2 mm | 版图上这两处之间没有可连的铜（未布线 / 靠覆铜 / 待飞线） |
| `pad-unreached` | ≤ 0.2 mm，但最近那一侧是**孤立焊盘**（它自己就是完整的一个连通体） | 走线根本没走到焊盘：未布通的子类 |
| `microgap` | 间隙 ≤ 10 µm | **网表声明连通、铜其实没连上**——量产就是开路 |
| `near-miss` | 10 µm – 0.2 mm 且两侧的铜本来都接着 | 可疑带：可能是我们算错，也可能是设计者留的空隙 |
| `contact-separated` | 几何上已接触却判成两组 | **引擎缺陷**，必须当场点名 |

官方 6 块板的结果（两个口径分开归因，避免"分歧数"被读成两回事）：

| 板 | 焊盘级分歧 | 铜图元级 | 焊盘级归因 | 铜图元级归因 |
|---|---|---|---|---|
| `jlc-x86` | 11 | 15 | 10 `not-routed` + 1 `microgap` | 14 `not-routed` + 1 `microgap` |
| `jlc-esp32s31` | 16 | 16 | 16 `not-routed`（**全部是"整组只有焊盘、一条走线都没有"**：摄像头接口那 16 个网络没布线） | 同左 |
| `jlc-ra6e2` | 1 | 1 | 1 `microgap` | 1 `microgap` |
| `jlc-h610` / `jlc-full-objects` / `jlc-viewer-fulltest` | 0 | 0 | — | — |
| **合计** | **28** | **32** | `not-routed` 27 / `microgap` 1 | `not-routed` 30 / `microgap` 2 |
| 警示类别 | — | — | `near-miss` **0** / `pad-unreached` **0** / `contact-separated` **0** | 同左 |

也就是说：**28 个焊盘级分歧 = 27 个"版图上没连" + 1 个"只差 0.85 µm 没连"，没有一个是我们判错。**
（`contact-separated = 0` 是这里最要紧的一格：没有任何"几何已接触却被拆成两组"的情况。）

> 口径修正（F54）：上一版把两个口径混用了——把 `EXP_A_RX_4_DP` 这个**铜图元级**的 `microgap`
> 也算进焊盘级的"28 = 26 + 2"。它其实属于"焊盘都还连着、只是一段孤立走线没连上"，焊盘级不计。
> 现在两列各自归因，不再互相借数。

两处 `microgap` 是"编辑器认为连通、打样却是开路"的实证：

| 板 / 网络 | 净间隙 | 现场 |
|---|---|---|
| `jlc-x86` / `EXP_A_RX_4_DP` | **0.005613 mm**（0.221 mil） | 两段同网**直走线**并行：中心线距 0.100863 − 半宽和 0.09525 |
| `jlc-ra6e2` / `P212` | **0.000853 mm**（0.0336 mil） | 焊盘 `RECT 0.65×0.60` 上边缘 −64.670269 vs 走线下边缘 −64.669416 |

两处图元都是精确几何（capsule / RECT），**不含圆弧折线化**，所以这不是我们的 ε。
而 DRC 只查**异网**间距——同网铜之间差 0.9 µm 不违反任何规则，编辑器里"连通"来自网表声明、
不是几何计算。这类缝隙在常规流程里一路绿灯走到打样。
细节与复现命令见 [docs/findings.md](findings.md) F52。

> 边界：这只覆盖"连通重建 ↔ 设计者网表"一条链，不回答间距规则判得对不对。

### 3.5 KiCad 两族的 407 个分歧：同一套工具跑完，结论同向

换 `--family` 就能跑，不需要新代码（只有口径要修两处，见本节末）：

| family | 焊盘级分歧 | 铜图元级 | 焊盘级归因 | 铜图元级归因 |
|---|---|---|---|---|
| `kicad-demo`（17 块） | 218 | 218 | `not-routed` 217 / `pad-unreached` 1 | 同左 |
| `kicad-qa`（29 块） | 189 | 191 | `not-routed` 188 / `pad-unreached` 1 | `not-routed` 190 / `pad-unreached` 1 |
| **合计** | **407** | **409** | `not-routed` **405** / `pad-unreached` **2** | `not-routed` 407 / `pad-unreached` 2 |

**`microgap` 0、`near-miss` 0、`contact-separated` 0。**

分歧最多的板（焊盘级）：

```
kicad-qa-issue832                        66        ← 66 个网络各差几毫米，未布通为主
kicad-interf-u                           50
kicad-demo-multichannel-mixer-unrouted   50        ← 对照组的"未布线版"
kicad-qa-issue6284                       49
kicad-qa-odbpp-pad-backdrill             23        ← F50 修复后才出现（之前焊盘全 NaN）
kicad-demo-openair-max-one-air-max       20        ← 含 1 个 pad-unreached
kicad-demo-cm5-minima                    19
kicad-demo-tinytapeout                   19
kicad-coldfire                           17
kicad-qa-issue7325                       18
kicad-pic-programmer / kicad-qa-pns-…    13 / 13
```

两处 `pad-unreached` 的现场（这两块焊盘**自己就是一个连通体**，旁边一条同网铜都没有）：

| 板 / 网络 | 净间隙 | 现场 |
|---|---|---|
| `kicad-demo-openair-max-one-air-max` / `+5V` | **0.170 mm**（6.69 mil） | 焊盘 `pad2600`（RECT 1.41×1.35）距同网走线 `seg46` 0.170；该网另外 8 块焊盘也是孤立单点 |
| `kicad-qa-issue16182` / `/MCU/~{RST}` | **0.150 mm**（5.91 mil） | 焊盘 `pad175` 距同网走线 `seg51` 0.150；走线端点停在距焊盘边缘 0.3 mm 处 |

这两个数落在 0.1–0.2 mm 的可疑带里，如果只看间隙就会被记成"可能我们算错"。
判据补上"最近那一侧是不是孤立焊盘"之后就清楚了：**是走线没走到焊盘，不是我们量错**。
（0.15/0.17 mm 也正好是该板的设计间距量级——同网走线按规则避让了一块没连的焊盘。）

**另有 2 个网络组间"同层完全没有可比的形状对"**（`minGapMm = null`，都在 `issue16182`）：
断口是纯跨层的（一段在 L1、一段在 L2，同层不接触），只能靠过孔连，而那个过孔不存在。
报告里 `null` 必须读成"没有同层几何可比"，**不许读成 0 mm**。

### 这样三族放在一起才说得通

| family | 一致率 | 分歧 | 真缺陷（microgap） | 未布通类 |
|---|---|---|---|---|
| `jlc-official` | **98.7%** | 28 | **2**（0.85 µm / 5.6 µm） | 26 |
| `kicad-qa` | 80.5% | 189 | 0 | 189 |
| `kicad-demo` | 55.2% | 218 | 0 | 218 |

KiCad 两族的分歧是官方族的 14.5 倍，但**真缺陷一个都没多出来**——435 个分歧里
"几何已接触却被我们拆成两组"是 **0**。低一致率来自"这些板本来就没布通"（几毫米的断口），
不是来自几何算错。所以这两个数字不能相加，也不能互相打折：它们是不同问题。

本节两个口径都修过，过程留在 F54 里：
1. **覆铜依赖的判据必须与一致率同源**：本工具原来按"任一分量含覆铜"整网跳过，
   而 `dataset-scan` 只看"焊盘所在分量含覆铜"。`openair-max` 的 `/A0`、`/A1`
   各有一段走线落在含覆铜的分量里（焊盘侧都不含），于是本工具少算 2 个（216 vs 218）。
2. **`near-miss` 会被孤立焊盘占位**：两族各 1 例擦边都属"走线没走到焊盘"，
   新增 `pad-unreached` 后 `near-miss` 归 0。

两个口径现在有**独立对照器**守着：`node tools/_cmp-splits.mjs --all` 把两套判据各抄一遍
（不共享代码，否则就是自己和自己比），逐板逐网对照"哪些网络只有一边算"。
实测 **57 块全部一致、0 块漂移**。文档里的"分歧数"与"一致率"从此指向同一批网络。

### 3.6 怎么读这些数（口径）

- **网表一致**：只统计"不依赖覆铜"的网络。靠覆铜连通的网络单列（官方 167 个、KiCad 两族 1146 个）——
  覆铜的填充语义我们只做保守处理（没有计算结果的覆铜按"未建模"跳过；KiCad 里多边形含异网焊盘中心就降级 `unknown`），
  涉及它的连接关系是**未裁定**，不是"连通"。
- **短路 / 断网**：几何重建给出的跨网连通体数、被拆开的网络数。**不等于**"板子有缺陷"。
- **接触对**：几何上真的贴在一起的异网铜对数。语料**没有 DRC 判词**，没有"要求值"可学，
  所以只能出 `contact` / `unresolved`，出不了 `violation`/`safe`——这是设计，不是缺陷。
- **耗时**：X86（48910 图元）解析 4.3 s / 间距扫描 12.4 s；H610 连通重建 101 s / 扫描 48.3 s；
  KiCad `issue6284`（3378 图元）扫描 28.6 s。万级图元"能用但偏慢"（支撑矩阵 `scale.large-board = partial`）。

---

## 4. 这份语料**不能**证明什么

1. **不能当准确率——即使分歧已经全部归因**。435 个分歧（官方 28 + KiCad 407）现在逐条有分类，
   `contact-separated = 0` 说明"几何已接触却被我们拆成两组"没发生过；但归因只回答
   "这一个网络为什么没连上"，**不构成"整块板判对了多少"**：没有标注基准，
   就没有 precision / recall 可谈。要出准确率必须先有独立标注的基准集。
2. **没有 DRC 判词** → 五类判词归因那条链在这份语料上完全没被检验；被检验的是几何侧。
3. **不能相加**：官方 98.7% 与 KiCad 55.2% 是不同问题（不同来源、不同工艺、不同"布通率"），
   加成一个总数只会制造一个没意义的好看数字。
4. **不能证明支持了某类规则**：`docs/support-matrix.md` 里的 `unsupported`
   （跨层/孔壁、板边、丝印阻焊、盲埋孔、禁布区、eprj3 目录索引）依然不支持。
5. **官方样本不是随机抽样**：它们是官方仓库的展示工程，不是真实用户分布。
   下一步要的是 oshwhub 上的真实用户工程（目前下载接口未打通，见 §6）。

---

## 5. 复现

```bash
node tools/fetch-datasets.mjs                       # 按 manifest 下载 + 校验 sha256（57 块 / 76 MB）
node tools/dataset-scan.mjs --json datasets/scan-report.json --md datasets/scan-table.md
node tools/dataset-scan.mjs --family jlc-official   # 只跑官方原生语料
node tools/dataset-scan.mjs --only jlc-h610         # 单块
node tools/probe-nan.mjs                            # 复扫"非有限坐标"的图元（F50 的守门人）
node tools/attribute-splits.mjs --family jlc-official --json datasets/split-attribution.json --verbose   # 分歧逐条归因（F52/F54）
node tools/attribute-splits.mjs --family kicad-demo --json datasets/attribution-kicad-demo.json         # 两族同口径（§3.5）
node tools/attribute-splits.mjs --family kicad-qa   --json datasets/attribution-kicad-qa.json
node tools/_cmp-splits.mjs --all                     # 口径守门人：两套判据逐板对照（期望 0 块漂移）
node bin/copperledger.js import datasets/cache/jlc-h610.epro2 --list   # 单块调试（原生通道）
node bin/copperledger.js kicad datasets/cache/kicad-demo-video.kicad_pcb --out /tmp/v.json
```

语料不进 CI 硬门禁（需要联网、76 MB）。CI 里只跑合成板用例
（`test/kicadpcb.test.js` / `test/pcbdoc.test.js` / `test/epro2-e2e.test.js`），
F50/F51 的性质都已钉成合成用例；语料扫描属于人工复核环节。

---

## 6. 下一步（按价值排序）

1. ~~归因官方 28 个分歧~~ ✅ 已完成（§3.4）：27 个未布通 + 1 个微米级缝隙 + 0 个引擎缺陷。
2. ~~归因 KiCad 两族的 407 个分歧~~ ✅ 已完成（§3.5）：405 个未布通 + 2 个"走线没走到焊盘" + 0 个引擎缺陷。
3. **把"布通率"做成门槛**：用孤儿率 + 未布线对照版（`*-unrouted`）把"板子没布通"的分歧单独分桶，
   让一致率只在"已布通"的子集上统计。现在只是"知道分歧都是未布通"，还没有把它折进分母。
4. **补真实用户工程**：`oshwhub.com` 的 pro 工程有 1358 个可列（列表接口已验证可用），
   但**下载工程文件的接口没打通**（`/api/project/{uuid}/…` 各候选路径都回落到详情）。
   打通后这批才是"真实世界分布"。
5. **禁布区（REGION）判定的覆盖面**：`keepout` 命令已有（F53），但约束区（CONSTRAINT）、
   禁过孔/禁器件语义仍未建模，采样判定只能"发现"不能"反证"。
6. **压耗时**：44550 图元连通 101 s。网格 cell 与候选裁剪是最直接的杠杆。
7. **考虑纳入两块巨板**（jetson 80.9 MB / vme-wren 66.4 MB）：需要先解决耗时，否则单块就会把整轮扫描拖到不可用。
8. ~~微米级缝隙做成一等公民~~ ✅ 已完成：`conn` 直接报 `microgaps`（F52 末节）。
9. **独立的标注基准集**：现在所有"一致率"的分母都是设计者网表，不是人工标注的"这里应该连通/不连通"。
   要谈 precision / recall，必须有人工看过的样本，哪怕只有 30 个网络。