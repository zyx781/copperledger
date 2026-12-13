# 语料连通机制普查（P1-2b / F112）

> 24 块板（来自 `datasets/engine-drc`，1 块跳过：jlc-reuseblock-a3967: 0 图元（离线通道没读出板））。**只统计、不判定**：这张表没有"通过/不通过"。
>
> 复核：`node tools/mechanism-census.mjs --md docs/mechanism-census.md`（需要先跑过 `tools/corpus-drc.mjs`）。

## 1. 机制分布（真实板）

| 机制 | 出现在几块板 | 总条数 |
|---|---|---|
| `pour-unreached:pad` | 12 | 44 |
| `track-endpoint` | 10 | 28 |
| `pad-to-pad` | 7 | 26 |
| `route-break` | 5 | 12 |
| `via-standoff` | 4 | 8 |
| `pour-unreached:track` | 5 | 8 |
| `pour-split` | 6 | 8 |
| `track-interior` | 6 | 7 |
| `track-via-gap` | 6 | 7 |
| `missing-via` | 3 | 4 |
| `pour-unreached:via` | 3 | 3 |
| `pour-antipad` | 1 | 1 |
| `via-via-gap` | 1 | 1 |

## 2. 逐板明细

| 板 | 图元 | 连通体 | 短路 | 未连接网络 | 浮空 | 微缝 | 机制 |
|---|---|---|---|---|---|---|---|
| jlc-esp32s31 | 5619 | 257 | 21 | 24 | 2 | 8 | pour-unreached:via×1 pad-to-pad×15 pour-unreached:pad×3 track-endpoint×1 via-standoff×4 |
| jlc-full-objects | 185 | 78 | 0 | 3 | 6 | 0 | track-interior×1 track-endpoint×1 pour-unreached:pad×1 |
| jlc-h610 | 44550 | 2182 | 9 | 13 | 27 | 6 | pour-unreached:track×3 pad-to-pad×2 pour-split×1 track-endpoint×1 pour-unreached:via×1 pour-antipad×1 track-via-gap×1 missing-via×1 pour-unreached:pad×2 |
| jlc-ra6e2 | 2361 | 51 | 2 | 4 | 0 | 1 | track-endpoint×2 track-interior×1 missing-via×1 |
| jlc-viewer-fulltest | 184 | 78 | 0 | 3 | 7 | 0 | track-interior×1 track-endpoint×1 pour-unreached:pad×1 |
| jlc-x86 | 48931 | 1892 | 5 | 32 | 7 | 29 | pad-to-pad×3 track-endpoint×15 track-via-gap×1 route-break×3 pour-unreached:pad×8 track-interior×1 pour-split×1 |
| oshwhub-b1 | 2992 | 211 | 1 | 2 | 7 | 0 | track-endpoint×1 via-standoff×1 |
| oshwhub-b10 | 2541 | 335 | 2 | 19 | 3 | 3 | pour-unreached:pad×5 pad-to-pad×2 track-endpoint×2 pour-unreached:track×2 route-break×4 track-interior×1 track-via-gap×1 via-standoff×2 |
| oshwhub-b11 | 879 | 114 | 0 | 1 | 10 | 0 | pour-split×1 |
| oshwhub-b12 | 906 | 125 | 0 | 1 | 5 | 0 | pour-split×1 |
| oshwhub-b13 | 362 | 40 | 0 | 2 | 1 | 0 | track-via-gap×1 pour-unreached:pad×1 |
| oshwhub-b2 | 1454 | 153 | 0 | 1 | 1 | 1 | pad-to-pad×1 |
| oshwhub-b3 | 2397 | 178 | 1 | 9 | 4 | 11 | pour-unreached:pad×8 pad-to-pad×1 |
| oshwhub-b4 | 1092 | 149 | 0 | 1 | 5 | 0 | pour-split×1 |
| oshwhub-b5 | 1571 | 148 | 0 | 1 | 0 | 0 | via-standoff×1 |
| oshwhub-b6 | 1646 | 251 | 0 | 1 | 2 | 0 | via-via-gap×1 |
| oshwhub-b7 | 4326 | 181 | 1 | 8 | 6 | 7 | pour-unreached:track×1 route-break×1 missing-via×2 pour-split×3 pour-unreached:pad×1 |
| oshwhub-b8 | 883 | 80 | 0 | 0 | 0 | 0 | — |
| oshwhub-b9 | 1202 | 83 | 0 | 1 | 1 | 0 | pour-unreached:via×1 |
| oshwhub-htx-bench | 686 | 61 | 0 | 3 | 0 | 1 | pour-unreached:pad×3 |
| oshwhub-moji2 | 1235 | 90 | 9 | 14 | 3 | 5 | track-interior×2 pour-unreached:pad×4 route-break×2 track-endpoint×3 track-via-gap×1 pad-to-pad×2 |
| oshwhub-sample5 | 995 | 94 | 0 | 1 | 11 | 0 | pour-unreached:track×1 |
| oshwhub-sample7 | 1175 | 63 | 0 | 7 | 0 | 10 | pour-unreached:pad×7 |
| oshwhub-usb-card | 2204 | 89 | 1 | 6 | 2 | 0 | pour-unreached:track×1 route-break×2 track-endpoint×1 track-via-gap×2 |
