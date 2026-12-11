# 目标验收表

> 这张表是给评委用的：每条都写清「怎么验」，不需要读源码。
> **状态列只允许四种取值**：`已达成` / `已达成（有边界）` / `未达成（原因）` / `待外部验证`。
> 所有"数得出来"的数字不在这里手写——见 [`facts.md`](facts.md)（脚本生成）。

## A. 判定与门禁（本版核心）

| # | 目标 | 验证命令 | 预期 | 状态 |
|---|---|---|---|---|
| F1 | 导出规范化 IR，图元零丢失 | `copperledger ir --session ID --out ir.json` | 各图元类计数与引擎 `getAll()` 逐类相等 | 已达成 |
| F2 | 从铜几何独立重建连通性 | `copperledger conn ir.json` | 连通分量 + 与声明网表比对 | 已达成 |
| F3 | DRC 违规逐条归因 | `copperledger verdict ir.json --drc drc.json` | 五分类（含 `unexplained`）+ 每条带几何证据 | 已达成（有边界：见 E2） |
| F4 | 输入契约（IR / DRC 校验） | `verdict` 传 `{}` 或 `null` 坐标 | 退出码 2，指出字段路径 | 已达成（F32/F33） |
| F5 | 回归对照 | `copperledger regress --before A --after B [--conn-before/--conn-after]` | 修好 / 新增 / 分类转移矩阵 / 稳定摘要 | 已达成（F31） |
| F6 | CI 门禁 | `verdict --fail-on real`（或 `--fail-on any`） | 真实违规 1；参数非法或输入错误 2 | 已达成 |
| F7 | 跨域隔离与直连 | `copperledger elec ir.json --config elec.json` | `shorted` / `breach` / `pass` / `unknown` | 已达成（有边界：只算同层二维铜间距，F36） |
| F8 | 载流能力 | `copperledger current ir.json --config cur.json` | IPC-2221 温升 + 逐层铜厚 | 已达成（有边界：IPC-2221 经验式，非 IPC-2152 图表族） |
| F9 | 三源对账 | `copperledger reconcile ir.json --gerber gerber.zip` | 板框双向 / flash 数 / 覆盖率 / 跨网连接，三态结论 | 已达成（有边界：Gerber 子集，F37） |
| F10 | 单文件 HTML 报告 | `copperledger report ir.json --verdict v.json` | 一块板 + 判词标记，无外部资源 | 已达成 |
| F11 | 规则自洽（要求值 < 铺铜回退量） | `copperledger rules cases/case3-seeded/drc.json` | 报出"假豁免窗口" | 已达成（命令 `rules`；F3 三组对照 0 / 0.2 / 0.3 在 `test/rules.test.js`） |

## B. 量化指标

| # | 指标 | 目标 | 测量方法 | 状态 |
|---|---|---|---|---|
| M1 | 图元解析完整性 | 100% | 与引擎逐类计数对拍 | 已达成：track 66/66、via 2/2、pad 504/504、pour 1/1 |
| M2 | 连通重建与声明网表一致率 | 差异全部可解释 | 4 块真实板 + 1 块合成夹具 | 已达成（有边界）：未布通板上的"未连接"是正确结论 |
| M3 | 噪声识别准确率 | ≥95% | 需人工标注集 | **未达成**：受控案例可算，真实工程标注集未建（`bench/README.md`） |
| M4 | 真实违规漏检率 | 0（受控案例内） | `case3-seeded` 的 4 条植入缺陷 | 已达成（受控范围内） |
| M5 | 误报率 | ≤2%（受控案例内） | 3 条负向断言（`mustNotReport` 会真的查输出） | 已达成（受控范围内） |
| M6 | 单板全量判定耗时 | <10 s（2000+ 图元） | `time copperledger verdict` | 已达成（有边界）：未做 10 万图元压力测试 |
| M7 | 回归 diff 稳定性 | 同输入两次同摘要 | `regress` 的 `stableDigest` | 已达成 |
| M8 | 单位换算回归 | 推断 0.254 mm，残差 <1e-5 | `copperledger units --check` | 已达成（有边界）：**固定样本回归，不做实时测量**，不能替代版本漂移报警 |

## C. 四个案例

| 案例 | 内容 | 验收标准 | 状态 |
|---|---|---|---|
| Case 1 · 四层驱动板（原始备份） | 573 图元，引擎 428 条判词 | 真实 0；428 条全部归类 | 已达成 |
| Case 2 · 碳化硅大电流降压数控模块 | 离线读入 4302 图元 / 221 器件 / 5 个板框轮廓 | 不装编辑器可判定；板框多轮廓如实报告 | 已达成 |
| Case 3 · 受控实验板 | 6 条植入间距矩阵 | 4 条判真实、2 条无法唯一归因 → `unexplained`；3 条负向断言成立 | 已达成（有边界：2 条未裁定如实在案） |
| Case 4 · PFC 电源工程 | 2448 图元 + 真实 Gerber | 板框双向一致、flash 逐层相等、覆盖率 ≥99% | 已达成 |

## D. 复现要求（给评委）

| 要求 | 现状 |
|---|---|
| `clone` 后不需要 `npm install` | ✅ 零运行时依赖 |
| 不需要 `npm run build` | ✅ 纯 ESM |
| 不需要自备工程文件 | ✅ 案例样本随仓库提供 |
| `node --test` 全绿 | ✅ 计数见 [`facts.md`](facts.md) |
| `selftest` 全绿 | ✅ 同上 |
| `cases` 全绿 | ✅ 同上 |
| 文档数字与实测一致 | ✅ `node tools/facts.mjs --check`（CI 里跑） |
| README 写明每个案例的预期输出 | ✅ `cases/*/case.json` 就是期望值 |

## E. 诚实声明（提交时必须保留）

1. 本工具的召回率上界等于引擎 DRC 的召回率——它裁决判词，不替代发现。
2. **对象关联有边界**：引擎给的对象 id 与图元 id 属两套命名空间（F2）。当同一坐标邻域里
   有多对图元都能解释一条判词、且给出不同分类时，结论是 `unexplained`（不裁定、不豁免）。
   `case3-seeded` 里有 2 条属于这种情况。
3. 实证结论基于**嘉立创 EDA 专业版 4.1.123 / Node 20-24**。`units --check` 只做换算回归，
   **不做**版本漂移检测。
4. 电气判词只算同层铜的二维净间距与跨域连通，**不覆盖**爬电路径、槽孔、三维空间、污染等级。
5. 载流采用 **IPC-2221** 经验式（`I = k·ΔT^0.44·A^0.725`），不是 IPC-2152 图表族；
   过孔只报环宽截面积，不是孔壁镀铜的载流截面。
6. Gerber 支持子集：`FS/MO/AD(C,R,O,P)/G01/G03/G36/G37/LPD/M02`。`%LPC`、光圈宏、
   步进重复(SR)、增量坐标**不支持**；出现即进入门禁（`incomplete` 或 mismatch），不静默放过。
7. 内层 `.G<n> → 14+n` 的映射依据编辑器约定（第 1 个内层 = 15），**没有内层板样本实测**。
8. 覆盖率是下界估计（0.2 mm 采样 + 0.02 mm 容差），不是解析证明。