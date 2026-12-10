# 工作节奏（本仓库的硬规矩）

## 每完成一件事就提交并推送，然后立刻进入下一步

一段代码（含测试、文档、数据清单）只要**跑绿了**，就当场：

```bash
git add -A
git commit -m "<scope>: <做了什么>（<关键结论/缺陷编号>）"
git -c http.proxy=http://127.0.0.1:7897 push origin main   # 本机需走代理
git log --oneline -1 && git status --short                  # 确认干净
```

不要攒批。理由是这个项目的主张就是"结论可复核"：攒着不推等于让评委只能看最后一屏，
看不到"哪一步修了什么、为什么修、修完数字怎么变"。**增量提交本身就是证据链的一部分。**

提交信息要能独立读懂，至少包含：

- 改了什么（scope：`src/ir` / `src/verdict` / `tools` / `docs` / `datasets` …）；
- 结论或缺陷编号（`F46`、`R07` 之类，指向 `docs/findings.md`）；
- 数字如果变了，写清"从多少到多少、为什么"。

## 每轮结束的固定自检（缺一项就不许提交）

```bash
node --test                                                        # 全绿
node bin/copperledger.js cases                                     # 5/5、断言 88/88
node bin/copperledger.js units --check                             # PASS
node tools/facts.mjs --check                                       # 事实表不漂移
node tools/gen-support.mjs --check                                 # 支撑矩阵不漂移
```

动了语料或解析器，再加：

```bash
node tools/fetch-datasets.mjs --list      # 65 个来源 sha256 全部"校验通过"
node tools/probe-nan.mjs                  # 0 个非有限包围盒（F50 的守门人）
node tools/path-tokens.mjs                # 0 条路径含未识别记号（F60 的守门人；语料不在时退出 2，不许假绿）
node tools/pad-anchor-check.mjs           # 旋转约定的方向必须胜出（F65 的守门人；语料不在时退出 2）
node tools/dataset-scan.mjs --json datasets/scan-report.json --md datasets/scan-table.md
```

装了 KiCad 的机器再加一条（拿官方 DRC 当第二条尺子，F66）：

```bash
node tools/kicad-drc.mjs datasets/cache/<board>.kicad_pcb --json out.json
# 没装 kicad-cli 时退出 2，这是"没检查"，不是"通过"
```

## 不许做的事

- 不许 `git commit` 里夹带 `datasets/cache/`（板文件 250+ MB，已 gitignore；只钉 URL + sha256）。
- 不许为了让门禁变绿而放宽断言；结论变差但更真实时，**保留更真实的数字**并写进 findings。
- 不许把"没读到"写成"没有"（F25/F32/F49/F59/F60 是同一种错误的五次复发）。
  新写的解析失败提示一律带一句"**没进 IR，不是没有**"，让读者不可能把缺失当正常。
- 任何"准确率 / 通过率"必须先有逐条归因；没有归因就只写分歧数。
- 临时诊断脚本用 `_` 前缀或 `.cl-*`（后者已 gitignore）；同一个问题只留**一个**能重跑的工具，
  一次性探查用完即删——不然 `tools/` 会变成一堆没人敢动的半成品。