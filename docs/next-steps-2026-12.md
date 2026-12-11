# 下一步要做的事（2026-12-11 版）

> 仓库：**https://github.com/zyx781/copperledger**
> 克隆：`git clone https://github.com/zyx781/copperledger.git`
> 截止：2027-02-12（还有约 9 周）。本文件只回答一个问题：**接下来做什么，按什么顺序，怎么算做完。**

---

## 0. 现在站在哪里（全部可复核）

| 项 | 当前值 | 一条命令 |
|---|---|---|
| 命令 | **21 / 21** | `node bin/copperledger.js --help` |
| 单元测试 | **367 项 / 36 文件** | `node --test` |
| 自检 | **22 / 22** | `node bin/copperledger.js selftest` |
| 案例 / 断言 | **5 / 5、88 / 88** | `node bin/copperledger.js cases` |
| 单位回归 | 0.254000365 mm（残差 1.437e-6） | `units --check` |
| 实证条目 | **F1 – F73** | `docs/findings.md` |
| 外部语料 | 30 块抽样（F70），按 manifest 下载 | `docs/datasets.md` |
| 受控标注 | **7 条**（4 正 / 3 负） | `node tools/bench.mjs` |
| 判词工作台 | 21 条命令之一，浏览器冒烟 16 项 | `node bin/copperledger.js ui --open` |

四个入口：数字 → [`docs/evidence.md`](evidence.md)；结论 → [`site/index.html`](../site/index.html)；
自己查 → `copperledger ui`；踩过的坑 → [`docs/findings.md`](findings.md)。

---

## 1. 判定标准：什么算"做完"

每个任务必须同时满足三条，缺一条就不算完成：

1. **有可复现数字**：一条命令 + 一个期望值，任何人 clone 下来都能得到同一个数；
2. **有反向门禁**：把实现改回旧行为，CI 必须红（`test/review-2026-12.test.js` 是模板）；
3. **5 分钟内能演示**：陌生人从全新目录开始，不读源码也能看到一条证据。

---

## 2. 本轮已经修掉的（不是计划）

### 2.1 断口 CSV 只导前 40 条（自己抓自己）

- **现象**：界面写着"完整清单导出断口 CSV"，实际只有 40 行。
- **根因**：`buildConnectivity` 默认 `topN = 40`（那是给终端看的上限），工作台直接拿它的
  `opens` 去导 CSV，于是 91 个未连接网络静默少了 51 个。
- **修法**：`src/web/server.js` 里按 `topN: 20000` 重建连通（展示仍由视图模型自己限 400 条，
  并写明"另有 N 个未列出"）；测试新增一条断言：**CSV 行数 = `summary.openNets`**。
- **证据**：`node --test test/web.test.js` 全绿；case3 实测 `openNets 91 / CSV 91 行`。
- **为什么要写进报告**：这正是本项目禁止的"把没列出来写成没有"（F25/F32/F49/F59/F60），
  而它是在 UI 层复发的第六次——说明"每加一层出口就要重做一次这条断言"。

---

## 2.5 P0 执行进度（2026-12-11）

| # | 任务 | 状态 | 提交 |
|---|---|---|---|
| P0-1 | 浏览器冒烟固化为 `tools/ui-probe.mjs`（23 项，无浏览器退出 2） | **已完成** | `a99f79e` |
| P0-2 | `.cl-ui` 生命周期（7 天清理 / `ui --clean` / health 报用量 / 界面显示体积） | **已完成** | `3a7c5b9` |
| P0-3 | 两版上传对照（各自一套 ir+drc，走同一 regress；无 DRC 一侧 422） | **已完成** | `b26d975` |
| P0-4 | 导出与 CLI 同源（HTML 逐字节、证据包 parts/摘要一致） | **已完成** | `04effb1` |
| P0-5 | 性能基线 `tools/ui-bench.mjs` + `docs/perf.md` | **已完成** | 本次提交 |
| P1-3 | 规则自洽 F11：`rules` 命令（要求间距 vs 铺铜回退量，假豁免/误报两侧）+ F3 三组对照测试 | **已完成** | 本次提交 |
| P1-2a | 机制夹具 `case5-mech`：10 种断口各一格，逐条钉住类别/机制/净间距；顺带抓出 F74/F75 两个分类缺陷 | **已完成** | 本次提交 |
| P1-1a | 标注工具链：确定性分层抽样 `tools/pick-labels.mjs` + 校验 `tools/label-check.mjs`（双格式、双人/裁决、一致率） | **已完成**，候选 6/40（缺口 34 如实报） | 本次提交 |
| P1-1b | 标注集 7 → 40（需更多真实板 DRC + 双人复核） | 未开始 | — |
| P1-2b | 12 类错误在**真实板**上植入（需 EDA 客户端） | 未开始 | — |

P0 之后的数字：测试 375 项 / 39 文件；`ui-probe` 23 项；`case2` 4302 图元 fit 重绘 P95 2.3 ms；
合成 10 万图元 P95 45.8 ms；首屏 1.6–1.8 s（其中案例库断言约 1.3 s，已列为 P2 优化项）。

---

## 3. P0（本周 12/12 – 12/16）：让工作台能被陌生人信任

| # | 任务 | 估时 | 为什么现在做 |
|---|---|---|---|
| P0-1 | 浏览器冒烟固化为 `tools/ui-probe.mjs` | 0.5 天 | 现在它是一次性脚本（gitignored），换机器没人跑 |
| P0-2 | `.cl-ui` 上传目录生命周期 | 0.5 天 | 只增不减；用户不知道占了多少磁盘 |
| P0-3 | 两版**上传**对照 | 1 天 | 现在的对照只能选案例库，真实需求是"我改完的板 vs 改前" |
| P0-4 | 导出与 CLI 同源一致性测试 | 0.5 天 | UI 与 CLI 走两条出口，没有断言绑住 |
| P0-5 | 工作台性能基线 | 0.5 天 | 4302 图元已知；10 万图元从未测过 |

### P0-1 浏览器冒烟 → 正式工具

- **现状**：`POLYGON` 焊盘"跟随缩放漂移"这类 bug，静态截图看不出来，只有像素级探针能抓。
  探针现在在 `.cl-ui-smoke.mjs`，被 `.gitignore` 吃掉。
- **做法**：搬成 `tools/ui-probe.mjs`；Chrome/Edge headless + CDP；保留 16 项断言
  （含 16 个自定义焊盘的包围盒中心像素检测，三种缩放状态）；**找不到浏览器时退出 2**
  ——与 `tools/kicad-drc.mjs` 同一规则："没检查"不是"通过"；`--json` 供脚本消费。
- **验收**：`node tools/ui-probe.mjs --json` → `{"ok":true,"total":16}`；无浏览器 → 退出 2 且打印"未检查"。
- **不放进 CI 矩阵**（ubuntu runner 没有稳定 Chrome），改为写进 `docs/evidence.md` 的一条命令。

### P0-2 上传目录生命周期

- **做法**：启动时清理 >7 天的 `.cl-ui/<id>`；`/api/health` 报当前占用；顶栏或左栏显示
  "本次会话 N 个文件 / X MB"；`ui --clean` 立即清空。只允许删 `.cl-ui/` 下自己创建的子目录。
- **验收**：临时 `uploadsDir` 下建 3 个 session → `--clean` 后目录为空、无关文件不受影响（测试）。

### P0-3 两版上传对照

- **做法**：`/api/regress` 增加 `{uploadBefore, uploadAfter}`；对照页加"用上传的板"入口
  （两个拖放位）；结果行仍可点跳转到对应板并选中同位置判词。
- **验收**：把 case3 与 case1 各复制一份拖进去 → 正向 PASS（修好 4 / 新增 0）、反向 FAIL（新增 4）；
  `node --test test/web.test.js` 增两条。

### P0-4 导出与 CLI 同源

- **做法**：同一案例分别走 UI 路径（`buildHtmlReport` + `packEvidence`）与 CLI 路径
  （`cmdReport` / `cmdPack` 落盘），比对去掉时间戳与路径后的结构；证据包比字节。
- **验收**：新增 2 条测试；再故意改坏一处（如 verdict 少一条）必须红。

### P0-5 性能基线

- **做法**：`tools/ui-bench.mjs`（CDP）：首帧时间、fit、连续缩放 30 帧的 P95；
  用 4302 图元（case2）与合成 10 万图元板各跑一次，结果写 `docs/perf.md`。
- **验收**：4302 图元 P95 < 50 ms/帧；10 万图元"能开、能点、不假死"（记录实测数字，不承诺 60 fps）。

---

## 4. P1（12/17 – 12/30）：把"准不准"从 7 条扩到可辩护

### P1-1 标注集 7 → 40 条（3–4 天，最高优先）

- **为什么**：`docs/acceptance.md` 的 M3（噪声识别准确率 ≥95%）是唯一**没有任何数据**的指标；
  7 条只能回答"能不能做对"，不能回答"统计上多准"。
- **做法**：从 30 块语料抽 12 块，按判词分层抽样 40 条（≥10 条争议/难例）；
  双人独立标注 + 第三人裁决；每条带 `provenance` / `split` / `holdout`；
  `tools/bench.mjs` 输出混淆矩阵、Wilson 置信区间、逐条证据。
- **验收**：`node tools/bench.mjs --json` 给出 recall / precision / 豁免率 / 误报率 + 区间；
  **"真实缺陷被豁免 = 0"仍成立**；所有分歧条目写进 findings 新编号。

### P1-2 12 类错误植入（3 天）

- **现状**：目前只有 6 组间距 + 1 例覆铜边短路；roadmap W4 的"12 类"未开始。
- **清单**：端点差一步 / 走线中途断 / 跨域直连 / 载流不足 / 反焊盘缺失 / 热焊盘辐条不足 /
  过孔未连 / 覆铜孤岛 / 板框外焊盘 / 同网微缝 / 网表不一致 / 间距临界（ε 跨阈）。
- **验收**：每类 ≥2 正例 + 1 负例；`cases` 断言数从 88 上升；每类落到预期分类，负例不误报。

### P1-3 规则自洽（F11，2 天）

- **现状**：`acceptance.md` 里唯一一条"未达成"；参数化脚本在 lab，没固化成命令。
- **做法**：`copperledger rules ir.json --rules rules.json`：算"要求值 < 铺铜回退量"的假豁免窗口、
  给安全取值区间；复现 F3 的 0 / 0.2 / 0.3 三组对照。
- **验收**：新命令 1 条 + 第 5 个案例（规则实验）+ `--fail-on unsafe` 门禁。

### P1-4 原理图网表 ↔ PCB 一致性（3 天）

- **现状**：README 明确列为"独立待交付项"，当前三源只到 PCB 网络声明。
- **做法**：从 `.epro2` 的 SCH 文档取网表（器件 + 网络 + 引脚），与 `PAD_NET` 声明比：
  缺网 / 多网 / 引脚数不符；**只报差异，不判对错**；输出 `schematic.json`。
- **验收**：case1 / case4 给出"0 差异"或"差异全部可解释"，并在 `report` 里单列一段。

---

## 5. P2（1 月）：边界与加分项

| 任务 | 估时 | 说明 |
|---|---|---|
| 10 万图元性能 | 2 天 | M6 只到 4302；先量再优化（网格索引 + 视口裁剪） |
| 多层 / 跨洞覆铜 / 断路夹具 | 2 天 | 外部评审点名的端到端缺口 |
| 内层 Gerber `.G<n> → 14+n` 实测 | 1 天 | 需要一块有内层的板；当前只有约定、无样本 |
| 外部使用者试用 2–3 人 | 3 天 | 判据：全新目录 5 分钟内看到一条证据 |
| 演示视频 / 2000 字简述 / 厂商运行记录 | 3 天 | W9 未开始；简述已有骨架 `docs/summary-2000.md` |

---

## 6. 明确不做（守住范围）

- **写回 / 自动修复**：只读是卖点，写回是另一个风险量级的产品。
- **IPC-2152**：一族曲线，没有公开闭式解，强行实现只会得到不可复核的"精确"。
- **三维爬电 / 槽孔 / 污染等级**：`elec` 只做同层二维铜间距，边界已写进 acceptance E4。
- **原理图 ERC**：与"判词裁决"不是同一件事。
- **云端 / 多用户**：工作台只绑 `127.0.0.1`。

---

## 7. 风险与止损

1. **语料不入库**（250+ MB，已 gitignore）：30 块分布数字无法在 CI 复现。
   对策：标注集只收录"最小可复现切片"（单板 + 判词 + 标签，各 < 1 MB），大文件继续按 manifest 下载。
2. **时间**：P0 + P1 约 2.5 周，留 1 周缓冲。**12-19 做 W4 go/no-go**：
   若 P1-1 标注集或 P1-2 植入落后，先砍 P1-4（原理图一致性），保判定层与回归层。
3. **工作台是单点**：容易变成"只有作者会用"。
   对策：P0-1 探针 + `docs/ui.md` + 一段 5 分钟演示脚本（写进 submission）。
4. **大板性能未知**：先做 P0-5 量基线，再决定是否做 P2 的 10 万图元优化。

---

## 8. 10 天日程（可直接照做）

| 日期 | 交付物 | 收工验收 |
|---|---|---|
| 12/12 | `tools/ui-probe.mjs` 固化 + `docs/evidence.md` 加一条 | `node tools/ui-probe.mjs --json` → 16/16 |
| 12/13 | `.cl-ui` 清理 + 占用显示；导出/CLI 一致性测试 | `node --test test/web.test.js` 全绿 |
| 12/14 | 两版上传对照 | 正向 PASS / 反向 FAIL 各一条测试 |
| 12/15 | `tools/ui-bench.mjs` + `docs/perf.md` | 4302 图元 P95 数字落盘 |
| 12/16 | 缓冲、复盘、打 tag `v0.1.1` | `git tag` + `facts --check` 一致 |
| 12/17 | 标注集第一批 20 条（双人独立） | `node tools/bench.mjs` 能跑新集 |
| 12/18 | 标注集补齐 40 条 + 争议裁决 | recall/precision + 区间 |
| 12/19 | W4 go/no-go：决定砍不砍 P1-4 | 一页结论写进 findings |
| 12/20 | 12 类植入前 6 类 | `cases` 断言增加且全绿 |
| 12/21 | 12 类植入后 6 类 + 负例 | 全类命中、负例不误报 |

---

## 9. 落点速查

| 任务 | 主要文件 | 命令 |
|---|---|---|
| P0-1 探针 | `tools/ui-probe.mjs`（新） | `node tools/ui-probe.mjs --json` |
| P0-2 清理 | `src/web/server.js`、`src/cli/ui.js` | `ui --clean` / `--help` |
| P0-3 上传对照 | `src/web/server.js`、`public/app.js` | `node --test test/web.test.js` |
| P0-4 同源 | `test/web.test.js` | 同上 |
| P0-5 性能 | `tools/ui-bench.mjs`（新）、`docs/perf.md`（新） | `node tools/ui-bench.mjs` |
| P1-1 标注 | `bench/labels-*.jsonl`、`tools/bench.mjs` | `node tools/bench.mjs --json` |
| P1-2 植入 | `src/eda/seed*.entry.js`、`cases/case3*/` | `node bin/copperledger.js cases -v` |
| P1-3 规则 | `src/cli/rules.js`（新）、`src/verdict/rules.js`（新） | `node bin/copperledger.js rules …` |
| P1-4 原理图 | `src/ir/schdoc.js`（新）、`src/verdict/schematic.js`（新） | `node bin/copperledger.js schematic …` |

---

## 10. 一句话

判定层与回归层已经成立，工作台也已可用；接下来**不是继续加功能，而是把"准不准"从 7 条受控标注
扩到能公开辩护的规模，并把工作台从"作者会用"变成"陌生人 5 分钟能用"**。这两件事做完，再谈加分项。