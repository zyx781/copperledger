```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
jlc-x86                4   48984  1858    15    5     100.0%    100.0%     99.9%    13     5957    11761
jlc-esp32s31           6   5621   241     21    21    91.2%     100.0%     100.0%   39     284     1669
jlc-h610               6   45588  2432    11    9     100.0%    100.0%     77.4%    0      4575    67755
jlc-ra6e2              2   2369   51      0     2     100.0%    100.0%     93.7%    0      47      135
jlc-full-objects       4   185    78      0     3     100.0%    -          100.0%   0      25      1
jlc-viewer-fulltest    4   184    78      0     3     100.0%    -          100.0%   0      13      1
jlc-reuseblock-a3967   不适用：解析结果 0 图元：文件里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
kicad-ecc83            2   93     13      0     0     100.0%    100.0%     100.0%   0      12      9
kicad-ecc83-v2         2   88     14      0     0     100.0%    100.0%     100.0%   0      5       9
kicad-pic-programmer   2   619    115     0     0     100.0%    100.0%     100.0%   0      63      160
kicad-interf-u         2   1217   179     0     0     100.0%    100.0%     100.0%   0      66      172
kicad-complex-hierarchy 2   696    53      0     0     -         -          100.0%   0      53      172
kicad-sonde-xilinx     2   326    42      0     0     100.0%    100.0%     100.0%   0      13      31
kicad-coldfire         4   4034   287     0     0     100.0%    100.0%     100.0%   0      303     1484
kicad-stickhub         2   1664   47      0     0     100.0%    100.0%     100.0%   0      42      327
kicad-multichannel     2   941    127     0     0     100.0%    100.0%     100.0%   0      120     851
kicad-video            4   10866  660     0     0     100.0%    100.0%     100.0%   0      2004    5404
kicad-demo-cm5-minima-cm5-minima-3 6   3176   227     0     1     100.0%    100.0%     100.0%   0      264     3311
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：文件里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         -          100.0%   0      6       0
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    275     0     61    23.1%     100.0%     100.0%   0      124     116
kicad-demo-openair-max-one-air-max 4   2807   161     0     0     100.0%    100.0%     100.0%   0      204     5301
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1813   95      0     0     100.0%    100.0%     100.0%   0      292     1811
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    100.0%     100.0%   0      4       1
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3405   116     2     1     99.1%     99.0%      100.0%   3      469     2141

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元，但文件里有 1 个铜层图形（gr_arc 1）未建模：**是没读，不是没有铜**（F122）
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         -          -        0      0       1
kicad-qa-sliver        不适用：解析结果 0 图元，但文件里有 3 个铜层图形（gr_poly 3）未建模：**是没读，不是没有铜**（F122）
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    100.0%     100.0%   0      0       0
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     100.0%     100.0%   0      0       1
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    100.0%     100.0%   0      0       0
kicad-qa-issue22102    2   3      3       0     0     100.0%    -          100.0%   0      0       0
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：文件里没有矢量铜，但铜层上有 3 张位图（`(image)`）未建模——非矢量铜，不判
kicad-qa-npth-mask-bridge-test 2   22     4       0     0     100.0%    100.0%     100.0%   0      0       1
kicad-qa-issue5750     2   5      2       0     0     -         -          100.0%   0      1       0
kicad-qa-ipc2581-round-unequal-drill 6   24     23      0     2     -         -          100.0%   0      1       0
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         -          100.0%   0      1       0
kicad-qa-issue25265    2   12     10      0     2     0.0%      -          100.0%   0      2       1
kicad-qa-issue24875-issue24875 2   17     3       0     1     -         -          100.0%   0      1       0
kicad-qa-issue6879     2   16     4       0     0     100.0%    100.0%     100.0%   0      1       0
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    100.0%     100.0%   0      1       1
kicad-qa-issue1358     2   52     19      0     2     93.8%     100.0%     100.0%   0      2       2
kicad-qa-issue7975     2   43     30      0     0     100.0%    100.0%     100.0%   0      2       2
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    100.0%     100.0%   0      2       0
kicad-qa-issue25580    4   184    33      0     7     0.0%      -          100.0%   0      3       7
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         -          100.0%   0      1       0
kicad-qa-issue14130    2   68     6       0     0     100.0%    100.0%     100.0%   0      4       1
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     100.0%     100.0%   0      4       3
kicad-qa-issue16182    4   185    35      0     7     76.5%     72.7%      100.0%   0      5       26
kicad-qa-issue23851-issue23851 2   119    39      0     0     100.0%    100.0%     100.0%   0      9       5
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         -          -        0      5       1
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    100.0%     100.0%   0      6       1
kicad-qa-pns-regressions-boards-pic-programmer 2   591    93      0     0     100.0%    100.0%     100.0%   0      47      168
kicad-qa-odbpp-pad-backdrill 4   1123   118     4     0     100.0%    100.0%     100.0%   6      315     23
kicad-qa-issue832      2   2420   193     0     0     100.0%    100.0%     100.0%   0      117     593
kicad-qa-issue7325     2   1662   128     0     0     100.0%    100.0%     100.0%   0      245     1031
kicad-qa-issue6284     2   3376   182     0     0     100.0%    100.0%     100.0%   0      651     3722

# oshwhub-user  —  oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms
oshwhub-tspi3m         10  31169  913     0     2     100.0%    100.0%     99.4%    0      4269    13182
oshwhub-liangshan-pai  2   4088   214     0     5     99.2%     99.2%      51.1%    0      226     631
oshwhub-eda-pager      2   1675   135     3     4     91.7%     100.0%     75.2%    22     114     121
oshwhub-htx-bench      2   686    54      0     0     100.0%    100.0%     95.7%    0      89      38
oshwhub-moji2          2   1235   76      0     1     100.0%    100.0%     100.0%   0      90      170
oshwhub-usb-card       4   2210   95      0     1     100.0%    100.0%     76.6%    0      67      186
oshwhub-sw3538-pd      4   2485   125     0     0     100.0%    100.0%     100.0%   0      147     353
oshwhub-mocintosh-dock 4   7597   218     2     1     100.0%    100.0%     92.6%    9      157     377
oshwhub-sample1        4   1805   149     0     1     100.0%    100.0%     100.0%   0      164     107
oshwhub-sample2        4   1756   87      0     0     100.0%    100.0%     100.0%   0      158     273
oshwhub-sample3        3   1400   114     2     3     97.7%     100.0%     100.0%   2      282     128
oshwhub-sample4        4   1746   125     0     1     100.0%    100.0%     100.0%   0      120     83
oshwhub-sample5        2   995    94      0     1     100.0%    100.0%     100.0%   0      71      32
oshwhub-sample6        3   3617   167     0     0     100.0%    100.0%     95.9%    0      300     455
oshwhub-sample7        2   1175   48      0     0     100.0%    100.0%     98.8%    0      41      94
oshwhub-sample8        2   734    131     0     1     100.0%    100.0%     100.0%   0      87      107
oshwhub-sample9        6   6470   437     14    0     100.0%    100.0%     100.0%   0      772     3641
oshwhub-b1             4   2996   213     0     2     100.0%    100.0%     100.0%   0      322     2461
oshwhub-b2             2   1467   152     0     1     100.0%    100.0%     100.0%   0      102     154
oshwhub-b3             4   2398   154     0     0     100.0%    100.0%     99.1%    0      358     491
oshwhub-b4             2   1092   149     0     1     100.0%    100.0%     78.0%    0      179     238
oshwhub-b5             2   1588   146     0     1     100.0%    100.0%     100.0%   0      87      445
oshwhub-b6             2   1666   252     0     1     100.0%    100.0%     97.8%    0      64      256
oshwhub-b7             4   4329   170     1     4     100.0%    100.0%     74.1%    25     186     1109
oshwhub-b8             4   883    80      0     0     100.0%    100.0%     92.8%    0      38      96
oshwhub-b9             2   1202   83      0     1     100.0%    100.0%     50.4%    0      70      126
oshwhub-b10            4   2550   335     0     1     100.0%    100.0%     84.2%    0      162     316
oshwhub-b11            4   880    115     0     1     100.0%    100.0%     84.1%    0      44      142
oshwhub-b12            2   906    125     0     1     100.0%    100.0%     83.2%    0      88      218
oshwhub-b13            4   362    39      0     1     100.0%    100.0%     62.3%    0      22      68

jlc-official：6 块板、102931 个图元；纯走线网络 2131 个（另 162 个依赖覆铜、单独计），其中几何连通与设计网表不一致 16 个（99.2% 一致）
              只算"设计者真的布通了"的 1951 个网络（其余 296 个网有焊盘没连线）：分歧 0 个 → 100.0% 一致
              焊盘覆盖：最低 77.4%（jlc-h610）/ 中位 100.0%；3/6 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘
kicad-demo：17 块板、32411 个图元；纯走线网络 1320 个（另 157 个依赖覆铜、单独计），其中几何连通与设计网表不一致 61 个（95.4% 一致）
            只算"设计者真的布通了"的 1154 个网络（其余 213 个网有焊盘没连线）：分歧 1 个 → 99.9% 一致
            焊盘覆盖：最低 100.0%（kicad-ecc83）/ 中位 100.0%；有分母的 17/17 份均为 100%
kicad-qa：29 块板、10966 个图元；纯走线网络 1098 个（另 26 个依赖覆铜、单独计），其中几何连通与设计网表不一致 17 个（98.5% 一致）
          只算"设计者真的布通了"的 517 个网络（其余 606 个网有焊盘没连线）：分歧 3 个 → 99.4% 一致
          焊盘覆盖：最低 100.0%（kicad-qa-teardrop-arc-anchor）/ 中位 100.0%；有分母的 27/29 份均为 100%
oshwhub-user：30 块板、93162 个图元；纯走线网络 2809 个（另 331 个依赖覆铜、单独计），其中几何连通与设计网表不一致 5 个（99.8% 一致）
              只算"设计者真的布通了"的 2603 个网络（其余 458 个网有焊盘没连线）：分歧 1 个 → 100.0% 一致
              焊盘覆盖：最低 50.4%（oshwhub-b9）/ 中位 98.8%；18/30 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘

断口机制（全语料 173 个断口）：no-wire-on-net 63 / pad-to-pad 27 / pour-split 12 / via-standoff 11 / pour-unreached:track 9 / track-endpoint 9 / missing-via 9 / pour-unreached:pad 9 / route-break 7 / track-interior 4 / track-via-gap 3 / pour-unreached:via 3 / other 3 / pour-antipad 2 / via-via-gap 2
  未分类 other:* 占 1.7%（other 3）
  可给修复方向 131 条：其中 1 条（1%）净间距 < 0.05mm，低于工艺可执行尺度——这些标 ·微缝，不当作"再拉一点"的活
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
