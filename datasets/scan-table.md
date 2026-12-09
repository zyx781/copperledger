```

# jlc-official  —  嘉立创EDA 官方样本工程（easyeda/easyeda-viewer 仓库自带，epro2 = 专业版离线导出包）——本工具的原生通道，没有格式转换这一层
board                  层   图元     连接体     短路    断网    网表一致      接触对    解析ms    扫描ms   
jlc-x86                4   48910  1890    5     32    98.9%     127    4314    12392  
jlc-esp32s31           6   5619   257     21    24    91.2%     40     173     1807   
jlc-h610               6   44550  2180    9     13    100.0%    90     2386    48271  
jlc-ra6e2              2   2361   51      2     4     97.7%     6      44      231    
jlc-full-objects       4   185    78      0     3     100.0%    0      15      0      
jlc-viewer-fulltest    4   184    78      0     3     100.0%    0      10      1      
jlc-reuseblock-a3967   不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过

# kicad-demo  —  KiCad 官方 demo 工程（.kicad_pcb）——外部格式通道，用来交叉检验原生通道之外的第二条路
board                  层   图元     连接体     短路    断网    网表一致      接触对    解析ms    扫描ms   
kicad-ecc83            2   93     14      2     3     85.7%     6      5       16     
kicad-ecc83-v2         2   88     16      3     3     71.4%     6      4       37     
kicad-pic-programmer   2   624    139     7     15    58.1%     41     32      2014   
kicad-interf-u         2   1217   217     15    94    10.7%     214    25      455    
kicad-complex-hierarchy 2   696    74      8     19    -         51     29      2054   
kicad-sonde-xilinx     2   326    22      4     1     100.0%    52     10      190    
kicad-coldfire         4   4034   201     37    130   74.6%     1268   93      4640   
kicad-stickhub         2   1667   36      7     25    12.5%     485    20      1103   
kicad-multichannel     2   941    62      27    46    35.7%     296    60      1455   
kicad-video            4   10866  364     33    161   68.2%     2772   330     8925   
kicad-demo-cm5-minima-cm5-minima-3 6   3192   344     15    55    83.2%     228    92      11155  
kicad-demo-constraints-constraints 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-demo-microwave-microwave 2   8      8       0     0     -         0      1       0      
kicad-demo-multichannel-multichannel-mixer-unrouted 2   494    207     14    71    2.0%      146    37      635    
kicad-demo-openair-max-one-air-max 4   2793   203     39    82    56.5%     516    120     4391   
kicad-demo-royalblue54l-feather-royalblue54l-feather 8   1813   129     16    50    0.0%      516    147     3596   
kicad-demo-royalblue54l-feather-nfc-antenna-royalblue54l-nfc-antenna-royalblue54l-nfc-antenna 2   164    1       0     0     100.0%    0      2       0      
kicad-demo-tiny-tapeout-tinytapeout-demo 4   3393   117     25    57    45.7%     598    162     8734   

# kicad-qa  —  KiCad 官方 QA 数据（qa/data/pcbnew）：KiCad 自己的回归测试板，覆盖边角语义
board                  层   图元     连接体     短路    断网    网表一致      接触对    解析ms    扫描ms   
kicad-qa-issue25650-issue25650 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-keepout-disallow-keepout-disallow 2   3      3       0     0     -         0      0       0      
kicad-qa-sliver        不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-teardrop-arc-anchor 2   4      1       0     0     100.0%    0      0       0      
kicad-qa-net-chains-chain-bridging-3pad-2net 2   5      3       0     1     50.0%     0      0       0      
kicad-qa-net-chains-stub-length-two-net 2   4      2       0     0     100.0%    0      1       0      
kicad-qa-issue22102    2   3      3       0     0     100.0%    0      0       0      
kicad-qa-reference-images-load-save 不适用：解析结果 0 图元：包里没有可判的铜，不能记成通过
kicad-qa-npth-mask-bridge-test 2   22     4       2     2     -         3      1       1      
kicad-qa-issue5750     2   5      3       1     1     -         2      1       0      
kicad-qa-ipc2581-round-unequal-drill 6   20     20      0     2     -         0      1       0      
kicad-qa-issue24264-issue24264 2   4      4       0     0     -         0      0       0      
kicad-qa-issue25265    2   12     10      0     2     0.0%      1      1       4      
kicad-qa-issue24875-issue24875 2   16     3       0     1     -         0      0       0      
kicad-qa-issue6879     2   18     7       1     1     50.0%     1      1       0      
kicad-qa-net-chain-bridging-tuning-profiles 2   46     34      0     0     100.0%    0      1       0      
kicad-qa-issue1358     2   52     18      1     5     91.7%     11     1       17     
kicad-qa-issue7975     2   43     31      0     1     100.0%    0      2       12     
kicad-qa-issue25065-issue25065 2   75     51      0     0     100.0%    0      1       1      
kicad-qa-issue25580    4   184    13      3     7     -         27     1       21     
kicad-qa-issue20479-we-ic-led 2   6      6       0     0     -         0      2       0      
kicad-qa-issue14130    2   74     11      0     0     100.0%    0      2       3      
kicad-qa-issue24835-issue24835-min 6   533    487     0     9     96.6%     0      2       1      
kicad-qa-issue16182    4   185    35      5     11    71.4%     15     3       24     
kicad-qa-issue23851-issue23851 2   119    48      6     7     82.3%     8      9       8      
kicad-qa-bad-triangulation-case 2   70     41      0     0     -         0      7       0      
kicad-qa-line-ending-drc-line-ending-drc-pass 2   294    246     0     0     100.0%    0      4       0      
kicad-qa-pns-regressions-boards-pic-programmer 2   596    117     7     15    58.1%     41     26      1367   
kicad-qa-odbpp-pad-backdrill 4   1264   133     40    51    32.4%     302    15      73     
kicad-qa-issue832      2   2428   262     3     71    64.5%     77     63      1390   
kicad-qa-issue7325     2   1668   117     40    63    37.9%     621    42      4508   
kicad-qa-issue6284     2   3378   355     34    56    72.0%     116    198     28570  

jlc-official：6 块板、101809 个图元；纯走线网络 2126 个（另 167 个依赖覆铜、单独计），其中几何连通与设计网表不一致 28 个（98.7% 一致）
kicad-demo：17 块板、32409 个图元；纯走线网络 487 个（另 990 个依赖覆铜、单独计），其中几何连通与设计网表不一致 218 个（55.2% 一致）
kicad-qa：29 块板、11131 个图元；纯走线网络 968 个（另 156 个依赖覆铜、单独计），其中几何连通与设计网表不一致 189 个（80.5% 一致）
注意：分歧未逐条复核前，不能当作"本工具的准确率"，也不能当作"板子有缺陷"。
```
