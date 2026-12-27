```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
jlc-x86                4   48974  1851    15    5     100.0%    100.0%     99.9%    13     6165    7388
jlc-esp32s31           6   5622   237     21    21    91.2%     100.0%     100.0%   39     289     1420
jlc-h610               6   53691  1814    11    4     100.0%    100.0%     77.4%    0      4216    15728
jlc-ra6e2              2   2601   51      0     2     100.0%    100.0%     93.7%    0      55      131
jlc-full-objects       4   185    78      0     3     100.0%    -          100.0%   0      18      1
jlc-viewer-fulltest    4   184    78      0     3     100.0%    -          100.0%   0      13      0
jlc-reuseblock-a3967   不适用：解析结果 0 图元：文件里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
kicad-ecc83            2   93     13      0     0     100.0%    100.0%     100.0%   0      10      3
kicad-ecc83-v2         2   88     14      0     0     100.0%    100.0%     100.0%   0      5       8
kicad-pic-programmer   2   619    115     0     0     100.0%    100.0%     100.0%   0      23      50
kicad-interf-u         2   1217   179     0     0     100.0%    100.0%     100.0%   0      24      41
kicad-complex-hierarchy 2   696    53      0     0     -         -          100.0%   0      26      66
kicad-sonde-xilinx     2   326    42      0     0     100.0%    100.0%     100.0%   0      14      9
kicad-coldfire         4   4034   287     0     0     100.0%    100.0%     100.0%   0      116     289
kicad-stickhub         2   1664   47      0     0     100.0%    100.0%     100.0%   0      25      213
kicad-multichannel     2   941    127     0     0     100.0%    100.0%     100.0%   0      56      65
kicad-video            4   10866  660     0     0     100.0%    100.0%     100.0%   0      488     885
kicad-demo-cm5-minima-cm5-minima-3 6   3176   227     0     1     100.0%    100.0%     100.0%   0      116     506
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：文件里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         -          100.0%   0      6       0
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    275     0     61    23.1%     100.0%     100.0%   0      44      31
kicad-demo-openair-max-one-air-max 4   2807   161     0     0     100.0%    100.0%     100.0%   0      90      473
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1813   95      0     0     100.0%    100.0%     100.0%   0      111     619
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    100.0%     100.0%   0      3       1
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3405   116     2     1     99.1%     99.0%      100.0%   3      207     1086

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元，但文件里有 1 个铜层图形（gr_arc 1）未建模：**是没读，不是没有铜**（F122）
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         -          -        0      1       0
kicad-qa-sliver        不适用：解析结果 0 图元，但文件里有 3 个铜层图形（gr_poly 3）未建模：**是没读，不是没有铜**（F122）
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    100.0%     100.0%   0      0       0
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     100.0%     100.0%   0      1       0
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    100.0%     100.0%   0      0       0
kicad-qa-issue22102    2   3      3       0     0     100.0%    -          100.0%   0      1       0
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：文件里没有矢量铜，但铜层上有 3 张位图（`(image)`）未建模——非矢量铜，不判
kicad-qa-npth-mask-bridge-test 2   22     4       0     0     100.0%    100.0%     100.0%   0      1       1
kicad-qa-issue5750     2   5      2       0     0     -         -          100.0%   0      1       0
kicad-qa-ipc2581-round-unequal-drill 6   24     23      0     2     -         -          100.0%   0      2       0
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         -          100.0%   0      1       0
kicad-qa-issue25265    2   12     10      0     2     0.0%      -          100.0%   0      2       2
kicad-qa-issue24875-issue24875 2   17     3       0     1     -         -          100.0%   0      1       0
kicad-qa-issue6879     2   16     4       0     0     100.0%    100.0%     100.0%   0      1       0
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    100.0%     100.0%   0      1       0
kicad-qa-issue1358     2   52     19      0     2     93.8%     100.0%     100.0%   0      2       2
kicad-qa-issue7975     2   43     30      0     0     100.0%    100.0%     100.0%   0      2       1
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    100.0%     100.0%   0      2       1
kicad-qa-issue25580    4   184    33      0     7     0.0%      -          100.0%   0      3       16
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         -          100.0%   0      2       1
kicad-qa-issue14130    2   68     6       0     0     100.0%    100.0%     100.0%   0      3       2
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     100.0%     100.0%   0      8       5
kicad-qa-issue16182    4   185    35      0     7     76.5%     72.7%      100.0%   0      6       38
kicad-qa-issue23851-issue23851 2   119    39      0     0     100.0%    100.0%     100.0%   0      7       1
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         -          -        0      7       0
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    100.0%     100.0%   0      9       2
kicad-qa-pns-regressions-boards-pic-programmer 2   591    93      0     0     100.0%    100.0%     100.0%   0      22      42
kicad-qa-odbpp-pad-backdrill 4   1123   118     4     0     100.0%    100.0%     100.0%   6      30      30
kicad-qa-issue832      2   2420   193     0     0     100.0%    100.0%     100.0%   0      59      291
kicad-qa-issue7325     2   1662   128     0     0     100.0%    100.0%     100.0%   0      89      328
kicad-qa-issue6284     2   3376   182     0     0     100.0%    100.0%     100.0%   0      165     1284

# oshwhub-user  —  oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
oshwhub-tspi3m         10  31596  896     0     0     100.0%    100.0%     99.4%    0      3794    4729
oshwhub-liangshan-pai  2   5417   193     0     5     99.2%     99.2%      51.1%    0      239     440
oshwhub-eda-pager      2   2243   58      3     3     91.7%     100.0%     75.2%    34     111     87
oshwhub-htx-bench      2   788    54      0     0     100.0%    100.0%     95.7%    0      125     35
oshwhub-moji2          2   1260   70      0     0     100.0%    100.0%     100.0%   0      88      161
oshwhub-usb-card       4   2210   89      0     0     100.0%    100.0%     76.6%    0      75      122
oshwhub-sw3538-pd      4   2885   125     0     0     100.0%    100.0%     100.0%   0      148     199
oshwhub-mocintosh-dock 4   7596   218     2     1     100.0%    100.0%     92.6%    9      159     161
oshwhub-sample1        4   2571   125     0     0     100.0%    100.0%     100.0%   0      166     157
oshwhub-sample2        4   2341   87      0     0     100.0%    100.0%     100.0%   0      138     258
oshwhub-sample3        3   1851   86      2     1     100.0%    100.0%     100.0%   2      280     130
oshwhub-sample4        4   2369   88      0     0     100.0%    100.0%     100.0%   0      134     178
oshwhub-sample5        2   1093   83      0     0     100.0%    100.0%     100.0%   0      68      26
oshwhub-sample6        3   4423   167     0     0     100.0%    100.0%     95.9%    0      314     363
oshwhub-sample7        2   1308   48      0     0     100.0%    100.0%     98.8%    0      39      123
oshwhub-sample8        2   1138   66      0     0     100.0%    100.0%     100.0%   0      92      208
oshwhub-sample9        6   7588   435     14    0     100.0%    100.0%     100.0%   0      793     589
oshwhub-b1             4   3897   146     0     0     100.0%    100.0%     100.0%   0      198     1064
oshwhub-b2             2   2348   117     0     0     100.0%    100.0%     100.0%   0      82      119
oshwhub-b3             4   2397   154     0     0     100.0%    100.0%     99.1%    0      264     265
oshwhub-b4             2   1297   103     0     1     100.0%    100.0%     78.0%    0      166     100
oshwhub-b5             2   2197   130     0     0     100.0%    100.0%     100.0%   0      102     397
oshwhub-b6             2   2581   164     0     0     100.0%    100.0%     97.8%    0      49      187
oshwhub-b7             4   5003   170     1     4     100.0%    100.0%     74.1%    26     157     776
oshwhub-b8             4   1038   80      0     0     100.0%    100.0%     92.8%    0      37      157
oshwhub-b9             2   1629   82      0     0     100.0%    100.0%     50.4%    0      75      83
oshwhub-b10            4   3483   212     0     0     100.0%    100.0%     84.2%    0      114     187
oshwhub-b11            4   1110   66      0     0     100.0%    100.0%     84.1%    0      42      125
oshwhub-b12            2   1369   85      0     0     100.0%    100.0%     83.2%    0      88      486
oshwhub-b13            4   362    39      0     1     100.0%    100.0%     62.3%    0      21      27

jlc-official：6 块板、111257 个图元；纯走线网络 2131 个（另 162 个依赖覆铜、单独计），其中几何连通与设计网表不一致 16 个（99.2% 一致）
              只算"设计者真的布通了"的 1951 个网络（其余 296 个网有焊盘没连线）：分歧 0 个 → 100.0% 一致
              焊盘覆盖：最低 77.4%（jlc-h610）/ 中位 100.0%；3/6 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘
kicad-demo：17 块板、32411 个图元；纯走线网络 1320 个（另 157 个依赖覆铜、单独计），其中几何连通与设计网表不一致 61 个（95.4% 一致）
            只算"设计者真的布通了"的 1154 个网络（其余 213 个网有焊盘没连线）：分歧 1 个 → 99.9% 一致
            焊盘覆盖：最低 100.0%（kicad-ecc83）/ 中位 100.0%；有分母的 17/17 份均为 100%
kicad-qa：29 块板、10966 个图元；纯走线网络 1098 个（另 26 个依赖覆铜、单独计），其中几何连通与设计网表不一致 17 个（98.5% 一致）
          只算"设计者真的布通了"的 517 个网络（其余 606 个网有焊盘没连线）：分歧 3 个 → 99.4% 一致
          焊盘覆盖：最低 100.0%（kicad-qa-teardrop-arc-anchor）/ 中位 100.0%；有分母的 27/29 份均为 100%
oshwhub-user：30 块板、107388 个图元；纯走线网络 2802 个（另 334 个依赖覆铜、单独计），其中几何连通与设计网表不一致 4 个（99.9% 一致）
              只算"设计者真的布通了"的 2596 个网络（其余 461 个网有焊盘没连线）：分歧 1 个 → 100.0% 一致
              焊盘覆盖：最低 50.4%（oshwhub-b9）/ 中位 98.8%；18/30 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘

断口机制（全语料 148 个断口）：no-wire-on-net 63 / pad-to-pad 24 / track-endpoint 10 / via-standoff 9 / missing-via 9 / pour-unreached:pad 7 / route-break 5 / track-via-gap 5 / track-interior 4 / pour-split 3 / other 3 / pour-unreached:via 2 / via-via-gap 2 / pour-unreached:track 1 / other:teardrop↔teardrop 1
  未分类 other:* 占 2.7%（other 3 other:teardrop↔teardrop 1）
  可给修复方向 127 条：其中 1 条（1%）净间距 < 0.05mm，低于工艺可执行尺度——这些标 ·微缝，不当作"再拉一点"的活
注意：分歧未逐条复核前，不能当作"本工具的准确率"，也不能当作"板子有缺陷"。

焊盘覆盖不完整：21/82 块板（这些焊盘没进 IR，不会以"未连接"的形式报出来）
  oshwhub-b9                 覆盖 50.4%（声明 383 / 进 IR 193，无 Footprint 属性的器件 52 个）
  oshwhub-liangshan-pai      覆盖 51.1%（声明 593 / 进 IR 303，无 Footprint 属性的器件 23 个）
  oshwhub-b13                覆盖 62.3%（声明 106 / 进 IR 66，无 Footprint 属性的器件 6 个）
  oshwhub-b7                 覆盖 74.1%（声明 723 / 进 IR 536，无 Footprint 属性的器件 34 个）
  oshwhub-eda-pager          覆盖 75.2%（声明 351 / 进 IR 264，无 Footprint 属性的器件 2 个）
  oshwhub-usb-card           覆盖 76.6%（声明 308 / 进 IR 236，无 Footprint 属性的器件 12 个）
  jlc-h610                   覆盖 77.4%（声明 6529 / 进 IR 5052，无 Footprint 属性的器件 604 个）
  oshwhub-b4                 覆盖 78.0%（声明 286 / 进 IR 223，无 Footprint 属性的器件 17 个）
  oshwhub-b12                覆盖 83.2%（声明 268 / 进 IR 223，无 Footprint 属性的器件 3 个）
  oshwhub-b11                覆盖 84.1%（声明 239 / 进 IR 201，无 Footprint 属性的器件 10 个）
  oshwhub-b10                覆盖 84.2%（声明 689 / 进 IR 580，无 Footprint 属性的器件 11 个）
  oshwhub-mocintosh-dock     覆盖 92.6%（声明 755 / 进 IR 699，无 Footprint 属性的器件 4 个）
  oshwhub-b8                 覆盖 92.8%（声明 221 / 进 IR 205，无 Footprint 属性的器件 4 个）
  jlc-ra6e2                  覆盖 93.7%（声明 175 / 进 IR 164，无 Footprint 属性的器件 4 个）
  oshwhub-htx-bench          覆盖 95.7%（声明 187 / 进 IR 179，封装里找不到 padId 的绑定 8 条）
  oshwhub-sample6            覆盖 95.9%（声明 632 / 进 IR 606，无 Footprint 属性的器件 15 个）
  oshwhub-b6                 覆盖 97.8%（声明 448 / 进 IR 438，无 Footprint 属性的器件 3 个）
  oshwhub-sample7            覆盖 98.8%（声明 166 / 进 IR 164，无 Footprint 属性的器件 1 个）
  oshwhub-b3                 覆盖 99.1%（声明 633 / 进 IR 627，无 Footprint 属性的器件 3 个）
  oshwhub-tspi3m             覆盖 99.4%（声明 3800 / 进 IR 3778，无 Footprint 属性的器件 5 个）
  jlc-x86                    覆盖 99.9%（声明 6521 / 进 IR 6515，无 Footprint 属性的器件 3 个）
```
