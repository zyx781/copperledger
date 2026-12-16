# 封装关联、功率级和双引擎复核（F131 存档）

当前结果与复算入口见[同板对象复核](cross-check.md)。本页保留首次采集结果，脚本默认的汇总目录已改为 `out/verify-v3`。

Windows 下双击 `打开电源工作台.cmd`，选「PD Brick · 三种功率级」，展开「功率级候选」，点 L2 查看两侧桥臂与代表焊盘。离线批次汇总在 `out/verify-v2/index.html`，每行可打开报告。原始 PCB 和本地产物均不随源码更新包分发。

## 1　嘉立创封装与网表

导入 EPRO2 时优先保留 PCB 直接给出的封装。引用缺失时，按器件 UUID 查询工程内 DEVICE 元数据中的 Footprint，再逐个核对焊盘 ID、编号和几何。同一 UUID 的几何不同、重复物理焊盘或证据不全都会中止对应补全。原始记录不写回。导出的 IR 在 `exportMeta.associations` 保存审计信息，焊盘的 `raw.footprintSource` 和 `raw.netSource` 标识新增来源。

37 个工程按原先指定的 PCB 文档复算，含一个无焊盘对照。20 个工程恢复 816 个封装，已建模焊盘从 27,939 增到 30,566。30,706 条 PAD_NET 里另有 45 个封装过孔，按原始尺寸和器件变换单独建模。梁山派从 303 增到 593，H610 从 5,052 增到 6,529。仍有 95 条未建模，寻呼机 85 条、x86 6 条、泰山派 4 条。泰山派的 4 个过孔孔径等于外径，未推断为铜。另在寻呼机工程记录了 8 个存在多条绑定的焊盘 ID。统计采用保留重复项的集合，逐条核对原始绑定。

```powershell
node bin/copperledger.js import my.epro2 --list
node bin/copperledger.js import my.epro2 --doc UUID --out out/linked.ir.json
node bin/copperledger.js import my.epro2 --doc UUID --raw-bindings --out out/original.ir.json
```

如有本机嘉立创专业版，可从离线工程副本导出同板 Protel 2.0 网表。下例的三个 UUID 分别对应清单固定的 sample9、USB Hub 和梁山派。仅用位号唯一、网名在 PCB 声明过且同一器件上无冲突的记录填补空网名。来源文件哈希、PCB UUID、网表正文哈希必须一致。哈希可检测文件变化，不能证明第三方文件的作者身份。

```powershell
node tools/engine-netlist.mjs datasets/cache/oshwhub-sample9.epro2 --pcb 1f7c8f24dd7a497b949a3ba99981f299 --ir datasets/engine-drc/oshwhub-sample9.ir.json --bindings --out out/verify-v2/oshwhub-sample9-net.json --project-wait 90000
node bin/copperledger.js import datasets/cache/oshwhub-sample9.epro2 --netlist out/verify-v2/oshwhub-sample9-net.json --out out/verify-v2/sample9.ir.json
node tools/engine-netlist.mjs datasets/cache/oshwhub-b9.epro2 --pcb 3975df59c2cc4f099fda3afd834f3efe --bindings --out out/verify-v2/oshwhub-b9-net.json --project-wait 90000
node tools/engine-netlist.mjs datasets/cache/oshwhub-liangshan-pai.epro2 --pcb ec385364f37c4c14b31eaa17f7bc5452 --bindings --out out/verify-v2/oshwhub-liangshan-pai-net.json --project-wait 90000
node tools/binding-audit.mjs
```

也可在工作台同时拖入 EPRO2 与对应的 `*-net.json`。打开「筛查值与范围」查看核对结果。三份真实网表共确认 1,825 条，新增 0 条。sample9 的 750 个空网名中 U47 占 548 个，导出网表也没有提供可用连接。空网名可能包括刻意悬空引脚。

**遮挡复测**在内存副本隐藏已有绑定的网名，按记录逐一对照。同板网表恢复梁山派 547 条、sample9 919 条、USB Hub 359 条，错填 0 条。USB Hub 的另外 8 条 GND 记录属于 U9、U10 的封装过孔，无法由 Protel 引脚表恢复，单列保留。该实验只验证同一来源中已有信息的恢复能力。

6 份可重算的嘉立创报告仍有 1,769 条未裁定，sample9 占 1,722 条。审计工具要求本地已有原始 IR，缺少同板采集时会跳过这一项对比。

## 2　功率级与换流路径

```powershell
node tools/fetch-datasets.mjs --topology
node tools/power-review.mjs --samples --out out/verify-v2/power
node tools/power-review.mjs --kicad my.kicad_pcb --out out/my
```

[拓扑样本清单](../datasets/topology.json)固定 5 个公开版本及 SHA-256。原有 3 板从嘉立创完整缓存加载。缺少某块板时检查本地样本清单。网络角色可在 [rules.json 示例](power-review.md)里手工覆盖。

|工程|Buck|Boost|Buck-Boost|待核对电感|
|---|---:|---:|---:|---:|
|四路彩屏桌面电源|3|0|0|0|
|SW3538 充电站|4|0|0|0|
|电流电压检测 USB Hub|3|0|0|0|
|[MT3608](https://github.com/Vasanws/Boost-Converter-layout)|0|1|0|0|
|[PD Brick](https://github.com/enkhbold470/pd-brick)|1|1|1|0|
|[四开关升降压](https://github.com/SurquinMathieu/buck-boost-converter)|1|0|1|0|
|[BMS 集成升降压](https://github.com/tor1kk/bms-buck-boost)|0|0|1|0|
|[未布线样本](https://github.com/nguyenmihn/4_Switching_BuckBoost)|0|0|0|1|

按实体器件 ID 区分相同位号的通道。由电感两端寻找分立开关、二极管或集成芯片、母线及同地电容。通过明确的毫欧电阻回地时保留两个网络。PD Brick 的 L2 路径为 VIN → BB_SW1 → BB_SW2 → VOUT，两个代表环路都经过 R25。SW3538 推出额外开关网后有 48 对可比网络，最小间距约 3.289 mm。

表中为候选数。USB Hub 的 U9 和 U10 各有 9 个焊盘及 4 个过孔，识别后补回两路 Buck 候选。多解、滤波电感、缺失同地电容等情况保留待核对。同网电容只显示一个代表。未布线样本有 315 个焊盘、216 条 KiCad 未连接。焊盘声明不能证明实际回流路径、开关方向、环路面积、温升或 EMI 表现。拓扑背景可参阅 [TI 电源拓扑资料](https://www.ti.com/lit/ml/slyp680/slyp680.pdf)。

## 3　原生检查与局部对照

本机使用 KiCad 10.0.6，参见 [KiCad CLI 文档](https://docs.kicad.org/10.0/en/cli/cli.html)。可使用 PATH 中的 kicad-cli，也可给环境变量 KICAD_CLI 指定可执行文件路径。对照用嘉立创专业版 4.1.128 的同板归档，按[跨板验证记录](validation-matrix.md)准备 `out/wide/matrix.json` 及其引用的原件。

```powershell
node tools/fetch-datasets.mjs --extended
node tools/kicad-batch.mjs --out out/verify-v2/kicad-10
node tools/kicad-batch.mjs --topology --out out/verify-v2/kicad-topology
node tools/dual-clearance.mjs --out out/verify-v2/dual
node tools/engineering-report.mjs
```

首次采集使用新目录。已有 KiCad 原生结果时给对应的 kicad-batch 命令加 `--replay`，它会检查输入、报告哈希、文件名与版本，再重算对账。局部对照重采时另指定新目录保留旧证据。综合页默认汇总上列固定路径。可单独执行 `node --test test/engineering-review.test.js` 复测边界。

- **原生板**。12 份扩展板、5 份功率板完成检查。空文件 ext-hall 单列跳过。单独加载 PCB，未加载配套项目规则或原库。共 6,219 条错误、4,394 条警告，另有 224 条未连接。报告含缺库等环境差异。
- **对象对账**。接触类 KiCad 22 条、本地 1,112 条，按 UUID 一对一匹配 6 条。间距类 KiCad 2,725 条、本地 2,639 条，匹配 174 条。本地假设间距为 0.2 mm。仅本地就有 161 条接触、1,110 条间距缺可比 UUID。坐标线索另记，未计为对象一致。未完成逐项归因，不能由这些计数推算准确率。
- **同层局部间距**。从已有嘉立创判词抽取 8 条可复核间距，去掉一个重复代表对。在 KiCad 中按原尺寸和 0.1524 mm 规则重建 7 个局部样本，7 对实测差均在 0.0001 mm 内。另将每对的一个对象平移 10 mm，7 个对照均无相关违规。只有 1 对在嘉立创侧能唯一定位，6 对尚有其他候选。没有执行整板跨格式等价验证。
