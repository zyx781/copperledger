# 离线引擎 DRC 打包（给目标机器）

本目录由 `node tools/pack-offline-drc.mjs` 生成；共 13 块板，合计 122.5 MB。
为什么不在本机跑：客户端在 ONLINE 模式，一条 `.epro2` 导入会往云工程追加 8 份删不掉的 PCB 文档（F115）。

## 目标机器要求

- 嘉立创EDA 专业版客户端，**离线/半离线**模式（`lceda-pro --help` 能打印版本；`getProjectsPaths()` 可用）
- 客户端版本应与既有判词一致：**4.1.123**（`lceda-pro --help` 第一行；`units --check` 不检测版本漂移）
- Node ≥ 20；仓库已 clone（`git clone https://github.com/zyx781/copperledger`）

## 使用随附的 F125 版脚本

```bash
# 在完整项目根目录运行。完整版已有工程和 IR，无需复制。
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --dry-run

# 确认输入异常为零、客户端处于离线或半离线模式，再试一块。检查日志后补其余板。
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --only oshwhub-sample8
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --check

# 3) 带回去的只有：datasets/engine-drc/*.drc.json 与 datasets/engine-drc/_batch-log.jsonl
```

细节、失败怎么读、带回来怎么核对：`docs/runbook-offline-drc.md`。
