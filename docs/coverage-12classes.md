# 12 类错误的覆盖台账（P1-2b）

> 一句话结论：**判定层 12/12 有覆盖，但"真实板"只覆盖 7 类**；其余 5 类目前只有合成夹具。
> 这张表是 P1-2b 的进度物：谁想加一类，先看"载体"和"断言在哪"，再看"缺的那 5 类"该怎么补。
>
> 复核方式（都能在仓库内跑）：
> ```bash
> node bin/copperledger.js cases -v          # 10 个案例逐项断言
> node --test test/mech-fixture.test.js test/multilayer-fixture.test.js
> ```

## 1. 台账

| # | 类（roadmap W4 说法） | 判定层落在哪 | 载体 | 真实板？ | 断言在哪 |
|---|---|---|---|---|---|
| 1 | 端点差一步 | 连通机制 `track-endpoint` | `cases/case5-mech`（合成 29 图元） | 语料侧有观测（`conn` 的 `openMechanisms`），**没有植入夹具** | `case5-mech/case.json` → `conn.expectMechanisms` |
| 2 | 走线中途断 | 机制 `route-break` | `case5-mech` + **`case7-seeded12`（真实板 oshwhub-b1）** | ✅ | `case7` 的 `route-break-005`（gap 0.05 mm） |
| 3 | 跨域直连 | 判词 `elec`（电源域隔离越界） | **`case8-analyzer`（真实板 oshwhub-b10）** | ✅ | `case8/case.json` → `elec.expect.pairs` |
| 4 | 载流不足 | 判词 `current`（IPC-2221 温升） | **`case8-analyzer`（真实板）** | ✅ | `case8/case.json` → `current.expect` |
| 5 | 反焊盘缺失 | 机制 `pour-antipad` | `case5-mech`（合成）；引擎侧在 b10 上录过样（F97） | ❌ 合成 | `case5` → `pour-antipad` |
| 6 | 热焊盘辐条不足 | 引擎报 `No Connection`（F97：它不报辐条规则，只报不连通） | `case5-mech`（合成） | ❌ 合成 | `case5` → `pour-unreached` |
| 7 | 过孔未连 | 机制 `missing-via` | `case5-mech` + `case9-multilayer`（四层合成） | ❌ 合成 | `case5`/`case9` 断言 |
| 8 | 覆铜孤岛 | 机制 `pour-split` + `floating` | `case5-mech`（合成） | ❌ 合成 | `case5` → `pour-split` |
| 9 | 板框外焊盘 | 判词类 `board-edge` | **语料 3 块真实板 32 条**（F95） | ✅ | `test/*` + 语料 `verdict.json`（`board-edge 32`） |
| 10 | 同网微缝 | 机制 `microgap` | **`case7-seeded12`（真实板）** | ✅ | `case7` 的 `micro-gap-002`（0.002 mm） |
| 11 | 网表不一致 | 判词类 `netlist-mismatch` | **`case7-seeded12`（真实板）+ 语料 10 条** | ✅ | `case7` 的 `netlist-mismatch` |
| 12 | 间距临界（ε 跨阈） | `real-clearance` ↔ `ok` | **`case7-seeded12`（真实板）** | ✅ | `case7` 的 `eps-below` / `eps-above` |

统计：**判定层 12/12**，**真实板 7/12**（2/3/4/9/10/11/12），合成夹具 5/12（1/5/6/7/8）。

## 1b. 但"没植入"不等于"真实板上没有"：机制普查（F112）

`tools/mechanism-census.mjs` 对 24 块语料 IR 逐个重建连通，把 `openMechanisms` 汇总
（详见 [`mechanism-census.md`](mechanism-census.md)，23 块有图元、1 块空板跳过）：

| 机制 | 出现在几块真实板 | 总条数 | 对应台账第几类 |
|---|---|---|---|
| `pour-unreached:pad` | 12 | 44 | 6（热焊盘辐条，只报"没连上"） |
| **`track-endpoint`** | **10** | **28** | **1 端点差一步** |
| `pad-to-pad` | 7 | 26 | —（焊盘对焊盘未连） |
| `route-break` | 5 | 12 | 2 走线中途断 |
| `via-standoff` | 4 | 8 | —（过孔与铜皮间距） |
| `pour-unreached:track` | 5 | 8 | — |
| **`pour-split`** | **6** | **8** | **8 覆铜孤岛** |
| `track-interior` | 6 | 7 | —（走线中段未连） |
| `track-via-gap` | 6 | 7 | 12 间距临界的一种 |
| **`missing-via`** | **3** | **4** | **7 过孔未连** |
| `pour-unreached:via` | 3 | 3 | — |
| **`pour-antipad`** | **1** | **1** | **5 反焊盘缺失** |
| `via-via-gap` | 1 | 1 | — |

所以要把两件事分开说：

- **植入（有已知真值的夹具）**：真实板 7/12 —— 用来做回归，改坏实现就会红；
- **真实板上观测到**：**11/12** —— 除第 6 类（热焊盘辐条不足）外，每类都能在真实语料里找到实例。

第 6 类仍然是"判定层没有这个类"：引擎只报 `No Connection`，我们也没有独立的热焊盘辐条几何判据（F97）。
**观测到的实例不能当检出率的分母**：没有人工标注，谁也不知道那 28 条 `track-endpoint` 里有多少是设计有意为之。

> 2026-12-13 更新：第 6 类的**判据**已经落地（`src/geom/thermal.js`，F113）——环带采样数桥、
> 跨 0° 不算两根、窄弧当噪声，8 项测试钉住；但**尚未接入 `CLASSES`**，所以它现在不改变任何数字。
> 接入要同时改五类标注口径、M3 与全部案例期望，属"新增一类判词"的完整工作量。


## 2. 缺的 5 类要怎么补（按代价从小到大）

| # | 类 | 补法 | 卡点 |
|---|---|---|---|
| 1 | 端点差一步 | 在 `case7` 的 `seed.json` 里加一条"走线端点比焊盘中心差 0.05 mm"的 collinear 条目（与 `route-break-005` 同一套坐标/断言骨架） | 需要一块焊盘与走线同网的安静区（`spotQuiet` 已给出 4.95 mm 净空，够放） |
| 5 | 反焊盘缺失 | 在真实板上"把焊盘周围的覆铜洞扩大 0.1 mm 且不留辐条"——但 `.epro2` 的覆铜是**填充结果**（只读几何），改不了孔；只能找一块自带热焊盘的板录样 | 需要真实板里有热焊盘，且我们不改板（只读）。b10 上录到的样本是引擎侧证据，不是植入 |
| 6 | 热焊盘辐条不足 | 同上：引擎只报 `No Connection`，不报"辐条不足"，所以"类"本身要先在判定层定义（现在没有这个类） | 判定层缺类，不是夹具缺样本 |
| 7 | 过孔未连 | 真实板上"删掉一条走线、保留过孔"即可（等同 `missing-via`），坐标取 `case7` 的 `spotQuiet` 附近 | 需要跨层板（两层板也能做，但只有 1/2 层时"跨层断开"语义弱） |
| 8 | 覆铜孤岛 | 真实板上找一块与主覆铜不相连的小填充；`.epro2` 里覆铜是填充结果，可直接挑"面积小、连通体独立"的那块做标注，而不必改板 | 需要先在语料里找到这样的板（`conn` 的 `floating` 字段可筛） |

## 3. 为什么先把台账写出来

`P1-2b` 之前的状态是"12/12 已覆盖"，读的人会以为真实板也覆盖了。实际上：

- **判定层 12/12** 是事实（每类都有对应机制/类名 + 至少一个断言）；
- **真实板 7/12** 也是事实；
- 剩下 5 类里有 2 类（反焊盘缺失、热焊盘辐条）**不是"缺样本"，是"判定层没有这个类"**——引擎不报辐条规则，
  我们也没有独立检测热焊盘辐条的几何判据。把这条写清楚，比再做一个合成夹具更有用。

这也解释了为什么 `acceptance.md` 的 M3 只对"几何类"谈准确率：合成夹具只能证明"我们的分类按设计工作"，
不能用来算检出率（`docs/acceptance.md` M3 证据列与 F88 都写过这条边界）。
