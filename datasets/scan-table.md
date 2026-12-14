```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
jlc-x86                4   48931  1892    5     32    98.9%     100.0%     99.8%    127    9487    10893  
jlc-esp32s31           6   5619   257     21    24    91.2%     100.0%     100.0%   40     293     1431   
jlc-h610               6   44550  2182    9     13    100.0%    100.0%     77.4%    90     2847    41339  
jlc-ra6e2              2   2361   51      2     4     97.7%     97.6%      93.7%    6      44      136    
jlc-full-objects       4   185    78      0     3     100.0%    -          100.0%   0      16      1      
jlc-viewer-fulltest    4   184    78      0     3     100.0%    -          100.0%   0      10      0      
jlc-reuseblock-a3967   不适用：解析结果 0 图元：文件里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
kicad-ecc83            2   93     14      0     1     100.0%    100.0%     100.0%   0      7       6      
kicad-ecc83-v2         2   88     15      0     1     100.0%    100.0%     100.0%   0      4       9      
kicad-pic-programmer   2   626    139     0     1     100.0%    100.0%     100.0%   0      50      154    
kicad-interf-u         2   1217   180     0     1     100.0%    100.0%     100.0%   0      64      130    
kicad-complex-hierarchy 2   696    57      0     1     -         -          100.0%   0      44      155    
kicad-sonde-xilinx     2   326    21      3     1     100.0%    100.0%     100.0%   27     13      33     
kicad-coldfire         4   4034   149     1     42    100.0%    100.0%     100.0%   762    88      1128   
kicad-stickhub         2   1669   14      2     0     100.0%    100.0%     100.0%   127    21      241    
kicad-multichannel     2   941    108     1     2     100.0%    100.0%     100.0%   28     100     546    
kicad-video            4   10866  347     1     92    100.0%    100.0%     100.0%   1922   375     4344   
kicad-demo-cm5-minima-cm5-minima-3 6   3192   317     1     4     100.0%    100.0%     100.0%   157    94      2269   
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：文件里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         -          100.0%   0      1       0      
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    255     7     61    22.9%     100.0%     100.0%   27     98      97     
kicad-demo-openair-max-one-air-max 4   2805   174     7     13    98.4%     100.0%     100.0%   129    127     2347   
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1852   82      1     3     100.0%    100.0%     100.0%   239    143     994    
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    100.0%     100.0%   0      3       1      
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3409   77      3     3     98.2%     98.0%      100.0%   116    297     1555   

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元，但文件里有 1 个铜层图形（gr_arc 1）未建模：**是没读，不是没有铜**（F122）
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         -          -        0      0       0      
kicad-qa-sliver        不适用：解析结果 0 图元，但文件里有 3 个铜层图形（gr_poly 3）未建模：**是没读，不是没有铜**（F122）
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     100.0%     100.0%   0      0       0      
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue22102    2   3      3       0     0     100.0%    -          100.0%   0      0       0      
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：文件里没有矢量铜，但铜层上有 3 张位图（`(image)`）未建模——非矢量铜，不判
kicad-qa-npth-mask-bridge-test 2   22     4       0     1     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue5750     2   5      3       1     1     -         -          100.0%   2      0       0      
kicad-qa-ipc2581-round-unequal-drill 6   24     24      0     2     -         -          100.0%   0      0       0      
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         -          100.0%   0      0       0      
kicad-qa-issue25265    2   12     9       1     2     -         -          100.0%   1      1       0      
kicad-qa-issue24875-issue24875 2   17     3       0     1     -         -          100.0%   0      1       0      
kicad-qa-issue6879     2   18     6       0     0     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-issue1358     2   52     17      1     2     91.7%     100.0%     100.0%   13     1       3      
kicad-qa-issue7975     2   43     31      0     1     100.0%    100.0%     100.0%   0      2       2      
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue25580    4   184    25      1     7     -         -          100.0%   9      2       5      
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         -          100.0%   0      1       0      
kicad-qa-issue14130    2   74     11      0     0     100.0%    100.0%     100.0%   0      1       1      
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     100.0%     100.0%   0      3       2      
kicad-qa-issue16182    4   185    35      0     7     76.5%     72.7%      100.0%   0      3       17     
kicad-qa-issue23851-issue23851 2   119    48      0     1     100.0%    100.0%     100.0%   0      10      5      
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         -          -        0      6       0      
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    100.0%     100.0%   0      6       1      
kicad-qa-pns-regressions-boards-pic-programmer 2   598    117     0     1     100.0%    100.0%     100.0%   0      41      151    
kicad-qa-odbpp-pad-backdrill 4   1265   116     8     3     100.0%    100.0%     100.0%   61     21      27     
kicad-qa-issue832      2   2428   203     0     1     100.0%    100.0%     100.0%   0      80      497    
kicad-qa-issue7325     2   1668   98      2     10    100.0%    100.0%     100.0%   223    57      746    
kicad-qa-issue6284     2   3378   203     0     1     100.0%    100.0%     100.0%   0      428     2974   

# oshwhub-user  —  oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
oshwhub-tspi3m         10  31169  825     13    79    97.9%     99.5%      99.4%    1086   3771    9145   
oshwhub-liangshan-pai  2   4079   220     0     5     99.2%     99.2%      51.1%    0      195     473    
oshwhub-eda-pager      2   1669   136     3     7     91.7%     100.0%     75.2%    22     97      138    
oshwhub-htx-bench      2   686    61      0     3     100.0%    100.0%     95.7%    0      77      29     
oshwhub-moji2          2   1235   90      9     14    90.7%     100.0%     100.0%   22     80      100    
oshwhub-usb-card       4   2204   89      1     6     100.0%    100.0%     76.6%    11     56      234    
oshwhub-sw3538-pd      4   2481   129     0     4     100.0%    100.0%     100.0%   0      118     303    
oshwhub-mocintosh-dock 4   7596   359     10    89    58.1%     98.6%      92.6%    30     127     207    
oshwhub-sample1        4   1805   149     0     1     100.0%    100.0%     100.0%   0      145     77     
oshwhub-sample2        4   1753   108     0     4     100.0%    100.0%     100.0%   0      135     205    
oshwhub-sample3        3   1394   128     0     8     97.8%     100.0%     100.0%   0      245     125    
oshwhub-sample4        4   1746   125     0     1     100.0%    100.0%     100.0%   0      107     69     
oshwhub-sample5        2   995    94      0     1     100.0%    100.0%     100.0%   0      63      26     
oshwhub-sample6        3   3603   204     1     7     100.0%    100.0%     95.9%    1      217     585    
oshwhub-sample7        2   1175   63      0     7     100.0%    100.0%     98.8%    0      32      77     
oshwhub-sample8        2   731    134     0     1     100.0%    100.0%     100.0%   0      77      80     
oshwhub-sample9        6   6468   482     20    37    88.7%     100.0%     100.0%   197    643     807    
oshwhub-b1             4   2992   211     1     2     100.0%    100.0%     100.0%   2      180     934    
oshwhub-b2             2   1454   153     0     1     100.0%    100.0%     100.0%   0      77      177    
oshwhub-b3             4   2397   178     1     9     100.0%    100.0%     99.1%    1      256     218    
oshwhub-b4             2   1092   149     0     1     100.0%    100.0%     78.0%    0      144     143    
oshwhub-b5             2   1571   148     0     1     100.0%    100.0%     100.0%   0      56      260    
oshwhub-b6             2   1646   251     0     1     100.0%    100.0%     97.8%    0      40      419    
oshwhub-b7             4   4326   181     1     8     100.0%    100.0%     74.1%    24     158     681    
oshwhub-b8             4   883    80      0     0     100.0%    100.0%     92.8%    0      30      56     
oshwhub-b9             2   1202   83      0     1     100.0%    100.0%     50.4%    0      55      99     
oshwhub-b10            4   2541   335     2     19    96.4%     100.0%     84.2%    28     127     272    
oshwhub-b11            4   879    114     0     1     100.0%    100.0%     84.1%    0      39      103    
oshwhub-b12            2   906    125     0     1     100.0%    100.0%     83.2%    0      80      140    
oshwhub-b13            4   362    40      0     2     100.0%    100.0%     62.3%    0      17      38     

jlc-official：6 块板、101830 个图元；纯走线网络 2126 个（另 167 个依赖覆铜、单独计），其中几何连通与设计网表不一致 28 个（98.7% 一致）
              只算"设计者真的布通了"的 1937 个网络（其余 307 个网有焊盘没连线）：分歧 1 个 → 99.9% 一致
              焊盘覆盖：最低 77.4%（jlc-h610）/ 中位 100.0%；3/6 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘
kicad-demo：17 块板、32480 个图元；纯走线网络 694 个（另 783 个依赖覆铜、单独计），其中几何连通与设计网表不一致 56 个（91.9% 一致）
            只算"设计者真的布通了"的 554 个网络（其余 236 个网有焊盘没连线）：分歧 1 个 → 99.8% 一致
            焊盘覆盖：最低 100.0%（kicad-ecc83）/ 中位 100.0%；全部 100%
kicad-qa：29 块板、11139 个图元；纯走线网络 1029 个（另 95 个依赖覆铜、单独计），其中几何连通与设计网表不一致 12 个（98.8% 一致）
          只算"设计者真的布通了"的 465 个网络（其余 606 个网有焊盘没连线）：分歧 3 个 → 99.4% 一致
          焊盘覆盖：最低 100.0%（kicad-qa-teardrop-arc-anchor）/ 中位 100.0%；全部 100%
oshwhub-user：30 块板、93040 个图元；纯走线网络 2616 个（另 524 个依赖覆铜、单独计），其中几何连通与设计网表不一致 109 个（95.8% 一致）
              只算"设计者真的布通了"的 2293 个网络（其余 720 个网有焊盘没连线）：分歧 4 个 → 99.8% 一致
              焊盘覆盖：最低 50.4%（oshwhub-b9）/ 中位 98.8%；18/30 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘

断口机制（全语料 677 个断口）：track-endpoint 202 / pour-unreached:pad 125 / route-break 112 / no-wire-on-net 58 / track-via-gap 48 / pad-to-pad 42 / track-interior 26 / via-standoff 21 / pour-unreached:track 12 / pour-split 11 / missing-via 10 / pour-unreached:via 3 / via-via-gap 3 / other 3 / pour-antipad 1
  未分类 other:* 占 0.4%（other 3）
  可给修复方向 518 条：其中 15 条（3%）净间距 < 0.05mm，低于工艺可执行尺度——这些标 ·微缝，不当作"再拉一点"的活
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
  jlc-x86                    覆盖 99.8%（声明 6500 / 进 IR 6488，无 Footprint 属性的器件 3 个）
```
