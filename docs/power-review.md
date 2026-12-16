# 电源工作台与离线复核

在工程根目录双击 `打开电源工作台.cmd`，默认进入 SW3538。也可以运行 `node bin/copperledger.js ui --power --open`。需要 Node.js 和本地完整样本包。分析过程不写回 PCB。

## 第一次试用

1. 切换到四路彩屏桌面电源。打开热点，按栅极筛选，点一条记录查看走线位置。没有板框时按已有图元缩放。
2. 在问题框输入「HGATE1 的走线有多长？」或「开关与采样间距是多少？」。点击回复里的定位按钮回查。可导出 HTML 或 JSON。
3. 切换到 SW3538，在 DRC 列表查看 (17.617, −45) mm 处的间距提示。引擎报告 0.090034 mm，规则值 0.100 mm。9 对候选给出冲突结论，保持未裁定。

默认问答按关键词与网络名检索当前板。可选的本机模型需要先在本机部署 Ollama，将环境变量 `CL_OLLAMA_MODEL` 设为已安装的本地模型名，再启动工作台并勾选模型。请求发往 127.0.0.1 的 11434 端口，包含问题和证据摘要。模型输出不参与判定。未配置、超时或请求失败时显示原始证据。本次仅做接口模拟和真实浏览器离线检索测试。

## 独立复算

```powershell
node tools/power-review.mjs --samples
node tools/power-review.mjs --sample oshwhub-b9
node bin/copperledger.js import my.epro2 --doc PCB文档UUID --out out/my.ir.json
node tools/power-review.mjs --ir out/my.ir.json --config rules.json --out out/my
```

自定义 IR 的输出名固定为 board-power，请给每块板单独的目录。可省去配置参数。以下是 rules.json 示例，角色按原始网络名精确覆盖自动识别。

```json
{
  "limits": { "gapMm": 0.5, "minWidthMm": 0.3, "gateMm": 15 },
  "roles": { "SW_A": "switch", "HO_A": "gate", "ADC_I": "sense", "PWR": "rail", "PGND": "ground", "TEST": "ignore" }
}
```

上述筛查值仅用于排序。线宽按电源网最窄直线段计算，栅极条件为全网直线长度超过阈值或存在过孔。同层开关与采样走线按线段外缘计算净距，最多比较 100 万对线段。CSP/CSN 两端的电阻只是采样候选。多地网接触需核对网表与单点连接。热点表示需核对的位置，不表示温度。未计入的覆铜、未解析图元、封装和回流路径均可能改变判断。

## 公开工程与结果（F128 存档）

以下为启用自动关联和功率级识别前的结果。当前 8 个样本、网表和双引擎对照见[新版实测记录](engineering-review.md)。

使用完整包本地缓存，按清单 SHA-256 校验并按 UUID 重新解析。来源见[四路彩屏桌面电源](https://oshwhub.com/eda_uahyxtbgs/165w-three-way-multi-protocol-fa)、[SW3538 桌面充电站](https://oshwhub.com/fei1554973967/sw3538)和[检测型 USB Hub 作者页](https://oshwhub.com/planevina)。具体工程标识与许可备注见 datasets/manifest.json。

| 原始样本 | 电源复核项 | 同层比较 | 嘉立创专业版 4.1.128 |
|---|---:|---|---|
| 四路电源 | 13，含 4 项端点检查 | 21 对，最小 2.2999 mm | 原板未匹配。另版单列 |
| SW3538 | 20 | 无可比走线对 | 1 条未裁定 |
| USB Hub | 1 | 1 对，最小 2.8041 mm | 返回 0 条 |

四路电源工程有 85 行未解析，目标板没有可用板框。无可比对象和引擎返回 0 条各自都有覆盖限制。所有筛查项均需设计者复核，不能推出载流、温升、EMI 或安规合格。

## 核验引擎报告

```powershell
node tools/audit-drc-run.mjs --dir out/engine-4.1.128 --write
node tools/audit-drc-run.mjs --dir out/engine-4.1.128
node tools/power-ui-probe.mjs
```

第一条命令在原 13 项交接清单对应的独立采集目录内生成判词和 receipt.json。核验依据为工程及 IR 的清单哈希、板号、批跑日志、引擎版本与条数、DRC 文件哈希。凭据在采集后生成，只用于检查后续变动。第二条命令只读重算。原清单有两块未匹配，因此返回 3。不要将其他版本的报告复制进来凑数。工作台默认读取上述目录，可用 CL_DRC_DIR 切换到另一个已核验目录。

更多样本及复算说明见[跨板验证](validation-matrix.md)。
