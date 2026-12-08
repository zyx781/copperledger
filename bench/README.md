# bench/ · 评测集

> 评审意见说得很直接：「`bench/README.md` 只有格式与待办，没有 `labels-200.jsonl`」。
> 这一版把能诚实做的那部分落地了，并把做不到的部分写成明确的计划，而不是一句"待办"。

## 现在有什么

| 文件 | 内容 | 状态 |
|---|---|---|
| `labels-controlled.jsonl` | **7 条**受控标注：4 条人为植入的真实缺陷 + 3 条正常样本（同网接触 / 间距满足） | ✅ 可用 |
| `../tools/bench.mjs` | 评测器：算 recall / precision / **真实缺陷被豁免率** / 误报率 / 未裁定率，逐条列证据 | ✅ 可用 |

跑法：

```bash
node tools/bench.mjs          # 人读
node tools/bench.mjs --json   # 机器读（CI 用）
```

当前结果（可复算）：

```
受控标注集评测（7 条：4 正 / 3 负）
  recall            100.0%
  precision         100.0%
  真实缺陷被豁免     0（安全关键，必须为 0）
  真实缺陷未裁定     0
  正常样本误报       0
```

### 这份标注集为什么不算"自己出题自己判"

- 标签来自 `src/eda/seed.entry.js` / `seed2.entry.js` 的**植入参数**与 `cases/case3-seeded/seed.json`，
  在工具写出来之前就固定了；
- 每条标注都带 `provenance`（哪次植入、哪个文件）与 `split`（dev / holdout）；
- 评测器只拿标签去**查**工具输出，不参与判定逻辑。

### 这份标注集的局限（写在代码里）

1. 样本量 7 条。它回答"能不能做对"，不回答"统计上多准"。
2. `holdout` 目前只是划分标记：没有一次真正"标签定完就不再调参"的采集流程。
3. 只覆盖间距类与短路类；未覆盖多层、带洞覆铜跨洞、断路、Gerber 制造侧。

## 要做但还没做：真实工程标注集（200 条）

评审给的排期是 12/15–12/28 完成。计划（与 `docs/roadmap.md` 对齐）：

| 步骤 | 做法 | 通过的判据 |
|---|---|---|
| 抽样 | 按板分层：4 层板 / 2 层板 / 大铜面积板 / 多板文档各取 1–2 块 | 板级多样性有据可查（每块板写清来源与授权） |
| 试标 | 先标 50 条，双人独立标注，算 Kappa | Kappa ≥ 0.8 才继续扩样 |
| 扩样 | 扩到 200 条，争议项单列 `disputed.jsonl` | 争议率 < 10% |
| 留出 | 抽取 40 条（20%）标完即封存，不参与任何调参 | 留出集指标单独报，与开发集分开 |
| 复算 | `tools/bench.mjs --labels bench/labels-200.jsonl` | 误报率、豁免误放行率、未裁定率、混淆矩阵全部可复算 |

在标注集建立之前，**不宣称**任何跨工程的准确率数字。README 与 2000 字简述里也只写
受控案例的结论（"4 条植入缺陷全部命中、3 条负向断言成立"）。

## 格式

`labels-*.jsonl`，一行一条：

```json
{"id":"diff-005","case":"case3-seeded","expect":"real","cls":"real-clearance","position":{"x":61.944,"y":-2.238},"nets":["GND","VCC_3.3V"],"gapMm":0.05,"toleranceMm":0.1,"provenance":"人工植入（seed.entry.js）","split":"dev","why":"间距 0.05mm < 规则 0.102mm"}
```

- `expect`: `real`（应判为真实违规）| `clean`（应无违规）
- `cls`: 期望分类；`clean` 时为 `null`
- `position` + `toleranceMm`: 查哪一片邻域
- `provenance`: 标签从哪来（**必填**，没有来源的标签不接受）
- `split`: `dev` | `holdout`