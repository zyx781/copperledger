# 数字 → 命令对照表（评委验数用）

> `docs/summary-2000.md` 里出现的每个数字，都能用下面某一条命令在当前仓库里复现。
> 全部命令**不需要装 EDA、不需要网络、不需要 npm install**，只需要 Node ≥ 20。
>
> 约定：一律在仓库根目录执行；`node bin/copperledger.js` 可简写为 `cl`。

---

## 0. 三十秒验证路径

```bash
node --test                        # 119 项单元测试，零依赖
node bin/copperledger.js selftest  # 22 项几何/单位自检
node bin/copperledger.js cases     # 5 个案例、87 条断言，全部离线
```

三条都通过，说明工具本体是好的。下面才是具体数字。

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

## 2. 「clearance 0.40157 → 0.102 mm」与「基准 10 mil，残差 1.4e-6」

```bash
node bin/copperledger.js units --drc 0.40157
# → DRC 报告值 0.40157 → 0.102 mm

node bin/copperledger.js units --check
# → 推断 0.254000365 mm（期望 0.254），最大相对误差 0.000001437
```

## 3. 「修好 4 / 新增 0 / 判词未变 428 → PASS」

```bash
node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --out out/v-before.json
node bin/copperledger.js verdict cases/case1-driver/ir.json --drc cases/case1-driver/drc.json --out out/v-after.json
node bin/copperledger.js regress --before out/v-before.json --after out/v-after.json
```

```
before 判词 446  真实 4
after  判词 428  真实 0
修好 4 / 新增真实违规 0 / 判词未变 428 / 分类改变 0
结论：PASS
```

> 顺便：把 `drc.json` 当 verdict 报告喂进去，`regress` 会直接报错退出（退出码 2），
> 而不是安静地输出 `0/0/PASS`。这条是 findings F25。

## 4. 「PFC 板 76 连通体 / 0 短路 / 4 未连接」「碳化硅模块 180 / 1 / 16 / 0」

```bash
node bin/copperledger.js conn cases/case4-pfc/ir.json
node bin/copperledger.js conn cases/case2-sic/ir.json
```

## 5. 「三源对账：1915 = 1915、1718 = 1718，板框 120.00×145.00 mm」

```bash
node bin/copperledger.js reconcile cases/case4-pfc/ir.json --gerber cases/case4-pfc/gerber.zip
```

`gerber.zip` 是编辑器"一键导出 PCB 制版文件"的原包（204 KB），已随仓库提供。

## 5b. 「制造输出侧：2393 / 2393 配上，156 个连通体里没有一个是跨网的」

同一条命令的后半段输出：

```
制造输出侧连通重建（Gerber 里没有网络名，网络是从版图贴上去的）:
  Gerber   图元 16042，铜层 1/2，贯通连接 1718，连通体 156
  版图     连通体 76，短路 0
  贴合     有网络的图元 2393，配上 2393，配不上 0（按 F15 排除覆铜轮廓 31 个）
  制造输出里同时含多个网络的连通体：0
```

> ⚠️ 别把「版图 76 vs Gerber 156 个连通体」当成差异：版图覆铜按"只与同网合并"处理，
> 会把大片同网铜并成一体（findings F26）。这一项只比"有没有跨网连接"，不比条数。

## 6. 「200V 一次侧 0.3513 / 0.3082 mm，覆铜之间 0.0399 mm」

```bash
node bin/copperledger.js elec cases/case2-sic/ir.json --config cases/case2-sic/elec.json
```

⚠️ 这里的**要求值**（1.0 mm、0.152 mm）由 `elec.json` 显式声明：1.0 mm 是本案例声明的
工程取值，0.152 mm 来自这块板自己的规则矩阵（5.9843 mil）。工具不代替安规标准。

## 7. 「受控实验：4 处应检出的全命中，3 处不应报的一条没报」

```bash
node bin/copperledger.js cases -v                        # 看 case3-seeded 的 mustFind 逐条
node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json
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

原来的说明（保留）：

```bash
node bin/copperledger.js import 你的工程.epro2 --all
```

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
**2 个连通体 / 0 短路 / 0 未连接 / 0 悬空**——net B 的焊盘正好落在 net A 覆铜的洞里。

## 10. 「22 项自检 / 138 项单元测试 / 5 案例 87 断言」

```bash
node bin/copperledger.js selftest   # 22/22 通过
node --test                         # ℹ tests 119  ℹ pass 119
node bin/copperledger.js cases      # 5/5 个案例通过；断言 87/87
```

---

## 版本绑定

以上数字全部在 **嘉立创EDA专业版 4.1.123.e61f456f / Node 24.21 / Windows** 上实测。
客户端版本变化后，`units --check` 会先报警（它是唯一依赖引擎数值口径的自检项）。