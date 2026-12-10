```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
jlc-x86                4   48931  1892    5     32    98.9%     100.0%     99.8%    127    5081    9540   
jlc-esp32s31           6   5619   257     21    24    91.2%     100.0%     100.0%   40     274     1227   
jlc-h610               6   44550  2182    9     13    100.0%    100.0%     77.4%    90     2323    38077  
jlc-ra6e2              2   2361   51      2     4     97.7%     97.6%      93.7%    6      45      134    
jlc-full-objects       4   185    78      0     3     100.0%    -          100.0%   0      15      1      
jlc-viewer-fulltest    4   184    78      0     3     100.0%    -          100.0%   0      11      0      
jlc-reuseblock-a3967   不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
kicad-ecc83            2   93     14      0     1     100.0%    100.0%     100.0%   0      10      6      
kicad-ecc83-v2         2   88     15      0     1     100.0%    100.0%     100.0%   0      5       7      
kicad-pic-programmer   2   626    139     0     1     100.0%    100.0%     100.0%   0      49      154    
kicad-interf-u         2   1217   180     0     1     100.0%    100.0%     100.0%   0      65      128    
kicad-complex-hierarchy 2   696    57      0     1     -         -          100.0%   0      43      150    
kicad-sonde-xilinx     2   326    21      3     1     100.0%    100.0%     100.0%   27     12      31     
kicad-coldfire         4   4034   149     1     42    100.0%    100.0%     100.0%   762    91      1111   
kicad-stickhub         2   1669   14      2     0     100.0%    100.0%     100.0%   127    25      239    
kicad-multichannel     2   941    108     1     2     100.0%    100.0%     100.0%   28     100     541    
kicad-video            4   10866  347     1     92    100.0%    100.0%     100.0%   1922   382     4395   
kicad-demo-cm5-minima-cm5-minima-3 6   3192   317     1     4     100.0%    100.0%     100.0%   157    96      2291   
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         -          100.0%   0      1       0      
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    255     7     61    22.9%     100.0%     100.0%   27     97      93     
kicad-demo-openair-max-one-air-max 4   2805   174     7     13    98.4%     100.0%     100.0%   129    126     2333   
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1852   82      1     3     100.0%    100.0%     100.0%   239    160     991    
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    100.0%     100.0%   0      4       0      
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3409   77      3     3     98.2%     98.0%      100.0%   116    288     1559   

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         -          -        0      0       0      
kicad-qa-sliver        不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     100.0%     100.0%   0      0       0      
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-issue22102    2   3      3       0     0     100.0%    -          100.0%   0      1       0      
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-npth-mask-bridge-test 2   22     4       0     1     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue5750     2   5      3       1     1     -         -          100.0%   2      1       0      
kicad-qa-ipc2581-round-unequal-drill 6   24     24      0     2     -         -          100.0%   0      1       0      
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         -          100.0%   0      0       0      
kicad-qa-issue25265    2   12     9       1     2     -         -          100.0%   1      1       1      
kicad-qa-issue24875-issue24875 2   17     3       0     1     -         -          100.0%   0      0       0      
kicad-qa-issue6879     2   18     6       0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-issue1358     2   52     17      1     2     91.7%     100.0%     100.0%   13     1       3      
kicad-qa-issue7975     2   43     31      0     1     100.0%    100.0%     100.0%   0      3       2      
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue25580    4   184    25      1     7     -         -          100.0%   9      2       4      
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         -          100.0%   0      1       0      
kicad-qa-issue14130    2   74     11      0     0     100.0%    100.0%     100.0%   0      2       2      
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     100.0%     100.0%   0      2       5      
kicad-qa-issue16182    4   185    35      0     7     76.5%     72.7%      100.0%   0      4       17     
kicad-qa-issue23851-issue23851 2   119    48      0     1     100.0%    100.0%     100.0%   0      8       6      
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         -          -        0      5       1      
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    100.0%     100.0%   0      4       0      
kicad-qa-pns-regressions-boards-pic-programmer 2   598    117     0     1     100.0%    100.0%     100.0%   0      45      149    
kicad-qa-odbpp-pad-backdrill 4   1265   116     8     3     100.0%    100.0%     100.0%   61     17      28     
kicad-qa-issue832      2   2428   203     0     1     100.0%    100.0%     100.0%   0      82      488    
kicad-qa-issue7325     2   1668   98      2     10    100.0%    100.0%     100.0%   223    61      737    
kicad-qa-issue6284     2   3378   203     0     1     100.0%    100.0%     100.0%   0      466     3041   

# oshwhub-user  —  oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
oshwhub-tspi3m         10  31169  825     13    79    97.9%     99.5%      99.4%    1086   3721    9167   
oshwhub-liangshan-pai  2   4079   220     0     5     99.2%     99.2%      51.1%    0      189     468    
oshwhub-eda-pager      2   1669   136     3     7     91.7%     100.0%     75.2%    22     94      134    
oshwhub-htx-bench      2   686    61      0     3     100.0%    100.0%     95.7%    0      74      28     
oshwhub-moji2          2   1235   90      9     14    90.7%     100.0%     100.0%   22     80      100    
oshwhub-usb-card       4   2204   89      1     6     100.0%    100.0%     76.6%    11     53      228    
oshwhub-sw3538-pd      4   2481   129     0     4     100.0%    100.0%     100.0%   0      117     308    
oshwhub-mocintosh-dock 4   7596   359     10    89    58.1%     98.6%      92.6%    30     121     206    
oshwhub-sample1        4   1805   149     0     1     100.0%    100.0%     100.0%   0      144     76     
oshwhub-sample2        4   1753   108     0     4     100.0%    100.0%     100.0%   0      130     207    
oshwhub-sample3        3   1394   128     0     8     97.8%     100.0%     100.0%   0      235     122    
oshwhub-sample4        4   1746   125     0     1     100.0%    100.0%     100.0%   0      107     65     
oshwhub-sample5        2   995    94      0     1     100.0%    100.0%     100.0%   0      60      25     
oshwhub-sample6        3   3603   204     1     7     100.0%    100.0%     95.9%    1      210     530    
oshwhub-sample7        2   1175   63      0     7     100.0%    100.0%     98.8%    0      33      76     
oshwhub-sample8        2   731    134     0     1     100.0%    100.0%     100.0%   0      75      81     
oshwhub-sample9        6   6468   482     20    37    88.7%     100.0%     100.0%   197    656     809    
oshwhub-b1             4   2992   211     1     2     100.0%    100.0%     100.0%   2      182     932    
oshwhub-b2             2   1454   153     0     1     100.0%    100.0%     100.0%   0      73      173    
oshwhub-b3             4   2397   178     1     9     100.0%    100.0%     99.1%    1      257     209    
oshwhub-b4             2   1092   149     0     1     100.0%    100.0%     78.0%    0      139     144    
oshwhub-b5             2   1571   148     0     1     100.0%    100.0%     100.0%   0      61      258    
oshwhub-b6             2   1646   251     0     1     100.0%    100.0%     97.8%    0      38      408    
oshwhub-b7             4   4326   181     1     8     100.0%    100.0%     74.1%    24     157     685    
oshwhub-b8             4   883    80      0     0     100.0%    100.0%     92.8%    0      30      53     
oshwhub-b9             2   1202   83      0     1     100.0%    100.0%     50.4%    0      56      96     
oshwhub-b10            4   2541   335     2     19    96.4%     100.0%     84.2%    28     127     264    
oshwhub-b11            4   879    114     0     1     100.0%    100.0%     84.1%    0      37      103    
oshwhub-b12            2   906    125     0     1     100.0%    100.0%     83.2%    0      78      138    
oshwhub-b13            4   362    40      0     2     100.0%    100.0%     62.3%    0      16      38     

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

断口机制（全语料 677 个断口）：track-endpoint 204 / route-break 114 / no-wire-on-net 93 / pour-unreached:pad 91 / track-via-gap 50 / pad-to-pad 42 / track-interior 26 / via-standoff 21 / pour-unreached:track 12 / pour-split 10 / other 7 / pour-unreached:via 3 / via-via-gap 3 / pour-antipad 1
  未分类 other:* 占 1.0%（other 7）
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
