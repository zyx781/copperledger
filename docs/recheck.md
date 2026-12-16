# 封装原点、空网名与 KiCad 重复检查

2026 年 12 月 16 日，F136–F139。完整工作区可打开 [逐板复核报告](../out/verify-v4/index.html) 和 [普通导入扫描](../out/verify-v4/scan.md)。这些本机输出和原始板文件不随源码分发。上次结果见 [F135 记录](cross-check.md)。

本轮用嘉立创专业版 4.1.128 已归档的板号、DRC、网表和本地工程复算。客户端处于在线模式，未切换模式、上传工程或改写任何原板。新增的 `--pad-refs` 采集路径仍缺少编辑器实机验证。KiCad 复测使用本机 10.0.6。

## 封装与绑定

先扣除封装 CANVAS 原点，再按器件位姿镜像、旋转、平移。普通导入复扫 87 份，82 份完成，5 份不适用，0 份失败。下表列出连通统计发生变化的全部 8 份，比较 `out/verify-v3/scan.json` 与 `out/verify-v4/scan.json`。普通扫描依赖导入覆盖率，仍有 21 份焊盘覆盖不全。接触对和断网数变化衡量导入差异，不能用作板子已修复的证明。

| 工程 | 接触对，前 → 后 | 断网，前 → 后 |
|---|---:|---:|
| jlc-x86 | 127 → 22 | 32 → 19 |
| jlc-ra6e2 | 6 → 0 | 4 → 3 |
| oshwhub-tspi3m | 1086 → 6 | 79 → 24 |
| oshwhub-moji2 | 22 → 0 | 14 → 5 |
| oshwhub-usb-card | 11 → 0 | 6 → 1 |
| oshwhub-mocintosh-dock | 30 → 10 | 89 → 8 |
| oshwhub-sample9 | 197 → 10 | 37 → 4 |
| oshwhub-b10 | 28 → 0 | 19 → 6 |

另对 37 份 EPRO2 做关联导入。30,706 条 PAD_NET 对应 30,571 个器件焊盘、45 个封装过孔和 90 个例外。`board.bindingExceptions` 保留证据和未恢复原因，未归因 0 条。未向导电图添加这 90 条记录。

| 工程 | 记录 | 处理 |
|---|---:|---|
| oshwhub-eda-pager | 80 | 原库与编号相符，局部封装缺少 U3 的 72 个、U1 的 8 个焊盘。U3.73 仍指向 GND，U3.79 指向 $1N109，需原设计确认 |
| jlc-x86 | 6 | 缺 3 个器件实例，没有可据以放置的坐标。保留原绑定并要求复核 |
| oshwhub-tspi3m | 4 | M1–M4 孔径与外径均为 125.9842 mil，约 3.200 mm。只记录孔位置和尺寸 |

其中 8 条标记 `requiresReview`。3 份同板 Protel 2.0 网表确认 1,825 条，新增网名 0。遮挡这批已知网名后全部恢复，错填 0。这项对照只检验既有证据的恢复能力。

## 旧判词逐条复算

按原始工程哈希和 PCB UUID 重建 21 份同板输入，逐索引对照 1,929 条判词。原先已确认的 141 条保持原分类。新增以下 3 条铜到槽孔间距违规，合计 144 条，其中铜间距 13、孔距 127、板边 4。KiCad 局部夹具单独验证既有铜间距 10 对、孔距 127 对，移开后对应告警均消失。新增的 3 条和板边项仅有同板复算证据。

| 工程 | 对象 | 本地净距 mm | 要求 mm |
|---|---|---:|---:|
| oshwhub-sw3538-pd | e26503 × e30797 | 0.0900341 | 0.1000 |
| oshwhub-b3 | e35/e7 × e147e23 | 0.1424597 | 0.1524 |
| oshwhub-b3 | e112/e12 × e147e24 | 0 | 0.1524 |

旧的 1,764 条均有距离或距离上界，1,763 条与归档引擎数值相符，吻合项最大绝对差小于 0.00005 mm。除新增确认 3 条之外，以下 **1,761 条保留为 spacing-review**，不能自动豁免，计入待复核数和 `verdict --fail-on any`。另有 16 条长度或差分约束、8 条网表不一致，均为非几何项。

- 1,736 条网络身份不足。sample9 的 U47 共 548 个空网名焊盘，其中 525 个涉及 1,723 条。其余为 sample6 的 12 条、b2 的 1 条。
- 24 条涉及 sample6 的板框和开槽。几何接触可复算，是否允许要核对加工意图。
- 1 条为凉山派内电层 e5041 × e5040。限值 0.254 mm，原报告 0.252599 mm，本地约 0.2539985 mm。直接从原始顶点到对方直线段得到上界 0.253999461 mm，严格低于限值，但与引擎差异未消除。保留见证点与线段，不能凭输出小数位推断制造精度。

优先查 **U47 的 45 个空网名焊盘**。每个接触两个不同的已命名网络，排除钻孔重复计数后共 118 处。孤立走线和过孔在 KiCad 载入时可能被重新赋网，第一轮仅复现 24 处。最终夹具把直线铜段改写为同形椭圆焊盘，过孔用孔径和外径相同于原对象的通孔焊盘，接触双方固定在不同测试网。118 处均复现，逐对移开 12 mm 后 118 处对应告警均消失。此实验只能确认几何接触，缺失网名仍需对应版本的原理图、网表或作者确认。

**2026-12-16 后续（F141）**：查 U47 的来源发现它是 PCB 独有的 548 脚 BGA 封装（封装名
`BGA-548_L15.0-W15.0-P0.50-TL_NXP_MIMX8ML`），不在 48 份 SCH_PAGE 的位号中，全部 548 个焊盘无网络
绑定，且与 U18 的焊盘区域重叠。重新导入并跑新分类器后，sample9 的 1,723 条不再逐条挂
`spacing-review`，而归为 `real-clearance` + `rootCause: orphan-footprint`（同一个根因：删除该
封装或补回原理图/网表）。F140 新 11 份报告合计待复核 **1760 → 37**（证据与复算见 F141）。

## KiCad 原生板重复检查

每张板分两批各 8 轮，均在独立目录执行，按 [KiCad 命令行文档](https://docs.kicad.org/10.0/en/cli/cli.html) 启用 `--all-track-errors`。配套文件的版本与哈希见 [清单](../datasets/repeat-projects.json)。ext-r5 使用同版 .kicad_pro，最小间距 0.127 mm。ext-evb 使用同版 .pro，KiCad 有填充策略转换警告，无法保证旧规则全部生效。与只提供 PCB 的旧批次条件不同。

| 工程 | 单次报告条数 | 每轮均有 | 两批各自并集 | 实际复核 |
|---|---:|---:|---:|---|
| ext-mjuart | 57 | 57 | 57 | 逐条一致 |
| probe-4 | 629 | 629 | 629 | 逐条一致 |
| ext-evb | 697 | 697 | 697 | 10 对在短路和间距间切换，两侧铜面重叠，一侧为 R25 或 5.0V/3.3V1 的无网名封装铜线 |
| ext-r5 | 211–212 | 211 | 212 | NT1.1 与 R11.1 边界相切，7/16 轮报短路。NT1 带网络桥定义，需核对设计意图 |

按对象与规则组比较多重集合，保留重复数量和每轮报告索引。优先用板内 UUID，旧格式临时 UUID 改按位置与描述匹配。仅在复核时额外读取封装铜线，匹配不唯一就停止。相同对象短路与间距的互换作为同组差异列出。4 张板两批并集的 SHA-256 分别一致。ext-evb 和 ext-r5 原始判词仍有波动。集合相同不能证明 KiCad 单轮结果必然稳定。

### 单独的跨引擎检查

额外用 `node tools/kicad-drc.mjs datasets/cache/kicad-complex-hierarchy.kicad_pcb --json out/verify-v4/kicad-direct.json` 检查一张演示板。本地按假设的 0.2 mm 规则多报 34 对，未取得此板同版工程规则，不能据此认定误报或漏报。这张板不在上述 4 张波动板内。

## 复现

需要完整本机输入，包括 `datasets/cache`、`datasets/engine-drc`、`out/wide/matrix.json`、`out/engine-4.1.128`、`out/wide-engine-4.1.128`、`out/alternate-4.1.128`、`out/verify-v2` 与 `out/verify-v3` 的网表、原生板和 `drills-final` 基线。用另一份完整工作目录运行，保留旧归档并从不存在的 `out/verify-v4` 开始。将 `kicad-cli` 加入 PATH 或设 `KICAD_CLI`。若配套文件已有缓存，可按清单校验并复用。

```powershell
$dir = New-Item -ItemType Directory -Path out/verify-v4/project-trial -Force
foreach ($r in (Get-Content datasets/repeat-projects.json -Raw -Encoding UTF8 | ConvertFrom-Json)) {
  $file = Join-Path $dir.FullName ($r.id + $r.extension)
  Invoke-WebRequest -Uri $r.url -OutFile $file
  if ((Get-FileHash -LiteralPath $file).Hash -ne $r.sha256) { throw '配套工程哈希错误' }
}
node tools/dataset-scan.mjs --json out/verify-v4/scan.json --md out/verify-v4/scan.md --mech-check
node tools/binding-audit.mjs --out out/verify-v4/bindings
node tools/dual-clearance.mjs --out out/verify-v4/clearance
node tools/dual-drills.mjs --refresh --out out/verify-v4/verified
node tools/dual-contacts.mjs --out out/verify-v4/contact-final
foreach ($batch in 'a','b') {
  node tools/kicad-repeat.mjs --full --repeat 8 --projects $dir.FullName --out "out/verify-v4/repeat-$batch"
  if ($LASTEXITCODE) { throw 'KiCad 复测失败' }
}
node tools/review-report.mjs
```

最后一步会重新校验板文件、局部夹具、报告哈希、前后判词和两批差异，生成 `summary.json` 和 `index.html`。并集不一致时返回非零退出码，原始单轮波动仍独立展示。
