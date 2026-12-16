# 跨板验证记录 · 2026 年 12 月 15 日

完整工作目录的 [HTML 报告](../out/wide/index.html) 支持按工程名、来源、板号和状态搜索。[核验明细](../out/wide/matrix.json) 保留文件哈希和逐板计数。增量包仅含源码、文档和样本清单，报告需要在本地生成。

## 选样与复算

原集 87 份由嘉立创官方、立创开源硬件、KiCad 演示和 QA 文件组成。新增 [13 份固定版本文件](../datasets/extended.json)，来自 [OLIMEX](https://github.com/OLIMEX/ESP32-POE)、[Corne](https://github.com/foostan/crkbd)、[moteus](https://github.com/mjbots/moteus)、[Libre Solar MPPT](https://github.com/LibreSolar/mppt-2420-hc) 和 [Libre Solar BMS](https://github.com/LibreSolar/bms-c1) 等公开仓库。原始板文件保存在本地，各项目授权以原仓库为准。扩展集按用途定向选取，包含同系列设计与一个空板负对照。

```powershell
node tools/fetch-datasets.mjs --extended
node tools/fetch-datasets.mjs --extended --list
node tools/probe-nan.mjs --extended
node tools/pad-anchor-check.mjs --extended --verbose
node tools/dataset-scan.mjs --extended --power --json out/wide/extended.json --md out/wide/extended.md
node tools/fetch-datasets.mjs --list
node tools/dataset-scan.mjs --json out/wide/scan.json --md out/wide/scan.md --mech-check
```

清单检查只读本地缓存，缺文件或哈希不符会报错。完整包已有原集缓存。命令中的 --extended 将新样本隔离在 out/wide/cache，旧基准不变。

新增 12 份有图元的板共 35,535 个图元。按几何重建与设计网表对照，在 383 个已布通且不依赖覆铜的网络上未发现拆分分歧。另有 723 个网络依赖覆铜，需单列复核。电源筛查会从层级网络末段识别角色，同时保留完整路径防止跨页合并。没有匹配的同层走线对时不报告净距。

## 优先复查的 6 份文件

两个清单合计 100 份不同哈希的文件，94 份完成扫描，共 274,024 个图元。6 份不适用，原因包括空文件、无可判铜和未建模的铜层图形或位图。21 份板有焊盘没有进入模型。5,632 个按当前规则可比较的已布通网络中，以下 9 个出现拆分分歧。

| 样本 ID | 可比网络 | 拆分分歧 | 焊盘建模覆盖 |
|---|---:|---:|---:|
| kicad-qa-issue16182 | 11 | 3 | 100% |
| oshwhub-tspi3m | 435 | 2 | 99.42% |
| oshwhub-liangshan-pai | 118 | 1 | 51.10% |
| oshwhub-mocintosh-dock | 72 | 1 | 92.58% |
| jlc-ra6e2 | 42 | 1 | 93.71% |
| kicad-demo-tiny-tapeout-tinytapeout-demo | 49 | 1 | 100% |

先复查梁山派缺失的焊盘和封装，再核对走线断点。KiCad QA 文件用于覆盖边界条件，不能把这些分歧直接当作产品缺陷。

## 版本和板号

| 批次 | 目标 | 已采集 | 引擎记录 | 复核要点 |
|---|---:|---:|---:|---|
| 原清单 | 13 | 11 | 1817 | 4 条间距、4 条板边、17 条同网、16 条引擎噪声、4 条网表、1772 条未裁定 |
| 追加跨版本 | 8 | 8 | 107 | 对讲机、键盘、机器人、数控电源、车载 4G CAN、USB3.2、锡膏挤出器、RA6E2 |
| 同工程另版 | 2 | 2 | 5 | 四路电源 1 条网表不一致，泰山派 3M 有 4 条间距记录 |

上述三组均由嘉立创 EDA 专业版 4.1.128.eafc08c8 离线采集。跨版本批次与旧存档的规则名、错误类型、位置及各项重复次数一致，其中 4 项两版均无记录。原清单与另版分别按下列 UUID 识别，另版不计入原清单。

| 工程 | 原目标 | 客户端另版 |
|---|---|---|
| oshwhub-sample3 | 21cd22d796919df2 | 4021b9e545806a0a |
| oshwhub-tspi3m | 5dcea860a48dc051 | 35086b7d90787675 |

[电源工作台](power-review.md)详述原清单的采集凭据。已有三组采集目录时执行下列核验，第二条生成报告并核对扩展批次的日志、板号和旧版文件。原清单未完成时返回 3，仍可查看已完成部分。不要用新目录覆盖旧版报告。

```powershell
node tools/audit-drc-run.mjs --dir out/engine-4.1.128
node tools/verify-matrix.mjs
```

## 下一步优先级

1. 先复核 oshwhub-sample9。它贡献原清单 1772 条未裁定中的 1722 条，其中 921 条缺少网络身份，764 条候选关联冲突。先核查器件版本、焊盘绑定及源网表，再重算。
2. 分板型标注明确违规、无违规与证据不足的例子。按工程族切分验证集，同系列板留在同一组，避免把近似设计当作独立验证。
3. 对新增板用 KiCad 官方 DRC 复查候选。当前只验证了 CopperLedger 读取、几何和连通链路。实物、温升、安规与 EMI 未验证。
