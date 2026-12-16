# DRC 报错量化画像（2026-12-16）

> 由 `node tools/drc-quant.mjs --md docs/drc-quant.md` 生成；只聚合 `classifyViolations` 的逐条结果，不引入新判定。
> 输入：`datasets/engine-drc` 下 35 份 `*.drc.json` + 同板 `*.ir.json`（本机完整语料；板文件不入库）。

## 总览

| 项 | 数 | 占比 |
|---|---:|---:|
| 引擎判词（35 份报告） | 3172 | 100% |
| 本地确认真实（real-* 含 hole/board-edge） | 2969 | 93.6% |
| 可豁免（same-net-contact / engine-noise） | 60 | 1.89% |
| 待复核（spacing-review / unexplained） | 71 | 2.24% |
| 非几何（connectivity / netlist / constraint） | 72 | 2.27% |

## 分类计数（本地）

| 类别 | 中文 | 数 | 占比 |
|---|---|---:|---:|
| `real-clearance` | 间距不足 | 1778 | 56.05% |
| `hole-spacing` | 孔间距不足 | 1157 | 36.48% |
| `board-edge` | 板边间距不足 | 34 | 1.07% |
| `engine-noise` | 引擎噪声（可豁免） | 60 | 1.89% |
| `unexplained` | 未裁定 | 15 | 0.47% |
| `spacing-review` | 间距已复算，待复核 | 56 | 1.77% |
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
| `otherClearance` | 1164 | 1157 | 0 | 7 | 0 | 0.6% |
| `copperThickness2oz` | 1054 | 1054 | 0 | 0 | 0 | 0% |
| `copperThickness1oz` | 761 | 670 | 32 | 59 | 0 | 7.75% |
| `Copper_copperRegion1` | 66 | 66 | 0 | 0 | 0 | 0% |
| `DEFAULT` | 50 | 18 | 28 | 4 | 0 | 8% |
| `Common` | 32 | 0 | 0 | 0 | 32 | 0% |
| `differentialPair` | 16 | 0 | 0 | 0 | 16 | 0% |
| `Import Changes` | 14 | 0 | 0 | 0 | 14 | 0% |
| `SDC` | 6 | 0 | 0 | 0 | 6 | 0% |
| `safeClearance` | 4 | 4 | 0 | 0 | 0 | 0% |
| `DVP` | 2 | 0 | 0 | 0 | 2 | 0% |
| `62OHM` | 1 | 0 | 0 | 0 | 1 | 0% |
| `70OHM` | 1 | 0 | 0 | 0 | 1 | 0% |
| `Plane_innerPlane` | 1 | 0 | 0 | 1 | 0 | 100% |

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

## 待复核原因（71 条）

| 原因 | 数 | 占待复核 |
|---|---:|---:|
| `spacing-review:net-identity` | 27 | 38.03% |
| `spacing-review:outline-slot` | 26 | 36.62% |
| `unexplained:unverified-drill` | 7 | 9.86% |
| `unexplained:unsupported-geometry` | 4 | 5.63% |
| `spacing-review:multiple-nets` | 2 | 2.82% |
| `unexplained:missing-net-identity` | 2 | 2.82% |
| `unexplained:no-compatible-pair` | 2 | 2.82% |
| `spacing-review:precision` | 1 | 1.41% |

## 根因（rootCause）

| 根因 | 判词数 |
|---|---:|
| `orphan-footprint:U47` | 1723 |
| `net-tie-footprint:ISEN_SHORTNI` | 60 |
| `orphan-footprint:U2` | 2 |

## 余量分档（实测 ÷ 要求值）

| 档位 | 数 | 占比 |
|---|---:|---:|
| 已接触（实测 ≤ 0） | 1094 | 35.44% |
| <25% 要求值 | 217 | 7.03% |
| 25–50% | 162 | 5.25% |
| 50–75% | 661 | 21.41% |
| 75–90%（临界） | 697 | 22.58% |
| 90–100%（擦边） | 256 | 8.29% |
| 无 requiredMm（不计入） | 13 | — |

## 板级分布

| 板 | 引擎判词 | 真实 | 可豁免 | 待复核 | 非几何 | 主要类别 |
|---|---:|---:|---:|---:|---:|---|
| oshwhub-sample9 | 1724 | 1723 | 0 | 0 | 1 | real-clearance:1723, netlist-mismatch:1 |
| jlc-h610 | 1064 | 1008 | 32 | 23 | 1 | hole-spacing:991, engine-noise:32, real-clearance:17, spacing-review:16 |
| oshwhub-b7 | 102 | 101 | 0 | 0 | 1 | hole-spacing:101, netlist-mismatch:1 |
| jlc-x86 | 53 | 18 | 28 | 4 | 3 | engine-noise:28, real-clearance:18, unexplained:4, constraint-review:2 |
| oshwhub-usb-card | 49 | 47 | 0 | 2 | 0 | hole-spacing:38, board-edge:9, spacing-review:2 |
| oshwhub-sample6 | 45 | 0 | 0 | 36 | 9 | spacing-review:36, constraint-review:8, netlist-mismatch:1 |
| oshwhub-moji2 | 27 | 21 | 0 | 0 | 6 | board-edge:17, constraint-review:6, real-clearance:3, hole-spacing:1 |
| jlc-full-objects | 21 | 2 | 0 | 2 | 17 | connectivity:16, real-clearance:2, unexplained:2, netlist-mismatch:1 |
| jlc-viewer-fulltest | 21 | 2 | 0 | 2 | 17 | connectivity:16, real-clearance:2, unexplained:2, netlist-mismatch:1 |
| oshwhub-mocintosh-dock | 21 | 12 | 0 | 0 | 9 | hole-spacing:12, constraint-review:8, netlist-mismatch:1 |
| oshwhub-liangshan-pai | 16 | 14 | 0 | 1 | 1 | hole-spacing:14, spacing-review:1, netlist-mismatch:1 |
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
- `orphan-footprint:U47` 的 1,723 条是**同一个根因**（PCB 独有 548 脚封装）产生的报告，不能当成 1,723 个独立缺陷计数；另有 `orphan-footprint:U2` 2 条。
- `net-tie-footprint:ISEN_SHORTNI` 的 60 条是同一类短接封装（引擎按异网 Safe Spacing 报出）的可豁免项，不计入真实缺陷。
- 待复核 131 条集中在少数板与原因；它仍是“需要人/设计意图确认”的清单，不是“引擎错了”的清单。
- 非几何类（connectivity / netlist-mismatch / constraint-review）单列，不与间距类混在一起计算余量。
