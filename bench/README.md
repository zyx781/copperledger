# bench · 人工标注集

判词真伪的 ground truth。用于计算 M3（噪声识别准确率）。

## 为什么需要它

没有标注集，"准确率"就只是自说自话。评测方与任何人都可以用同一份标注集复算，
这是本项目可被质疑、也可被验证的基础。

## 格式（`labels-200.jsonl`，每行一条）

```json
{"case":"case1-driver","pos":[12.345,-6.789],"layerIds":[1],"rule":"Safe Spacing/Track-Track",
 "reportedClearance":0.40157,"class":"engine-noise","evidence":"两图元同属 GND 且距离 0.02 mm",
 "labeledBy":"human","labeledAt":"2026-12-10"}
```

字段：

| 字段 | 说明 |
|---|---|
| `pos` | 违规坐标（来自引擎报告） |
| `rule` | 规则名 |
| `reportedClearance` | 引擎报告原值（**未归一化**，保留原样便于复核 F1） |
| `class` | 人工判定：`real-short` / `real-clearance` / `same-net-contact` / `engine-noise` |
| `evidence` | 人工判定的一句话依据 |

## 标注规则

1. 标注者只能看几何与网络，不看工具输出（避免被工具带偏）
2. 每条必须有可复查的一句话依据
3. 有争议的条目另存 `contested.jsonl`，不进主集，但在报告里如实列出条数

## 现状

| 项 | 状态 |
|---|---|
| `labels-200.jsonl` | ⏳ W3 开始标注 |
| `contested.jsonl` | ⏳ |
| 标注规范 v1 | ⏳ |