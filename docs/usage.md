# 使用手册 · CopperLedger

> 面向三种人：想 30 秒验证它能不能跑的**评委**、想把它接进自己工程的**硬件工程师**、想接进 CI 的**自动化脚本**。
> 所有命令的输出都是本仓库实测原文，不是示意。设计依据见 [design.md](design.md)，实证见 [findings.md](findings.md)，边界见 [acceptance.md](acceptance.md)。

---

## 0. 环境

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 20（实测 20 / 22 / 24 全绿） | `node -v` |
| 依赖 | **零** | `npm ls` 为空；不需要 `npm install` |
| 构建 | **零** | 纯 ESM，clone 即跑 |
| 编辑器 | **可选** | 只有 `ir` / `drc` 两条命令需要嘉立创EDA 客户端在线；其余全离线 |

```bash
git clone https://github.com/zyx781/copperledger && cd copperledger
node -v                       # ≥ v20
node bin/copperledger.js      # 打印命令表
```

不想 clone 也能读结论：`docs/facts.md`（脚本生成的事实表）、`docs/acceptance.md`（验收表）、`docs/review-2026-12-closure.md`（外部评审 15 项收口）。

---

## 1. 三十秒：它是活的

```bash
node bin/copperledger.js selftest          # 几何与单位核心
node bin/copperledger.js units --check     # DRC 单位换算回归
node bin/copperledger.js cases             # 四个真实案例 + 跨案例回归
```

实测：

```
22/22 通过                                    ← selftest
推断 0.254000365 mm（期望 0.254），最大相对误差 1.437e-6     ← units --check
样本 4 组 → PASS：换算口径与既有结论一致
5/5 个案例通过；断言 88/88                     ← cases
```

三条都是**离线**的：不装编辑器、不联网、不需要工程文件。CI 里就是这个组合（见第 7 节）。

---

## 2. 输入从哪来：三条通道

判定系统吃两样东西：**IR**（版图规范化中间表示：图元 + 网络 + 叠层 + 规则）和 **DRC 报告**（引擎原始判词）。
IR 有两条来源，DRC 只有一条。

### 2.1 编辑器通道（有客户端时）

```bash
node bin/copperledger.js ir  --open 工程.eprj2 --out ir.json      # 读出 IR
node bin/copperledger.js drc --open 工程.eprj2 --out drc.json     # 采集判词（不解释）
```

- `--open PATH` 打开工程并新建会话；也可以 `--session ID` 复用已打开的会话。
- 常用附加参数：`--pcb UUID` 指定板子、`--name 显示名`、`--timeout 毫秒`、`--headless`。
- 大批量时 `--session` 复用会话比反复 `--open` 快得多。
- `drc` 只负责**采集**：原样记录引擎说了什么，一条都不解释。解释是 `verdict` 的事。

### 2.2 离线通道（没有客户端，CI 也能跑）

`.epro2` 是「导出工程」得到的包（zip + 明文记录流 `.epru`），所以能纯离线读：

```bash
node bin/copperledger.js import 工程.epro2 --list          # 这包里有几份文档、几块 PCB
node bin/copperledger.js import 工程.epro2 --all           # 全部板子一次盘点（构成/焊盘/覆铜/短路…）
node bin/copperledger.js import 工程.epro2 --out ir.json   # 导出规模最大的那块
node bin/copperledger.js import 工程.epro2 --doc UUID --out ir.json   # 指定板子
```

`--all` 的盘点表是它最实用的入口：一眼能看出哪块板值得判定。实测样本 8 块板、最大 4302 图元、最小 70 图元，其中一块 262 器件但一根线都没布。

> 离线通道没有 DRC（引擎不参与），所以 `import` 出来的 IR 只能走 `conn` / `elec` / `current` / `reconcile`，不能走 `verdict`。

### 2.3 仓库自带案例（不用准备任何文件）

```
cases/case1-driver/   四层驱动板（原始备份，未布通）        ir.json + drc.json + elec.json + current.json
cases/case2-sic/      碳化硅大电流降压数控模块（真实工程）   ir.json（纯离线读入）
cases/case3-seeded/   受控实验板：在真实板上植入已知间距的走线矩阵
cases/case4-pfc/      PFC 电源板（真实工程 + 真实 Gerber）
```

---

## 3. 工作流 A：这块板到底该不该信（判词归因）

```bash
node bin/copperledger.js verdict cases/case1-driver/ir.json \
       --drc cases/case1-driver/drc.json --out v1.json
```

实测输出（节选）：

```
判词归因：PCB1（4 ms）
  引擎判词 428 条（totalCount 428，状态 failed）
  输入指纹 IR 1253949e7b417597 / DRC bb4816af4adef9e1

  real-short         0
  real-clearance     0
  same-net-contact   0
  engine-noise       0
  unexplained        0
  connectivity       427   （非几何类，需另行裁决）
  netlist-mismatch   1   （非几何类，需另行裁决）

  真实违规（需处理）  0
  可豁免              0
```

五个几何类别：

| 类别 | 含义 | 门禁 |
|---|---|---|
| `real-short` | 异网铜实测接触/重叠 | **拦** |
| `real-clearance` | 异网铜实测净间距 < 规则要求 | **拦** |
| `same-net-contact` | 同网铜重叠（正常设计意图） | 放行 |
| `engine-noise` | 引擎报了，但本地几何找不到对应物 | 放行 |
| `unexplained` | 邻域里有多对图元都能解释、且分类不一致 | **默认不拦，但会明说"未裁定"** |

`connectivity` / `netlist-mismatch` 是非几何类（引擎的连通性/网表判词），本工具不替你裁决，只计数。

**参数**

| 参数 | 作用 |
|---|---|
| `--drc F` | DRC 报告路径（默认 `drc.json`） |
| `--out F` | 落盘完整报告（含每条判词的证据与图元对） |
| `--json` | stdout 输出 JSON |
| `--tol N` | 关联容差，默认 `0.002` mm |
| `--fail-on real` | 有真实违规 → 退出码 1（CI 门禁语义） |
| `--fail-on any` | 连 `unexplained` 一起拦 |

**退出码**：`0` 无真实违规 · `1` 有真实违规（`--fail-on`） · `2` **输入本身有问题**。
`2` 是刻意区分的：空 DRC `{}`、字段缺失、IR 不是合法 IR，一律退出 2 并打印字段路径——
把"我没读懂输入"说成"没有违规"是最坏的一种失败，所以它不会被算成通过。

---

## 4. 工作流 B：证明修复没有引入回归

这是本项目的中心主张：**修好一条 DRC，不等于可以把它当成修好了。**

```bash
# 1) 修前 / 修后各判一次
node bin/copperledger.js verdict cases/case1-driver/ir.json --drc cases/case1-driver/drc.json --out v-before.json
node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --out v-after.json

# 2) 各建一次连通（可选，但强烈建议）
node bin/copperledger.js conn cases/case1-driver/ir.json  --out c-before.json
node bin/copperledger.js conn cases/case3-seeded/ir.json  --out c-after.json

# 3) 对照
node bin/copperledger.js regress --before v-before.json --after v-after.json \
       --conn-before c-before.json --conn-after c-after.json \
       --require-conn --fail-on introduced
```

实测输出（节选，故意用"原始板 vs 植入缺陷板"当反例）：

```
  修好（真实违规消失）   0
  新增真实违规           4   ← 门禁看这一项
  判词未变               428
  可豁免项增减           +0 / -0
  未裁定（unexplained）  2
...
结论：FAIL —— 见上面的失败理由
```

门禁判定不是"新增数 > 0 就红"这么粗，它按**分类转移矩阵**看：

- 任何类别 → `real-*`：**FAIL**（新增真实违规）
- `real-*` → 任何非真实类别：**不算修好**（这是最容易被当成"修好了"的作弊路径）
- 连通短路数、未连接网络数增加：**FAIL**（判词干净但铜被连错，`--conn-before/--conn-after` 才能看到）
- 要求了连通通道却没给：`INCOMPLETE`，退出码 2，**不能当作通过**

**参数**

| 参数 | 作用 |
|---|---|
| `--before F` / `--after F` | 两个 `verdict` 报告（必需） |
| `--conn-before F` / `--conn-after F` | 两个 `conn` 报告，成对给 |
| `--require-conn` | 缺连通通道 → `INCOMPLETE` + 退出码 2 |
| `--loose` | 恢复旧宽松口径（真实→可豁免不算失败）；报告里会写明 `scope.strict=false` |
| `--fail-on introduced` | `pass`→0 / `fail`→1 / `incomplete`→2 |
| `--json` / `--out F` | 同上 |

报告里有 `stableDigest`（去掉 `generatedAt`/`inputs` 的指纹），可以直接写进 CI 基线做"结论有没有漂移"的比对。

---

## 5. 工作流 C：制造对账（版图 ↔ Gerber）

```bash
node bin/copperledger.js reconcile cases/case4-pfc/ir.json --gerber cases/case4-pfc/gerber.zip
```

`--gerber` 吃 zip 也吃解包目录。实测输出：

```
ok   板框尺寸（Gerber .GKO ↔ IR outline，双向）  Gerber 120.00×145.00mm vs IR 120.00×145.00mm，Δ宽 0 Δ高 0
ok   层 1：焊盘+过孔 ↔ Gerber flash          IR 1915（焊盘 329 + 过孔 1586）vs Gerber 1915，差 0
ok   层 2：焊盘+过孔 ↔ Gerber flash          IR 1718（焊盘 132 + 过孔 1586）vs Gerber 1718，差 0
ok   对账：版图铜都能在 Gerber 里找到对应      2393 / 2393（100%）
ok   对账：制造输出里没有多余的跨网连接        Gerber 156 个连通体，没有一个同时含两个网络
ok   对账：版图铜被 Gerber 铜完整覆盖          2393 图元 / 53946 采样点，覆盖率 100%
结论：对账通过
```

它在问的问题是：**你在版图里判成两个网络的铜，厂里会不会连成一体。**

| 参数 | 作用 |
|---|---|
| `--coverage-min 0.99` | 覆盖率下限（默认严格 1.0 太脆，见下） |
| `--unsupported unknown\|fail\|ignore` | 遇到 `%LPC`/`%AM`/`SR`/`IP` 这类不支持的制造语义怎么办（默认 `unknown` → 结论 `incomplete`） |
| `--tol N` | 尺寸容差 mm |
| `--json` / `--out F` | 同上 |

> 覆盖率要留 **0.02 mm 容差**：导出器光圈舍入最大 0.0009 mm，零容差在这块真实板上造了 179 个假报警。
> "碰上了"和"覆盖全"是两件事：一条 10 mm 走线只导出 1 mm，前者 100%、后者 11.8%。所以两者分开算（这是外部评审 R14 的产物）。

---

## 6. 工作流 D：电气与载流，以及给人看的报告

```bash
node bin/copperledger.js elec    cases/case1-driver/ir.json --config cases/case1-driver/elec.json
node bin/copperledger.js current cases/case1-driver/ir.json --config cases/case1-driver/current.json
node bin/copperledger.js report  cases/case3-seeded/ir.json --verdict v3.json --conn c1.json --out report.html
```

`elec` 实测：`ok POWER ↔ GND 最近 0.1996 mm / 要求 0.102 mm`——域怎么划、要求多少距离**由配置声明**，工具不猜；跨域连通用全板连通重建判断（能抓到经第三方铜的传递短接）。
`current` 实测：`L_A 0.3 A → 温升 0.854 ℃` 合格，`OVER $1N850 1 A → 13.183 ℃` 超限并按 IPC-2221 给出至少需要多宽。

- 两个命令都带 `--fail-on breach` / `--fail-on over` 做门禁（超限时退出码 1，实测如此）。
- **假设段落必须和结论一起读**：`elec` 只算同层二维净间距，不做爬电距离/槽孔/三维电气间隙；`current` 是 IPC-2221 公式的工程近似，不做电-热仿真。
- `report` 生成**单文件 HTML**（实测 121.9 KB，零外部依赖），可以直接发给评委或贴进 issue。

---

## 7. 接进 CI

最小门禁（离线，无客户端）：

```yaml
- run: node --test                                                   # 161 条单测
- run: node bin/copperledger.js selftest
- run: node bin/copperledger.js cases
- run: node bin/copperledger.js verdict cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --fail-on real
- run: node tools/facts.mjs --check                                  # 文档里的数字有没有漂
- run: node tools/bench.mjs                                          # 受控标注集：真实缺陷被豁免必须为 0
```

回归门禁（两版工程对比）：

```yaml
- run: node bin/copperledger.js regress --before ci/baseline-verdict.json --after out/verdict.json \
       --conn-before ci/baseline-conn.json --conn-after out/conn.json --require-conn --fail-on introduced
```

本仓库的 `.github/workflows/ci.yml` 就是这么写的（node 20/22/24 × ubuntu/windows），
其中包括一条**反向断言**：把 DRC 换成 `{}` 必须退出 2，防止"空输入被判通过"回归。

---

## 8. 当库用

判定核心都是纯函数，可以绕开 CLI：

```js
import { classifyViolations, CLASSES } from './src/verdict/classify.js';
import { validateDrcInput } from './src/verdict/inputs.js';

if (validateDrcInput(drc).length) throw new Error('输入不合法，不是"没有违规"');
const r = classifyViolations(ir, drc, { tolMm: 0.002 });
console.log(r.realCount, r.counts.unexplained);
```

模块划分：`src/ir/`（IR + 单位 + 导出包）、`src/geom/`（几何与网格索引）、`src/verdict/`（连通/归因/回归/电气/载流）、`src/gerber/`（RS-274X 与对账）、`src/report/`。

---

## 9. 常见坑

1. **DRC 报告值不是 mm**。它是 10 mil 基准的单位：`0.40157 → 0.1020 mm`。用 `units --drc 0.40157` 换算，别手除。
2. **IR 里坐标统一 mm**。PCB/封装内部用 mil，`import`/`ir` 已归一；自己拼 IR 时给 mm，否则 `validateIR` 会按字段路径报错。
3. **`.epro2` 是明文**：zip 里是 `.epru` 记录流。所以它能在没有客户端时读——也所以**里面有原始工程数据，往外发之前看一眼**。
4. **Windows PowerShell 管道会打碎中文**。捕获输出请重定向到文件再读，或直接 `node script.mjs`：
   `node bin/copperledger.js cases > out.txt 2>&1`。
5. **`--json` 是给机器的**，stdout 只有 JSON；人读的输出带假设段落，别把它当噪声删了。
6. **`verdict` 需要 IR + DRC 两样**。只有 `.epro2` 时走 `import` + `conn`/`elec`/`current`/`reconcile`，别硬套 `verdict`。
7. **`report` 的 HTML 是自包含的**，但链进 HTML 的数据来自你给的 JSON；重跑要重新生成，不会自动更新。

---

## 10. 它做不到什么（读结论前先读这段）

1. **DRC 通道的召回率上界 = 引擎 DRC 的召回率**。它裁决判词、揭穿豁免，不替代发现。
2. 不做电路拓扑正误判断、不做电-热-EMI 场仿真。
3. 电气判词只覆盖同层二维净间距、跨域连通、载流三类；域与要求距离由配置声明。
4. 对象关联有边界：同一邻域多对图元都能解释且分类不一致时，结论是 `unexplained`——不裁定、不豁免。
5. `units --check` 是固定样本回归，不做实时测量，所以**不能**替代版本漂移报警。
6. 内层 Gerber 的 `.G<n> → 14+n` 映射没有内层板样本实测。
7. 覆盖率是下界估计（0.2 mm 采样 + 0.02 mm 容差），不是解析证明。

完整清单与每条的证据强度见 [acceptance.md](acceptance.md)。