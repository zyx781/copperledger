# 单一事实表（由 `tools/facts.mjs` 生成，请勿手改）

> 评审意见里有一条很难听但很对：「README 为 138 项测试，evidence/submission 为 119，acceptance 为 19」。
> 三份文档三个数字，靠手写同步必然漂移。所以本表**只由脚本生成**，其它文档不写死这些数字，
> 要么引用本表，要么用 `<!-- facts:start -->` 事实块由脚本注入。

| 事实 | 值 | 复核命令 |
|---|---|---|
| 工具版本 | **v0.1.0** | `node bin/copperledger.js --version` |
| 命令数（已实现 / 计划中） | **23 / 0** | `node bin/copperledger.js --help` |
| 单元测试（注册数 / 文件数） | **616 / 63** | `node --test`（通过与否由 CI 该步骤保证） |
| 自检（通过 / 总数） | **22 / 22** | `node bin/copperledger.js selftest` |
| 案例（通过 / 总数） | **10 / 10** | `node bin/copperledger.js cases` |
| 案例断言（通过 / 总数） | **176 / 176** | `node bin/copperledger.js cases -v` |
| DRC 基准单位（推断 / 期望） | **0.254000365 / 0.254 mm** | `node bin/copperledger.js units --check` |
| 单位自检最大相对误差 | **0.000001437** | 同上 |
| 实证条目数（findings.md） | **140** | `grep -c "^## F" docs/findings.md` |

## 重新生成 / 校验

```bash
node tools/facts.mjs --write   # 重新生成并注入 README 等文件的事实块
node tools/facts.mjs --check   # 只比对，不一致退出 1（CI 用这个）
```

## 这些数字的口径

- **单元测试**报的是**注册数**（静态统计 `test/*.test.js` 里的 `test(` 调用），不报"通过/失败"：
  一是不同 Node 版本的 reporter 文本不同，写进表里 CI 会天天漂移；二是"到底通过没有"由 CI 的
  `node --test` 步骤单独保证——一处判据只放在一处，避免两套口径互相打脸。
- **案例断言**取 `cases --json` 里每条 `checks` 的条数之和；`mustNotReport` 现在是**真的去查输出**（R15），
  不再是"声明即通过"。
- **单位自检**只比对四组硬编码实测样本（1 oz=0.40157、1.5 oz=0.59843、1.0=0.254 mm、1.9685=0.5 mm），
  它证明"换算口径没变"，**不证明当前客户端版本没变**——真正的版本漂移要靠重新采集样本，见 `docs/findings.md` F1。
- 本表不含任何"历史实验"数字（例如早期自动布线版本的 290 → 35），那些样本不在仓库里，不作为可复现主张。
