# 语料连通机制普查（P1-2b / F112）

> 36 块板（来自 `datasets/engine-drc`，1 块跳过：jlc-reuseblock-a3967: 0 图元（离线通道没读出板））。**只统计、不判定**：这张表没有"通过/不通过"。
>
> 复核：`node tools/mechanism-census.mjs --md docs/mechanism-census.md`（需要先跑过 `tools/corpus-drc.mjs`）。

## 1. 机制分布（真实板）

| 机制 | 出现在几块板 | 总条数 |
|---|---|---|
| `track-endpoint` | 14 | 157 |
| `pour-unreached:pad` | 22 | 89 |
| `pad-to-pad` | 12 | 32 |
| `track-via-gap` | 8 | 32 |
| `route-break` | 9 | 28 |
| `via-standoff` | 10 | 18 |
| `track-interior` | 10 | 15 |
| `pour-split` | 9 | 11 |
| `pour-unreached:track` | 6 | 9 |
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
| oshwhub-eda-pager | 1669 | 136 | 3 | 7 | 1 | 3 | via-standoff×1 pour-unreached:pad×3 route-break×2 track-interior×1 |
| oshwhub-htx-bench | 686 | 61 | 0 | 3 | 0 | 1 | pour-unreached:pad×3 |
| oshwhub-liangshan-pai | 4079 | 220 | 0 | 5 | 3 | 3 | pour-split×1 route-break×1 track-interior×1 pour-unreached:pad×1 pad-to-pad×1 |
| oshwhub-mocintosh-dock | 7596 | 359 | 10 | 89 | 2 | 18 | via-standoff×4 track-endpoint×75 pour-unreached:pad×7 pad-to-pad×1 track-interior×1 pour-split×1 |
| oshwhub-moji2 | 1235 | 90 | 9 | 14 | 3 | 5 | track-interior×2 pour-unreached:pad×4 route-break×2 track-endpoint×3 track-via-gap×1 pad-to-pad×2 |
| oshwhub-sample1 | 1805 | 149 | 0 | 1 | 15 | 0 | pour-unreached:pad×1 |
| oshwhub-sample2 | 1753 | 108 | 0 | 4 | 0 | 19 | track-endpoint×1 pour-unreached:pad×3 |
| oshwhub-sample3 | 1394 | 128 | 0 | 8 | 1 | 6 | pour-unreached:pad×6 pad-to-pad×1 via-standoff×1 |
| oshwhub-sample4 | 1746 | 125 | 0 | 1 | 27 | 2 | pour-unreached:track×1 |
| oshwhub-sample5 | 995 | 94 | 0 | 1 | 11 | 0 | pour-unreached:track×1 |
| oshwhub-sample6 | 3603 | 204 | 1 | 7 | 0 | 8 | pour-unreached:pad×6 via-standoff×1 |
| oshwhub-sample7 | 1175 | 63 | 0 | 7 | 0 | 10 | pour-unreached:pad×7 |
| oshwhub-sample8 | 731 | 134 | 0 | 1 | 10 | 0 | pour-split×1 |
| oshwhub-sample9 | 6468 | 482 | 20 | 37 | 1 | 49 | track-endpoint×20 route-break×8 pad-to-pad×2 track-via-gap×3 pour-unreached:pad×3 via-standoff×1 |
| oshwhub-sw3538-pd | 2481 | 129 | 0 | 4 | 0 | 4 | pour-unreached:pad×4 |
| oshwhub-tspi3m | 31169 | 825 | 13 | 79 | 5 | 23 | track-interior×5 track-endpoint×33 track-via-gap×22 pad-to-pad×1 route-break×5 pour-unreached:pad×11 via-standoff×2 |
| oshwhub-usb-card | 2204 | 89 | 1 | 6 | 2 | 0 | pour-unreached:track×1 route-break×2 track-endpoint×1 track-via-gap×2 |
