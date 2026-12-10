```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
jlc-x86                4   48931  1890    5     32    98.9%     100.0%     99.8%    127    5571    9880   
jlc-esp32s31           6   5619   257     21    24    91.2%     100.0%     100.0%   40     296     1357   
jlc-h610               6   44550  2180    9     13    100.0%    100.0%     77.4%    90     2529    39301  
jlc-ra6e2              2   2361   51      2     4     97.7%     97.6%      93.7%    6      48      154    
jlc-full-objects       4   185    78      0     3     100.0%    -          100.0%   0      18      1      
jlc-viewer-fulltest    4   184    78      0     3     100.0%    -          100.0%   0      12      1      
jlc-reuseblock-a3967   不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
kicad-ecc83            2   93     14      2     3     85.7%     100.0%     100.0%   6      5       10     
kicad-ecc83-v2         2   88     16      3     3     71.4%     100.0%     100.0%   6      4       9      
kicad-pic-programmer   2   626    139     7     15    58.1%     100.0%     100.0%   41     38      153    
kicad-interf-u         2   1217   217     15    94    10.7%     100.0%     100.0%   214    21      145    
kicad-complex-hierarchy 2   696    74      8     19    -         -          100.0%   51     28      140    
kicad-sonde-xilinx     2   326    22      4     1     100.0%    100.0%     100.0%   52     15      35     
kicad-coldfire         4   4034   201     37    130   74.6%     100.0%     100.0%   1268   95      1232   
kicad-stickhub         2   1669   36      8     25    0.0%      -          100.0%   492    21      269    
kicad-multichannel     2   941    62      27    46    35.7%     100.0%     100.0%   296    39      635    
kicad-video            4   10866  364     33    161   68.2%     100.0%     100.0%   2772   415     4553   
kicad-demo-cm5-minima-cm5-minima-3 6   3192   344     15    55    83.2%     100.0%     100.0%   228    91      2456   
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         -          100.0%   0      1       0      
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    207     14    71    2.0%      100.0%     100.0%   146    34      111    
kicad-demo-openair-max-one-air-max 4   2805   200     37    75    52.3%     100.0%     100.0%   538    127     2682   
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1852   129     16    50    0.0%      -          100.0%   521    140     1035   
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    100.0%     100.0%   0      3       0      
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3409   116     25    57    45.7%     100.0%     100.0%   598    172     1674   

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         -          -        0      0       0      
kicad-qa-sliver        不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     100.0%     100.0%   0      1       0      
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    100.0%     100.0%   0      0       0      
kicad-qa-issue22102    2   3      3       0     0     100.0%    -          100.0%   0      1       0      
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-npth-mask-bridge-test 2   22     4       2     2     -         -          100.0%   3      0       1      
kicad-qa-issue5750     2   5      3       1     1     -         -          100.0%   2      0       0      
kicad-qa-ipc2581-round-unequal-drill 6   23     23      0     2     -         -          87.5%    0      0       1      
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         -          100.0%   0      0       0      
kicad-qa-issue25265    2   12     10      0     2     0.0%      -          100.0%   1      1       0      
kicad-qa-issue24875-issue24875 2   16     3       0     1     -         -          50.0%    0      1       0      
kicad-qa-issue6879     2   18     7       1     1     50.0%     100.0%     100.0%   1      1       0      
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue1358     2   52     18      1     5     91.7%     100.0%     100.0%   11     1       3      
kicad-qa-issue7975     2   43     31      0     1     100.0%    100.0%     100.0%   0      3       2      
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    100.0%     100.0%   0      1       0      
kicad-qa-issue25580    4   184    13      3     7     -         -          100.0%   27     2       4      
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         -          100.0%   0      1       0      
kicad-qa-issue14130    2   74     11      0     0     100.0%    100.0%     100.0%   0      3       2      
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     100.0%     100.0%   0      2       2      
kicad-qa-issue16182    4   185    35      5     11    71.4%     66.7%      100.0%   15     3       16     
kicad-qa-issue23851-issue23851 2   119    48      6     7     82.3%     100.0%     100.0%   8      10      6      
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         -          -        0      7       0      
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    100.0%     100.0%   0      5       1      
kicad-qa-pns-regressions-boards-pic-programmer 2   598    117     7     15    58.1%     100.0%     100.0%   41     28      166    
kicad-qa-odbpp-pad-backdrill 4   1265   124     40    51    32.4%     100.0%     100.0%   302    17      31     
kicad-qa-issue832      2   2428   262     3     71    64.5%     100.0%     100.0%   77     73      446    
kicad-qa-issue7325     2   1668   117     40    63    37.9%     100.0%     100.0%   621    41      716    
kicad-qa-issue6284     2   3378   355     34    56    72.0%     100.0%     100.0%   116    186     2882   

# oshwhub-user  —  oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      焊盘覆盖     接触对    解析ms    扫描ms   
oshwhub-tspi3m         10  31169  824     13    79    97.9%     99.5%      99.4%    1086   3651    10083  
oshwhub-liangshan-pai  2   4079   220     0     5     99.2%     99.2%      51.1%    0      207     559    
oshwhub-eda-pager      2   1669   136     3     7     91.7%     100.0%     75.2%    22     103     157    
oshwhub-htx-bench      2   686    61      0     3     100.0%    100.0%     95.7%    0      78      32     
oshwhub-moji2          2   1235   90      9     14    90.7%     100.0%     100.0%   22     93      119    
oshwhub-usb-card       4   2204   89      1     6     100.0%    100.0%     76.6%    11     52      252    
oshwhub-sw3538-pd      4   2481   129     0     4     100.0%    100.0%     100.0%   0      124     355    
oshwhub-mocintosh-dock 4   7596   359     10    89    58.1%     98.6%      92.6%    30     129     248    

jlc-official：6 块板、101830 个图元；纯走线网络 2126 个（另 167 个依赖覆铜、单独计），其中几何连通与设计网表不一致 28 个（98.7% 一致）
              只算"设计者真的布通了"的 1937 个网络（其余 307 个网有焊盘没连线）：分歧 1 个 → 99.9% 一致
              焊盘覆盖：最低 77.4%（jlc-h610）/ 中位 100.0%；3/6 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘
kicad-demo：17 块板、32480 个图元；纯走线网络 485 个（另 992 个依赖覆铜、单独计），其中几何连通与设计网表不一致 220 个（54.6% 一致）
            只算"设计者真的布通了"的 180 个网络（其余 1231 个网有焊盘没连线）：分歧 0 个 → 100.0% 一致
            焊盘覆盖：最低 100.0%（kicad-ecc83）/ 中位 100.0%；全部 100%
kicad-qa：29 块板、11137 个图元；纯走线网络 968 个（另 156 个依赖覆铜、单独计），其中几何连通与设计网表不一致 189 个（80.5% 一致）
          只算"设计者真的布通了"的 229 个网络（其余 891 个网有焊盘没连线）：分歧 2 个 → 99.1% 一致
          焊盘覆盖：最低 50.0%（kicad-qa-issue24875-issue24875）/ 中位 100.0%；2/27 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘
oshwhub-user：8 块板、51119 个图元；纯走线网络 1018 个（另 298 个依赖覆铜、单独计），其中几何连通与设计网表不一致 92 个（91.0% 一致）
              只算"设计者真的布通了"的 850 个网络（其余 376 个网有焊盘没连线）：分歧 4 个 → 99.5% 一致
              焊盘覆盖：最低 51.1%（oshwhub-liangshan-pai）/ 中位 95.7%；6/8 块不完整 → 这些板的一致率只覆盖已进 IR 的焊盘
注意：分歧未逐条复核前，不能当作"本工具的准确率"，也不能当作"板子有缺陷"。

焊盘覆盖不完整：11/60 块板（这些焊盘没进 IR，不会以"未连接"的形式报出来）
  kicad-qa-issue24875-issue24875 覆盖 50.0%（声明 2 / 进 IR 1，custom/trapezoid 未建模 1 个）
  oshwhub-liangshan-pai      覆盖 51.1%（声明 593 / 进 IR 303，无 Footprint 属性的器件 23 个）
  oshwhub-eda-pager          覆盖 75.2%（声明 351 / 进 IR 264，无 Footprint 属性的器件 2 个）
  oshwhub-usb-card           覆盖 76.6%（声明 308 / 进 IR 236，无 Footprint 属性的器件 12 个）
  jlc-h610                   覆盖 77.4%（声明 6529 / 进 IR 5052，无 Footprint 属性的器件 604 个）
  kicad-qa-ipc2581-round-unequal-drill 覆盖 87.5%（声明 8 / 进 IR 7，custom/trapezoid 未建模 1 个）
  oshwhub-mocintosh-dock     覆盖 92.6%（声明 755 / 进 IR 699，无 Footprint 属性的器件 4 个）
  jlc-ra6e2                  覆盖 93.7%（声明 175 / 进 IR 164，无 Footprint 属性的器件 4 个）
  oshwhub-htx-bench          覆盖 95.7%（声明 187 / 进 IR 179，封装里找不到 padId 的绑定 8 条）
  oshwhub-tspi3m             覆盖 99.4%（声明 3800 / 进 IR 3778，无 Footprint 属性的器件 5 个）
  jlc-x86                    覆盖 99.8%（声明 6500 / 进 IR 6488，无 Footprint 属性的器件 3 个）
```
