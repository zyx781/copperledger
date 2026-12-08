# 实证记录（Findings）

本文件记录在设计过程中**实测**出来的 EDA 行为与格式事实。每条都带复现步骤与状态。

标记说明：
- **已验证**：本人在真实客户端/工程上复现过，步骤可重跑
- **待复验**：结论来自单次观测或推理，尚未独立复验
- **已废弃**：曾经认为成立、后被证伪（保留是为了避免重复踩坑）

> 这些条目是本项目存在的理由。如果它们将来被官方修掉，本项目依然成立——因为
> 「声明 / 判词 / 实物」三者需要独立证据链这件事不会消失。

---

## F1 · DRC 报告值以 10 mil 为单位归一化

**状态：已验证**

`pcb_Drc.checkDetailed()` 返回的 `clearance` / `minDistance` 并不是 mm，而是把
规则表值换算到 **0.254 mm（= 10 mil）为单位** 后的结果：

```
报告值 R = 规则表值 A(mm) ÷ 0.254
```

四组实测数据点：

| 规则表值 A (mm) | 报告值 R | R × 0.254 |
|---|---|---|
| 0.10199878 | 0.40157 | 0.10200 |
| 0.15200122 | 0.59843 | 0.15200 |
| 0.254 | 1.00000 | 0.25400 |
| 0.500 | 1.96850 | 0.50000 |

比值恒为 `1 / 0.254 = 3.937008`。

**定性：这是单位语义不透明，不是引擎缺陷。** 0.254 mm 正好是 10 mil，是合理的内部基准。

**危害（真实发生）**：把报告值误当作 mm 的人，会以为引擎要求 0.40157 mm，进而把
安全间距改成 0.40157。实测这样改之后，整板违规从 300 条涨到 **2828 条**——因为
0.40157 mm 比原要求大近 4 倍。本项目作者本人在三十余轮迭代中也被这个字段骗过一次。

**复现步骤**
1. `pcb_Drc.getCurrentRuleConfiguration()` 取 `Spacing['Safe Spacing']` 中
   `copperThickness1oz` 的 `tables['1'].content`
2. 读 `content[0][0]`（Track×Track）与 `content[6][0]`（Via×Track）等单元格的 mm 值
3. `pcb_Drc.checkDetailed({includeGroups:false})`，取 `violations[].clearance`
4. 对同一条规则，验证 `clearance × 0.254 ≈ 规则表 mm 值`

**代码化**：`src/ir/units.js`，并由 `test/units.test.js` 与
`copperledger units --check` 固化。若某天客户端换了基准，`inferDrcBase()` 会报 FAIL。

---

## F2 · DRC 返回的对象 id 与图元 id 属于两套命名空间

**状态：已验证**

`violations[].obj1` / `obj2` 里拿到的 id（形如 `049f4f18ba4328a1`），在本仓库与
API 的图元层**查不到**：

- `pcb_PrimitiveLine.getAll()` / `get(id)` → 无此 id
- Via / Pour / Pad / Region / Polyline 同样查不到
- `getState()` 返回对象没有可取出的简单键

**后果**：违规对象无法通过 id 反查，只能靠**几何位置**反推。

**对本项目的影响（这是核心设计约束）**：IR 里每个图元必须同时保留
`id`（工程原始 id，仅回指用）与 `uid`（本仓库自生成稳定序号）。
所有判定结果只引用 `uid`，绝不引用 DRC 给的 id。

**复现步骤**：取任一 `violations[].obj1`，在各图元类的 `getAll()` 结果里检索该字符串。

---

## F3 · 铺铜回退量与「安全间距 / Copper·Plane Zone」绑定在同一格

**状态：已验证（含对照实验）**

铺铜的填充回退距离来自 `Plane['Copper Zone'].copperRegion1.lineClearance`（0.254 mm），
但安全间距表里的 `Copper/Plane Zone` 这一行/列与它是**同一个语义源**：

- 把该格设成 **0** → 铺铜不退回，直接灌满，**未连接数从 40 假降到 30**
  （不是修好了，是把短路藏起来了）
- 把该格设成 **0.2** → 铺铜回退仍按 0.254 走，边界贴合处的假报消失
- 把该格设成 **0.3** → 整板违规涨到 **1311 条**

**结论**：任何"调小安全间距让 DRC 变好看"的操作都在掩盖真短路。
工具必须显式检查这个传导关系：`要求间距` 与 `回退量` 的差值即为"假豁免窗口"。

**复现步骤**
1. 记录基线 `checkDetailed()` 的 totalCount 与未连接数
2. 把 `content` 中 Copper/Plane Zone 所在行与列全部设为 0
3. `overwriteCurrentRuleConfiguration(cfg)`
4. `pcb_PrimitivePour.rebuildAllCopperRegions()`
5. 重跑 `checkDetailed()`，观察未连接数变化
6. 恢复原配置并重铺，数字应回到基线

---

## F4 · 改规则或改铺铜参数后必须重铺，否则 DRC 数字不可信

**状态：已验证**

规则改动后不调用 `pcb_PrimitivePour.rebuildAllCopperRegions()`，
`checkDetailed()` 返回的是**旧的填充状态**下的判定。实测同一工程：
不重铺报 319 条，重铺后报 300 条。

**对工具的要求**：`verdict` 命令在任何规则变更路径之后强制重铺并复测，
否则拒绝输出结论。

---

## F5 · `.eprj2` 是 SQLite，文档正文是加密/压缩的 base64

**状态：已验证（格式层）/ 待复验（编码层）**

- 文件头 16 字节 = `SQLite format 3\0`
- 90 个数据库对象；有用的是：
  - `projects`：工程名、`pcb_count`、`boards`
  - `project_structures.structure`：文档树 JSON，可读出板名、每页原理图标题、PCB 名
  - `history_data.dataStr`：文档正文，515 KB 的 base64 串（形如 `p/eDA/sk5ZH...`），
    **离线无法直接解**
- `documents` / `components` / `schematics` 表在该样本里为空

**结论（决定了架构）**：离线复现**不能**靠直接解析工程二进制。
必须走 CLI 导出规范化 JSON，并把导出样本随仓库发布，评委才不需要自备工程。

**复现步骤**
```bash
python -c "import sqlite3;c=sqlite3.connect('proj.eprj2');
print(c.execute('select name from sqlite_master where type=\"table\"').fetchall())"
```

---

## F6 · 142 条「覆铜-走线」违规与铺铜无关（对照实验）

**状态：已验证**

在 502 焊盘的四层板上，`Region-Track` 类违规报出 142 条。做三组对照：

| 操作 | Region-Track 条数 | 未连接数 |
|---|---|---|
| 基线 | 142 | 40 |
| 删除全部 4 块自建铺铜 | **142（一条未变）** | 119 |
| 只删 `GND_TOP` | **151（反而略增）** | 119 |

**结论**：这类报的是引擎在该规则格上对**同网接触不做豁免**，而不是覆铜与走线真的有问题。
删除铺铜只是让结果更糟（未连接暴涨），完全不改善这一类的数目。

**意义**：这是"引擎判词不可直接采信"最强的单一证据——因为它可被任何人用两步操作复现。

---

## F7 · 「网表声明连通、铜上实际不连通」是真实存在的一类错误

**状态：已验证（7 个真实样本）**

在四层驱动板上检出 7 个对象：网表里属于某个网络，但铜上没有任何同网连接：

| 类型 | 数量 | 表现 |
|---|---|---|
| 孤立/死端过孔 | 5 | 只挂一条线或 30 mil 内无任何同网铜 |
| 悬空短线 | 2 | 一端或两端完全悬空（45.3 mil / 97.5 mil） |

**来源说明（如实披露）**：这 7 个对象是**前序自动布线实验的产物**，已在本项目立项前
清除。它们不是用户原有设计的问题。

**用途**：作为 Case 3 受控实验板的植错模板——「声明 vs 实物」不一致确实会发生，
而且形态就是这几种。工具的连通重建必须能把它们抓出来。

---

## F8 · 引擎的 DRC 布尔门禁会把警告也算失败（原理图层）

**状态：已验证（原理图 DRC）**

`sch_Drc.check(true,false,false)` 在只有 warning 时也返回 `false`。
要区分严重度需 `check(true,false,true)` 拿数组并按 `type` 过滤
（`fatalError` / `error` / `warn`）。

**意义**：本项目的 CI 门禁设计必须区分严重度，不能沿用引擎的布尔语义。

---

## F9 · 图元遍历 / 网表 / DRC 的前置条件：必须打开并激活文档

**状态：已验证**

在只 `open --path <工程>` 而未打开 PCB 标签页的会话里，所有画布类接口都拿不到数据，
而且**不返回 null、不抛业务错**，表现为一个内部异常：

```
eda.pcb_PrimitiveLine.getAll()
→ TypeError: Cannot read properties of null (reading 'map')
```

同一个会话里 `eda.dmt_Pcb.getAllPcbsInfo()` 能正常返回（说明工程已加载），
`eda.dmt_Project.getCurrentProjectInfo()` 也能拿到完整结构——**只有画布接口是空的**。

正确流程（官方文档 remarks 明写"打开文档是调用画布 API 的前置条件"）：

```js
const pcbs  = await eda.dmt_Pcb.getAllPcbsInfo();
const tabId = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
if (!tabId) throw new Error('打开失败');
if (!(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('未就绪');
// 之后 getAll() 才有数据
```

**危害**：把 `getAll()` 抛错当成"这板没有走线"，会得出"板子是空的"这种灾难性结论。
本项目在 `src/eda/exporter.entry.js` 里把这两步做成硬前置，任一失败直接返回 `ok:false`。

**另一个相关事实**：`--headless true` 打开的会话同样需要上述流程；
headless 与 visible 在这件事上没有区别（两者都在未打开文档时返回同样的异常）。

---

## F10 · 同一工程内"长度字段"的读回单位不一致

**状态：待复验（单样本证据 + 与前序工程经验一致）**

在同一个 PCB 上读回的长度字段，单位并不统一：

| 字段 | 读回值 | 推断单位 | 佐证 |
|---|---|---|---|
| `pcb_PrimitiveLine.lineWidth` | `10` | mil | 10 mil = 0.254 mm，与走线常规宽度吻合 |
| `pcb_PrimitiveLine.startX/startY/...` | `3187.7` 等 | mil | 与板框坐标量级（2295–5641）一致 |
| `pcb_PrimitiveVia.diameter` / `holeDiameter` | `24` / `12` | mil | 24/12 mil = 0.61/0.30 mm，常规过孔 |
| `pcb_PrimitivePad.pad` 尺寸（形状数组第 2 项起） | `31.5`、`35.4` | mil | 0.80/0.90 mm，常规焊盘 |
| `pcb_PrimitivePour.lineWidth` | `0.2` | **mm** | 0.2 mil 荒谬；0.2 mm 是常规铺铜线宽 |

**对本项目的要求**：IR 归一化时**不能按"整块板一个单位"处理**，必须按图元类分别换算。
`src/eda/exporter.entry.js` 已按上表逐类处理，并把原始值保留在 `raw` 里。

**严格复验步骤（W2 前补做）**：在同一块板上创建一条宽度已知的走线（例如 10 mil）
与一个 `lineWidth` 已知的覆铜（例如 10 mil），读回两个字段，确认一个返回 10、另一个
返回 0.2。**在复验通过前，本条目不算已验证。**

---

## F11 · 区域查询有两个陷阱

**状态：已验证**

1. **参数是位置参数**：`getPrimitivesInRegion(left, right, top, bottom, leftToRight)`，
   传对象会报 `o is not iterable`。
2. **超大范围会失败**：传 ±1e6 的矩形，在含覆铜/异形多边形的工程上抛
   `单多边形验证不通过`；同一调用在另一块板上却能成功。
3. **返回的类型不全**：即使成功，也只返回 `Component` 与 `Region`，
   **不返回 Track / Pad / Via**（实测 121 条结果 = 120 Component + 1 Region，
   而同板 `getAll()` 报 66 条 Track、504 条 Pad、2 条 Via）。

**结论**：区域查询只能当"局部探针"用，**不能作为图元枚举的主通道**。
枚举一律走 `pcb_Primitive*.getAll()`，区域查询留给后续"某点附近有哪些图元"的场景
（且必须自己再过滤，不能假设它返回了全部类型）。

---

## 待验证清单（写在这里避免遗忘）

- [ ] `minDistance` 与 `clearance` 是否同族归一化（推测同族，需在同一批违规上同时读取验证）
- [ ] 覆铜反焊盘是否有显式几何表示（F3 的连通重建依赖它）
- [ ] 热焊盘（thermal relief）的辐条宽度是否可从 API 读到
- [ ] 多层板内层铺铜的填充边界与板框的距离规则是否也走 F3 那一格
- [ ] `.eprj3`（新版格式）是否仍是 SQLite，文档正文是否仍加密
- [ ] **F10 的严格复验**（创建已知尺寸对象后读回对比）
- [ ] `pcb_PrimitivePour` 的多边形源码单位是否与板框源码同族（当前按同一比例换算，
      已用包围盒交叉校验通过，比值 1.10，但这是间接证据）