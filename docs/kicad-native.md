# KiCad 原生 DRC 独立验证

2026-12-26 · F175。68 份固定样本中取得 67 份原生报告，63 份可对照接触和间距，30 份有单方或未配对记录。余下 4 份缺少可比铜图元，另 1 份为空文件。两边都没有报出某类违规，仍须检查图元覆盖、规则和网络身份。

## 如何运行

在仓库根目录运行，Node.js 20 以上。原生采集需要 KiCad。默认查找 PATH 和常用安装目录，可用环境变量 `KICAD_CLI` 指定版本。单板直接调用时 KiCad 可读取相邻的同名工程设置。铜账按显式要求值或默认假设 0.20 mm 扫描，不自动继承工程网络类。保留原始报告时留意命令输出的临时目录。

```powershell
node tools/kicad-drc.mjs "板.kicad_pcb" --required 0.20 --keep-report --json out/check.json
node tools/kicad-drc.mjs "板.kicad_pcb" --report "原始报告.json" --required 0.20 --fail-on-mismatch --json out/replay.json
node tools/kicad-controls.mjs --out out/controls-new
```

单板命令已随铜账技能分发，入口为 `node scripts/copperledger.mjs kicad-drc`。KiCad 原生 JSON 与嘉立创判词格式不同，不能混用。单板报告按文件名核对，仍需使用者确认版本。批量回放还校验清单哈希、板副本、报告字节、引擎版本及采集参数。

批量采集按清单复制 PCB 到独立目录，不随附原工程规则和器件库。原始样本需先按 [清单说明](datasets.md) 准备，扩展与拓扑板的缓存路径见 [历史复核](cross-check.md)。使用全新的输出目录。已保存原始报告时追加 `--replay`，无需安装引擎或保留下载缓存。每批只用同一版本。混合版本、输入不符或采集不完整会返回 3，失败的回放另存错误记录。

```powershell
node tools/kicad-batch.mjs --out out/native/extended --all-track-errors
node tools/kicad-batch.mjs --topology --out out/native/topology --all-track-errors
node tools/kicad-batch.mjs --main --out out/native/main --all-track-errors --collect-only
```

本次 10.0.9 读取主清单 50 份时有 12 份加载失败，初次采集退出 3。其中 11 份明确提示格式过新，1 份的封装变换不能解析。检查 `collection.json` 确认错误原因后，按以下方式重放可读组，仅对余下输入用隔离的 11 候选版重新采集。未修改板文件版本号。候选版构建为 `11.0.0.rc1.482.g66dc8bce3c`，引擎版本字段为 `11.0.0`。

```powershell
$rows = (Get-Content -Raw out/native/main/collection.json | ConvertFrom-Json).results
$good = @()
$retry = @()
foreach ($row in $rows) {
  if ($row.ok) { $good += @('--only', $row.id) }
  elseif ($row.error) { $retry += @('--only', $row.id) }
}
if ($good.Count) {
  node tools/kicad-batch.mjs --main --out out/native/main --all-track-errors --replay @good
}
# 将当前进程的 KICAD_CLI 指向可读新版格式的程序后再执行下一段。
if ($retry.Count) {
  node tools/kicad-batch.mjs --main --out out/native/preview --all-track-errors @retry
}
```

## 本次逐板统计

表中三列数字依次对应 KiCad 判词、铜账判词、严格匹配的 UUID 对。多重记录按次消耗。两边对象身份冲突时拒配，位置补充单列。表中判词只来自完成对照的板。另有未连接网络、板边、丝印等类别，不进入这两列。

| 版本和范围 | 原生报告 | 可对照 | 有分歧 | 接触 | 间距 |
|---|---:|---:|---:|---:|---:|
| 10.0.9 主清单 | 38 | 35 | 15 | 9 / 37 / 3 | 2653 / 8943 / 2522 |
| 10.0.9 扩展 | 12 | 12 | 10 | 20 / 44 / 14 | 2588 / 11311 / 2442 |
| 10.0.9 拓扑 | 5 | 5 | 3 | 0 / 0 / 0 | 176 / 157 / 153 |
| 11 候选版 主清单补测 | 12 | 11 | 2 | 0 / 28 / 0 | 50 / 236 / 50 |

在两组 17 份扩展和拓扑板上保留同一批原生报告及相同板字节。两轮都已采用扩大后的搜索半径。修正焊盘朝向、长圆轮廓与旧版对象身份后，铜账接触 1217 → 44，严格匹配 4 → 14。间距 12589 → 11468，严格匹配 1060 → 2595。不能将全部变化归于同一个修复。

- 余下的 44 对接触中，14 对与原生报告严格匹配，另有 20 对属于同一封装明确声明的网络桥组。其余 10 对保留待查。判词明细 `cmp.unmatchedContactDetails` 带层、网络、位置线索和网络桥声明，声明本身不免除告警。
- 同批另有 6 对接触仅 KiCad 报出，均位于 ext-evb，涉及无网名的封装铜线。当前异网扫描要求双方有明确网名。
- 9 份板的原生间距记录数恰为 499，无法据此确认原生报告覆盖了每一处违规。未带项目规则、未建模图元、无网铜、区域局部间距及原生类型差异都可能影响比较。具体对象仍需结合原始工程判断。

## 受控复核

- 走线 18 组均符合预期。含 0.18 / 0.20 和 0.27 / 0.30 mm、低于和高于要求 1 µm、等于阈值、同网、异层、正交交叉和移开对照。等于阈值时铜账明确保留未裁定。
- ext-x1 的 SWD1 局部复例中，焊盘 0.7 × 2.5 mm，中心距 1.5 mm。将封装角重复叠加会算出重叠 1 mm。按板上绝对角处理后，−90°、45° 与 67.5° 三组均得到 0.8000 mm。原生要求值 0.9 mm 时均报告间距不足，0.2 mm 时均无此告警。长圆肩部另测 0.1000 mm。
- 归档的 35 份嘉立创板号一致的 IR 与报告中，6 份含 1164 条孔对记录。普通圆过孔 1157 对分 13 组投影，正例及移开 5 mm 负对照均逐对核实。孔中心距在夹具中小于 500 nm 时，10.0.9 实测报告近同位，原始距离仍保留。另 7 对含焊盘，在独立夹具中检查。5 对圆形焊盘孔均能复现，每对两条相同的原生报告按一个对象对计数。jlc-h610 的 PL11 和 PL10 两处槽孔净距分别为 0.033788 mm 与 0.246907 mm，要求 0.29972 mm，KiCad 未报告对应孔间距告警。移开后 7 对均无此告警。槽孔结论未确认。局部投影只验证相应几何，不验证整板，也无法仅凭板号证明归档同版。

复算代码和回归测试见 `tools/kicad-controls.mjs`、`src/evidence/drillFixture.js`、`test/kicadpcb.test.js` 和 `test/cross-check.test.js`。外部板文件及本机生成的原始 JSON 不进入仓库。
