# 案例

**一条命令跑完全部案例，不需要 EDA 会话，不需要自备工程：**

```bash
node bin/copperledger.js cases
# => case1-driver / case3-seeded / 跨案例回归 全部对照期望值
# => 3/3 个案例通过；断言 29/29
```

每个案例目录都自带导出好的 `ir.json` + `drc.json`，所以 `verdict` 与 `regress`
可以完全离线复算。想自己核验判定过程，直接读那两个 JSON 即可。

---

## case1-driver · 四层驱动板（原始备份，未布通）

- 规模：504 焊盘 / 66 走线 / 2 过孔 / 1 覆铜，四层
- 引擎判词 428 条，其中 427 条未连接、1 条网表不一致
- **真实违规 0**：板上本来就没布通，未连接是正确结论，不是工具缺陷
- 用途：验证 ① IR 零丢失导出；② 不该报真实违规时保持 0（不臆造）

## case2-pfc · PFC 电源板（真实工程）

- 规模：2448 个铜图元 / 1586 过孔 / 329 焊盘 / 31 块覆铜 / 67 网络 / 双面
- 引擎判词 67 条（66 未连接，其中 64 条是"Copper Region(Filled)"= 悬空的填充铜岛）
- **真实违规 0**；连通重建结果：76 连通体 / 0 短路 / 4 网络未连接 / 0 悬空
- 这一案例的最大价值是**暴露并修正了本工具最危险的建模错误**：
  第一版把覆铜轮廓当成填充铜，结果把 33 个网络判成同一个短路（详见 findings F15）

## case3-seeded · 受控实验板

在 case1 的真实板上，往空白区域植入 6 对已知边缘间距的平行走线，
再在覆铜上横穿一条同网走线。植入脚本见 `src/eda/seed.entry.js` 与 `seed2.entry.js`。

| 植入项 | 网络 | 边缘间距 | 期望 | 实测归因 |
|---|---|---|---|---|
| diff-overlap | GND × VCC_3.3V | 0.00 mm | real-short | ✅ real-short（−0.0000 mm） |
| diff-005 | GND × VCC_3.3V | 0.05 mm | real-clearance | ✅ 实测 0.0500 < 要求 0.1020 |
| diff-009 | GND × VCC_3.3V | 0.09 mm | real-clearance | ✅ 实测 0.0900 < 要求 0.1020 |
| diff-015 | GND × VCC_3.3V | 0.15 mm | 引擎不报 | ✅ 未报（> 要求值） |
| same-overlap | GND × GND | 0.00 mm | 引擎不报 | ✅ 未报（同网豁免） |
| same-005 | GND × GND | 0.05 mm | 引擎不报 | ✅ 未报（同网豁免） |
| pour-edge-short | L_A × VM | 0.00 mm | real-short | ✅ real-short（−0.0010 mm） |

最后那条是意外收获：覆铜边缘压着一个 `VM` 网络的焊盘，同网走线横穿时把它碰到了。
它混在 439 条未连接判词里，只看总数完全看不见。

## 跨案例回归（case1 ⇐ regress ⇐ case3）

把 case1 当作 after、case3 当作 before，语义是"把植入的缺陷都修掉之后，没有引入新问题"：

```
修好 4 / 新增 0 / 判词未变 428 → PASS
```

---

## 第三方自建案例（欢迎 PR）

```
cases/<your-case>/
├─ case.json     元数据 + 期望值
├─ ir.json       copperledger ir 的产出
└─ drc.json      copperledger drc 的产出
```

`case.json` 格式：

```json
{
  "name": "my-board",
  "title": "一句话说明这块板是什么",
  "source": "嘉立创EDA专业版 <版本> / copperledger ir + drc",
  "note": "已知有什么问题、这个案例想验证什么",
  "inputs": { "ir": "ir.json", "drc": "drc.json" },
  "expected": {
    "engineViolations": 0,
    "counts": { "real-short": 0, "real-clearance": 0, "same-net-contact": 0,
                "engine-noise": 0, "unexplained": 0,
                "connectivity": 0, "netlist-mismatch": 0 },
    "realCount": 0,
    "mustFind": [
      { "id": "G1", "cls": "real-short", "nets": ["A", "B"],
        "position": { "x": 12.34, "y": -5.67 },
        "why": "为什么这里必须判成短路" }
    ],
    "toleranceMm": 0.05
  },
  "regressBefore": "可选：把哪个案例当作 before",
  "regressExpect": { "fixed": 0, "introduced": 0, "unchanged": 0, "verdict": "pass" }
}
```

`mustFind` 里的 `position` 用 **mm**，`toleranceMm` 默认 0.05。
只要 pos 与目标 clas 对得上就算命中，不要求坐标逐位相同。

**只能提交 `ir.json`**（几何与网络，不含商业机密）。请不要提交 `.eprj*` 工程文件，
也不要提交含他人设计的板子。