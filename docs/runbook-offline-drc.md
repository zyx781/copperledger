# 离线引擎 DRC 执行手册（任务 2 的解决方案，F123）

> 一句话：**13 块板缺的是引擎判词，不是缺工具**。本机客户端固定在 ONLINE 模式，补判词要么换一台
> 离线客户端的机器跑（方案 A，推荐），要么就停在"离线连通"这一层（方案 B）。
> 这里把 A 的每一步写到"照着敲就行"。

## 0. 现状（为什么非得这么绕）

| 层 | 数量 | 内容 |
|---|---|---|
| 登记语料 | **87** | `datasets/manifest.json`（URL + sha256） |
| 进过 IR（离线通道） | 37 | 图元 / 连通体 / 短路 / 断口机制 |
| **有引擎判词**（`verdict` 的输入） | **24** | 那 **1355 条**判词 = 1313 几何类 + 42 连通/网表类 |
| **只有离线连通** | **13** | 12 块新板 + `oshwhub-b9`；只有 `conn` 的数字 |

三个事实叠在一起，决定了绕法（F86 / F109 / F115）：`.epro2` 在编辑器里**没有工程上下文**（必须先导入）；
本机客户端是 **ONLINE** 模式且官方写明不能切回离线；ONLINE 下导入只能"导入到已有工程"，
且**一条导入 = 8 份 PCB 文档，CLI 删不掉**（已在云工程里堆到 41 份）。

## 1. 三条路，一张表

| 方案 | 做法 | 成本 | 收益 | 建议 |
|---|---|---|---|---|
| **A** | 换一台**离线/半离线客户端**的机器跑 `batch-engine-drc` | 找一台机器 + 10–30 分钟 | 13 块板有判词，判词级样本 24 → 37 | **推荐** |
| **B** | 停在离线连通这一层 | 0 | 保持现状；口径不变 | 拿不到机器就选它 |
| C | 在本机 ONLINE 模式补（`--online --project <uuid> --stage <root>`） | 每块再堆 8 份**删不掉**的云文档 | 同 A | 不推荐；除非你愿意在 GUI 里手工清 |

## 2. 方案 A 执行手册

### 2.1 本机打包（一条命令）

```bash
node tools/pack-offline-drc.mjs            # 出到 out/offline-drc-bundle/
node tools/pack-offline-drc.mjs --dry-run  # 只看清单与体积，不写盘
```

实测（2026-12-14）：**13 块板，122.5 MB**（`.epro2` 56.7 MB + `.ir.json` 65.8 MB）。
包结构：

```text
out/offline-drc-bundle/
  README.md          ← 目标机器上的步骤（照抄即可）
  board-list.json    ← 每块板的文件名 + sha256 + 字节数
  SHA256SUMS.txt     ← 26 条（每个文件一条）
  epro2/<id>.epro2   ← 13 个
  ir/<id>.ir.json    ← 13 个（**必须带**：`--board-of` 靠它对齐同一块板）
```

打包后本机可先核一遍：`cd out/offline-drc-bundle && sha256sum -c SHA256SUMS.txt`
（Windows 没有 `sha256sum` 时用 PowerShell 逐条 `Get-FileHash`；实测 26 条全部一致）。

打成 zip 带走（可选）：

```powershell
Compress-Archive -Path out\offline-drc-bundle -DestinationPath out\offline-drc-bundle.zip
```

### 2.2 目标机器的准备

| 要求 | 怎么确认 |
|---|---|
| 嘉立创EDA 专业版客户端，**离线/半离线**模式 | 客户端能切到离线模式；`lceda-pro --help` 能打印（第一行就是版本） |
| 客户端版本 **4.1.123**（与既有 1355 条同一把尺子） | `lceda-pro --help` 第一行 `JLCEDA Pro 4.1.123.e61f456f`；不一致时 `batch-engine-drc` 会打印警告（不拦，但别忽略） |
| Node ≥ 20 | `node -v` |
| 仓库 | `git clone https://github.com/zyx781/copperledger`（零依赖，不用 npm install） |

> 注意 `lceda-pro --version` 不是合法开关（实测 `UNKNOWN_FLAG`）——版本看 `--help` 第一行。
> `batch-engine-drc.mjs` 的预检就是按这个改的（F123 修）。

### 2.3 放文件

```bash
cp out/offline-drc-bundle/epro2/*.epro2     copperledger/datasets/cache/
cp out/offline-drc-bundle/ir/*.ir.json      copperledger/datasets/engine-drc/
cd copperledger
```

### 2.4 跑（先看计划 → 试一块 → 全量）

```bash
node tools/batch-engine-drc.mjs --dry-run          # 应显示：要跑 13 块 / 已完成跳过 0 块 / 语料不在 0 块
node tools/batch-engine-drc.mjs --only oshwhub-sample8   # 最小的一块（731 图元）先试水
node tools/batch-engine-drc.mjs                     # 全量；幂等，可续跑
```

工具行为（都已实测）：

- **幂等**：`datasets/engine-drc/<id>.drc.json` 已存在且能解析出判词总数 → 跳过（`--force` 重跑）；
  半截文件（例如中断写出的 `{ not json`）**不算完成**，会重跑。
- **断点**：每块跑完立刻往 `datasets/engine-drc/_batch-log.jsonl` 追加一行
  （id / 时间 / 客户端版本 / 状态 / 耗时 / 判词数 / 退出码）；中断不丢已完成的结果。
- **对板**：每块都带 `--board-of <id>.ir.json`，跑完核对引擎实际用的板与 IR 的 `exportMeta.docUuid`
  是否一致，不一致退出 3（F87）。
- **预检**：先 `lceda-pro --help`，没客户端直接退出 2，不会跑一半才失败。
- **退出码**：0 全部成功或全部已存在 · 2 参数/环境问题 · 3 有板失败。

### 2.5 带回（只带两类文件）

```text
datasets/engine-drc/<id>.drc.json       × 13
datasets/engine-drc/_batch-log.jsonl     ← 记录客户端版本与每块的耗时/判词数
```

### 2.6 本机核对（带回之后）

```bash
# ① 计划里应该"没有要跑的板"（说明 13 份都认作完成）
node tools/batch-engine-drc.mjs --dry-run

# ② 抽一块做归因（以 tspi3m 为例；它离线 conn 已知：31169 图元 / 13 短路 / 79 未连接网络）
node bin/copperledger.js verdict datasets/engine-drc/oshwhub-tspi3m.ir.json \
     --drc datasets/engine-drc/oshwhub-tspi3m.drc.json --out out/v-tspi3m.json

# ③ 门禁不变：facts / cases / gen-support 都应还是绿的
node tools/facts.mjs --check
node bin/copperledger.js cases | tail -1
```

**一致性检查清单**（不通过就别急着写进文档）：

1. 每块 `drc.json` 的 `totalCount` 非空（0 也得是真 0，不是"没读到"）；
2. 13 块的 `verdict` 都能跑通（退出码 0 或 1，不能是 2）；
3. 引擎报的 `No Connection`/`Netlist Error` 与离线 `conn` 的短路/未连接**方向不矛盾**
   （例如 tspi3m 离线 13 短 79 断；引擎若报 0 短，先去查通道而不是写结论）；
4. `_batch-log.jsonl` 里 `clientVersion` 是 `4.1.123…`；
5. 新增判词后，**"1355"这个数必须重新表述**：要么改成"1355 + 新增 N"，要么保留 24 块旧口径、
   把 13 块单列——不能把两个分母混着写（F111/F118 的规矩）。

### 2.7 做完要改哪些文档（改完才算收口）

| 文件 | 要改什么 |
|---|---|
| `docs/coverage-12classes.md` §1b | 判词级样本 24 → 37（如果 13 块全补上） |
| `bench/README.md` | 语料阶梯里的"只有 24 块有引擎判词" |
| `docs/findings.md` | 新增一条（F124？）记录 13 块判词数字与任何新发现 |
| `docs/facts.md` / `summary-2000.md` / `submission.md` | 如果上面改了数字，`facts.mjs --write` 会带你改手写的那几处；`count-chars` ≤ 2000 |

## 3. 方案 B（不补）怎么写

保持"1355 条只来自 24 块"，在对外话术里把 13 块说成"只有离线连通重建，不进判词统计"。
这条口径已经在 `bench/README.md`（语料阶梯）与 `docs/findings.md` F118 写好，不需要改；
代价是判词级样本停在 24 块，评测集（M3）的"连通/网表类"仍然只有离线通道这一把尺子。

## 4. 方案 C（ONLINE 补）——不推荐，但记下来

```bash
# 只在本机 ONLINE 时用；必须先有一个云工程当容器（建议专门新建一个）
node tools/batch-engine-drc.mjs --online --project <云工程UUID> --stage C:/Users/<你>/Documents/LCEDA-Pro/projects
```

能用（F109 打通），但**每块板往云工程追加 8 份 PCB 文档，CLI 删不掉**，只能 GUI 手工删。
13 块 = ~104 份。除非你接受这个清理量，否则别走。

## 5. 常见失败：错误信息 → 含义 → 处置

| 现象 | 含义 | 处置 |
|---|---|---|
| `本机没有嘉立创EDA 客户端（PATH 上找不到 lceda-pro）` | 预检失败 | 装客户端，或先切到有客户端的机器；只想看计划用 `--dry-run` |
| `读不到工程根（sys_FileSystem.getProjectsPaths() 为空）` | ONLINE 模式下没给 `--stage` | 只在走方案 C 时需要：加 `--stage <工程根>` |
| `导入后工程里没有 PCB` | 导入的是空包或只含原理图 | 看 `node bin/copperledger.js import 包.epro2 --list`；`--board-of` 用的 IR 是哪份就查哪份 |
| `--board-of ir.json 对应的板不在引擎里`（退出 3） | 两边不是同一块板 | 确认 `.ir.json` 来自同一个 `.epro2`；重新 `import` 一份 |
| 一块板跑很久 / 超时 | 大包（如 tspi3m 31169 图元） | 加大 `--timeout`（默认 900000 ms），单独用 `--only` 跑 |
| 版本不是 4.1.123 | 判词口径可能不同 | 先别全量；至少拿 1 块与旧通道对照，或换到同版本机器 |
| `drc.json` 是 `{ not json` 半截 | 中断 | 工具会自动重跑该块（不算完成），直接再跑一遍即可 |

## 6. 验收清单（做完逐条打勾）

- [ ] 13 个 `datasets/engine-drc/<id>.drc.json` 都落盘，`totalCount` 非空
- [ ] `node tools/batch-engine-drc.mjs --dry-run` 显示"没有要跑的板"
- [ ] `_batch-log.jsonl` 里 13 条 `status: ok`，`clientVersion` 是 4.1.123…
- [ ] 抽 3 块跑 `verdict` 退出码 0/1，无 2
- [ ] 引擎 `No Connection` 方向与离线 `conn` 不矛盾
- [ ] 文档口径更新（24 → 37 或"1355 + 新增 N"），`facts --check` 绿、`count-chars` ≤ 2000
