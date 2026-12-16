# 离线引擎 DRC 执行手册（任务 2 的解决方案，F123）

> 一句话：**13 块板缺的是引擎判词，不是缺工具**。本机客户端固定在 ONLINE 模式，补判词要么换一台
> 离线客户端的机器跑（方案 A，推荐），要么就停在"离线连通"这一层（方案 B）。
> 这里把 A 的每一步写到"照着敲就行"。

## 0. 现状（为什么非得这么绕）

| 层 | 数量 | 内容 |
|---|---|---|
| 登记语料 | **87** | `datasets/manifest.json`（URL + sha256） |
| 进过 IR（离线通道） | 37 | 图元 / 连通体 / 短路 / 断口机制 |
| **有引擎判词**（`verdict` 的输入） | **35 原板 + 2 另版** | 旧 24 份 1355 条 + 2026-12-16 新采 11 份 1817 条；另有 2 份客户端另版 5 条单列（F140） |
| **原板仍无引擎判词** | **2** | `oshwhub-tspi3m`、`oshwhub-sample3`：原板 UUID 未被客户端导入保留，见 §7 |

三个事实叠在一起，决定了绕法（F86 / F109 / F115）：`.epro2` 在编辑器里**没有工程上下文**（必须先导入）；
本机客户端是 **ONLINE** 模式且官方写明不能切回离线；ONLINE 下导入只能"导入到已有工程"，
且**一条导入 = 8 份 PCB 文档，CLI 删不掉**（已在云工程里堆到 41 份）。

## 1. 三条路，一张表

| 方案 | 做法 | 成本 | 收益 | 建议 |
|---|---|---|---|---|
| **A** | 换一台**离线/半离线客户端**的机器跑 `batch-engine-drc` | 找一台机器 + 约 10 分钟 | 实测 11 块原板对板成功（判词级原板样本 24 → 35），另 2 块只能采客户端另版（单列）；见 §7 | **已执行（2026-12-16）** |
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

### 2.3 确认输入

以下命令使用本次更新后的脚本，在项目根目录运行。完整版已包含 `datasets/cache`、
`datasets/engine-drc` 和 `offline-drc-bundle/board-list.json`，可直接进入下一节。
若只带走离线包，把它放到同版本仓库的 `offline-drc-bundle/`，将包内 `epro2/` 和 `ir/`
中的文件分别复制到前两个目录。清单文件保留在包内。若目标文件已存在，请先核对哈希，避免覆盖其他版本。

### 2.4 先核对清单，再决定是否运行引擎

```bash
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --dry-run
```

首次预期为 13 块待跑，输入异常 0 块。该命令只列计划。脚本逐板核对工程和 IR 的 SHA-256，
发现清单外的指定板、缺失的 IR 板号或输入哈希不符时，实际批跑会在调用客户端前退出。
不传 `--board-list` 时选择整个 manifest 中的 37 块嘉立创板，适用于完整仓库。

确认客户端处于离线或半离线模式，版本与旧结果一致后，先检查一块板的输出和日志，再补其余板。

```bash
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --only oshwhub-sample8
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json
```

- **续跑**时只跳过板号匹配、采集成功、状态已结束、总数与有效明细一致的报告。
  `failed` 表示存在 DRC 问题时也可以正常验收。缺明细、错板和半截文件会重新采集。
  `--force` 强制重采，新报告校验后才替换旧报告。
- **选板**支持 `--only id` 和 `--only=id`，可以重复使用。批跑和打包均在跳过已验收板后应用 `--limit N`，N 为正整数。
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

> 2026-12-16 实际结果：`--check` 为 `complete=11 / total=1817 / incomplete=2`（两块原板 UUID 未被
> 导入保留），退出 3；整库为 35 / 3172 / 2。详见 §7。

```bash
# ① 只读验收本批 13 份报告，预期 complete=13、incomplete 为空
node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --check --json

# 在完整仓库验收所有 37 份报告
node tools/batch-engine-drc.mjs --check

# ② 抽一块做归因（以 tspi3m 为例；它离线 conn 已知：31169 图元 / 13 短路 / 79 未连接网络）
node bin/copperledger.js verdict datasets/engine-drc/oshwhub-tspi3m.ir.json \
     --drc datasets/engine-drc/oshwhub-tspi3m.drc.json --out out/v-tspi3m.json

# ③ 门禁不变：facts / cases / gen-support 都应还是绿的
node tools/facts.mjs --check
node bin/copperledger.js cases | tail -1
```

验收命令不启动客户端，退出码 0 代表报告完整，2 代表参数或输入异常，3 代表报告缺失或不合格。
`total` 只汇总通过校验的报告。`largest` 显示最大来源及其占比，`identicalViolations`
列出明细完全相同的非空报告，便于核查样本独立性。提示不改变总数或退出码。
该命令不核实历史报告与源文件版本的绑定关系，也不代替网表检查。

**一致性检查清单**（不通过就别急着写进文档）：

1. 每份报告有明确的明细数组，判词数量和 PCB 标识均通过校验。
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
| `docs/findings.md` | 新增一条记录 13 块判词数字与任何新发现 |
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

历史在线试验（F109）表明，导入可能重新分配 PCB 标识，现有批跑的同板校验会拒收这类结果。
在线导入还会产生额外云端文档。本批任务请使用方案 A 或 B。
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
- [ ] `node tools/batch-engine-drc.mjs --board-list offline-drc-bundle/board-list.json --check` 返回 0，完整 13/13
- [ ] `_batch-log.jsonl` 里 13 条 `status: ok`，`clientVersion` 是 4.1.123…
- [ ] 所有 13 块跑 `verdict` 退出码 0/1，无 2
- [ ] 引擎 `No Connection` 方向与离线 `conn` 不矛盾
- [ ] 文档口径更新（24 → 37 或"1355 + 新增 N"），`facts --check` 绿、`count-chars` ≤ 2000

## 7. 2026-12-16 执行记录（F140）

客户端 `JLCEDA Pro 4.1.123.e61f456f`（半离线），与旧 24 份判词同一版本。`datasets/engine-drc/`
原有 24 份报告、1355 条；本次新增 11 份、1817 条（累计 **35 块原板 / 3172 条**）。
`batch-engine-drc --check`：单批 `complete=11 / total=1817 / incomplete=2`，整库
`complete=35 / total=3172 / incomplete=2`，两块原板 `oshwhub-tspi3m`、`oshwhub-sample3` 仍缺。
`_batch-log.jsonl` 共 13 行：11 `ok` + 2 `fail`（都是"找不到指定的 PCB: <IR 的 docUuid>"，
客户端导入工程只列出同工程另一版本）。b9 耗时 317 s（最长），其余 16–34 s。

| 板 | 判词 | 板 | 判词 |
|---|---:|---|---:|
| oshwhub-sample8 | 0 | oshwhub-sample1 | 6 |
| oshwhub-liangshan-pai | 16 | oshwhub-sample2 | 0 |
| oshwhub-eda-pager | 0 | oshwhub-sample4 | 4 |
| oshwhub-sw3538-pd | 1 | oshwhub-sample6 | 45 |
| oshwhub-mocintosh-dock | 21 | oshwhub-sample9 | 1724 |
| oshwhub-b9 | 0 | | |

重建带 `reviewGeometry` 的同板 IR 后，新 11 份的 verdict 分类为真实 **1760**（`real-clearance`
1730，其中 1723 条是 sample9 的 PCB 独有封装 U47 这一个根因、`rootCause: orphan-footprint`；
`hole-spacing` 26、`board-edge` 4）、`spacing-review` **37**（F141：从 1760 降下来，剩余
sample6 36 + liangshan-pai 1）、`netlist-mismatch` 4、`constraint-review` 16，可豁免 0。
两块原板的客户端导入没有保留 IR 的 docUuid，所以 `--board-of` 对板拒收；另建客户端另版
（`out/alt/`）采得 tspi3m 另版 4 条（real-clearance 4）、sample3 另版 1 条（netlist-mismatch 1），
共 5 条单列，不计入 13 块原板，也不覆盖原 IR。
