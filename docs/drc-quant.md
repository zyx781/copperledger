# DRC 报错量化画像

> 由 `node tools/drc-quant.mjs` 汇总 `classifyViolations` 的逐条结果。
> 输入目录 `engine-drc`，共 35 份 `*.drc.json` 与同板 `*.ir.json`，均已核对板 UUID 和采集完整性。

## 总览

| 项 | 数 | 占比 |
|---|---:|---:|
| 引擎判词（35 份报告） | 3172 | 100% |
| 本地确认真实（real-* 含 hole/board-edge） | 2981 | 93.98% |
| 可豁免（same-net-contact / engine-noise） | 88 | 2.77% |
| 待复核（spacing-review / unexplained） | 31 | 0.98% |
| 非几何（connectivity / netlist / constraint） | 72 | 2.27% |

## 分类计数（本地）

| 类别 | 中文 | 数 | 占比 |
|---|---|---:|---:|
| `real-clearance` | 间距不足 | 1783 | 56.21% |
| `hole-spacing` | 孔间距不足 | 1164 | 36.7% |
| `board-edge` | 板边间距不足 | 34 | 1.07% |
| `engine-noise` | 引擎噪声（可豁免） | 88 | 2.77% |
| `spacing-review` | 间距已复算，待复核 | 31 | 0.98% |
| `connectivity` | 连通性（非几何） | 32 | 1.01% |
| `netlist-mismatch` | 网表不一致（非几何） | 14 | 0.44% |
| `constraint-review` | 差分对或长度待核对 | 26 | 0.82% |

## 按引擎 errorType

| errorType | 数 | 占比 |
|---|---:|---:|
| `Safe Spacing` | 1936 | 61.03% |
| `Other Spacing` | 1164 | 36.7% |
| `No Connection` | 32 | 1.01% |
| `Differential Pair Error` | 18 | 0.57% |
| `Netlist Error` | 14 | 0.44% |
| `Net Length Range` | 8 | 0.25% |

## 按规则（Top 20）

| 规则 | 总数 | 真实 | 可豁免 | 待复核 | 非几何 | 待复核率 |
|---|---:|---:|---:|---:|---:|---:|
| `otherClearance` | 1164 | 1164 | 0 | 0 | 0 | 0% |
| `copperThickness2oz` | 1054 | 1054 | 0 | 0 | 0 | 0% |
| `copperThickness1oz` | 761 | 678 | 52 | 31 | 0 | 4.07% |
| `Copper_copperRegion1` | 66 | 66 | 0 | 0 | 0 | 0% |
| `DEFAULT` | 50 | 14 | 36 | 0 | 0 | 0% |
| `Common` | 32 | 0 | 0 | 0 | 32 | 0% |
| `differentialPair` | 16 | 0 | 0 | 0 | 16 | 0% |
| `Import Changes` | 14 | 0 | 0 | 0 | 14 | 0% |
| `SDC` | 6 | 0 | 0 | 0 | 6 | 0% |
| `safeClearance` | 4 | 4 | 0 | 0 | 0 | 0% |
| `DVP` | 2 | 0 | 0 | 0 | 2 | 0% |
| `62OHM` | 1 | 0 | 0 | 0 | 1 | 0% |
| `70OHM` | 1 | 0 | 0 | 0 | 1 | 0% |
| `Plane_innerPlane` | 1 | 1 | 0 | 0 | 0 | 0% |

## 按对象类型对（Top 15）

| 对象对 | 数 | 占比 |
|---|---:|---:|
| `Hole × Hole` | 1164 | 36.7% |
| `SMD Pad × Track` | 962 | 30.33% |
| `SMD Pad × SMD Pad` | 348 | 10.97% |
| `SMD Pad × Via` | 180 | 5.67% |
| `Hole × SMD Pad` | 165 | 5.2% |
| `SMD Pad × TearDrop` | 105 | 3.31% |
| `Copper Region(Filled) × SMD Pad` | 67 | 2.11% |
| ` × ?` | 26 | 0.82% |
| `Board Outline × Slot Region` | 26 | 0.82% |
| `Board Outline × SMD Pad` | 23 | 0.73% |
| `SMD Pad × Slot Region` | 15 | 0.47% |
| `PCB Netlist × Schematic Netlist` | 14 | 0.44% |
| `? × Track` | 12 | 0.38% |
| `? × SMD Pad` | 10 | 0.32% |
| `Fill Region × SMD Pad` | 10 | 0.32% |

## 待复核原因（31 条）

| 原因 | 数 | 占待复核 |
|---|---:|---:|
| `spacing-review:outline-slot-coincident` | 24 | 77.42% |
| `spacing-review:net-identity` | 5 | 16.13% |
| `spacing-review:outline-slot-diameter` | 2 | 6.45% |

### 需要设计者确认的 4 个问题

同组对象可一起核对。若设计意图不同，请按槽或引脚分别说明。分组不会自动豁免判词。

1. **oshwhub-sample6 · 重合的板框与槽是否定义了同一次切割？**
   e24992、e24999、e25006、e25013，共 24 条。每个槽的整圈直线和圆弧都能与板框分段一一对应。请对照加工图或铣槽刀路，注明应保留哪条轮廓。

2. **oshwhub-sample6 · P1 的屏蔽脚应接 GND、保持隔离，还是另接其他网络？**
   P1.1、P1.2、P1.3、P1.4，共 4 条。原理图页 02-USB/POWER 未见这些引脚接线，PCB 网名显式为空。请核对接口屏蔽接法与间距规则。

3. **oshwhub-usb-card · 板边是否需要这些半圆缺口？**
   e5、e6，共 2 条。板框直线穿过圆心且两端均在圆外。请核对外形图上的缺口位置与尺寸。

4. **oshwhub-b2 · 测试点 3V3.1 是否应绑定到 VCC_3V3？**
   3V3.1，共 1 条。空网焊盘已接触 VCC_3V3 走线，原理图页 ottoRobot 未见接线。两侧 Unique ID 不同。原理图标有 Check=false。请对照测试点表和器件对应关系。

### 逐板复核清单

下标从 0 开始，对应同名 `<板>.drc.json` 的 `violations` 数组。量化 JSON 的 `pendingItems` 保留对象 ID、位置与逐条判定依据。

| 板 | 槽 ID | 原因 | 条数 | 原始下标 | 建议核查 |
|---|---|---|---:|---|---|
| oshwhub-sample6 | e24992 | `spacing-review:outline-slot-coincident` | 6 | 0, 4, 11–12, 19, 22 | 轮廓逐段重合，核对是否重复定义切割路径 |
| oshwhub-sample6 | e24999 | `spacing-review:outline-slot-coincident` | 6 | 1, 5, 8, 13–14, 21 | 轮廓逐段重合，核对是否重复定义切割路径 |
| oshwhub-sample6 | e25013 | `spacing-review:outline-slot-coincident` | 6 | 2, 6, 10, 17–18, 23 | 轮廓逐段重合，核对是否重复定义切割路径 |
| oshwhub-sample6 | e25006 | `spacing-review:outline-slot-coincident` | 6 | 3, 7, 9, 15–16, 20 | 轮廓逐段重合，核对是否重复定义切割路径 |
| oshwhub-sample6 | — | `spacing-review:net-identity` | 4 | 24–27 | 对照原理图与焊盘网表，确认网络归属 |
| oshwhub-b2 | — | `spacing-review:net-identity` | 1 | 0 | 对照原理图与焊盘网表，确认网络归属 |
| oshwhub-usb-card | e6 | `spacing-review:outline-slot-diameter` | 1 | 5 | 板边穿过圆心，核对是否设计为半圆缺口 |
| oshwhub-usb-card | e5 | `spacing-review:outline-slot-diameter` | 1 | 6 | 板边穿过圆心，核对是否设计为半圆缺口 |

### 同板工程复核

已按清单核对 4 份涉及待复核项或平面距离上界的工程的 SHA-256、板 UUID、图元和复核几何。可用 `--projects datasets/cache` 指定本地工程目录。
记录流中跳过的行数见各板 JSON 的 `projectProof.skippedLines`。证据仅覆盖成功解析的对象。

按 PCB 所属板查找原理图页，用器件、位号、焊盘号和引脚号交叉核对。页内未找到接线不能证明设计者要求悬空。

| 板 / 下标 | 页 / 引脚 | 符号来源 | PCB 网名 | 页内重建 | 对侧网络 | 实测 / 要求 (mm) |
|---|---|---|---|---|---|---|
| oshwhub-b2 / 0 | ottoRobot / 3V3.1 (1) | DEVICE | 显式空串 | 未见导线连接，Check=false，Unique ID 不同 | VCC_3V3 | 0.000000 / 0.101600 |
| oshwhub-sample6 / 24 | 02-USB/POWER / P1.3 (Shield3) | COMPONENT | 显式空串 | 未见导线连接 | GND | 0.104489 / 0.202999 |
| oshwhub-sample6 / 25 | 02-USB/POWER / P1.2 (Shield2) | COMPONENT | 显式空串 | 未见导线连接 | GND | 0.104489 / 0.202999 |
| oshwhub-sample6 / 26 | 02-USB/POWER / P1.4 (Shield4) | COMPONENT | 显式空串 | 未见导线连接 | GND | 0.104489 / 0.202999 |
| oshwhub-sample6 / 27 | 02-USB/POWER / P1.1 (Shield1) | COMPONENT | 显式空串 | 未见导线连接 | GND | 0.104489 / 0.202999 |

### 异网平面间距上界

对导出坐标用整数比较，顶点到对侧直线段上任一点的距离都是最小间距的上界。仅确认导出几何违规，不能据此推断加工精度。JSON 的 `projectionBounds` 保留原始点、垂足和平方比较两侧的整数。

| 板 / 下标 | 顶点 → 线段 | 引擎 mm | 本地近似 mm | 上界 mm | 限值 mm | 测距一致 |
|---|---|---:|---:|---:|---:|---|
| oshwhub-liangshan-pai / 0 | e5041 → e5040 | 0.252599326351 | 0.253998545334 | 0.253999461186 | 0.254 | 否 |

## 根因（rootCause）

| 根因 | 判词数 |
|---|---:|
| `orphan-footprint:U47` | 1723 |
| `net-tie-footprint:ISEN_SHORTNI` | 76 |
| `footprint-slot-contact:MTH_156A` | 8 |
| `orphan-footprint:U2` | 6 |
| `zero-annulus-pad` | 4 |

## 余量分档（实测 ÷ 要求值）

| 档位 | 数 | 占比 |
|---|---:|---:|
| 已接触（实测 ≤ 0） | 1103 | 35.58% |
| <25% 要求值 | 219 | 7.06% |
| 25–50% | 162 | 5.23% |
| 50–75% | 661 | 21.32% |
| 75–90%（临界） | 698 | 22.52% |
| 90–100%（擦边） | 257 | 8.29% |
| 无 requiredMm（不计入） | 0 | — |

## 板级分布

| 板 | 引擎判词 | 真实 | 可豁免 | 待复核 | 非几何 | 主要类别 |
|---|---:|---:|---:|---:|---:|---|
| oshwhub-sample9 | 1724 | 1723 | 0 | 0 | 1 | real-clearance:1723, netlist-mismatch:1 |
| jlc-h610 | 1064 | 1015 | 48 | 0 | 1 | hole-spacing:998, engine-noise:48, real-clearance:17, netlist-mismatch:1 |
| oshwhub-b7 | 102 | 101 | 0 | 0 | 1 | hole-spacing:101, netlist-mismatch:1 |
| jlc-x86 | 53 | 14 | 36 | 0 | 3 | engine-noise:36, real-clearance:14, constraint-review:2, netlist-mismatch:1 |
| oshwhub-usb-card | 49 | 47 | 0 | 2 | 0 | hole-spacing:38, board-edge:9, spacing-review:2 |
| oshwhub-sample6 | 45 | 4 | 4 | 28 | 9 | spacing-review:28, constraint-review:8, real-clearance:4, engine-noise:4 |
| oshwhub-moji2 | 27 | 21 | 0 | 0 | 6 | board-edge:17, constraint-review:6, real-clearance:3, hole-spacing:1 |
| jlc-full-objects | 21 | 4 | 0 | 0 | 17 | connectivity:16, real-clearance:4, netlist-mismatch:1 |
| jlc-viewer-fulltest | 21 | 4 | 0 | 0 | 17 | connectivity:16, real-clearance:4, netlist-mismatch:1 |
| oshwhub-mocintosh-dock | 21 | 12 | 0 | 0 | 9 | hole-spacing:12, constraint-review:8, netlist-mismatch:1 |
| oshwhub-liangshan-pai | 16 | 15 | 0 | 0 | 1 | hole-spacing:14, real-clearance:1, netlist-mismatch:1 |
| oshwhub-sample1 | 6 | 6 | 0 | 0 | 0 | real-clearance:6 |
| oshwhub-b4 | 5 | 4 | 0 | 0 | 1 | board-edge:4, netlist-mismatch:1 |
| oshwhub-b12 | 4 | 4 | 0 | 0 | 0 | real-clearance:4 |
| oshwhub-sample4 | 4 | 4 | 0 | 0 | 0 | board-edge:4 |
| oshwhub-b1 | 2 | 0 | 0 | 0 | 2 | constraint-review:2 |
| oshwhub-b2 | 2 | 0 | 0 | 1 | 1 | spacing-review:1, netlist-mismatch:1 |
| oshwhub-b3 | 2 | 2 | 0 | 0 | 0 | real-clearance:2 |
| jlc-reuseblock-a3967 | 1 | 0 | 0 | 0 | 1 | netlist-mismatch:1 |
| oshwhub-b13 | 1 | 0 | 0 | 0 | 1 | netlist-mismatch:1 |
| oshwhub-sample7 | 1 | 0 | 0 | 0 | 1 | netlist-mismatch:1 |
| oshwhub-sw3538-pd | 1 | 1 | 0 | 0 | 0 | real-clearance:1 |
| jlc-esp32s31 | 0 | 0 | 0 | 0 | 0 |  |
| jlc-ra6e2 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-b10 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-b11 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-b5 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-b6 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-b8 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-b9 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-eda-pager | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-htx-bench | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-sample2 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-sample5 | 0 | 0 | 0 | 0 | 0 |  |
| oshwhub-sample8 | 0 | 0 | 0 | 0 | 0 |  |

## 怎么读 / 限制

- 量化不改变判定；real/waivable/pending 是 `classifyViolations` 的逐条结果。
- 同一封装可能触发多条判词。根因表按标签汇总，跨板同名位号可能指向不同器件，不能用判词数推算独立缺陷数。
- 待复核 31 条，需结合设计意图或原始几何确认，不能自动豁免。
- 非几何类（connectivity / netlist-mismatch / constraint-review）单列，不与间距类混在一起计算余量。
