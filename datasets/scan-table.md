```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      接触对    解析ms    扫描ms   
jlc-x86                4   48910  1890    5     32    98.9%     100.0%     127    4238    11831  
jlc-esp32s31           6   5619   257     21    24    91.2%     100.0%     40     192     1734   
jlc-h610               6   44550  2180    9     13    100.0%    100.0%     90     2199    47473  
jlc-ra6e2              2   2361   51      2     4     97.7%     97.7%      6      43      233    
jlc-full-objects       4   185    78      0     3     100.0%    -          0      16      0      
jlc-viewer-fulltest    4   184    78      0     3     100.0%    -          0      12      0      
jlc-reuseblock-a3967   不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      接触对    解析ms    扫描ms   
kicad-ecc83            2   93     14      2     3     85.7%     100.0%     6      5       17     
kicad-ecc83-v2         2   88     16      3     3     71.4%     100.0%     6      3       36     
kicad-pic-programmer   2   624    139     7     15    58.1%     100.0%     41     33      1708   
kicad-interf-u         2   1217   217     15    94    10.7%     100.0%     214    22      376    
kicad-complex-hierarchy 2   696    74      8     19    -         -          51     27      1689   
kicad-sonde-xilinx     2   326    22      4     1     100.0%    100.0%     52     10      210    
kicad-coldfire         4   4034   201     37    130   74.6%     100.0%     1268   102     4003   
kicad-stickhub         2   1667   36      7     25    12.5%     -          485    21      1184   
kicad-multichannel     2   941    62      27    46    35.7%     100.0%     296    42      1538   
kicad-video            4   10866  364     33    161   68.2%     100.0%     2772   359     10177  
kicad-demo-cm5-minima-cm5-minima-3 6   3192   344     15    55    83.2%     100.0%     228    93      10239  
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         -          0      1       0      
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    207     14    71    2.0%      100.0%     146    35      614    
kicad-demo-openair-max-one-air-max 4   2793   203     39    82    56.5%     100.0%     516    123     4411   
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1813   129     16    50    0.0%      -          516    135     3550   
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    100.0%     0      2       0      
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3393   117     25    57    45.7%     100.0%     598    160     9026   

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      接触对    解析ms    扫描ms   
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         -          0      1       0      
kicad-qa-sliver        不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    100.0%     0      0       0      
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     100.0%     0      0       0      
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    100.0%     0      1       0      
kicad-qa-issue22102    2   3      3       0     0     100.0%    -          0      0       0      
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-npth-mask-bridge-test 2   22     4       2     2     -         -          3      1       1      
kicad-qa-issue5750     2   5      3       1     1     -         -          2      1       0      
kicad-qa-ipc2581-round-unequal-drill 6   20     20      0     2     -         -          0      1       0      
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         -          0      0       0      
kicad-qa-issue25265    2   12     10      0     2     0.0%      -          1      1       3      
kicad-qa-issue24875-issue24875 2   16     3       0     1     -         -          0      1       0      
kicad-qa-issue6879     2   18     7       1     1     50.0%     100.0%     1      1       0      
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    100.0%     0      1       0      
kicad-qa-issue1358     2   52     18      1     5     91.7%     100.0%     11     2       19     
kicad-qa-issue7975     2   43     31      0     1     100.0%    100.0%     0      2       14     
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    100.0%     0      1       0      
kicad-qa-issue25580    4   184    13      3     7     -         -          27     2       34     
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         -          0      2       0      
kicad-qa-issue14130    2   74     11      0     0     100.0%    100.0%     0      3       4      
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     100.0%     0      3       1      
kicad-qa-issue16182    4   185    35      5     11    71.4%     71.4%      15     3       30     
kicad-qa-issue23851-issue23851 2   119    48      6     7     82.3%     100.0%     8      12      10     
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         -          0      6       1      
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    100.0%     0      5       0      
kicad-qa-pns-regressions-boards-pic-programmer 2   596    117     7     15    58.1%     100.0%     41     29      1419   
kicad-qa-odbpp-pad-backdrill 4   1264   133     40    51    32.4%     100.0%     302    17      82     
kicad-qa-issue832      2   2428   262     3     71    64.5%     100.0%     77     70      1490   
kicad-qa-issue7325     2   1668   117     40    63    37.9%     100.0%     621    47      4761   
kicad-qa-issue6284     2   3378   355     34    56    72.0%     100.0%     116    184     29122  

# oshwhub-user  —  oshwhub 公开分享的 pro 工程（真实用户与官方团队混合；只能经编辑器客户端 API 取，见 F59）
board                  层   图元     连接体     短路    断网    网表一致      布通网一致      接触对    解析ms    扫描ms   
oshwhub-tspi3m         10  31168  824     13    79    97.9%     99.1%      1086   3006    17245  
oshwhub-liangshan-pai  2   4079   220     0     5     99.2%     99.2%      0      188     827    
oshwhub-eda-pager      2   1669   136     3     7     91.7%     100.0%     22     96      195    
oshwhub-htx-bench      2   686    61      0     3     100.0%    100.0%     0      72      34     
oshwhub-moji2          2   1235   90      9     14    90.7%     100.0%     22     71      231    
oshwhub-usb-card       4   2204   89      1     6     100.0%    100.0%     11     53      387    
oshwhub-sw3538-pd      4   2481   129     0     4     100.0%    100.0%     0      114     490    
oshwhub-mocintosh-dock 4   7596   359     10    89    58.1%     99.0%      30     121     266    

jlc-official：6 块板、101809 个图元；纯走线网络 2126 个（另 167 个依赖覆铜、单独计），其中几何连通与设计网表不一致 28 个（98.7% 一致）
              只算"设计者真的布通了"的 2052 个网络（其余 190 个网有焊盘没连线）：分歧 1 个 → 100.0% 一致
kicad-demo：17 块板、32409 个图元；纯走线网络 487 个（另 990 个依赖覆铜、单独计），其中几何连通与设计网表不一致 218 个（55.2% 一致）
            只算"设计者真的布通了"的 189 个网络（其余 1220 个网有焊盘没连线）：分歧 0 个 → 100.0% 一致
kicad-qa：29 块板、11131 个图元；纯走线网络 968 个（另 156 个依赖覆铜、单独计），其中几何连通与设计网表不一致 189 个（80.5% 一致）
          只算"设计者真的布通了"的 231 个网络（其余 888 个网有焊盘没连线）：分歧 2 个 → 99.1% 一致
oshwhub-user：8 块板、51118 个图元；纯走线网络 1018 个（另 298 个依赖覆铜、单独计），其中几何连通与设计网表不一致 92 个（91.0% 一致）
              只算"设计者真的布通了"的 917 个网络（其余 295 个网有焊盘没连线）：分歧 6 个 → 99.3% 一致
注意：分歧未逐条复核前，不能当作"本工具的准确率"，也不能当作"板子有缺陷"。
```
