# 原生图表（chart op）

`extend` 的 `chart` op 往文档里插一个**可编辑的 Word 原生图表**：`word/charts/chartN.xml`（图形定义）+ `word/embeddings/chartN-data.xlsx`（数据源）+ 正文里一个 `<c:chart>` 引用。

不是图片。读者双击图表会打开嵌入的 Excel，改数字、加一行、换配色，图立刻跟着变。

## 先判断：这张图该不该用原生图表

| 原图是什么 | 做法 |
|---|---|
| 柱状图 / 条形图 / 饼图 / 环形图 / 雷达图 / 折线图 / 面积图 | **原生图表**。数据可改、矢量清晰、文件小 |
| 流程图 / 架构图 / 时间轴 / 金字塔 | 不是图表，别硬套。标准版无形状能力，用 `image` 插图 |
| 问卷后台截图、网页截图 | 截图就是截图，只能用 `image` |
| 带数据条的表格（WPS 条件格式） | 用表格 + 手绘色块，或退化成图片。Word 数据条属条件格式，OOXML 图表表达不了 |
| 只有一个数（如「完成率 87%」） | 用一个加粗数字或进度条，别为单值画图 |

判据很简单：**读者会不会想改数**。会 → 原生图表；不会且形态不规则 → 图片。

## 图表族：16 个 kind / 15 个 CT_PlotArea 组

ECMA-376 `CT_PlotArea` 一共定义 16 个图表组；本工具覆盖其中 **15 个**，唯一不做的是
二维 `surfaceChart`（WPS 渲染为整块空白）。

| `kind` | 中文 | OOXML 组 | 轴 | 典型用途 |
|---|---|---|---|---|
| `bar`（`column` / `col` / `柱状图`） | 柱状图（竖） | `barChart` | 分类 + 值 | 分类比较 |
| `barh`（`hbar` / `horizontal` / `条形图`） | 条形图（横） | `barChart` | 分类 + 值 | 分类名长、排名 |
| `pie`（`饼图`） | 饼图 | `pieChart` | 无 | 构成比，≤ 6 项 |
| `doughnut`（`donut` / `ring` / `环形图`） | 环形图 | `doughnutChart` | 无 | 构成比，中心留白 |
| `radar`（`spider` / `雷达图`） | 雷达图 | `radarChart` | 分类 + 值 | 多维评分 |
| `line`（`折线图`） | 折线图 | `lineChart` | 分类 + 值 | 趋势 |
| `area`（`面积图`） | 面积图 | `areaChart` | 分类 + 值 | 累积量趋势 |
| `scatter`（`xy` / `散点图`） | XY 散点 | `scatterChart` | **数值 X + 数值 Y** | 相关性、观测点 |
| `bubble`（`气泡图`） | 气泡图 | `bubbleChart` | 数值 X + 数值 Y | 三维：X/Y/规模 |
| `stock`（`股价图`） | 股价图 | `stockChart` | 分类 + 值 | 高低区间、涨跌 |
| `ofpie`（`pieOfPie` / `barOfPie` / `复合饼图`） | 复合饼 / 复合条饼 | `ofPieChart` | 无 | 小占比拆分 |
| `bar3d`（`三维柱状图`） | 三维柱形 | `bar3DChart` | 3 轴 | 透视分类比较 |
| `pie3d`（`三维饼图`） | 三维饼 | `pie3DChart` | 无 | 透视构成比 |
| `line3d`（`三维折线图`） | 三维折线 | `line3DChart` | 3 轴 | 多系列沿深度排布 |
| `area3d`（`三维面积图`） | 三维面积 | `area3DChart` | 3 轴 | 透视体量 |
| `surface3d`（`三维曲面图`） | 三维曲面 | `surface3DChart` | 3 轴 | 曲面 / 矩阵数据 |

`bar` 与 `barh` 的分歧值得记住：**中文「条形图」默认是横的，英文 bar chart 默认是竖的**。写 `bar` 得到竖柱，要横条写 `barh`。

### XY 族（scatter / bubble）的数据布局

XY 图的 X 轴是数值，没有共享分类列，所以序列写 `c:xVal` + `c:yVal`（气泡再加 `c:bubbleSize`），
而不是 `c:cat` + `c:val`。`rows` 的**第一列必须是 X 数值**：

```json
{ "kind": "bubble", "categories": ["1","2","3"],
  "xValues": [1, 2, 3], "sizes": [10, 30, 20],
  "series": [{"name": "城市", "values": [12, 28, 19]}],
  "rows": [["投放强度", "转化量", "大小"], [1, 12, 10], [2, 28, 30], [3, 19, 20]] }
```

`xValues` 省略时自动从 `rows[1:][0]` 推；`sizes` 省略时取 `series[0].sizes`，
且会自动补成工作簿最后一列，保证 `c:bubbleSize` 的单元格地址与「编辑数据」看到的表一致。
气泡目前限单系列；`categories` 仍必填，用于确定点数与轴标签。

### 股价图

`stock` 至少 3 个系列（开盘 / 最高 / 最低，可加收盘），少于 3 个直接报错。
`hiLowLines`（默认开）画分类内的高低连线，`upDownBars`（默认关）画红涨绿跌柱。

### 三维族与渲染边界

`bar3d` / `line3d` / `area3d` / `surface3d` 需要第三根 `c:serAx`；给 `view3D`（`rot_x` / `rot_y` / `depth`）
会在 `<c:plotArea>` 前写 `<c:view3D>`。**WPS 导出 PDF 时会把这些族降级为二维等价图形**
（曲面降级成柱形），Word 中才是完整透视。二维 `surfaceChart` 在 WPS 下整块空白，别用。

### 组合图（combo）：一个 plotArea，两个图表组

`combo` 把指定系列从主组移到第二个组，并挂到右侧次坐标轴：

```json
{ "kind": "bar", "series": [{"name":"营收","values":[12,28]},
                            {"name":"增长率","values":[8,14]}],
  "combo": {"kind": "line", "series": [1], "val_axis": {"title": "%"}} }
```

`combo.series` 是原 `series` 的索引数组（默认最后一个），`combo.kind` 只能是
`bar` / `barh` / `line` / `area` 及它们的 3D 版本。次轴固定为 `crosses=max` 的右值轴 + 隐藏分类轴。
**一个系列只能属于一个组**：主组会自动排除 `combo.series`，否则 WPS 会拒绝渲染整张图（实测症状是
PDF 里少一张图，其余全部正常）。

### 分析样式：趋势线与误差线

`trendLine`（也写作 `trendline`）与 `errBars` 写在序列内部，随内嵌数据更新：

| 参数 | 键 | 说明 |
|---|---|---|
| `trendLine` | `type` `color` `order` `period` `show_r2` `show_eq` `name` | `linear` / `log` / `poly` / `power` / `exp` / `movingAvg` |
| `errBars` | `type` `value` `dir` `bar_type` `no_end_cap` | `percentage` / `fixedVal` / `stdDev` / `stdErr` / `cust` |

另外 `markerSymbol` / `markerSize` 控制折线、散点、雷达的数据点形状；`hiLowLines` / `upDownBars`
控制股价图连线与涨跌柱；`val_axis` / `cat_axis` 新增 `reverse`、`log_base`、`crosses`。

## 必填字段

| 字段 | 说明 |
|---|---|
| `at` | 锚点，如 `{"paragraphIndex": 1}` |
| `categories` | 分类名数组，**非空** |
| `series` | `[{name, values}]`，每个 `values` 长度必须等于 `categories` |
| `rows` | 嵌入 Excel 的表：第 1 行是表头（首格 + 每个系列一格），之后每行一个分类 |

`rows` 不是可选的装饰。`c:cat` / `c:val` 里的单元格地址（`Sheet1!$A$2:$A$13`）是按 `categories` / `series` 推出来的，`rows` 必须与之一致——否则用户一按「编辑数据」，图上的数字就跳变。
XY 族（scatter / bubble）例外：A 列存数值 X，见上文「XY 族的数据布局」。

## 可选字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `title` | str | 图表标题；不写则不出标题区 |
| `kind` | str | 默认 `bar` |
| `width` / `height` | cm | 默认 11 × 5.5 |
| `labels` | dict | 见下表 |
| `legend` | `b` `r` `l` `t` `tr` `none` | 默认 `b`；单系列建议 `none` |
| `colors` | hex 数组 | 系列色；饼图/环形图是**逐点**配色 |
| `gradient` | `{from, to, angle}` 或 hex 数组 | 系列填充改渐变（`angle` 单位 1/60000 度，0 = 从左到右） |
| `alpha` | int | 填充不透明度 0–100。**填充雷达必须给**（建议 60），否则后画的系列把先画的盖死 |
| `data_table` | bool | 在图下方画出数据表（带 `系列1` 行） |
| `gap_width` | int | 柱间距百分比，默认 150；柱少时调 200 更粗 |
| `overlap` | int | 系列重叠（-100…100），堆积图用 100 |
| `grouping` | `clustered` `stacked` `percentStacked` `standard` | 默认 `clustered`（柱）/ `standard`（线、面积） |
| `hole_size` | int | 环形图内径百分比，默认 55 |
| `first_slice_ang` | int | 饼图起始角（度） |
| `radar_style` | `marker` `line` `filled` | 默认 `marker` |
| `smooth` | bool | 折线是否平滑 |
| `val_axis` / `cat_axis` | dict | `numFmt` `min` `max` `majorUnit` `title` `gridlines` `tick_labels` |
| `singleColumnLabels` | bool | 饼/环形标签排成右侧单列；默认项数 > 5 时自动开启 |
| `percent` | bool | 见下一节 |
| `xValues` / `sizes` | list | XY 图的 X 数值 / 气泡第三维 |
| `scatterStyle` | str | `marker` `line` `lineMarker` `smooth` `smoothMarker` |
| `bubbleScale` | int | 气泡整体缩放，默认 100 |
| `ofPieType` / `splitType` / `splitPos` / `secondPieSize` | — | 复合饼图形态与拆分 |
| `view3D` / `gapDepth` / `shape` / `wireframe` | — | 三维视角与深度参数 |
| `combo` | dict | 次图表组 `{kind, series, val_axis, labels}` |
| `trendLine` / `errBars` | dict | 趋势线 / 误差线 |
| `markerSymbol` / `markerSize` | str / int | 数据点标记 |
| `hiLowLines` / `upDownBars` | bool | 股价图高低线 / 涨跌柱 |

`labels` 的键：`show_val` `show_cat_name` `show_percent` `show_ser_name` `show_legend_key` `numFmt` `position` `size` `color` `separator` `leader_lines` `leader_color` `leader_calibration` `positions`（camelCase 别名同样接受）。

环形图的引导线**不用调用方声明**：按 `hole_size` 自动套用「粗环 / 细环」固化标准，见下节。`leader_lines: "slice"`（别名 `leaderLines`）、`"band"` 是显式覆盖口；`leader_calibration` 用 `{扇区索引: [x0,y0,...,x1,y1]}` 覆盖实测折线路径。

`position` 的合法值按图表族不同，写错会让 Word 丢掉整个标签块，所以代码会拦：柱/条 `outEnd` `inEnd` `inBase` `ctr`；线/雷达 `t` `b` `l` `r` `ctr`；饼/环形 `outEnd` `inEnd` `bestFit` `ctr`。

### 饼 / 环形的标签布局（强制标准，不许手工发挥）

适用族 `pie` / `pie3d` / `doughnut`（`PIE_LABEL_FAMILIES`）。`pie3d` 的 `c:pie3DChart` 与 `c:pieChart` 接受同一套 `dLblPos` / `c:dLbl` / `c:leaderLines`；**漏掉它就会落回 WPS 的默认标签布局，标签明显偏离扇区**。复合饼图 `ofpie` 有第二绘图区，不在本套标准内。

`dLblPos="outEnd"` 只是把标签推出扇区边缘一点点，**不做避让**。按族与项数三路分流（`LABEL_RING_FIT_MAX = 6`）：

| 条件 | 布局 | 依据 |
|---|---|---|
| `doughnut`（任意项数） | **按需引导线**：拥挤扇区左右分栏 `factor`，其余贴扇区 | 环有洞，只需给挤不下的标签画线，且线只走到最近一侧；见下节。粗环/细环只是**线的画法**不同，标签布局共用这一套 |
| `pie` / `pie3d` 且 ≤ 6 项 | **不写 `c:manualLayout`**，交给渲染器 `outEnd` | 标签贴各自扇区外缘、对准扇区中线，偏移为零 |
| `pie` / `pie3d` 且 > 6 项，或显式 `singleColumnLabels: true` | **右侧单列 `edge` 坐标** | 实心饼上 WPS 省略穿越饼体的引导线，只能单侧；窄扇区多时避免挤成环带 |

WPS 四变体实测（5 项 `pie3d`，150 dpi）：`outEnd` 无坐标 = 环绕贴边、对准扇区中线；单列 `x=0.712` = 整齐但左侧标签被推到右侧远处；单列 `x=0.62` = 更贴饼体但下方标签对应错乱，即"歪"。故**实心饼项数少时禁止手动坐标**。

#### 环形图固化标准：按 `holeSize` 分粗环 / 细环（默认自动生效）

**唯一判据是 `c:holeSize`**（`RING_HOLE_THIN_MIN = 70`），不看项数、不看 `colors`、不看调用方有没有传标签配置。`ring_leader_mode()` 用与 `chart_part()` 写 `c:holeSize` **同一个 `opts["hole_size"]`** 判定，`extend.py` 在 opts 归一化后、生成图表前注入，所以生成与门禁不会各算一套。

| | 粗环 `hole < 70`（默认 55，演示图 52） | 细环 `hole ≥ 70`（演示图 70） |
|---|---|---|
| 引导线 | `slice` 模式：`showLeaderLines=0`，文档层逐条可编辑 `a:custGeom` 折线 | **原生**：`showLeaderLines=1` + 系列级恰 1 处 `c:leaderLines` |
| 扇区端起点 | **扇区外缘**（`LEADER_OUT_R=0.391`，带 `LEADER_KNEE=0.022` 径向折角） | **环带中线**（WPS / PowerPoint 原生引导线的锚点） |
| 颜色 | 一条线一个纯色 = 对应扇区 `c:dPt` 色 | **统一中性灰 `808080`**，`a:solidFill`，禁止 `a:gradFill` 色带与任何彩色 |
| 文档层形状 | 每个拥挤扇区一条 | **不得有**（否则与粗环没区别） |
| 拥挤判据 | `v/total < 0.10`，挤的才画线 | 同左（标签布局共用一套 `factor` 分栏） |

**为什么细环不能彩色**：细环环带很薄，一条彩色线贴近环时会被读成「又一条数据系列」，而不是标注；原生中线起的灰线才是标注语义。粗环环带厚，外缘出发的彩色线与扇区色一一对应，正是 Excel 外置标签的观感。两类图**起点位置 + 颜色 + 是否有折角**三项都不同，一眼可分。

**覆盖与兼容**：显式 `labels.leader_lines` 永远优先；`leaderLines: "band"` 保留旧硬色带，`leaderLines: "slice"` 可让细环也走外缘折线；旧写法 `leaderColor: "slice"` 视为显式选色带，不让老配置静默改观感。`labels.leader_color` 可给细环换另一中性色。**但交付门禁对环形图按 `holeSize` 强制标准**：粗环用色带、细环用彩色/渐变/折线形状，一律 FAIL；显式覆盖只用于探针与调试，不作为交付态。缺 `c:holeSize` 也 FAIL（无法判定分流）。

#### 环形图的按需引导线布局（默认，目标样式）

用户目标样式：**挤的才用引导线，不挤就不用**。大扇区周围空，标签贴着扇区放，画线纯属多余；只有小扇区挤成一团时才把标签外置成列并连线。实现靠「WPS 只在标签离开扇区附近时画线」这个行为：逐点给拥挤扇区大偏移、其余给小偏移即可，**不需要也不能逐点开关引导线**（`CT_DLbl` 没有 `leaderLines`，见下节）。

**拥挤判据** `crowded_label_indices()`：扇区占圆周的份额 `v/total < LABEL_CROWD_SHARE = 0.10`（按 `labels.size / 9` 缩放）即为拥挤 —— 归一化后与图表尺寸无关，含义是「这段弧放不下标签文字的宽度」。9 pt 默认值在两组 WPS 实测里恰好选中 5 项图的 `{9.5%, 4.0%}` 与 8 项图的 `{8.6%, 6.4%, 4.8%, 4.3%}`，正是目标截图里带线的那几个。

**混合布局 16 变体实测**（5 项 / 8 项环图各一轮）：

| 做法 | WPS 结果 |
|---|---|
| 所有点都不写 `c:layout` | 文字落回环带内部，顶部小扇区标签互相压字（挤） |
| 只给拥挤点写 `layout` | 只有它们外置成列并画线，其余贴扇区 —— **目标效果** |
| 不挤点再给 `±0.03 ~ ±0.10` 小偏移 | 文字从环带内挪到环外缘，仍**不画线**，更贴近目标 |
| 不挤点给 `±0.13` 及以上 | 右侧 42% 等大扇区开始冒出多余引导线（用户说的"不挤人却有线"） |

八变体 WPS 渲染对照的结论：**`edge` 模式写不出左栏**。WPS 忽略文本对齐（`algn` 无效），把任何左侧 x 都推到环左缘，文字随即压在扇区上；负 x 则整条 `c:dLbl` 被丢弃。唯一可行的是 `xMode/yMode="factor"` —— 按 MS-OI29500 21.2.3.20，`factor` 下 x/y 是**相对标签默认位置的偏移**，负 x 才真的把标签推到环外左侧。

`auto_label_offsets()` 实现（对应调研里"不交叉的充分条件"）：

0. **按拥挤度分流**：拥挤点取 `LABEL_SIDED_LEFT/RIGHT`，不挤点取 `±LABEL_CALM_OFFSET = ±0.10` 且 `y=0`。返回的 dict 带 `crowded` 标记，门禁按缓存值复算核对。
1. **按扇区中点角的水平投影 `sin(a)` 分栏**：`sin ≥ 0` → 右栏，否则左栏；一个扇区只属于一侧，线就不横穿环。
2. **y 交给渲染器**：`factor` 模式下 WPS 按扇区角度自己排 y 并避让，端点顺序天然与扇区顺序一致，引导线不会交叉；手写等距 y 反而把标签打散（实测）。
3. **顶部微推做垂直均布收尾**：WPS 会把最上面两个标签排得比其它行紧，`n>6` 给最顶部 `-0.10`、次顶部 `-0.02`，否则给最顶部 `-0.08`（相对偏移）。这是 ECharts `labelLayout` / VChart `ShiftDown` 的等价简化。
4. **外置偏移取最短可用值**：左 `-0.20`、右 `+0.15`（图表宽/高的比例）。九组 WPS 渲染扫描（`-0.10/-0.15/-0.20/-0.25/-0.28/-0.35/-0.45`，8 项与 5 项环图各一轮）：`-0.35` 及以上水平段明显过长（用户反馈「线还是过长了」）；`-0.10` 顶部左栏标签压回环上；`-0.28/+0.12` 右栏文字压到扇区。`LABEL_LEADER_MAX_OFFSET = 0.25` 是交付门禁硬上限，防止再调长。**贴边偏移 `±0.10` 是另一条硬上限**，超过就会给不挤的扇区画线。
5. `factor` 偏移允许 `[-1,1]`（可负），但门禁要求 `|x| ≤ 0.25`、`|y| ≤ 0.15`；`edge` 坐标仍 clamp 到 `[0,1]`。`labels.positions` 可传 `{"x","y","mode":"factor"}` 整组接管；接管后同样要满足"拥挤点 `|x|>0.10`、不挤点 `|x|=0.10`"，否则门禁 FAIL。

共同约束（写进 `auto_label_positions` / `auto_label_offsets` / `_chart_dlbls_per_point` / `_leader_lines_xml` / `verify.js` 的 `chartLabelLayout`）：

1. `outEnd` + 系列级 `showLeaderLines` / `c:leaderLines`；每个扇区一个 `c:dPt`，配色取自内置 12 色板（可用 `colors` 覆盖）。**`c:leaderLines` 只能写在 `c:dLbls`（系列级）**，`CT_DLbl` 没有这个子元素——见下节。
2. `layoutTarget="inner"`；不写 `a:pPr/@algn`，WPS 忽略它。
3. **单列布局**：坐标全部 ∈ [0,1]、只有一个 x、y 等距（0.02 → 0.78）；**列内 y 顺序 = 扇区垂直位置顺序**，即按 `−cos(a)` 排（见下），不是 `sin`。
4. **分栏布局**：x 落在 `{±0.10, -0.20, +0.15}` 允许集合、正负都有、每个扇区的 x 符号与 `sin(a)` 一致、`|x|>0.10` 的点集合必须与按 `v/total < 0.10` 复算的拥挤集合完全一致（"挤的才用引导线"）、非零 y 偏移 ≤2 且只作用于拥挤点、最顶部为负。
5. 扇区中点角 `a` 的屏幕坐标是 `(cx + sin(a)·rx, cy − cos(a)·ry)`：`sin` 是水平投影（用于分栏），`cos` 是垂直投影（用于排序/微推）。OOXML 的 `firstSliceAng` 自 12 点方向顺时针度量。与 Apache POI 环图标签配方（sin = dX、cos = −dY）一致。
6. **数字不重复**：`showVal` 与 `showPercent` 读同一个缓存值；`numFmt` 含 `%` 且 `showPercent=1` 时强制 `showVal=0`，否则出现 `42.0%, 42.0%`。无百分比格式时两者可同开（`12, 10%` 是数值 + 占比，有意义）。
7. `c:showLeaderLines` / `c:leaderLines` **只在饼族写**：写到柱图里 Excel 会崩溃（LibreOffice `oox` commit b43eb71）。非饼族需要引导线得走 `c15:` 扩展。
8. **系列级 `c:leaderLines` 每图恰一处**，须带 `a:gradFill` 硬色带或 `a:solidFill`；逐点 `c:dLbl` 内不得出现（门禁会 FAIL）。**例外**：`leaderLines: "slice"` 模式写 `showLeaderLines=0` 且无系列级块，改由文档层单色折线承担（门禁切到 slice 分支）。**环形图另按 `holeSize` 强制**：粗环必须走 slice，细环必须原生 + 统一中性灰，见上节。

#### 彩色引导线：OOXML 的限制与实测结论

目标样式是「一条引导线 = 一个纯色，且等于它对应扇区的颜色」。ECMA-376 里**做不到逐点指定**：`CT_DLbl` 的子元素是 `idx / delete / layout / tx / numFmt / spPr / txPr / dLblPos / show* / separator / extLst`，**没有 `leaderLines`**；只有 `CT_DLbls`（系列级）有，且只带一个 `a:ln` —— 全图所有引导线共用一种线条样式。WPS 实测（累计 30+ 变体，PDF 像素采样定量核对）：

| 写法 | WPS 结果 |
|---|---|
| 逐点 `c:dLbl/c:leaderLines` 写扇区色 | **整块忽略**，线仍是细黑线 |
| 逐点全改纯红 `FF0000` | 仍黑线 → 证明不是颜色格式问题，是位置不合法 |
| `c:dPt` 或 `c:ser` 的 `a:ln` 彩色描边 | 引导线不跟随，仍黑线 |
| 逐点 `c:dLbl/c:spPr/a:ln` 写扇区色 | **只给标签文字框加彩色边框**，引导线不变 |
| 系列级 `c:dLbls/c:leaderLines` + `a:solidFill` 纯红 | **全部线变红**，`a:ln/@w` 线宽也生效 |
| 系列级 + `a:schemeClr accent1` | 全部线变蓝（主题色） |
| 系列级 + `a:gradFill` 水平渐变 | 左栏偏红、右栏偏蓝：颜色随绘图区 x 变化 |
| 系列级 + `a:gradFill` 垂直硬色带 | **每条线自身被切成多色**（紫→红→灰→绿），不是「一条线一色」 |
| `rotWithShape` / `scaled` / `a:lin ang` 各种组合 | 均无法把渐变作用域从「每条线自身」改成「整块绘图区」 |

**更正先前结论**：早期记录称「垂直硬色带 = 不同高度的线取不同纯色」，那是设计意图与部分渲染条件下的观察；WPS 实际把 `a:gradFill` 映射到**每条线自身的包围盒**，于是每条线都从头到尾跑完整个色带。Word 2010「渐变图层 + 引导线遮罩」的做法（LibreOffice Bug 159330）在 WPS 下同样按线自身映射。因此**原生 OOXML 无法表达「逐线不同纯色」**，色带方案只适合「同一条线允许渐变」的场景。

`leader_band_colors()` / `_leader_lines_xml()` 仍保留：按 `−cos(中点角)` 排序扇区色、`a:lin ang="16200000"`、每色两个 `a:gs` 形成硬边界；`labels.leader_color = "#RRGGBB"` 可关掉色带改用统一色（Word / WPS 都可靠）。`leader_color` / `leader_bands` 由 `chart_part` 自动按 `colors` 与 `values` 算出，调用方无需手填。**需要逐线对应扇区色时，改用下面的 `slice` 模式。**

#### 单色折线引导线（粗环默认 / `labels.leaderLines: "slice"`）

原生做不到逐线着色，就关掉原生线、在**文档层**逐条画可编辑的 DrawingML 折线：

1. `chart_part()` 写 `<c:showLeaderLines val="0"/>` 并移除系列级 `<c:leaderLines>`；图表数据、`c:dPt` 配色、嵌入工作簿、标签坐标全部不动，**图表仍可编辑、可改数据**。
2. `slice_leader_shapes()` 按 `crowded_label_indices()` 只给拥挤扇区生成一条折线，颜色取该扇区 `c:dPt` 色；`slice_leader_runs()` 把每条折线写成一个 `wp:anchor` + `wps:wsp` + `a:custGeom` 形状，锚定在**图表所在的同一个 `<w:p>`** 内（`positionH=column` / `positionV=paragraph`），文字重排时不会漂走；每条 `<a:ln>` 只有一个 `<a:solidFill><a:srgbClr>`。
3. **几何**：折线从标签文字右端出发 → 径向外一小段 → 落到**该扇区的外缘**（不是环带中线）。`prstGeom="line"` 只能画直线，端点会落在相邻扇区或环内、看起来歪；折角由 `a:custGeom` 的 `moveTo` + `lnTo` 表达。WPS 实测渲染该形状，且与原生灰线路径像素级比对过。
4. 默认标定 `LEADER_REF_PATHS` 是 8 项环形图（aspect `LEADER_ASPECT_REF = 1.9737`）下 4 条拥挤线的实测归一化路径；`LEADER_OUT_R = 0.391`（外缘/图高）、`LEADER_KNEE = 0.022`（径向短段）。其它项数/尺寸走几何回退模型：扇区中点角 `a` 的外缘点 `(0.5 + R/aspect·sin a, 0.5 − R·cos a)`，沿径向再出 `LEADER_KNEE` 得折点，标签端由 `LEADER_LABEL_*` 常量给出。**换渲染器或尺寸后可用 `leader_calibration` 按扇区索引整条覆盖。**

门禁 `chartLabelLayout` 在 `showLeaderLines=0` 时切到 slice 分支：系列级 `c:leaderLines` 必须为 0；文档层折线数 = 拥挤扇区数；每条必须是 `a:custGeom` 折线（含 `lnTo`）、单一 `solidFill`、无 `gradFill`；颜色多重集必须与拥挤扇区的 `c:dPt` 色一致；折线与图表 `r:id` 同段落。旧全色带版仍按原分支检查（**仅对实心饼 / 三维饼合法**；环形图另受 `holeSize` 强制标准约束）。

`autoLabelLayout: true` 或 `singleColumnLabels: false` = 交回渲染器（不写坐标）；`singleColumnLabels: true` = 强制单列 `edge`（旧布局逃生口）。

关于引导线：**实心饼图上引导线会被渲染器省略**——线连到外侧标签时要穿过饼体，WPS 干脆不画，只保留近侧那一条。环形图因为中心有洞，线可以穿洞而过；但既然能左右分栏，就**让每条线只走最近一侧**，不需要穿洞。所以项数多、需要外置标签时优先选环形图。

另外，WPS 对 `edge` 模式下标签 x 的实际取值并不精确响应：会把一列标签统一推到绘图区右边界附近，只保证不重叠；y 可靠，x 只需给一个统一值。`factor` 模式不受此限。这也是"外置标签把饼体挤小"的直接后果（deckcraft issue #1366 建议用内层 `manualLayout` 钉死饼体，但 WPS 忽略 `plotArea` 的 manualLayout 并连带让标签坐标失效，故本工具不采用）。

### 开源参考实现（没有一站式仓库，按层借鉴）

两轮联网调研结论：**没有开源库同时实现「左右分栏 + 肘形引导线 + 垂直均布 + 保证不交叉 + 可调用的 OOXML 输出」**，本工具的逐点 `manualLayout` 能力已超过主流库的 OOXML 侧。但**布局算法**必须借鉴图表库，因为 OOXML 只定义标签坐标，不定义引导线路径——`c:leaderLines` 仅是线条样式，路径由渲染器画直线。

| 层次 | 仓库 | 可借鉴点 |
|---|---|---|
| XML 结构 | Apache POI `XDDFManualLayout`、docx4j `CTDLbls/CTManualLayout`、openpyxl `ManualLayout` | `layoutTarget` / `xMode` `yMode` 的 `edge` 与 `factor` 语义、逐点 `c:dLbl` 写法、角度→sin/cos 的半径换算；MS-OI29500 21.2.3.20 定义 `factor` 为「相对默认位置的偏移」 |
| 位置语义 | XlsxWriter / libxlsxwriter / rust_xlsxwriter | 各族合法 `dLblPos` 表（饼/环默认 `bestFit`）；官方明确不支持手动拖标签 |
| 引导线规则 | LibreOffice `oox`（`chartexport.cxx`）、docx4j #543 | 引导线仅饼/环合法，非饼族走 `c15:` 扩展；标签落在饼内时不画线 |
| 左右分栏 | ECharts `labelLayout` + `labelLinePoints`、Highcharts `alignTo:'plotEdges'` + `connectorShape`、AntV G2 `pie-spider` + `overlapDodgeY` | 按 `cos θ` 分栏、`plotEdges` 把肘点统一到同一竖直面；同侧标签与扇区同序是不交叉的充分条件 |
| 垂直均布 | ECharts `labelLayout.ts` / `LabelManager`、VChart 双圆弧 + `ShiftDown`/`ShiftUp` + 切线约束、liecharts `pie.rs` | `y_i = max(y_i^natural, y_{i-1}+pitch)`，整组越界先平移再压缩步距；本工具的顶部微推是其在 `factor` 模式下的等价收尾 |
| 肘形几何 | D3 三点折线（`arc.centroid` → `outerArc.centroid` → 贴边）、Chart.js `chart-outlabels`、AntV F2 `PieLabel`（`inflectionOffset`） | 「弧面 → 肘点 → 水平段」的参数化；四象限 reverse 细节是手写实现交叉的常见根因 |
| 避让求解 | `stirpie`（RBush）、`avoid-overlap`、`d3-piechart-callout-layout`（DAG 最长路径） | 标签盒碰撞检测与「选哪些标签能放」的最优子集；`factor` 模式下 WPS 已代劳，无需引入 |
| 几何坑位 | deckcraft issue #1366 | 百分比取整到 100%、内层 manualLayout 钉死饼体、外置标签不挤压绘图区 |
| 最小模板 | python-pptx、PptxGenJS | `showLeaderLines` / `dataLabelPosition` 的正确最小 XML，但无逐点 manualLayout |

调研得到的**不交叉充分条件**（已由上节 `auto_label_offsets` 落地）：每个扇区只归属一栏、同侧标签与扇区按同一角度顺序、肘点统一竖直面、垂直均布时保序。注意「垂直均布」与「不交叉」是两件事，后者靠顺序一一对应保证。

## 百分比：唯一必须记住的坑

`0.00%` 这类格式码**在显示时除以 100**。值写 `71.43`、格式写 `0.00%`，图上就是 `7143.00%`。

`chart` op 替你处理：

- 值按 0–100 给（`71.43`），`numFmt` 含 `%` → **自动**把值和 `rows` 一起除以 100，输出 `71.43%`。轴上的 `max` / `min` / `majorUnit` 同步缩放。
- 值本来就是小数（`0.7143`）→ 写 `percent: false`，原样不动。

`grouping: "percentStacked"` 另有一套规矩：图形按占比铺满 100%，但 `c:val` 缓存和数据标签里存的仍是**原始量**，渲染器不会替你换算——轴上写着 0–100%，柱子里却标着 `1280`。本工具因此在 `percentStacked` 时自动把每个分类的系列值归一化成占比（同一分类求和为 1），`rows` 同步归一化，标签格式默认 `0.0%`。所以**百分比堆积直接给绝对值即可**，不要自己先除一遍。

报告里会打印 `values scaled to fractions for a % format`，看到这行就说明缩放了。

## 数据点超过 8 个怎么办

饼图和环形图的标签已经由本工具排版（见上），**不再依赖渲染器避让**：项多时自动转右侧单列 + 引导线，十几个扇区也能逐个读清。

- 单列意味着标签只占右侧，左半圈扇区的引导线会横穿环——能读，但不算好看。**能合就合**：Top 5 + 其他，图会干净得多。
- 分类名长、条目多、要比较大小 → 用 `barh`（横向条形图），比饼/环更好读。
- 雷达图轴数超过 8 个就换别的图。

## 标签重叠的四种解

| 症状 | 处理 |
|---|---|
| 雷达图数值标签压在分类名上 | 雷达图**默认不显示数据标签**（点就在轴线上，必撞）；要显示就显式 `show_val: true` 并接受重叠。数值轴刻度也会和顶点分类名撞，用 `val_axis: {"tick_labels": false}` 关掉，网格线足够读数 |
| 饼图标签同时出现两个一样的数 | `show_val` 和 `show_percent` 在单系列饼图里是同一个值，只开一个 |
| 轴刻度挤在一起 | `val_axis: {"majorUnit": 10}` 拉开；或 `{"tick_labels": false}` 只留网格线 |
| 填充雷达后画的盖住先画的 | `alpha: 60` 让两层都半透明，重叠区颜色混合，轮廓差异一眼可见 |

## 完整示例

```json
{
  "op": "chart",
  "at": { "paragraphIndex": 3 },
  "kind": "barh",
  "title": "对政策落地成效的认同程度",
  "categories": ["完全不认同", "不太认同", "一般", "比较认同", "完全认同"],
  "series": [{ "name": "占比", "values": [2.0, 6.0, 11.0, 29.0, 55.0] }],
  "rows": [["认同程度", "占比"], ["完全不认同", 2.0], ["不太认同", 6.0],
           ["一般", 11.0], ["比较认同", 29.0], ["完全认同", 55.0]],
  "labels": { "show_val": true, "numFmt": "0.00%", "size": 10 },
  "legend": "none",
  "gradient": { "from": "FF6B4A", "to": "FFC48A", "angle": 0 },
  "gap_width": 80,
  "val_axis": { "numFmt": "0.00%", "min": 0, "max": 60, "majorUnit": 10 },
  "width": 13, "height": 8
}
```

跑：`python scripts/extend/extend.py cfg.json`（从 `scripts/extend/` 目录，或用绝对路径）。

## 陷阱

- **`kind` 写错不会静默降级**，会报 `unknown chart kind` 并列出可用值。旧的实现把所有 kind 都塞进柱状图骨架，饼图里出现 `c:barDir` 这种非法子元素。
- **`varyColors` 不是通用的**。饼/环形必须 1（逐点配色），柱/条必须 0——柱状图开 1 会让每根柱子颜色都不同，那是错读。
- **系列色与逐点色是两套**。`colors` 在柱/线/面积上是「第 N 个系列的颜色」，在饼/环形上是「第 N 个扇区的颜色」，写进 `c:dPt` 而不是 `c:spPr`。
- **`c:dLbls` 里没有 `c:txPr` 这个子元素**。文字格式走 `c:txPr` 的 `a:defRPr`，且必须在 `c:numFmt` 之后、`c:dLblPos` 之前。
- **图表和图片的题注不同**：图表用 `CaptionBlock` + SEQ（`图表 1`），图片用 `FigureBlock`（`图 1`）。别把图表当图片处理。
- **一份文档多个图表要各自编号**。`name` 不写时自动取第一个空位（`chart1`、`chart2`…），否则第二个图会覆盖第一个的 part。
- **组合图的系列不能重复归属**：`combo.series` 指定的系列会被主组排除；手工拼 XML 时若留两份，WPS 会整图不画。
- **XY 族别用 `categories` 当 X 值**：`categories` 只用于点数与标签，真正的 X 来自 `xValues` / `rows` 第一列，写进 `c:xVal`。
- **三维族只在 Word 里是三维**：WPS 导出 PDF 降级为二维；二维 `surfaceChart` 更是整块空白，用 `surface3d` 代替。
- **`c:view3D` 必须在 `<c:plotArea>` 之前**（`<c:chart>` 的子元素顺序固定），放后面 Word 会丢整个视角。
- **`c:trendline` / `c:errBars` 在 `c:dLbls` 之后、`c:cat` / `c:xVal` 之前**，顺序错会让渲染器忽略该系列。

## 校验

```bash
# 结构 + OPC 图
python pro/scripts/validate.py out.docx

# 断言：图表数量与标题
node scripts/verify.js verify.json   # chartCount / contains
```

`validate.py` 只回答「文件是否良构」，不回答「图画得对不对」。**图必须渲染出来看**：

```bash
cd pro/scripts && python render.py out.docx --out tmp/ --dpi 110 --pdf-only
```

然后逐张核对：数值有没有 ×100、扇区颜色是否区分、标签是否重叠、轴范围是否合理。
