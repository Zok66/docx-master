# Changelog — docx-master

只记录**能力与行为变更**：新增字段 / 修掉的缺陷 / 明确的边界。文档润色不记。
每条都可在 `apply.js`、`scripts/extend/*.py` 里检索到对应实现。

---

## 新增 —— 手改保护：已交付文档以磁盘当前版本为准，apply 默认不覆盖

用户回馈：文档手动改过后，上一轮基于旧配置整份重生成，把手改内容盖掉了。根因是
`apply` 把 `output` 当构建产物直接覆盖，没有"用户手改过的文件属于用户"这一层。

- **`scripts/check_updates.js`**（新）：把文件与上次 docx-master 写入基线（`~/.docx-master/baselines/`，`DOCX_MASTER_STATE_DIR` 可改）比对，段落级列出 `~ #旧→#新` / `+` / `-`；`UNCHANGED`(0) / `RE-SAVED`(0) / `MODIFIED`(1) / `NO BASELINE`(3) / 出错(2)；同时报告 Word/WPS 占用（`~$` 锁文件或 `EBUSY`）。支持 `--vs <other.docx>`、`--json`、`--accept-baseline`。
- **`scripts/_shared/live-doc.js`**（新）：基线读写 + 段落文本快照（覆盖顶层段落**及数据表格单元格 / sdt 内段落**）+ 段落 LCS diff + 版本/备份命名 + 锁检测。
- **`apply.js` 覆盖守卫**：`output` 已存在且未显式要求重建时，**保留原文件字节不动**，改写下一个空闲版本 `name.v2.docx` 并在终端打印手改 diff；无基线按「可能手改」处理。`--overwrite` / `overwrite: true` 仅在用户明确要求重新生成时用：先检测占用（被 Word/WPS 打开则拒绝），自动备份 `name.bak-YYYYMMDD-HHmmss.docx`，打印手改摘要后再替换。每次成功写入自动登记基线。
- **文档**：新增 [`references/hand-edits.md`](references/hand-edits.md)；SKILL.md Hard rules 增两条（the file on disk is the source of truth / Never overwrite a deliverable）、Workflow 增第 0 步、工具索引增 `check_updates`；`config-schema.md` 记 `overwrite` 字段；`tools.md` 记 `check_updates` 与 `apply --overwrite`。
- **测试**：`tests/contract.json` 登记 `scripts/check_updates.js`、`references/hand-edits.md` 与两条规则短语；`tests/run.mjs` 新增「手改保护契约」9 条断言（不覆盖写 v2、正文+表格单元格手改检出、锁拒绝、`--overwrite` 备份后替换与基线刷新、无基线 exit 3）。

---

## 新增 —— 粗环 / 细环固化标准：按 `holeSize` 自动分流

用户要求「粗环图固化标准」，随后补充「细环图还是从中间起，跟粗环图要有区别，但是细环图的引导线不要彩色的」。此前 slice 要显式传参，细环默认仍是被 WPS 染成彩色的硬色带。

- 唯一判据 `RING_HOLE_THIN_MIN = 70`：`ring_leader_mode()` 用与 `chart_part()` 写 `c:holeSize` 同一个 `opts["hole_size"]` 判定，`extend.py` 在 opts 归一化后注入 `labels`。
  - **粗环 `<70`**：默认 `slice` —— 关原生线，文档层逐条 `a:custGeom` 单色折线从扇区**外缘**出发并带折角。
  - **细环 `≥70`**：默认 `原生` —— 保留 `showLeaderLines=1` 与系列级恰 1 处，线从**环带中线**起，统一中性灰 `RING_THIN_LEADER_COLOR = "808080"`，无 `gradFill`、无文档层折线形状。
  - 两类共用按需引导线（`v/total < 0.10` 才画）与 `factor` 分栏标签布局。
- 显式 `labels.leader_lines` 优先；新增 `LEADER_BAND_MODE = "band"` 保留旧色带；旧写法 `leaderColor: "slice"` 仍视为显式选色带，老配置不静默改观感。
- `verify.js` 的 `chartLabelLayout` 读 `c:holeSize` 强制分流：粗环用色带、细环用彩色/渐变/折线形状、缺 `holeSize` 均 FAIL；细环中性色检查 RGB 三通道差 ≤24。
- `tests/run.mjs` 新增 7 条断言（默认分流、门禁通过、彩色细环被拦），回归 **280 → 287/287**；`chart.md` 增固化标准对照表，`SKILL.md` / `delivery-gate.md` 同步。

---

## 新增 —— `leaderLines: "slice"`：逐线单色、从扇区外缘出发的可编辑折线

用户目标「一条引导线只对应一种颜色，就是对应板块的颜色」，并指出色带版把单条线染成多段、
新画的直线「对不准，还歪得很」、原生灰线「从中间起，而且会适当的折」，最终要求改成
**从扇区外缘出发**。

- **原生能力边界**：`CT_DLbls` 只允许 1 处 `c:leaderLines`、只带 1 个 `a:ln`；`CT_DLbl`
  无此子元素。`c15:showLeaderLines` 只是开关。逐点 `c:dLbl/c:spPr/a:ln` 实测只给标签
  加彩色边框；`a:gradFill` 的 `rotWithShape` / `scaled` / `a:lin ang` 五组作用域探针
  均无法让 WPS 按整块绘图区映射渐变，只会按**每条线自身包围盒**跑完整个色带。
  Word 2010「渐变图层 + 引导线遮罩」（LibreOffice Bug 159330）在 WPS 下同样失效。
- **方案**：`labels.leaderLines: "slice"` 写 `showLeaderLines=0` 关掉原生线，
  由 `slice_leader_shapes()` 按 `crowded_label_indices()` 只给拥挤扇区算路径，
  `slice_leader_runs()` 在**图表所在同一个 `<w:p>`** 内逐条写 `wp:anchor` + `wps:wsp`
  + `a:custGeom` 折线（`moveTo`/`lnTo`），每条一个 `<a:solidFill><a:srgbClr>`，
  颜色取该扇区 `c:dPt`。锚定 `positionH=column` / `positionV=paragraph`，文字重排不漂走；
  图表数据、配色、嵌入工作簿、可编辑性不变。
- **几何**：直线版端点落在环带中线/相邻扇区，视觉歪斜；改 `a:custGeom` 折线后与原生
  灰线路径像素级重合（逐列比对 mean Δy < 1 px）。应用户要求把扇区端沿径向外推到
  **外缘**：`LEADER_OUT_R = 0.391`（外缘/图高）、`LEADER_KNEE = 0.022`（径向短段），
  `LEADER_REF_PATHS` 存 8 项环图 4 条拥挤线的实测归一化路径，
  `LEADER_ASPECT_REF = 1.9737` 做宽高比换算；其它项数/尺寸走几何回退模型，
  `labels.leader_calibration` 可按扇区索引整条覆盖。
- 门禁 `chartLabelLayout` 在 `showLeaderLines=0` 时切 slice 分支：系列级块必须为 0、
  折线数 = 拥挤扇区数、每条是 `a:custGeom` 折线且单一 `solidFill` 无 `gradFill`、
  颜色多重集 = 拥挤扇区 `c:dPt` 色、折线与图表 `r:id` 同段落；旧色带版仍按原分支检查。
  `tests/run.mjs` 同步断言，回归 **272 → 280/280**。

---

## 新增 —— 按需引导线：只有挤不下的扇区才外置并画线

用户目标样式「挤的才用引导线，不挤就不用」，并指出右侧 42% 大扇区周围空、不该有线。上一版把所有扇区一律左右分栏，导致每条标签都带线。

- 新增 `crowded_label_indices()` 与 `LABEL_CROWD_SHARE = 0.10`（按 `labels.size/9` 缩放）：扇区占圆周份额低于阈值即判拥挤，与图表尺寸无关。
- `auto_label_offsets(values, first_slice_ang, label_size)` 分流：拥挤点取 `-0.20/+0.15` 外置并带顶部微推；不挤点取 `±LABEL_CALM_OFFSET = ±0.10`、`y=0` 贴扇区（把文字从环带内挪到环外缘，但不触发引导线）；返回值带 `crowded` 标记。
- 16 变体 WPS 混合布局实测：只给拥挤点写 `layout` 时渲染器**只给它们画线**；不挤点小偏移到 `0.13` 起会冒出多余引导线，故 0.10 为硬上限。
- `verify.js` 的 `chartLabelLayout` 按缓存值复算拥挤集合，逐点核对外置/贴边归属；`tests/run.mjs` 同步新增断言。旧「全部外置」文档被门禁精确判出 7 处多余引导线。
- `chart.md` 增「按需引导线布局」判据与实测表，`delivery-gate.md` / `SKILL.md` 同步。

---

## 修复 —— 引导线再收短 + 对应扇区彩色引导线（高度还原 Excel 外置标签）

用户反馈「线还是过长了！」，并给出目标样式（左栏十余条彩色短斜线、右侧一条蓝线）。

- **短线**：`LABEL_SIDED_LEFT` 由 `-0.35` 改 `-0.20`（右栏 `+0.15` 不变）。九组 WPS 渲染
  扫描（8 项与 5 项环图）确认 `-0.10` 顶部标签压环、`-0.28/+0.12` 右栏压扇区、
  `-0.35` 及以上水平段过长。新增 `LABEL_LEADER_MAX_OFFSET = 0.25` 作为门禁硬上限。
- **彩色**：查明 `CT_DLbl` **没有 `leaderLines` 子元素**（ECMA-376），逐点写扇区色会被
  WPS 整块忽略、线仍是黑的；`c:dPt` / `c:ser` 的彩色 `a:ln` 也不影响引导线。16 个探测
  变体（含逐点纯红、系列级纯红、`schemeClr`、水平/垂直渐变、硬色带）经 PDF 像素采样
  定量核对后确定：**系列级 `c:dLbls/c:leaderLines` + `a:gradFill` 垂直硬色带**是唯一
  合法的彩色引导线样式路径（**后续更正**：WPS 把它映射到每条线自身，得到的是「一条线多色」，
  不是逐线单色；见下方 slice 条目）。`a:lin ang="16200000"`（pos 0 在底部），每色在色带两端
  各写一 `a:gs` 形成硬边界，避免插值洗淡。
- 新增 `leader_band_colors()`（按 `−cos(中点角)` 取扇区色序列）、`_leader_lines_xml()`；
  `chart_part` 自动填 `labels.leader_bands`，`labels.leader_color` 可切回统一色
  （`leaderColor:"slice"` 仍走色带）。**移除逐点非法 `c:leaderLines`**，XML 更规范。
- 门禁 `chartLabelLayout` 新增：系列级引导线恰 1 处且带彩色定义、逐点块不得写、
  `factor` 偏移 `|x| ≤ 0.25`；`tests/run.mjs` 同步。回归 **267 → 271/271**，
  XSD+OPC PASS，`chartLabelLayout` / `chartCount` / `contains` 3/3 PASS。
  标准与探测表写入 [chart.md](references/chart.md)。

---

## 新增 —— 环形图左右分栏引导线：短、水平、等距、不交叉（目标样式）

用户指出环形图引导线「太乱」，要求先联网调研整齐引导线的实现方式并参考目标样式；随后又指出
「那么长的引导线？」，于是做了两轮偏移扫描把线收短。调研结论：**OOXML 只定义标签坐标、
不定义引导线路径**（`c:leaderLines` 只是线条样式，直线由渲染器画），所以「不交叉」必须靠
标签位置满足充分条件：按 `sin(中点角)` 左右分栏、同侧标签与扇区同序、肘点统一竖直面、
垂直均布保序（ECharts `labelLayout`/`labelLinePoints`、Highcharts `alignTo:'plotEdges'`、
VChart 双圆弧 + `ShiftDown`、G2 `pie-spider` + `overlapDodgeY`、D3 三点折线）。

- **`edge` 模式写不出左栏**：WPS 忽略 `algn`、把任何左侧 x 推到环左缘使文字压扇区，
  负 x 则整条 `c:dLbl` 被丢弃。改用 `xMode/yMode="factor"`（相对标签默认位置的偏移，
  MS-OI29500 21.2.3.20）才真正把左栏推出环外 —— 十二变体 WPS 渲染对照确认。
- 新增 `auto_label_offsets()`：按 `sin(mid)` 分栏、y 交给渲染器（其避让天然保序，
  手写等距 y 反而打散）、按 `−cos` 给最上 1–2 个标签微推做垂直均布收尾。
- 偏移参数四级扫描：`-0.45/+0.20` 线太长（用户反馈）、`-0.28/+0.12` 右栏文字压扇区，
  取 **`-0.35/+0.15`** 为「不压环 + 线最短」临界值；8 项与 5 项环图均实测通过。
- `_chart_dlbls_per_point` 支持 `positions[].mode`：`factor` 允许 `[-1,1]`（含负值），
  `edge` 仍 clamp `[0,1]`。`op_chart` 三路分流：环形 → 分栏；实心饼 ≤6 项 → `outEnd`；
  实心饼 >6 项或 `singleColumnLabels: true` → 旧单列。
- `verify.js` 的 `chartLabelLayout` 与 `tests/run.mjs` 按 `xMode` 分支审核：
  `factor` 查分栏归属 / 偏移范围 / 顶部微推，`edge` 查单列等距与 `−cos` 顺序。
  回归 266 → **267/267**；演示文档 26 图 XSD+OPC PASS，图 11/12 在 WPS 下渲染为
  左右成列、水平短线、行距一致、无交叉无压环。
- 文档：[chart.md](references/chart.md) 补分栏布局标准与两轮开源调研表、
  [delivery-gate.md](references/delivery-gate.md) 更新门禁口径、`SKILL.md` 同步。

---

## 修复 —— 饼族标签歪斜与偏移：pie3d 纳入饼族、按 −cos 排单列、小项数禁用手动坐标

用户放大后指出三维饼图标签「怎么都是歪的，偏移太大」。四变体 WPS 渲染对照 + 联网调研
（Apache POI 环图标签配方、XlsxWriter `dLblPos` 表、LibreOffice `oox` 引导线规则、
ECharts `labelLayout.ts`、deckcraft #1366）定位到四个叠加原因。

- **pie3d 漏在饼族之外**：`op_chart` 只对 `("pie","doughnut")` 设默认标签，
  `c:pie3DChart` 因而既无 `dLblPos=outEnd` 也无逐点 `c:dLbl` / 引导线，
  WPS 回退默认布局把文字算到扇区外。新增 `PIE_LABEL_FAMILIES = (pie, pie3d, doughnut)`，
  `_chart_dlbls` 三处族判断统一引用；`ofpie` 仍排除（有第二绘图区）。
- **单列排序用错投影**：`auto_label_positions` 单列分支按 `−sin(中点角)` 排 y，
  而 OOXML `firstSliceAng` 自 12 点顺时针，扇区屏幕 y 正比于 `−cos`。按水平投影排
  会打乱上下扇区，引导线横穿整图。改为 `−cos`，y 从 0.02 等距到 0.78，x 单一且 clamp。
- **WPS 丢弃负坐标**：`_chart_dlbls_per_point` 现在把含 `labels.positions` 在内的
  所有 x/y clamp 到 [0,1]；不再输出 WPS 忽略的 `a:pPr/@algn`。
- **数字重复**：`numFmt` 含 `%` 且 `showPercent=1` 时 `_lbl_flags` 强制 `showVal=0`，
  修掉 `42.0%, 42.0%`；无 `%` 格式时两者仍可同开（`12, 10%`）。
- **按项数分流**：`LABEL_RING_FIT_MAX = 6`，≤6 项不写 `manualLayout`，交给渲染器
  `outEnd` 贴各自扇区（实测偏移为零）；>6 项才排右侧单列 + 引导线。
  `autoLabelLayout` / `singleColumnLabels: false` 为同一 renderer-fit 出口，
  `singleColumnLabels: true` 强制单列。
- **门禁固化**：`verify.js` 新增 `chartLabelLayout` 断言（饼族 `outEnd`、逐点数、
  坐标 [0,1]、单列 x 唯一 / y 等距 / `−cos` 顺序、% 下互斥、引导线限饼族）；
  旧演示文档被判 4 项不符，修复版 0 项不符。[delivery-gate.md](references/delivery-gate.md)
  要求含饼/环形的交付必须声明；[chart.md](references/chart.md) 补强制标准与开源参考实现表。
- 回归 260 → **266/266**（新增 6 条契约断言）；图表演示 26 图在 WPS 下重新渲染核对通过。

---

## 新增 —— 图表族补齐到 15/16 个 CT_PlotArea 组，新增组合图与分析样式

先用 13 组手写 chart XML 做 WPS 渲染探测（散点 / 平滑散点 / 气泡 / 复合饼 / 4 个三维族 /
曲面 / 股价 / 组合 / 趋势线），确认哪些族真能落地，再按结果实现。

- `CHART_KINDS` 由 7 扩到 **16 个 kind / 15 个 OOXML 组**：`scatter` `bubble` `stock` `ofpie`
  `bar3d` `pie3d` `line3d` `area3d` `surface3d`；别名覆盖中文名。唯一不做的二维 `surfaceChart`
  在 WPS 下整块空白，写入 `CHART_UNSUPPORTED` 与文档边界说明。
- `_chart_ser` 支持 XY 族的 `c:xVal` / `c:yVal` / `c:bubbleSize`、自定义标记、趋势线与误差线；
  新增 `_chart_trendline()` / `_chart_errbars()`，按 CT_*Ser 顺序插在 `dLbls` 与数据引用之间。
- `chart_part` 重构为 `_chart_group_xml()` + `_chart_axes_xml()` + `_chart_view3d()`：
  `CT_PlotArea` 允许多个图表组，据此实现 `combo`（柱+线、右侧次坐标轴 `crosses=max`），
  并让 3D 族写出 `c:view3D` 与第三根 `c:serAx`。轴新增 `reverse` / `log_base` / `crosses`。
- `op_chart` 新增参数白名单与 camelCase 映射；XY 族从 `rows` 首列推 `xValues`、把 `sizes`
  自动补进工作簿；`stock` 少于 3 系列明确报错；组合图主组自动排除 `combo.series`
  （同系列留在两组会让 WPS 整图不渲染，实测定位）。
- 演示文档由 7 族 14 图扩到 **15 组 26 图 / 18 页**，XSD + OPC PASS，26 张图在 WPS 渲染中全部出现；
  [chart.md](references/chart.md) 补族清单、XY 数据布局、组合图规则、三维降级边界与参数表。

---

## 修复 —— run 级垂直居中：内联画布基线偏移与继承字号偏移

单元格级约束全对、放大后仍可见「很多单元格没真正垂直居中」。用 WPS→PDF 的文本/绘图
bbox 逐格测量定位到两个 run 级原因，并做了 6 组变体渲染实测选最优解。

- 内联画布**底边坐在基线**上、文字墨迹跨基线 → 灰槽/蓝条中心比行中心高 **1.02 pt**，
  每张表每个数据行都偏。`wrap_inline()` 新增 `position` 参数生成 `<w:position>`，
  `data_bar_run()` 传 `DATABAR_LAYOUT["bar_run_position"] = -2`（半磅，下移 1.00 pt）。
  实测 `distT` 无效、加高 `wp:extent` 会把文字连带推偏 +0.30 pt、画布内挪形状会被裁切。
- 已有表格的裸 `<w:r><w:t>` 继承 `docDefaults` 的 11 pt / 主题字体 → 数字中心偏下 **0.45 pt**，
  且缺 `w:jc` 导致列内水平也不合标准。`_apply_databar_layout()` 扩到 run 级：
  按 `CT_RPr` 顺序补 `rFonts` / `sz=21` / `szCs=21`（标题 `23`），按列规则补 `w:jc`，
  并对已有 `w:drawing` run 补 `position`。
- 修复后三张表 24 行 × 3 列逐格最大偏差 **0.13 pt**；第三张表的水平中心也与整表生成一致。
- `verify.js::dataBarLayout` 增画布基线校正、字号归一、显式列对齐三项；修正误把
  `tblPr/jc` 计入段落对齐、以及未放行标题行 `sz=23` 的两处误报。新增 4 条契约断言
  （含「只删 position 也必须 FAIL」负例），回归 **249/249**。

---

## 修复 —— 数据条表格垂直居中与几何偏移，新增强制版式标准

`dataBar` 给**已有表格**填列时只统一了行高，没约束列宽、垂直对齐、单元格边距和段落间距，
原表是等宽列时会生成「列边界整体偏移、文字不垂直居中」的结果。现把版式收敛为一套原子标准。

- 新增 `capabilities.py::DATABAR_LAYOUT` 作为唯一事实来源：`7.80/2.18/5.62cm`、`408/exact`、
  `tblCellMar 0/108`、`vAlign=center`、`spacing 0/0/240 auto`、`tblW=sum(grid)`、
  `sz=21`（标题 `+2`）、`bar 3.93×0.34cm`；`databar_widths()` / `databar_ppr()` /
  `data_bar_title_row()` 复用同一组值，消除散落的硬编码。
- 新增 `extend.py::_apply_databar_layout()`：对任意表格按 `CT_TblPr` / `CT_TrPr` / `CT_TcPr` /
  `CT_PPr` 顺序重写网格、行高、对齐、边距、段落间距与表头/合计行底纹。
  `dataBar` 默认 `layout: "standard"` 在填条前执行它；`layout: "keep"` 保留旧行为。
- `dataBar` 新增 `spanTitle` / `widths` / `borderColor` / `headerShade` / `font`；
  补跨列标题行后 `rows` 索引自动 +1。`dataBarTable` 的标题行与表题段也改用统一 `pPr`。
- 对照 WPS 参考图（1503×570，列边界 67/730/916/1394、8 行、表高 490 px）归一化复刻：
  表宽误差 0 px、表高 0.1 px（0.02%）、列宽 ≤0.5 px、行高 0.02 px、文字中心偏移 ≤1.2 px。
  标定数据与 7 项交付自检清单见 [data-bar.md](references/data-bar.md)。
- `verify.js` 新增 `dataBarLayout` 断言类型（可指定 `tableIndex`），交付门禁能机械拦住等宽列、
  非 `exact` 行高、缺失 `vAlign`、错误边距与继承段距；顺带修正 `tableCount` 只数 `<w:tbl>`
  而漏掉带 `xmlns:a` 声明的插入表格。新增 12 条契约断言，回归 245/245。

---

## 新增 —— `dataBar` / `dataBarTable`：问卷表「比例」列的可编辑数据条

标准版新增两个 op，复刻「蓝色胶囊条 + 灰色底槽 + 右侧百分比」的统计表，见 [data-bar.md](references/data-bar.md)。

- 数据条是 `wp:inline` → `wpc:wpc` 画布里的 `wps:wsp` 矢量形状（胶囊 `roundRect` + 左半圆 `ellipse` + 蓝色 `rect`），
  **不是位图**，在 Word / WPS 里可选中、改色、拉伸。条长按 0–100% 刻度线性映射，不按列内最大值归一化。
- `dataBarTable` 一次插入整表：居中加粗表题、跨列合并标题行、列头行、数据行、合计行；
  占比与标签由 `valueColumn / total` 推导，`total` 省略时自动求和，不写死数值。
- `dataBar` 给已有表格填列：支持 `values` 直接给数、单格 `at.row` / `at.cellText` 模式、`label: false`、`max` 改刻度。
- 版式默认值来自对 WPS 样表的逐像素标定：蓝 `29A4FA` / 槽 `E3E4E6` / 底纹 `F5F5F5` / 网格 `E0E0E0`，
  槽 `3.93×0.34cm`，行高 `408` twips，列宽 `7.80 / 2.18 / 5.62cm`，字 `10.5pt` 宋体 + Times New Roman 数字。
- **边界**：画布内形状是分组对象，选中时先选中整个画布；列宽小于「槽宽 + 数字宽」时数字会折行；
  只处理 `w:body` 顶层表格。
- 测试新增 10 条契约断言（矢量形状、胶囊、配色、占比推导、同段落不折行、条长随值变化、列模式、分母校验）。

---

## 修复 —— 多系列共色、百分比堆积标签错值、填充雷达互相遮盖

做"七族十四图"演示文档时暴露出来的三个缺陷，都会让图看起来"渲染坏了"，但根因都在写入端。

**1. 多系列全用首色。** `_chart_ser` 里 `colors[0]` 没有下标，三条系列的堆积面积图被涂成同一
个深蓝，分层完全看不出来。改为按系列取 `colors[s_i]`（越界回落末色）。饼 / 环形仍走 `c:dPt`
逐点配色，不受影响。

**2. `percentStacked` 的标签标的是绝对量。** 图形按占比铺满 100%，但 `c:val` 缓存和标签里
写的是原始数值——轴上写着 0–100%，柱子里却标着 `1280`。现在 `grouping="percentStacked"` 时
自动把每个分类的系列值归一化为占比（同分类求和为 1），`rows` 同步归一化，标签默认 `0.0%`，
并在报告里说明。调用方给绝对值即可，不用自己先除。

**3. 填充雷达后画的盖住先画的。** 新增 `alpha`（0–100），写到 `a:srgbClr` 的 `a:alpha`
子元素（千分之一百分比）。填充雷达建议 `alpha: 60`，两层半透明后重叠区颜色混合，轮廓差异
才看得出来。`alpha` 同样适用于渐变与普通系列。

## 调整 —— 单列标签改按垂直位置排序；确认实心饼图不画引导线

- 单列排序由 `cos`（水平距离）改为 `sin`（垂直位置）。按 cos 排序会把环的左右两半混进同一
  列表，左半圈每个扇区的引导线都要横穿整个环；改后标签从上下两端散开，交叉明显减少。
- 实测结论写进 `chart.md`：**实心饼图上引导线会被渲染器省略**（线要穿过饼体，WPS 只画近侧
  那一条）；环形图有洞，线可穿洞，全部引导线正常。项多需外置标签时应优先选环形图。
- 同时确认 WPS 对标签 x 坐标只做"推到右边界且不重叠"，不精确响应具体值；y 坐标可靠。

---

## 修复 —— 饼 / 环形标签挤在环内，改成"外置 + 引导线 + 单列"

起因：一份报告的地域分布环形图有 11 个扇区，除最大的两项外，其余标签全压在环带上互相
遮盖，`outEnd` 形同虚设。逐个渲染器试下来，结论是**没有一家会做避让**：

| 做法 | Word / WPS 的实际结果 |
|---|---|
| `c:dLbls` 级 `dLblPos=outEnd` | 忽略，标签仍在环内 |
| 逐点 `c:dLbl` 的 `dLblPos` | 同样忽略 |
| `dLblPos=bestFit` | 对环形图无效（Excel 只给饼图开放） |
| `c:manualLayout` + `layoutTarget="outer"` | WPS 不认，回退成自动布局 |
| `c:manualLayout` + `layoutTarget="inner"`、坐标为负 | 整条 `c:dLbl` 的 layout 失效，标签回到扇区上 |
| `c:plotArea` 的 `manualLayout` 固定绘图区 | WPS 忽略，还连带让标签坐标一起失效 |
| 逐点 `c:dLbl` 里写 `c:txPr` + `algn` | 位置生效，但对齐被忽略（始终左对齐） |

能落地的只有一种：**`layoutTarget="inner"` + 非负坐标 + 单列**。

- **默认外置**：饼 / 环形 `position` 缺省为 `outEnd`，并自动带 `showLeaderLines`；
  每个扇区一个 `c:dPt`，配色取自内置 12 色板（`PIE_COLORS`），引导线可跟随扇区色。
- **项数 > 5 自动单列**：按扇区角度排序、等距下排，坐标写进 `c:manualLayout`，互不重叠；
  `singleColumnLabels: false` 关掉，`labels.positions` 可整组接管。
- **`labels` 键归一化**：`labelPos` / `leaderLines` / `leaderColor` 等 camelCase 与同义词都认，
  避免"写了没生效"看起来像功能缺失。
- **饼 / 环形默认显示类别名**：`show_cat_name` 缺省开、`separator` 缺省 `": "`——
  只有百分比的标注读者无法对应到扇区。
- **`title` 默认字号降到 10.5pt**：12pt 在 11cm 宽的图里会挤占绘图区。
- **新增 6 条契约断言**（`tests/run.mjs` 图表段）：逐点 `c:dLbl` 数、`showLeaderLines` + `leaderLines`、
  `outEnd` 缺省、单列 x 唯一、行距等距、每扇区一个 `c:dPt`。断言总数 211 → 217。

**边界**：左右分列（左列右对齐、右列左对齐）在 WPS 下做不到——它只接受绘图区内的非负 x，
且忽略文本对齐。要完全复刻 Excel 那种左右分列，只能在 Excel 里手工拖一次标签。

---

## 新增 —— 原生图表（`chart` op）回归标准版，并支持七种类型

起因：一份思政报告的 6 张统计图全是位图，读者想改一个数就得回 Excel 重画再截图。
`op_chart` 的函数体一直在 `extend.py` 里，但被登记进 `UNSUPPORTED_OPS`（pro-only），
且底层 `chart_part()` 把**所有 kind 塞进同一套柱状图骨架**——传 `pie` 会得到
`<c:pieChart><c:barDir val="col"/>`，`barDir` / `gapWidth` 都不是 pieChart 的合法子元素。
渲染器宽容所以看不出，Word 打开会判文件损坏。饼图即便勉强显示，`varyColors=0` 也让它整块同色。

- **`chart` 注册进标准版 `OPERATIONS`**：纯 OOXML 写入（chart part + 嵌入 xlsx），不依赖外部程序，
  没有理由留在 pro。
- **`chart_part()` 按族分派**：`bar` / `barh`（`barDir` 竖/横）、`pie`、`doughnut`、`radar`、`line`、`area`
  各自生成合法的 chart group；`c:ser` 按族用不同的子元素序列（`c:barSer` 的 `invertIfNegative`、
  `c:pieSer` 的 `explosion`、`c:lineSer` 的 `marker` + `smooth`）。
- **`varyColors` 按族取默认**：饼 / 环形 = 1（逐点配色，写 `c:dPt`），柱 / 条 = 0。
  旧实现固定 0，饼图渲染成一整块同色。
- **百分比自动缩放**：`0.00%` 格式码在显示时除以 100，值不跟着缩就是 `71.43 → 7143.00%`。
  现在值按 0–100 给即自动除以 100，`rows`（嵌入表）与轴的 `max` / `min` / `majorUnit` 同步缩放，
  报告打印 `values scaled to fractions for a % format`；值本来就是小数时写 `percent: false` 关掉。
- **新增可选字段**：`labels`（含 `leader_lines` 引导线、`position`、`numFmt`、`size`）、`legend`、
  `colors`、`gradient`（`{from,to,angle}`）、`data_table`（图下数据表）、`gap_width`、`overlap`、
  `hole_size`、`first_slice_ang`、`radar_style`、`smooth`、`val_axis` / `cat_axis`。
- **`dLblPos` 按族校验**：柱 `outEnd` / 线 `t` / 饼 `bestFit` 互不通用，写错会让 Word 丢掉整个标签块。
- **多图表自动编号**：`name` 不写时取第一个空位，避免第二个图覆盖第一个的 part。
- **雷达图默认不出数据标签**：点就在轴线上，标签必压在分类名上；要显示需显式 `show_val: true`。
- **输入校验**：`kind` 拼错报 `unknown chart kind` 并列出可用值；`series` 长度与 `categories` 不符直接报错，
  不再生成一张错位的图。
- **新增 `references/chart.md`**：七种类型对照、完整字段表、百分比规则、数据点数量阈值
  （饼 ≤ 6 / 环形 ≤ 8，超出合并「其他」或改 `barh`）、标签重叠的三种解、6 条陷阱。
- 测试新增第 9 段「图表契约」11 条断言，全部读真实产出的 chart XML——正是它抓出了
  `barh` 落进 area 分支、生成缺 `barDir` 的非法 `<c:barChart>` 这个回归。

---

## 新增 —— 角标（上标 / 下标）从「引擎能写」到「知道何时该写」

起因：PDF 重建一份思政报告时，正文 `[1]`–`[7]` 引用标号被当成普通文字原样搬进 docx。
引擎侧 `runFormat.vertAlign` 一直存在、`inspect_runs` 也一直能读，缺的是**判断依据**与**批量手段**：
`format` op 的 `runFormat` 作用于整段，`set-run` 一次只能改一个 run，于是"把所有 `[n]` 转上标"
既没有工具、也没有文档告诉你该不该转。

- **新增 `scripts/set_script.js`**：按正则批量设置 `w:vertAlign`。核心是**切分**而非重建——命中跨 run 时
  逐 run 切出中段，两侧格式原样保留（`replace_text` 会把整段并进首 run，格式被冲掉，所以角标不能用它）。
  支持 `--preset cite`（`[1]` / `[1,2]` / `[5-7]`）、`--paragraph N`、`--size`、`--to baseline` 撤销、幂等重跑。
- **`--normalize-unicode` 独立成模式**：把预组合上标字符（`²` `³` `ⁿ` `₂`）换成 ASCII + 真角标，
  **方向由字符本身决定**（`²`→上标，`₂`→下标），不需要 `--to`。这类字符不随字号缩放、搜 `m2` 搜不到 `m²`，
  是 PDF / 网页粘贴最常见的隐性缺陷。
- **`verify.js` 新增 `superscriptCount` / `subscriptCount` / `scriptText`**：此前交付门禁无法断言
  "上标没被改坏"，`superscriptCount` 会被当成 unknown type 直接 FAIL。`scriptText` 按**相邻同类 run 合并后**
  的文本匹配——切分对读者不可见，断言必须看见 `[5]` 而不是 `[` `5` `]` 三片。
- **`find_text.js` 输出角标状态**（`(sup)` / `(sub)` / `(mixed script)`）并支持 `--script none`：
  一条命令列出"该上标却没上标"的位置，即审计能力。
- **新增 `references/inline-scripts.md`**：角标的两类方向 × 十种用途、决策表（含五条反例）、
  GB/T 7714 标号位置规则（句末标点之后 / 句中词后标点之前 / 多篇 `[2,3]` / 页码在括号外）、
  Unicode 假角标对照表、`vertAlign` 与 `position` 的取舍（附 PDF 重建实测：14pt 正文配 10.5pt 上标得 6.85pt，
  原稿 6.95pt）、七条陷阱清单。
- **测试新增第 8 段「角标契约」**（9 条断言，含真实产出）：切分后粗体保留、未命中的红色 run 一个字节不动、
  幂等、`--to baseline` 清干净、断言能判出错误（假阳性检测）、Unicode 归一不误伤普通数字 `25`。
  `tests/contract.json` 同时补登记 `set_script.js` 与上轮漏登的 `replace_text.js`。

---


起因：对新建的 `replace_text` 做黑盒边界探测（空模式 / 非全局 flags / 拼错的 parts / 缺值选项），
发现两处会**改坏文档**的缺陷，以及三处「报告与事实不符」。全部有复现命令。

- **空 `--pattern` 会炸文档**：`new RegExp("", "g")` 匹配每个字符间隙，40 KB 文档实测 **1834 处**插入且 exit 0。现直接报错——`find_text` 早已拒绝空模式，写入端反而没有，方向反了。
- **`--parts header` 会同时改正文**：`selectMergeParts` 无条件处理 `word/document.xml`（注释写的是 "widens the set"，`merge_runs` / `batch_fill` 的文档也都写明 "always included"），只有 `replace_text` 的 usage 用 `body | header | footer` 的竖线写法误导成互斥。实测 `--parts header` 把正文的 `MARKER` 也改成了 `HIT`。修法：usage 改为「EXTRA parts / document.xml ALWAYS processed」，正文也命中时打印 `! 正文也命中 N 处`，并校验未知值（`--parts boddy` 此前静默降级为仅正文、0 警告）。
- **`--flags` 缺 `g` 导致报告失真**：`String.replace` 非全局只替换首个命中，`countMatches` 却强补 `g` 计数——实测报告 3 处、实际只改 1 处（残留 `BBB AAA AAA`）。现缺失的 `g` 自动补上。
- **选项缺值会吞掉下一个选项**：`--pattern --replacement x` 把 `--replacement` 当成了 pattern 的值，随后报一句无关的 `unexpected argument x`。现报 `--pattern requires a value, got the next option "--replacement"`。
- **`diff_demo` 手写 JSON 无法表达 `binary`**：`{"status":"binary"}` 报 `has no lines`，而 `--from-diff` 同一场景正常。现 `status: "binary"` 自动 `metaOnly`；文档补 `metaOnly` / `modeChanged` 两个字段。
- **`diff_demo` JSON 拼错字段静默丢功能**：`startOld`（正确是 `oldStart`）让行号列无声消失。现拒绝未知键并给出正确拼写提示。
- **`diff_demo` 的 apply 失败被堆栈淹没**：真实错误 `EPERM: mkdir ...` 在首行，却压在 `Command failed` + 6 帧堆栈下，且临时配置随即删除、无法复查。现只留一行摘要并保留配置文件路径。
- **`find_text` / `replace_text` 默认语义相反**：前者默认字面量、后者默认正则，同名 `--pattern` 搬用即出错。现两边都接受 `--literal` 与 `--regex`，usage 互相点名。
- **`extend.py` docstring 列了标准版不支持的操作**：示例含 `watermark` / `smartArt` / `drawing` / `canvas`，标准版全部报「仅在 pro 版提供」。现按版本分列能力，示例换成 `image` / `sdt` / `toc`。
- **`migrate_captions --help` 被当成文件路径**报 ENOENT；**`doctor` 有 MISS 仍 exit 0**（CI 无法判定）——新增 `--strict`，默认仍 exit 0 保持原契约。

---

## 修复 —— 交付门与 diff 演示的七处缺口（含两处静默失败）

起因：对 `diff_demo` 做真实多文件 patch 探测（新增 / 删除 / 重命名 / chmod / 二进制混合）时，
发现两处「报成功但没做对」的静默失败，以及五处评审材料的信息缺失。静默失败最危险——调用方
拿到 exit 0 会认为产物已验收。

- **`verify.js` 零断言静默通过**：`if (config && Array.isArray(config.assert))` 没有 else 分支，
  字段名写成 `assertions` 时 `results` 为空数组，不打印、不报错、`exit 0`。断言一条没跑，
  交付门却显示通过。现增加：顶层键白名单（`file` / `baseline` / `assert`，未知键报错并对
  `assertions` 给出改名提示）、`assert` 非数组报错、空数组报错、既无 `assert` 也无 `baseline`
  报错。四条路径全部 `exit 1`。
- **`diff_demo` 的 JSON `title` 永不生效**：`opts.title` 默认值 `"代码改动演示"` 配合
  `opts.title ?? input.title` 短路，`input.title` 永远取不到。默认值下沉到最终取值处，
  优先级变为 `--title` > JSON `title` > 内置默认。
- **文件级状态不标注**：整文件删除只显示 `编辑 gone.py +0 −1`，新增只显示 `+2 −0`，重命名
  完全不可见。解析 `new file mode` / `deleted file mode` / `rename from|to` / `old mode` /
  `Binary files` 并落到文件头：`新增` / `删除` / `重命名 old → new` / `权限` / `二进制`。
- **纯元数据文件被静默丢弃**：`hunks.filter(h => h.lines.length)` 只留有内容行的文件，混合
  patch 里 rename / chmod / binary 三个文件凭空消失且无警告。现保留为仅有文件头的条目
  （`metaOnly`），整份 patch 都是元数据变更时也能出文档（此前直接 `no hunks found` 报错）。
- **无行号**：`@@ -a,b +c,d @@` 的起始行号此前被丢弃。现渲染新旧两列行号，`del` 只推旧、
  `ins` 只推新、`ctx` 双推、`elide` 按上下文推；`--no-line-numbers` 可关闭，手写 JSON 未给
  `oldStart`/`newStart` 时不显示行号（不编造）。
- **无改动汇总表**：导语只罗列文件名。现在导语下方固定插三线表（文件 / 状态 / 新增 / 删除），
  与正文同源，过滤后同步收窄。
- **缺判别字段时报错误导**：`{"text": "x"}` 缺 `type` 报 `with[0].src: missing required field`
  （image 的字段）；locator `{from, to}` 缺 `type` 报 `at.table: missing`（单元格定位器）。
  根因是 `flattenUnionIssues` 主动过滤根级 `type`/`op` 错误后选了某个变体的缺失字段。现在
  所有变体都拒绝判别字段时，直接报 `missing or invalid "type" — must be one of …` 并列出全集。

**顺带**：`parseUnifiedDiff` 曾把 patch 末尾的空行当作上下文行（`raw === ""` 分支），每个
hunk 尾部多出一行幻影行，行号列下显示为 `3  0` 这种不存在的行。git 用 `" "`（一个空格）
表示空源码行，纯空行不是 diff 内容，该分支已删除。

## 新增 —— `replace_text`：全文正则替换

起因：改错别字、统一术语、换类名时，`edits[].replace` 需要逐段定位——等于先 `find_text`
查一遍、手工收集段落号、再为每个命中写一个 op。命中二十处就是二十个 op，且段落号会随
前序 op 漂移。

- **`scripts/replace_text.js`**：一次覆盖整个 part（`body` / `header` / `footer` / `notes` /
  `all`），支持捕获组、`--literal`（正则元字符按字面量）、`--dry-run`、`--json`。
- **格式保留**：先 `merge_runs` 再逐 `w:t` 替换，命中落在单个 run 内时该 run 的字体 / 字号 /
  颜色 / 加粗原样保留。跨 run 命中（同一短语被不同格式切开）退化为段落级重建、结果写进
  首 run，并在报告里单独计数提示目视核对——不假装无损。
- **不碰修订与域**：`delText` / `instrText` 排除在外，避免改坏修订记录与域代码。
- 文档：`references/tools.md` 新增「`replace_text` 语义」段，`SKILL.md` 工具索引登记。

## 新增 —— `--include` / `--exclude` 文件过滤

全仓库 `git diff` 里大量是 lock 文件、生成物、快照。`*` 刻意跨目录匹配（`--exclude "*lock*"`
也命中 `sub/dir/package-lock.json`）。过滤作用于解析后的 hunk 数组，汇总表与导语同步收窄；
过滤后无文件可渲染时报错并列出 diff 内的文件名，不产出空文档。

---

## 新增 —— 文件头三色：文件名深蓝 / `+N` 绿 / `−M` 红

起因：文件头整行单色（`3D4451`），`+13 −6` 混在灰字里，读者要停下来数符号才知道改了多少；
文件名与统计数字权重相同，弱化了「这是哪个文件」这一首要信息。

- **`scripts/diff_demo.js`**：文件头由单 run 拆为多 run —— 状态标签继承样式色，**文件名 `0B4A8C`
  （深蓝）**，stat 按 token 拆色：`+N` 用 `DiffIns` 的 `057A55`、`−M` 用 `DiffDel` 的 `B42318`，
  分隔空格独立成中立 run（不随统计数字染色）。`PALETTE` 增 `fileNameFg`。
- **`references/diff-demo.md`**：配色表 `DiffFileHead` 行改为四段式说明，并补一段机理：三色与下方
  红/绿代码带同源，读者不必回头找定义。
- **`tests/run.mjs`**：新增「文件头三色」守卫 —— 从 `--emit-config` 取文件头段落，断言 run 颜色里
  同时出现 `DiffIns` 字色、`DiffDel` 字色与第三种色。不硬编码具体色值，只要求语义对齐。
  **已注入回归自测**（去掉文件名的 `format.color` → 报红 `run 颜色 ["057A55","B42318"]`），复原后通过。

验证：`tests/run.mjs` 199/199；`validate.py` PASS；150dpi 渲染目检三色可辨、无串色。

## 规范 —— 主控分层：Hard rules 下沉，体积重新分配

起因：`SKILL.md` 触到 19969 B / 20000 B 上限（余量 31 B），新增任何能力都写不进去，而「怎么加」没有规则——每次只能靠逐字挤，越挤越难读。

- **`references/hard-rules.md`（新增）**：`## Hard rules` 的完整展开处，按症状分四组 —— 不可变性与定位 / 字段与书签 / 顺序与陷阱 / 校验与交付。`SKILL.md` 只保留 6 条不可让渡的骨架（原文件不可变、pre-edits 定位、布局表索引、书签先于引用、SDT 最后插入、PRO 校验 + pipeline），其余以一行分流链接。规则仍只有一处定义，其余文件只做指向。
- **Tool index 收敛**：11 条逐工具长描述 → 5 类高频入口 + 完整清单指向 `tools.md`（该文件早已是权威清单，主控重复枚举等于两份真相）。
- **Thinking model / Target state / Commands / Workflow 压缩**：删除 ASCII 命令顺序图（并入 `apply` 条目一句）、合并重复表述、Survey 括号说明去冗。36 条锁定短语逐字保留，语义零删减。
- **`Where things live` 增「Adding a capability」**：新增能力的落位规则 —— 实现进 `scripts/`，文档进对应 `references/*.md`，主控只加**一行**（tool-index 或 command 条目），绝不新开章节；单条超 ~150 B 的部分必须下沉，主控只留触发词。
- **`tests/contract.json`**：`requiredReferenceFiles` 登记 `references/hard-rules.md`。

体积：**19969 → 15250 B**（−4719，余量 31 → 4750 B）。`tests/run.mjs` 198/198，36 条短语全部命中。

## 修复 —— 代码行底纹全覆盖（上下文行不再裸白底）

起因：成品里 `DiffCtx` 样式没有 `shading`，`public User login(...)`、收行 `}` 等上下文行在页面上
是纯白底。这不只是"少一块颜色"——白底在视觉上等同于分页空白或折叠截断，读者会把「这行没改」
读成「此处省略」，红/绿/灰三色带所承载的增删对应关系随之断裂。

- **`scripts/diff_demo.js`**：`PALETTE` 增 `ctxBg`，`DiffCtx` 写入 `shading: { fill: "EEF1F4" }`；
  三档灰重新拉开层次以免文件头与上下文行同色 —— 文件头 `DDE2E8`（最深）、省略行 `E8ECF0`（中）、
  上下文 `EEF1F4`（浅但可辨）。`defaultLead` 文案同步改为「灰底为未改动的上下文行」。
- **`references/diff-demo.md`**：新增「底纹必须全覆盖：代码行不存在白底裸行」，给出四类行与底纹的
  对应表，并写明白底行会被误读为省略的机理；样式配色表、行种类说明、首段导语同步改色值。
- **`tests/run.mjs`**：行距契约段扩为「行距 + 底纹」双守卫，逐一断言每个 `Diff*` 样式的
  `shading.fill` 是 6 位 hex。**已注入回归自测**（删掉 `DiffCtx` 的 `shading` → 报红
  `DiffCtx 必须有底纹`），确认守卫有效后复原。
- **`SKILL.md`**：`diff_demo` 条目补一句「every code row carries shading, ctx included」。

验证：`tests/run.mjs` 188/188；`validate.py` PASS；150dpi 渲染目检 —— 代码块内无白底行，文件头深灰
与上下文浅灰层次分明，相邻色带无白缝。

## 规范 —— 代码行行距定为硬性规范，并加可执行守卫

起因：`diff_demo` 已在脚本默认值里用 `exact` 固定行距，但「行距必须紧凑」只写在「坑」章节里，
读起来像一条可选建议。实测证据：同一份内容用倍数 1.3 渲染出行高 42.7px（150dpi），而 9pt 字
的墨迹仅 19px —— 2.28 倍松散，行与行失去视觉连续性，diff 比对成本翻倍。既然这是本需求类型的
技术要求而非风格偏好，就必须可声明、可验证。

- **`references/diff-demo.md`** 新增「硬性规范：代码 diff 演示的行距必须紧凑（不可协商）」：
  规定 `exact` 固定值 = 字号 × 1.45、段前后为 0、单行色带 ≤ 字号 × 1.6pt 的验收阈值；给出
  合格 / 不合格的实测对照（27.5px vs 42.7px）；说明非默认 `docGrid` 下的适配方式与「绝不
  退回倍数行距」的边界。
- **`SKILL.md`** Tool index 的 `diff_demo` 条目直接载明该规范（`exact` = size × 1.45、0
  before/after、never a multiple），使 Agent 在主入口即可见，无需翻阅 reference。
- **`tests/run.mjs`** 新增「代码行行距契约」段：向 `diff_demo --emit-config -` 索要合成配置，
  断言每个 `Diff*` 样式的 `lineSpacing` 是带 `pt` 单位的字符串（= `w:lineRule="exact"`）、
  数值等于字号 × 1.45、且 `spaceBefore` / `spaceAfter` 均为 0。**只查源码字符串不够** ——
  把 `exact` 改回倍数同样能编译通过，必须查运行时产物。已注入回归自测（改写为 `size * 1.3`
  → 4 个样式全部报红），确认守卫有效后复原。
- **`scripts/diff_demo.js`**：`--emit-config -` 输出到 stdout（守卫与管道调用所需）；
  设 `lint.panguSpacing: false` —— diff 源文本天然中英混排，Word 的 `autoSpaceDE/DN` 已
  渲染 CJK↔Latin 间隙，手打 ASCII 空格反而叠加过宽，该提示对本文件类属纯噪音。

## 新增 —— `diff_demo`：代码改动演示文档一键生成

起因：diff 演示此前只存在「引擎恰好支持段落底纹」这一底层能力，**成品用法完全没有固化** ——
配置散落在临时目录，配色与样式每次重写，四个已实测的排版缺陷（网格行距乘算、ctx 行缺
gutter、节选统计矛盾、行首缩进丢失）无从复用。属典型的「能力存在但调不出来」。

- **`scripts/diff_demo.js`**：吃结构化 JSON，或直接解析 unified diff
  （`git diff | node scripts/diff_demo.js --from-diff -`）；合成 8 个内置样式后调用 `apply.js`。
  `--emit-config` 只出配置供二次调参，`--dry-run` 透传给 apply，`--font-size` / `--title` / `--out` 可覆盖
- **四个坑内建为默认值**：
  - 行距用 `exact`（字号 × 1.45），避开 `<w:docGrid linePitch="312"/>` 对倍数行距的乘算
    —— 实测 1.3 倍被解析为 20.5pt（9pt 字的 2.28 倍），改固定值后色带 42.7px → 27.5px
  - `ctx` 行自动前置 1 空格 gutter，文字左缘与 `-`/`+` 行对齐（实测文字起点 271 → 281，
    残余 3px 为字形 bearing 差异，不再是一整列）
  - `elide` 行渲染「⋯ 省略 N 行 ⋯」、文件头追加 `· 节选`，消除「+59 −7 却只展示 10 行」的自相矛盾
  - 文本原样写入不 trim，行首缩进依靠 `xml:space="preserve"` 保留
- **`references/diff-demo.md`**：调用方式、输入字段表、样式与配色表、四个坑的实测数据、能力边界
- **回归**：`tests/run.mjs` 的 smoke 段支持 `script` 型用例（此前只认 `apply --dry-run`）；
  新增 `tests/cases/diff-demo.{json,patch}`，用真实 unified diff 锁定解析与配置合成

---

## 修复 —— 样式级段落底纹：能力补全 + 「文档与实现漂移」的自动化守卫

起因：需要生成"删减/新增带红绿底纹"的 diff 演示文档时，查 `references/config-schema.md`
的样式字段清单未见 `shading`，据此判为"引擎不支持整行底纹"，方案退化为「用无边框表格 +
单元格底纹冒充」。实际引擎早有段落底纹（`buildPPrChildren` 里 `w:shd` 按
CT_PPrBase 顺序落位），`references/edit.md` 也写明了 —— 漏判的根因是**字段清单分散在
两份参考文件，且样式层确实没有该字段**，于是"部分缺失"被读成"整体不支持"。

- **引擎补样式层**：`styleFormatFields` 增 `shading`；`hasPPrChange` 纳入 `def.shading`
  判定（否则只声明底纹的样式不会建 `pPr`）；`upsertStyle` 写 `pPr/shd`，先移除同名单例
  元素再按 `PPR_CHILD_ORDER` 插入。至此三个落点齐备：`edits[].paraFormat`（单段）、
  `format` op（既有段落改造）、`styles[]`（可复用语义样式）
- **抽取单一构造**：新增 `ShadingSchema` 与 `buildShdElement`，paragraph / run / style
  三处 schema 与两处 emit 共用同一份定义与构造逻辑 —— 同名能力不可能再分叉
- **能力可见（此前无法核实）**：`document-parser` 解析 `pPr/shd` 为 `{ fill, color?, pattern? }`；
  `formatComputedPPrParts` 渲染为 `shading: <fill>`；`computedStyleToEntry` /
  `extractPriorDisplayFields` 同步映射。于是 `inspect_range` / `inspect_style` 直接显示底纹，
  Mode A 的 `fromParagraph` 提取不再静默丢掉底纹 —— 之前只能解压 XML 才能确认，等同于"能力不可观测"
- **文档对齐**：`config-schema.md` Mode B 补 `shading` 条目（含三作用域辨析）；
  `edit.md` 增「段落底纹的三个作用域」段，明确段落 / 字符 / 单元格三者的作用宽度差异
- **字段契约（新增机制）**：`tests/contract.json` 增 `formatFieldContract` —— 三处 schema
  的字段清单 + 关键字段的文档落点断言；`tests/run.mjs` 第 5 段从 `apply.js` 提取实际字段做
  **双向**比对（源码新增未登记 / 契约有而源码已删，均失败）。今后改 schema 而不更新契约与
  文档，测试立即变红
- **回归用例**：`tests/cases/shading-styles` —— 样式级底纹可声明、`pattern` 缺省 `clear`、
  样式级与直接格式两条路径并存
- **顺带**：`SKILL.md` 回落到 20000 B 上限内（上一提交引入 XSD 规则条后已超 383 B，
  该红灯一直未被处理 —— 契约测试的价值恰恰在于要求当场修复）

回归：`tests/run.mjs --smoke` → 172/172；`pro/scripts/validate.py` 对产出 → PASSED。

---

## 修复 —— PRO 校验不再联网：ECMA-376 schema 全量本地化

`pro/scripts/validate.py` 编译 `opc-coreProperties.xsd` 时，`schemaLocation` 指向
`http://dublincore.org/...` 的 `dc.xsd` / `dcterms.xsd`，而技能包未自带副本 → lxml 只能联网下载。
后果有两种：沙箱运行时弹出「正在尝试访问 HTTP 地址」的放行确认；纯离线环境则校验直接失败。

- `pro/schemas/ecma/fouth-edition/` 补齐 `dc.xsd` + `dcterms.xsd`（与 Node 侧
  `scripts/_shared/schemas/` 同源的精简 stub；该 schema 实际只引用 8 个 DC 元素，stub 全覆盖，
  且官方 `dc.xsd` 对这些元素同样是 `xs:anyType`，类型约束无差异）
- `opc-coreProperties.xsd` 三处 `import` 改相对路径（ecma 副本 + `pro/schemas/` 顶层副本），
  并补上 `xml:lang` 必需的 `xml.xsd`（原本缺 `schemaLocation` 只因联网侥幸通过）
- `validators_base.py`：`base_url` 改用 `Path(...).resolve().as_uri()` —— 相对 `schemaLocation`
  只有在 `file://` 基准下才能解析；同时加 `no_network=True`，将来若再引入远程引用会在编译期
  直接报错，而不是静默联网

- 新增 `pro/scripts/schema_selfcheck.py`：把 `no_network=True` 的 fail-fast 代价变成构建期可验证项。
  全量编译 `pro/schemas/` 下 45 份 schema，并对离线失败者再做一次「放开网络」的对照编译，自动区分
  `NETWORK`（真依赖外网 → 退出码 1）与 `BASELINE`（联网也失败 → schema 自身缺陷，不阻断）
- `validators_base._load_schema` 捕获 `XMLSchemaParseError`，报错信息直接给出成因与修复路径，
  不再抛裸 lxml 堆栈

回归：`pro/scripts/validate.py` 对 4 份 `demo/` + 公文示例 → **All validations PASSED**，断网可跑。
`schema_selfcheck.py` → 43 份离线可编译 / 0 份依赖网络 / 2 份基线缺陷（`wml-sdtdatahash-2020.xsd`、
`wml-symex-2015.xsd`，Word 扩展命名空间，不在 `SCHEMA_MAPPINGS` 路径上；经对照编译确认联网同样失败，
与离线策略无关）。
新增文件合计 6.2 KB（`dc.xsd` 1.1 KB / `dcterms.xsd` 0.5 KB / 复用现有 `xml.xsd`）。

---

## 文档 —— 新增 `demo/` 目录：四份真实产出作为效果演示

- `docx-master-demo.docx`：综合能力全景（10 章 / 8 节 / 243 段，排版 / 目录 / 分节 / 表格 / 插图 / 域 / 批量 / 导航 / 校对）
- `docx-master能力演示-审阅版.docx`：修订痕迹 + 批注场景（`inspect_blockers` 可识别其中 47 个 blocker）
- `docx-master拼音注音演示.docx`：`w:ruby` 逐字注音直写
- `docx-master新能力演示.docx`：31 个 run / 段落级格式字段（荧光笔 / 字符缩放 / 下划线 18 线型等）

README（中英）新增「效果 demo」一节：4 行表格 + 更新域提示，目录同步加入口。

`node tests/run.mjs` → **PASS 161/161**

---

## 文档 —— README 优先级整改（P0×1 / P1×1 / P2×2，无代码改动）

- **P0-1**：快速开始 `extend` 注释误列标准版没有的水印 / 图表 → 改为「目录 / 页码 / 脚注 / 页面边框…（标准版 16 项）」，用户照做不再报错
- **P1-7**：依赖说明 3 处收敛 → FAQ ① 缩为指向「亮点」末尾取舍表与「依赖」一节
- **P2-9**：三栏取舍表从「隐私与安全」移到「亮点」末尾（主题归位：讲的是架构取舍不是隐私），隐私章只留 4 条 bullet
- **P2-11**：「本次下载」与「历史版本」两条 Releases bullet 合并为一条

中英双版同步。`node tests/run.mjs` → **PASS 159/159**

---

## 文档 —— README 去重（无代码改动）

同一事实只在一处定义，其余位置改为指向。改动范围：

- **原文件不可变**：6 处 → 3 处（亮点 + 设计原则 ① + FAQ ②），删隐私清单 / 隐私章末 / 硬约束表重复项
- **双版本差异**：切分支的 `git checkout` 命令块由 2 段合一，收进「安装」章节；FAQ ⑤、能力一览、
  目录结构末的超集句子改为指向 `OPERATIONS` 之外的表述
- **`batch_fill.js` 命令块**：快速开始与 FAQ ⑧ 重复，FAQ 改为指向快速开始
- **测试命令**：版本区 / 提交前自检 / 回归测试三处重复，前两处改为指向「回归测试」
- **FAQ ③** 删掉对下文「适用边界」的自我引用

README.md 467 → 439 行，README_EN.md 479 → 454 行。中英双版同步。

`node tests/run.mjs` → **PASS 155/155**

---

## 文档 —— README 结构化重排（无代码改动）

- 新增「目录」：六组圈码（①②③…⑥）分组索引，长页面可一键跳转
- 章节重组：「版本」升级为「版本与更新日志」（版本速览表 + 最近三轮摘要 + CHANGELOG 入口）
- 新增「开发规范」：提交说明（不强制格式，两条约定：一次一事 / 双分支同步）+ 代码与文档硬约束表 + 提交前自检
- 新增「常见问题 FAQ」：12 条（是否需要 Word、原文件是否被改、目录空白、悬空书签、
  标准版 / pro 切换、误用 pro op、中文排版默认值、批量生成、涉密文档、PDF/xlsx、
  布局表格、商用许可），全部用 `<details>` 折叠，不占页面高度
- 「设计原则」由无序列表改为 1–8 有序列表；「快速开始」步骤 0–4 改圈码 ①–⑤
- 「隐私与安全」正文的三句散文改三栏表（不依赖 / 换成什么 / 于是能做什么）
- 英文版同步全部对应改动
- 契约新增 `readmeRequiredHeadings`：六个必备章节缺失即测试失败

`node tests/run.mjs` → **PASS 141/141**（新增 6 条 README 章节契约）

---

## 2026-10-20 —— 授权确认：维持 MIT

曾一度改为 PolyForm Noncommercial 1.0.0，后按作者决定**回撤**，版本回到 MIT。
因此 `LICENSE`、README（中/英）、`THIRD-PARTY-NOTICES.md` 与 v0.16.0 完全一致，
无任何授权变更；v0.17.0 系列的 Release / tag 一并撤回。

---

## 2026-10-20（v0.16.0）—— 版本拆分：标准版 / pro 版

按使用场景拆成两版，**同一仓库、两个分支**：`main` = 标准版（默认），`pro` = 全功能版。

### 标准版边界

面向**日常办公 / 论文 / 实训报告**：生成编辑规范化、读取侦察、页数分页页码目录、
页眉页脚、脚注尾注、题注交叉引用、嵌入式插图、批注修订、批量套打、交付门、封面页、引文书目。

### 剥离到 pro 的 8 个 op

`watermark`（水印）· `drawing`（形状 / 文本框 / 艺术字 / 连接线 / 墨迹 / 符号）·
`canvas`（绘图画布）· `smartArt`（智能图形）· `chart`（图表）· `ole`（OLE 嵌入）·
`glossary`（构建基块 / 自动图文集）· `customXml`（自定义 XML）。

- `OPERATIONS` 注册表从 24 项收敛到 16 项，函数体保留（pro 分支合并零冲突）
- 新增 `UNSUPPORTED_OPS` 映射：调用被剥离的 op 时**明确报错**并列出标准版可用操作，
  不静默降级 —— `operations[0]: 'watermark' 仅在 pro 版提供 …`
- 文档同步：新增 `references/pro-only-ops.md`；`references/extend.md` 操作表移除 8 项、
  图形类只留 `image`；`SKILL.md` frontmatter / `extend` 条目 / Out of scope 三处改写；
  README 增加「两个版本」对比表与切换命令

### 回归

`node tests/run.mjs` → **PASS 94/94**（含 SKILL.md 体积 ≤ 20000 B 硬约束）。
实测：水印被拒并给出 16 项可用操作；`footnote` / `toc` 正常产出（parts 8 / 7）。

---

## 2026-10-14（第十三轮）—— run / 段落级格式扩展 + 拼音注音正式纳入引擎

用户对照 Word 字体 / 段落对话框逐项盘点后的能力补齐。

### `runFormat` 新增 17 字段（`buildRPrChildren` 全部落地，顺序由 `RPR_CHILD_ORDER` 排序保证）

- `highlight` — 荧光笔，`w:highlight` 16 色 + `none`
- `characterScale` — 字符缩放，数字 1–600（150 = 150%）；**线上格式是 `ST_TextScale`，
  必须写带 `%` 的字符串**（`"150%"`）——裸整数 union 分支会被 XSD 拒绝，实测踩过
- `position` — 字符位置提升/降低（Length，可负；`w:position` 半磅）
- `shadow` / `outlineText` / `emboss` / `imprint` / `smallCaps` / `allCaps` / `hidden` — 字体效果七开关
  （`hidden` → `w:vanish`；`outlineText` → `w:outline`，避开与段落 `outlineLevel` 撞名）
- `kern` — 为字体调整字间距的阈值（Length，半磅；Word 默认 `"1pt"`）
- `fontCs` / `sizeCs` — 复杂文种字体 / 字号（`w:rFonts@w:cs` / 独立 `w:szCs`）
- `underlineStyle`（18 种线型）+ `underlineColor` — 下划线从布尔扩展；style 优先，`underline: false` 仍显式关
- `shading` — 字符底纹（`w:shd`，fill 必填）
- `border` — 字符边框（`w:bdr`，size 八分之一磅 / space 磅）
- `RPR_MANAGED_LOCAL_NAMES` 同步扩容（`format` op 清理时认得新元素）

### `paraFormat` 新增 14 字段（`buildPPrChildren` 重写 push 序列）

- 换行和分页：`keepNext` / `keepLines` / `pageBreakBefore` / `widowControl`
- 中文版式：`kinsoku`（避头尾）/ `wordWrap`（`false` = 允许西文断词）/ `overflowPunct` /
  `topLinePunct` / `autoSpaceDE` / `autoSpaceDN`
- `snapToGrid`（与文档网格对齐）、`textAlignment`（文本对齐方式 5 值）、`shading`（段落底纹，含 pattern）
- **`buildPPrChildren` 没有 sort，push 序列即 CT_PPrBase 顺序契约**——新元素按
  keepNext→…→shd→kinsoku→…→autoSpaceDN→bidi→snapToGrid→spacing→ind→jc→textAlignment→outlineLvl 插入

### 拼音注音（`w:ruby`）正式纳入引擎

- `text` 数组新增 inline piece：shorthand `{ ruby: "拼音注音", pinyin: ["pīn","yīn","zhù","yīn"] }`
  （逐字对应，长度必须一致，`""` 跳过该字）或 pair 形式
  `{ ruby: [{ base: "行", pinyin: "xíng" }, { base: "、" }] }`（多音字精确控制）
- 可选 `align` / `hps` / `raise` / `baseSize`；`CT_RubyPr` 五个子元素全部 required，emitter 填默认值
  （拼音字号=基文一半、`hpsRaise`=基文字号、`lid=zh-CN`）；基文 run 继承 inline format
- **P2-20 修复**：`find_text.js` 投影与 `_shared/locator.js` 的 `paragraphText()` 现在把
  `w:rubyBase` 里的基文计入正文、`w:rt` 的拼音排除——带拼音的段落重新可查找、可断言、可锚定；
  `verify.js` 的 `textOf()` 先剥 `<w:rt>` 再跑 token 正则（线性扫描里拼音与基文交错，不剥必假阴）
- 实测：`find_text "拼音注音"` → 1 match（cross-run）；`verify contains` PASS；
  多音字两个独立 ruby（行 xíng / 行 háng）连续可匹配

### 回归

`node tests/run.mjs --smoke` → PASS 95/95；能力验证文档 28 项新元素逐项 XML 核验全部命中，
Node `validate.js` PASS，PRO `validate.py`（XSD + OPC）PASS。

---

## 2026-10-14（第十四轮）—— 缺陷修复：批注锚点丢失 / extend 自闭合 `<w:t/>` / 批注断言缺位

对照第十三轮的效果文档回跑主交付链时暴露出的三个缺陷。

### 🔴 P1-13 `replace` / `delete` 静默丢弃批注锚点

- **现象**：对含批注的段落做 `replace` 或 `delete`，正文变了但 `commentRangeStart` /
  `commentRangeEnd` / `commentReference` 三个锚点随被删段落一起消失 → `word/comments.xml`
  里留下**永不显示的孤儿批注**。实测修复前 `start/end/ref = 3/3/3`，`comments.xml` 定义 4 条 → 孤儿 `[1]`。
- **修复**：新增 `commentAnchorsIn()` / `nearestParagraphSibling()` / `migrateCommentAnchors()`。
  删除或替换前先把锚点**搬到相邻段落**（先找 previous，无则 next）：
  `commentRangeStart` 插到目标段 `pPr` 之后（保持 start→end 的先后次序），
  `commentRangeEnd` + 含 `commentReference` 的 run 追加到段末。
  当落地段是「邻居」而非替换段时（替换内容为空），全部锚点按段落边界追加（`atEnd = true`）。
- **兜底**：若无任何可搬迁的邻居段落，`replace` 直接抛错而不是继续丢锚点。
- **可观测**：迁移发生时 stderr 打 `[apply] warning: replace — N comment anchor(s) moved ...`。
- **实测**：`replace` 与 `delete` 两条路径均回到 `start/end/ref = 4/4/4`、孤儿 `[]`。

### 🔴 P1-14 `extend` 序列化未展开自闭合 `<w:t/>`

- **现象**：Python 通道写出的 part 里残留 `<w:t/>` / `<w:t xml:space="preserve"/>`。
  这类空文本节点在 `verify.js` 的行式 token 正则里会**整段吞掉**，导致断言假阴；
  下游按 token 定位的工具也会错位。实测 `build/stage2-extended.docx` 里 12 处。
- **修复**：`_common.py` 新增 `expand_self_closed_text()`，在 `DocxPackage.save()` 的**包边界**
  统一跑一遍——覆盖所有 op 写入，并连带覆盖后续新造的 part。
  快速检测（`b"<w:t/" in data`）会漏掉带属性的形态，改为**无条件跑正则**。
- **实测**：`stage2-extended.docx` 自闭合 `<w:t/>` 12 → 0；主文档规范化阶段同样从 12 → 0。

### 🔴 P3-19 `verify` 没有批注断言

- **现象**：批注部件存在性有断言（`partExists`），但「有没有孤儿批注」「锚点全不全」无断言，
  P1-13 这类缺陷在交付门上是**看不见的**。
- **修复**：`verify.js` 新增批注扫描与两种断言：
  - `{ "type": "commentCount", "eq": 4 }` — `comments.xml` 里 `w:comment` 的定义数
  - `{ "type": "commentsIntact" }` — 每条批注都必须**同时**被锚定（`commentRangeStart`）
    且被引用（`commentReference`），且无悬空引用、无未闭合区间；零容差
- **自证**：故意剥离 id=1 锚点造出 `build/orphan-comment.docx` 对照样本 →
  `[FAIL] commentsIntact ... 1 orphan comment(s) [1]`，断言确实会 fire。
- 主交付 `config/verify.json` 已加入这两条，`commentCount = 4` PASS、
  `commentsIntact` → `4 comment(s), all anchored and referenced` PASS。

### 回归

`node tests/run.mjs --smoke` → **PASS 95/95**；主交付文档断言 **64/64 passed**
（含新增两条批注断言）；Node `validate.js` PASS；PRO `verify_elements.py` 落地 76 项。

---

## 2026-10-14（第十五轮）—— 对照 WPS「插入」选项卡补齐：docPartObj 内容控件 + glossary 封面模板排版

用户拿 WPS「插入」选项卡逐个图标对照后要求「能实现的尽量实现」。盘点结论：选项卡 23 项里
表格 / 图片 / 形状 / 文本框 / 艺术字 / 图表 / 公式 / 符号 / 批注 / 超链接 / 书签 / 分页 /
页眉页脚 / 首字下沉 / 封面页（`cover` op）/ 内容控件均已支持并演示；**截屏 / 思维导图 /
流程图 / 内容块（WPS 云素材）/ 图标库** 依赖宿主云组件，无对应 OOXML 结构，明确不做。
本轮补齐两个真实缺口：

### `sdt` op 新增 `docPartGallery`（文档部件实例 / `w:docPartObj`）

- CT_SdtPr 的 choice 现在支持第三分支 `w:docPartObj`（`docPartGallery` + `docPartUnique`），
  即 Word「插入 → 文档部件」落到文档里的控件形态，可被构建基块管理器识别。
- `docPartGallery` 取值按 `ST_DocPartGallery` 全部 37 个枚举校验（`docParts` / `coverPg` /
  `autoTxt` / `tbls` / `eq` / `bib` / `tblOfContents` / `custom1-5` …），非法值直接报错
  而不是等 XSD 拦。与 `dropdown` 互斥（同一 choice 的两个分支），同时给出立即报错。

### `glossary` op 的 `paragraphs` 支持封面排版字段

- 段落对象从 `{text, style}` 扩到 `{text, style?, align?, bold?, italic?, size?(pt),
  color?(hex), font?, before?/after?(cm/mm/pt/in), pageBreakBefore?}`。
  之前只能生成一堆无格式段落，做不出像样的 `coverPg` 封面模板；现在居中大标题 +
  副标题 + 作者信息 + 段前距 + 分页一应俱全，构建基块管理器里看到的封面模板即所见即所得。
- `align` 白名单 left/center/right/both/justify/distribute；长度单位 cm/mm/pt/in；
  非法值报错并带回显。
- gallery 取值现在也按 ST_DocPartGallery 37 值校验（此前透传任意字符串）。

### 演示

主交付文档：① 正文最前实例化一页封面（46pt 微软雅黑标题 + 居中作者/日期 + 分页符）；
② glossary 注册 `gallery: "coverPg"` 的「演示封面模板」；③ `docPartObj(docParts)`
内容控件实例。11/11 项 XML 核验命中；「空白页」说明并入手册导语（连续两个分页符）。

### 回归

主交付断言 **68/68 passed**（verify.json 新增 4 条封面 / docPartObj / 空白页断言）；
`node tests/run.mjs --smoke` → **PASS 95/95**；Node `validate.js` PASS；PRO `validate.py`
（XSD）PASS。封面插入使段落索引整体 +8，`stage4-revisions.json` 的三处 `paragraph.index`
锚点已同步重定位（185/188/192 → 193/196/200）。

### 视觉渲染验证新增 WPS COM 通道

此前 out-of-scope 判定"无 soffice 即无法渲染核对"；实测 WPS COM 自动化可行：
`KWPS.Application` 转 PDF + PyMuPDF 出图，注意事项含 `ReadOnly` 打开 /
`DispatchEx` 独立进程 / `finally Quit` 释放。详见 `references/out-of-scope.md`。

---

## 2026-10-13（第十轮）—— 新建 `<w:pgMar/>` 漏写 XSD 必填属性

- **触发**：给一个**没有 pgMar** 的节声明页边距——`pageSetup.sections."1".margins`，封面节是典型场景
  （封面节由 `cover` op 建出，sectPr 里只有 `type` / `vAlign` / `titlePg`）。
- **根因**：`mutatePgMar()` 新建 `<w:pgMar/>` 后只写入配置声明的字段，而 **`CT_PageMar` 的七个属性
  （top / right / bottom / left / header / footer / gutter）全部是 required**。声明了六个、漏掉 `gutter`，
  文档就在它刚创建的那个节点上失败：
  `w:pgMar: The attribute 'w:gutter' is required but missing`。
- **修法**：新增 `seedPgMarAttrs()`——新建 pgMar 时先把七个属性补齐：优先从文档里已有的 `pgMar` 继承
  （新节沿用文档自身的页面几何），文档里没有 donor 时才用 Word 默认值
  （1440 / 1800 / 1440 / 1800 / 851 / 992 / 0 twips）。
- **实测**：同一份配置（**未**声明 `gutter`）修复前 `Validation FAILED — 2 new error(s)`，修复后
  `Validation: PASS`；成品的 11 个节全部 7/7 必填齐全，新建节继承到文档自身的 `gutter=567` twips。
- **同类排查**：`mutatePgSz()` 不受影响——它新建后立刻写 `w:w` / `w:h`（两者均为 required），
  `orient` 本身可选。

---

## 2026-10-13（第九轮）—— 缺陷修复：交付门误报、XSD 漏网、静默失效

这一轮的每一条都来自一次**全能力演示文档**的实测（86 项元素逐项落地 + 双校验 + 43 条断言），
不是代码审读猜出来的。按「回归测试跑得出来的才叫修好」标准，每条都附实测证据。

### P0 —— 交付门误报：`verify` 的文本提取在自闭合 `<w:t/>` 上崩掉

- **根因**：`TOKEN_RE` 第一个分支 `<w:t(?:\s[^>]*)?>([\s\S]*?)</w:t>` 的属性类 `[^>]*` 会吞掉自闭合写法
  `<w:t xml:space="preserve"/>` 结尾的 `/`，把它读成开标签，于是「一路匹配到下一个 `</w:t>`」，
  中间整段正文被当成域结果丢弃。实测：77136 字符的 `document.xml` 只提取出 251 字符，第 5 个域之后正文全丢。
- **触发条件**：文档含自闭合文本节点。而 `apply` 为 `captions[].chapterPrefix` 写隐藏章节计数器时正好产出这种节点
  ——**凡用了按章题注编号的文档都会中招**，属高频路径。
- **修法（两侧同时）**：
  1. `scripts/verify.js`：`TOKEN_RE` 增加自闭合分支并置于配对分支**之前**（`<w:t …/>` / `<w:instrText …/>`），
     `textOf()` 对自闭合节点既不出文本也不出换行。
  2. `scripts/_shared/xml-utils.js`：`serializeXml()` 统一把 `w:t` / `w:instrText` 的自闭合写法展开成显式配对
     （`expandSelfClosedTextNodes()`）。语义逐字节等价，从源头消除隐患——所有部件都受益。
- **实测**：`apply` 输出中自闭合节点 **6 → 0**；把 1 处自闭合节点注入成品文档后，
  新版 `verify` **43/43 通过**，旧版同一文档 **2 条断言失败**（对照实验）。
  外部规避脚本 `normalize_empty_text.py` 从此不再需要。

### P0 —— Node 校验器放过了 XSD 级错误

同一份文档：`node scripts/validate.js` 全 PASS，PRO `validate.py` 报 9 个 XSD 错误。两处都是真缺陷：

1. **`<w:sym @w:char>` 必须是 `ST_ShortHexNumber`**，传实际字符（`→`）直接非法。
   修法：新增 `symbol_char_code()`，接受**字符本身**（`"→"`）、`U+2192`、`0x2192`、十六进制 `"2192"`
   或十进制码位（整数 `8594`），统一规范化；超出 BMP 或多余字符给出可读报错。
   歧义规则：≤4 位的纯十六进制字符按码位解释（这正是 `ST_ShortHexNumber` 的形态，也是符号表的写法）。
2. **`<b:Corporate>` 不在 `CT_PersonType` 里**。它其实是 `CT_AuthorType` 的子元素——机构作者不该包在
   `<b:Person>` 内。原 `_person()` 对长于 4 字符的姓名一律输出 `b:Corporate`，**任何机构作者都会产出非法 XML**。
   修法：拆成 `is_corporate()` / `corporate_text()` / `_person()` / `author_block()`；人名进
   `<b:NameList><b:Person>`，机构名进 CT_AuthorType 直系 `<b:Corporate>`，两者可混写。
   实测输出：`<b:Author><b:Author><b:NameList><b:Person><b:Last>张</b:Last>…</b:Person></b:NameList><b:Corporate>ISO/IEC JTC 1</b:Corporate></b:Author></b:Author>`，
   PRO 校验 PASS。

### P1 —— 文档与实现字段名不一致（其中一条是静默失效）

- `source` op：文档写 `type` / `cite: {at, text}`，实现读 `sourceType` / `citeAt`。现实现**两者都收**，
  两个都写且不一致时直接报错（别名分歧是配置错误，不是偏好）。`cite.text` 用作域占位文本。
- `drawing` 连接线：文档写 `flipV` / `flipH`，实现读 `flipVertical`。这是**静默失效**——不报错，形状就是不翻转，
  比报错更难发现。现四个拼写都认，并新增 `spec_flag()`：同一开关的多个拼写都出现且互相矛盾时报错。

### P1 —— 浮动图片定位硬编码，与宽 inline 图混排必然错乱

- **现象**：`floating: true` 的图片在 Word 里把同页其他图形挤得重叠、越出页边距。
- **根因（两层）**：① `picture_run()` 浮动分支把定位写死为 `column/0 + line/0 + allowOverlap=1`，
  配置里没有任何参数能改；② 环绕（`wrapSquare`）只对**文字行**生效，同页后续比环绕剩余宽度更宽的
  **嵌入式**图形会被挤向右侧、越界叠压。
- **修法**：`picture_run()` 暴露 `offset_x_cm` / `offset_y_cm` / `allow_overlap` / `behind_doc`，
  `image` op 透传 `offsetX` / `offsetY` / `allowOverlap` / `behindDoc`；
  `extend.md` 明确警告该组合风险，并建议版式关键图形一律走嵌入式。
- **实测**：修复前 1 个 `wp:anchor`(9×5.4cm) + 10 个 inline；改为嵌入式后 **anchor=0 / inline=11**，
  双校验与 43 条断言复跑全过。

### P1 —— `strictObject` union 的报错归因指向错误位置

`numbering` 里塞了非法键（`indentLeft`）时，报错是 `numbering: expected object, got [...]`——
因为 union 的两个分支里，对象分支只报 1 条笼统的浅层类型错，数组分支报 N 条精确错误，
而原策略是「**取问题最少的分支**」，恰好选中最没用的那个。

修法：改为按**具体性**打分（`unionVariantScore()`）——`unrecognized_keys` 说明形状已被理解、只错在键名，
得最高分；深层 path 加分；**根层 `invalid_type` 扣分**（意味着该变体根本不适用）。
实测：同一份配置现在报 `numbering[0].levels[0]: unknown key "indentLeft"`，精确指向真实位置。
同时 `config-schema.md` 写明：缩进只能落在绑定样式上，编号层级只管 `numFmt` / `lvlText` / `suff` / `numRPr`。

### P2 —— 锚点命中多处时静默取首个

按子串匹配的文本锚点命中多段时，原实现静默取第一个。「表格」这类中文短词实测命中 7 段——
落在标题、正文或生成的目录条目上都是可能的。现在命中多于一处时往 stderr 打一条 warning
（同一改法只提示一次，不阻断），并说明更好的做法：在 `apply` 阶段落命名书签，`extend` 用
`{"bookmark": "..."}` 精确指过去。`extend.md` 的锚点章节同步加上「优先用 bookmark 锚点」。

### P2 —— `doctor` 探不到已装好的 venv

原实现遇到第一个**能启动**的解释器就返回：PATH 上的 `python` 通常是没有 lxml 的裸解释器，
于是一台机器上明明躺着配好的 venv，报告仍写 "MISS Python + lxml"，把人引去装已经有的包。

修法：优先试托管 venv（含 `envs/default`），**找到带 lxml 的才收工**；否则记住可用的那个继续找，
最后在 detail 里列出发现的 venv 路径。实测：现在报
`OK Python + lxml — …\envs\default\Scripts\python.exe — Python 3.13.14`。

### 新增 `references/out-of-scope.md`

把「明确不做」的能力集中成一份可引用的清单，每项都写清**为什么不做**和**替代路径**：
宏（`.vbaProject.bin`）· ActiveX · 真 SmartArt（`dgm`）· InkML · `.dotx` 导出 ·
PDF/XPS 导出 · 翻译 / 听写 · 信封 / 标签 · 以及属于 Word 应用层而非文档层的（自动更正词条、
词典、双面打印、快速样式集）。SKILL.md 的 Out of scope 段给一行索引 + 指针，
避免每次都要重新论证一遍。主控体积 19981 / 20000 B。

### 更正

- 第八轮清单里「PRO `validate.py` 失败时退出码仍为 0」**不成立**：`validate.py` 早已是
  `sys.exit(0 if success else 1)`，`validate_against_xsd()` 在 `new_errors` 非空时返回 `False`。
  当时观测到 0 是管道（`| tail`）吞掉了上游退出码，属测量误差，非 skill 缺陷。

### 验证

- `node tests/run.mjs --smoke` → **PASS 95/95**
- 演示工程全链路回归：`apply → extend → 双校验 → verify` 43 条断言全过；书签 0 悬空
- 对照实验：同一份含自闭合节点的文档，旧 `verify` 2 条失败 / 新 `verify` 全过

---

## 2026-10-13（第八轮）—— skill 结构重构：主控瘦身，规则可测

这一轮不改能力，改**技能本身的可维护性**：让主控每次触发少烧 token，同时保证一条规则都不丢。

### 主控瘦身（SKILL.md 35413 B → 19908 B，↓43.8%）

原先 SKILL.md 单文件承载了主流程 + 硬规则 + 完整工具表 + 交付门细节 + 引擎行为说明，每次触发全量注入。
现按「必须当场知道 vs. 用到才查」重新分工：

- **留在主控**：触发条件、设计心智模型、目标态、主流程、硬规则（Agent 必须主动遵守的那些）、路由索引、侦察工具清单。
- **下移到子文件**：
  - `references/tools.md`（新）—— 19 个 CLI 的完整调用与参数、`batch_fill` 语义，外加 **输出裁剪**（哪些 `--paras` / `--limit` / `--problems-only` / `--json` / `--quiet` 参数能让侦察结果只送必要片段进上下文）。
  - `references/delivery-gate.md`（新）—— 交付门 5 步、断言类型清单、变更清单读法、最后一道人工自检。
  - `references/engine-behavior.md`（新）—— 引擎替你做的事：命名空间修复、`settings` 幂等、`docProps` 刷新、样式名预检、restyle 语义、基线差分校验。这类「引擎已经做了、你只需知道」的事实不再挤占主控。
- **消除重复**：书签「三扇门」细节、PRO 工具路由、`--allow-validation-warnings` 等原先在主控与子文件各有一份，现只保留**一处**定义，另一处指向。

### 新增：回归测试（`tests/`）

`node tests/run.mjs` 零依赖检查四类事实 —— 结构契约（frontmatter / 体积 / description 长度）、
**规则契约**（`tests/contract.json` 里每条「不许删的硬规则」是否还在其声明位置）、
资源契约（references / scripts 存在性）、链接完整性（相对链接与 `#锚点` 按 GitHub slug 解析）。

`--smoke` 额外跑 `tests/cases/*.json`（当前 1 例：最小 apply config 通过 dry-run）。加规则 / 加用例见 `tests/README.md`。

### 保真核验

重构按「旧主控的每个逻辑块都必须有新归宿」逐条比对，而非凭感觉压缩：旧文件引用的**全部脚本名、CLI 标志、反引号标识符**在新文件集中均能命中，差异只有措辞压缩与位置下移。核验中发现并补回一处真实丢失 —— `element_order.py` 的调用形式（`--type` / `--list` / `--doc`），已落到 [pro-toolchain.md §4.7](references/pro-toolchain.md)。`tests/contract.json` 把这批硬规则固化成断言，防止后续再被误删。

### 边界（本轮未动）

引擎行为、CLI 参数、config schema、产出质量均无变化；`scripts/` 下的脚本一个字节未改。

---

## 2026-10-13（第七轮）—— 书签与交叉引用：补上"看不见的对象"这一层

上一轮补的是"产出是否忠于用户原话"，这一轮补的是**同一性质空白的第二个实例**：书签没有任何渲染、
不占字数、不带样式，丢一个之后文件照样打开、照样过 XSD，只有 Word 会在某句话中间印出
"错误！未定义书签。"，或者目录条目点不动。整个工具链此前没有任何一处会去看它 ——
`inspect_*` 里没有书签工具，`verify` 的断言类型里也没有书签项。本轮四处补齐。

顺带核实了两件以前只能靠猜的事：**目录是域**（`TOC \o "1-3" \h \z`，结果为空，交给 Word 填），
而目录条目的"可点击跳转"来自 Word 更新域时**自动生成**的 `_Toc*` 书签 + PAGEREF + HYPERLINK 三元组
（实测一份 11 章文档生成 70 组）—— 不需要、也不应该手工埋这些书签。

### 新增能力

- **`scripts/_shared/bookmarks.js` —— 书签与引用分析核心（纯文本、零依赖）。**
  以 `fldChar` 状态机（带栈）扫描部件的 XML，因此**能正确处理域嵌套**：Word 更新后的目录里每个条目都是一个
  PAGEREF 域，嵌在 TOC 域内部，平坦正则会把这些指令全部算到外层域头上。识别 REF / PAGEREF / NOTEREF、
  `HYPERLINK \l`、`TOC \b`、结构化 `w:hyperlink w:anchor`（STYLEREF 引的是样式名，不算引用）。
  报告书签（名字 / id / 所在部件 / 段落序号 / 来源）、引用及其解析状态、以及六类问题：
  `dangling`（引用不存在的名字）、`unclosed` / `unopened`（书签区间没闭合 / 游离的 bookmarkEnd）、
  `duplicate-id` / `duplicate-name`、`empty-name` / `empty-target`。跨部件解析：页眉里的 REF 可以指向正文书签。
  来源分类把 Word 自产的 `_Toc*` / `_Ref*` / `_GoBack` / `_Hlt` / `_OLE_LINK` 与**自己写的**锚点区分开。
- **`scripts/inspect_bookmarks.js` —— 第 12 个侦察工具。**
  `node scripts/inspect_bookmarks.js <file> [--json] [--problems-only] [--exit-zero] [--limit N]`；
  输出书签清单、引用清单（按 kind + target 聚合，70 条 TOC 引用压成 70 行 ×2 而非 140 行）、问题清单；
  **发现断开引用或畸形书签即 exit 1**，可直接接进 CI / 交付门。`--exit-zero` 只报告不改退出码。
- **`scripts/_shared/opc.js` —— 共享 OPC 读取。**
  原先 `verify.js` 内联了一份 ZIP 读取；两份实现迟早会漂移，抽成共享模块（`openZip` +
  `referenceBearingParts` 部件枚举，含 rels 解析与常规命名兜底）。`verify.js` 改为引用它。

### 新增写入能力（书签此前只能"读"不能"写到位"）

- **`extend`：`{"op": "bookmark", "name": "chap1", ...}`。**
  `at` 包裹锚点整段；`from` + `to` 跨段包裹（这也是把 `TOC \b 名字` 限定到多段的唯一办法）；
  `mark: "point"` 插零长度书签。`w:id` 自动取未占用的最小值（同时扫描 bookmarkStart 与 bookmarkEnd，
  复用游离 end 的 id 会被 Word 重新编号）。
- **`apply`：`format` op 新增 `anchor` 字段。**
  此前给段落挂锚点只有 Block 级 `anchor` 一条路，而它只能覆盖**本次运行新建**的段落 ——
  文档里已经存在的段落永远拿不到锚点，也就永远不能被 REF / 跳转链接指向。现在
  `{ "op": "format", "at": {...}, "anchor": "name" }` 可以只打锚点（可作为唯一字段），
  多段目标直接报错（一个书签只能命名一个段落）。
- 硬约束（本轮实测确认）：`InlineRef` 的 `display: "number"` 要求目标绑定过 `numbering`
  （或属题注类目标），普通正文段落没有编号可引用，apply 拒绝而非写出渲染为空的域；改用 `display: "full"`。

### 交付门扩展

- **`verify` 新增六种断言**：`refsResolve`（所有引用都能解析，失败时逐条列出引用类型 + 名字 + 部件 + 段落）、
  `bookmarkProblems`（默认要求 0 个畸形书签；`unclosed-field` 降级为提示，因为域跨部件开闭合法）、
  `bookmarkExists` / `bookmarkMissing`（名字拼错时提示包里有多少书签、其中多少是自己写的）、
  `bookmarkCount` / `refCount`（`eq`/`ne`/`min`/`max`）。
- **变更清单新增**：`bookmarks` / `references` 增减行，以及**出现悬空引用时的显式警示行**
  （"a dead reference renders as text in Word"）。
- 默认报告新增一行：`bookmarks N · references N · dangling N`。

### 修掉的缺陷

- `w:id` 被复用时，先前那个尚未闭合的书签会从待闭合集合里被挤掉，导致 `unclosed` 不报。
  现在重复 id 时把旧的转入 orphan 集合，收尾时同样报 unclosed（边界用例实测：注入 9 类缺陷全部命中）。

### 边界（明确不做）

- 不给**已有段落**跨段建书签（一次 `bookmark` op 只能覆盖一个连续区间，`from`/`to` 已覆盖该需求）。
- 不管理 Word 自产的 `_Toc*` / `_Ref*`：它们由 Word 在每次更新域时重建，手工改动没有意义。
- `PAGEREF`（页码交叉引用）不在 `apply` 的 `refTo` 范围内；需要页码引用时用 `extend` 的 `field` op 手写指令。



缘起是一次真实的翻车。给一份 Word 笔记补页脚时，我把书名一起写进了页脚（用户只要求"页脚只保留页码"），
而 **Node `validate.js` 与 PRO `validate.py` 全部 PASS** —— 因为 XML 完全合规。同一轮还有第二处失误：
改了配置源 `build_config.js` 却只重跑 `apply` + `extend`，没重跑配置生成步骤，于是写入器拿着**上一版
config.json** 写出了文件，后面每一道校验照样 PASS。

两个缺陷指向同一处空白：现有校验全在**形式层**（schema / XSD / 结构完整性），没有一层在**意图层**
（产出是否忠于用户原话、链路是否真的跑完整）。本轮补上这一层。

### 新增能力

- **`node scripts/pipeline.js <build.json>` —— 单入口链路编排。**
  步骤类型 `run` / `apply` / `extend` / `validate` / `proValidate`；按声明顺序执行，**首个失败立即中止**
  （没有"继续执行"模式）；未声明 `validate` 步骤时**自动为交付物补上双校验**，构建不可能"悄悄"以未校验状态收尾；
  声明 `verify` 后断言失败即构建失败。`--plan` 只打印解析后的命令链；`--dry-run` 时 apply / extend 走各自干跑。
  解释器自动探测：优先选**能 `import lxml, defusedxml`** 的 python（裸 `python` 可能指向无依赖的解释器，实测踩到）。
- **`--emit-script` —— 无子进程环境的等价方案。**
  部分沙盒禁止进程创建（`spawnSync` 一律 `EBUSY`），此时 pipeline 自动降级：生成 `set -e` 的 bash 脚本并
  以退出码 3 返回。`bash <script>` 一条命令跑完整条链，**中止语义与直接执行完全相同**；脚本内 Windows 路径
  已转正斜杠以适配 Git Bash。
- **`node scripts/verify.js <verify.json>` —— 交付门。**
  ① **断言引擎**：counts（`sectionCount` / `paragraphCount` / `tableCount` / `imageCount`，支持 `eq`/`ne`/`min`/`max`）、
  presence（`contains` / `notContains` / `textMatches`，作用域 `body`|`header`|`footer`|`all`）、parts（`headerText` / `footerText`）、
  fields（`hasField` / `noField`）、setup（`pageSize` / `partExists`）、styles（`styleExists` / `styleMissing`）、
  metadata（`author` / `title`）。任一失败 → **exit 1，交付阻断**。
  ② **变更清单**（`--diff <baseline>`）：输出与基线的结构化差异（节数 / 段落数 / 部件 / 页眉页脚文本 / 域 / 样式 / 新增段落样本），
  供逐条对照用户原话核对。
  零依赖实现：自写 ZIP 读取（EOCD + 中央目录 + `inflateRaw`）与 XML 文本提取，直读 OPC 包，不引入任何第三方包。
- **`node scripts/doctor.js` —— 环境能力探测。**
  报告 Node 引擎、**子进程创建能力**、Python+lxml、LibreOffice、pdftoppm、pandoc、npm docx 的可用性，
  并说明每个缺失项会让哪条路径降级。恒退出 0（是报告，不是门）。

### 关键实现决策（均为实测踩坑后确定）

- **域结果不计入文本。** `<w:instrText>` 与 `separate`…`end` 之间的文本是**缓存值**（PAGE 背后的 `1`、TOC 背后的目录条目）。
  文本提取按 fldChar 状态机跳过它，把域渲染为 `<PAGE>` 占位符——于是断言可写成
  `^\s*第\s*<PAGE>\s*页\s*\/\s*共\s*<NUMPAGES>\s*页\s*$`：既不依赖上次分页结果，也能一眼看出多出来的书名。
- **样式按 `name` 比较，不按 `styleId`。** 写入器会把 styleId 序列化成不透明数字（`2`、`10`…，本技能的 `apply` 即如此），
  拿它做差集会让每次重建都报"全部样式增删"——纯噪音，违背"报告要能读"的初衷。
- **`headerText` / `footerText` 默认"任一部件匹配即通过"。** 一份文档可能持有多个部件（封面空部件、分节覆盖），
  而意图是"页脚显示页码"；只有显式给 `index` 才收紧到某个具体部件。

### 回归验证

把已知真实缺陷重新注入产出物（在页脚加回书名），跑同一套断言：

| 断言 | 结果 |
|---|---|
| `notContains "Linux 基础命令笔记" [footer]` | **FAIL** —— 该断言存在的唯一理由被验证 |
| `footerText` 精确匹配 | **FAIL**，并打印实际值 `"Linux 基础命令笔记　|　第 <PAGE> 页 / 共 <NUMPAGES> 页"` |
| 退出码 | **1**（交付阻断） |

同一缺陷在 Node `validate.js` + PRO `validate.py` 下**全部 PASS**。

端到端：`bash pipeline-run.sh` 一条命令跑完 6 步（生成配置 → apply → extend → 双校验 → 12 条断言），退出码 0。

改动位置：`scripts/pipeline.js`、`scripts/verify.js`、`scripts/doctor.js`（新增）；
`SKILL.md`（新增 § Delivery gate，Commands 表 / Tool Reference 表 / Cross-command invariants / frontmatter description 同步）；`README.md`。

---

## 2026-10-10（第五轮）—— 修正「脚注 / 尾注」的边界表述矛盾

`SKILL.md` 把 `footnotes` 列进 Out of scope，与 `extend` 的实际能力冲突。实测
`{"op":"footnote"}` / `{"op":"endnote"}` 均可写入（创建 `word/footnotes.xml` / `endnotes.xml`、
登记关系与内容类型、回填 id），Node `validate.js` 与 PRO `validate.py` 双校验 PASS。

**边界澄清**（非能力变更）：真正不在范围内的只是**索引** —— 脚注 / 尾注正文存放在
`word/footnotes.xml` / `endnotes.xml`，不参与 `apply` 对 `word/document.xml` 的段落编号，
所以 `#NNN` 定位器够不到它们；**插入与填充是支持的**，走 `extend`。

改动位置：`SKILL.md`（Asking-the-user 段 + Out of scope 段）、`references/standardize.md` §4。

---

## 2026-10-10（第四轮）—— 新增 `batch_fill`：模板 × 数据表 → N 份成品

以「对比市场里所有 docx 技能」为契机做的缺口补齐。21 个市场技能里，本地唯一真正没有的批处理入口
是 `docx-batch-filler-hckp` 独占的**模板套打**（一模板 + 一数据表 → N 份文档）。本轮把它内化进
零依赖 Node 链路，复用已有的 `_shared/merge-runs.js` 与 `DocxReader.copyAndModify`。

### 新增能力

- **`node scripts/batch_fill.js <template> <data.csv|data.json> --out-dir <dir>`** —— 逐行生成文档；
  命名可用 `--name "{{编号}}-{{客户名称}}.docx"` 或 `--name-field <列>`，默认 `output-{{_index}}.docx`。
  占位符语法 `{{field}}` / `{{field|fallback}}` / 内置 `{{_index}}` / `{{_row}}`；`--delims` 可换定界符。
- **跨 run 缝合** —— 页面上看得到的 `{{客户名称}}` 在 XML 里常被拆成 `{{客` / `户` / `名}}`（rsid、
  proofErr、编辑历史）。工具先对每个参与部件合并一次 run，再对仍跨边界的占位符做缝合：值写进**起始
  字符所在的 run**，被跨过的 run 清空但**不删除**（书签 / 域 / 批注锚点位置不变）。
- **多部件** —— `--parts`（默认 `all`）覆盖 document + headers + footers + notes：合同编号、页眉客户名
  这类"重复出现在页眉"的字段一并填充。
- **值形态** —— `\n` → `<w:br/>`、`\t` → `<w:tab/>`（多行地址不再被压成一行）；含边缘空白的 `<w:t>`
  自动补 `xml:space="preserve"`。
- **数据源** —— CSV（自实现 RFC 4180 解析：引号字段、`""` 转义、CRLF、BOM、引号内换行）与 JSON
  数组。行为 `--limit N`、`--dry-run`、`--strict`、`--validate`（逐份跑 schema 校验）。
- **投放前体检** —— 列出模板占位符清单、模板需要而数据缺的列（默认保留原样并警告，`--strict` 致命）、
  数据有而模板未用的列、以及即将生成的文件名。

### 修掉的缺陷（实现期暴露）

| # | 位置 | 症状 | 修复 |
|---|---|---|---|
| 1 | 占位符清单扫描 | 在**原始 XML 字符串**上正则扫描 → 跨 run 的占位符被读成 `公</w:t></w:r><w:r><w:rPr>…<w:t>司名`，凭空造出字段名、并把真实字段（`公司名称`）误报为"未使用列" | 改为按**段落的可见文本**扫描（DOM 遍历 `w:t` 拼接后匹配）；同时把内置变量 `_index` / `_row` 从"缺列"里排除 |

### 语义保证（有测试背书）

| 保证 | 验证方式 |
|---|---|
| 跨 run 缝合正确 | 敌对模板把 `{{公司名称}}` 拆成 3 个 run（中间那个加粗，merge 合不掉），产出为完整值且无残留 `{{` |
| 页眉等同处理 | 页眉部件里的 `{{编号}}` / `{{客户名称}}` 与正文用同一套逻辑替换 |
| 渲染语义不劣化 | `\n` 产出 `<w:br/>`（实测 1 个 br）；跨过 run 被清空而非删除，`w:r` 数量守恒 |
| 未闭合 / 未知字段安全 | `{{未闭合` 原样保留；无对应列且无 fallback → 原样保留 + 汇总警告；`--strict` 退出码 1 |
| 数据表解析健壮 | 含逗号的引号字段（`"12,000"`）、引号内换行、BOM、CRLF 全部正确 |
| 交付即可用 | 3 份产物 Node `validate.js` 与 PRO `validate.py` 双校验 PASS（9 段 / 件） |

### 边界

- 值继承**起始 run** 的 `rPr`：占位符跨了不同格式的 run 时，以第一个 run 的格式为准（其他 run 被清空）。
- 不做图片字段（`{{头像}}` 不能塞图片）、不做表格行级循环/条件区块（需要逐行重复整段表格时请用 `apply` 的循环语义或分次生成）。
- `.doc` 输入仍需先转 `.docx`（`pro/scripts/soffice.py`）；域代码（`instrText`）内的占位符不替换。
- 单份文档若还需要 TOC / 水印 / 图表等，正确的顺序是**先 `apply`+`extend` 造出模板，再用 `batch_fill` 套打**。

### 验证

测试基准与脚本：`Desktop/1111111/docx-master-tidy/test/batch/`（`make_template.py` 造敌对模板，
`verify.py` 12 项断言全 PASS）。回归：CSV / JSON 两种数据源、`--name` / `--name-field` / `--limit` /
`--strict` / `--dry-run` / `--validate` 六条路径均实测；重复运行覆盖既有产物正常。

---

## 2026-10-10（第三轮）—— 对标复核：pro 层 Windows 兼容性 4 处补丁

以「再次对标 docx-pro」为契机做**运行期实测**（不再只是文件 diff）：逐项跑 pro 的可执行路径。
本机实测依赖状态：`lxml` ✅、LibreOffice ❌、Poppler ❌、pandoc ❌、npm `docx` ❌（与
`pro-toolchain.md` 的声明一致）。据此修掉 4 处本地真实缺陷：

| # | 位置 | 症状 | 修复 |
|---|---|---|---|
| 1 | `pro/scripts/soffice.py` `_needs_shim` | `socket.AF_UNIX` 在 Windows **不存在** → `AttributeError`，脚本在寻找二进制之前就崩（并连带 `accept_changes.py` —— 它 import `get_soffice_env`） | 改用 `getattr(socket, "AF_UNIX", None)` 探测；无该常量直接判定「不需要 shim」（shim 本就是 Linux 沙盒专用） |
| 2 | `pro/scripts/soffice.py` `run_soffice` | 硬编码 `["soffice"]`，依赖缺失时抛 `FileNotFoundError` 栈回溯 | 新增 `find_soffice()`（PATH → Windows/macOS/Linux 常见安装根），未装则抛带安装指引的 `RuntimeError` |
| 3 | `pro/scripts/soffice.py` CLI 入口 | 无参数或依赖缺失时报栈回溯 | 新增 `--check` 自检子命令（exit 0/1）；转换路径捕获 `RuntimeError` → 可读提示 + exit 2 |
| 4 | `pro/scripts/accept_changes.py` | `LIBREOFFICE_PROFILE = "/tmp/..."` 硬编码（Windows 无 `/tmp`，`Path()` 会静默落到当前盘根） | 改用 `tempfile.gettempdir()`；入口前置 `find_soffice()` 检查，缺依赖返回可读 error |

实测：`soffice.py --check` → 友好提示 exit 1；转换 → 可读报错 exit 2；`accept_changes` → 可读 error。
回归：`py_compile` 全脚本通过；`validate.py`（419 段 PASS）、`merge_runs.py`（337 run）、`element_order.py`（1366 类型）、`comment.py`（4 批注部件）全部正常。
文档：`pro-toolchain.md` 补运行时自检命令；`SKILL.md` 的 PRO 能力表补 `--check`。

---

## 2026-10-10（第二轮）—— `merge_runs` 归入 Node 引擎

以市场技能 `docx-pro`（display_name「Word 文档处理」v1.0.0，skillId `skill_2099517733028458496`）
为参照做能力对账。该技能此前已整体 vendored 到 `pro/`；本轮把它**唯一还被 Python 独占的核心能力**
——合并碎片化 run——内化到零依赖 Node 链路，使「编辑外部文档」不再必须切解释器。

### 新增能力

- **`node scripts/merge_runs.js`** —— 合并相邻同 `<w:rPr>` 的 run，剥离 `rsid*` 属性与 `<w:proofErr>` 标记。
  与 `pro/scripts/merge_runs.py` **语义等价**，并有两处增强：
  - `--parts headers,footers,notes,all` —— Python 版只处理 `word/document.xml`；Node 版可覆盖页眉 / 页脚 / 脚尾注（实测在同一基准上多合并 12 个页脚 run）。
  - 原地改写走「同目录暂存文件 → rename」，不会留下半写状态的 zip。
- **`apply` 的 `mergeRuns: true` / `--merge-runs`** —— 在**解析段落、解析任何 locator 之前**执行合并，
  因此配置里写的索引与合并后的 run 布局一致。两种入口（配置键 / CLI 标志）产出完全相同。
- 核心逻辑抽到 `_shared/merge-runs.js`，CLI 与 `apply` 共用一份实现。

### 语义保证（有测试背书）

| 保证 | 验证方式 |
|---|---|
| 与 Python 版等价 | 同一碎片化基准（791 run / 180 rsid / 20 proofErr）下合并数均为 **337**，产出 canonical XML 完全一致 |
| 渲染不变 | 419 个段落的可见文本（按 `xml:space` 语义计算）合并前后逐一相等 |
| 修订结构不被破坏 | `<w:ins>` 计数与其中的 run 数不变；`<w:delText>` 不并入 `<w:t>` |
| 幂等 | 对已合并文档再跑一次，合并 **0** run |
| 既有行为不变 | 不带该开关的既有配置，改动前后产出逐字节一致（document / styles / numbering） |

### 边界

- 合并会**重排 run 索引**：写在碎片化原文上的 `set-run` / `runIndex` 定位会失效。
  该开关要与「按合并后布局寻址」二者择一，不能混用。
- 输入必须是 `.docx` / `.dotx` 整包；需要直接处理**已解包目录**时仍走 `pro/scripts/merge_runs.py`。

---

## 2026-10-10

以 `C:\Users\PC\Desktop\doxc-master\out\docx-master-demo.docx` 为靶子做全量复刻，
**只用 `apply` + `extend` 两个写入器**（不借助原 demo 的 5 个 Python 补丁脚本）复现全部 31 个包内部件。
复刻过程中暴露并修掉了下列缺陷。交付件与靶子在部件数、段落数、节数上完全一致，Node + PRO 双校验 PASS。

### 修复 —— `extend`

| # | 位置 | 症状 | 修复 |
|---|---|---|---|
| 1 | `op_field` 的 `inline: true` | 域的 run 被当**兄弟节点**插到锚点段落之外，`<w:r>` 直接落在 `w:body` 层 → XSD 报 `Element '{…}r': This element is not expected. Expected is ( {@…}sectPr )`，Word 打开会弹修复提示。邮件合并的行内 `MERGEFIELD` 全走这条路。 | 改为**追加进锚点段落内部**（返回 "inline field appended into anchor paragraph"）。 |
| 2 | `op_section_break` | 新建的节不带页眉/页脚引用与 `titlePg`，与参考节割裂。 | 新增**继承**：页眉/页脚引用、`titlePg`、`pgSz`/`pgMar`、`cols`、`docGrid` 默认从参考节继承。新增 `inheritHeaders`（默认 `true`）作为断开开关。 |
| 3 | `op_section_break`（同上） | 只声明 `pgSz` 时 `pgMar` 整体丢失 → 静默回落到 Word 默认页边距，正文重排；两者同时继承时还会顺序错位（CT_SectPr 要求 `pgSz` 在 `pgMar` 前）。 | `pgSz` 与 `pgMar` **各自独立**判断继承，并按 `type → pgSz → pgMar` 的顺序重建，不再整块跳过。 |
| 4 | `op_ole` | `previewPart` 指向不存在的部件时**静默**生成悬空关系（文档损坏）；且无法从本地图片引入预览图。 | 新增 `previewFile`（本地图片自动写入 `word/media/` 并登记内容类型）；`previewPart` / `previewFile` 都缺、或指向的部件不存在 → **直接报错**。 |
| 5 | `op_image` | 只能引用**包内已有**媒体部件；对 `extend` 独占的文档（无 `apply` 前置产物）根本没法插图。 | 新增 `file`（本地图片路径，自动入库 + 登记内容类型 + 建关系）。 |

### 修复 —— `apply`

| # | 位置 | 症状 | 修复 |
|---|---|---|---|
| 6 | `settings.elements[].children` | 重复子节点按**位置**覆盖：三个 `docVar` 会被压成一个（按名字一层去重）。 | 改为按**标识属性**（`name` / `id`）做键匹配；无匹配则追加。`docVars` 里的多个 `docVar`、多个 `rsid` 现在逐条落位。 |

### 修复 —— 构件库 `capabilities.py`

| # | 位置 | 症状 | 修复 |
|---|---|---|---|
| 7 | `picture_run` 的 `effects` | 传入的 `a:effectLst` 子元素顺序不合 XSD（如 `glow` 写在 `outerShdw` 之后）→ 校验失败；若把整个 `<a:effectLst>` 包装传进来，会被再包一层导致 `This element is not expected`。 | 自动剥掉外层 `effectLst` 包装，并把子元素按 `blur → fillOverlay → glow → innerShdw → outerShdw → prstShdw → reflection → softEdge` 重排。 |
| 8 | `picture_run` 的 `wrapText` | 口语值 `"square"` 被直接当 `ST_WrapText` 传 → 枚举校验失败（该集合只有 `bothSides` / `left` / `right` / `largest`）。 | `"square"` 映射为 `wp:wrapSquare` + `wrapText="bothSides"`；其余非法值兜底 `bothSides`。 |
| 9 | `ink_run` | 单位错：`cx_cm * 72` 把**厘米当英寸**算，墨迹框放大 2.54 倍；且缺 `coordsize` 被 Word 二次缩放。 | 改用 `cm * 72 / 2.54` 得 pt，并写出 `coordsize`。 |

### 新增能力

- **`paraFormat.bidi`（`<w:bidi/>`）、`runFormat.rtl`（`<w:rtl/>`）、`table.bidiVisual`（`<w:tblPr><w:bidiVisual/>`）** —— 段落 RTL 基线方向、run 级 RTL 文字（影响 cs 字体与标点镜像）、表格镜像列序。
  三张顺序表里本就有这三个元素的位置，缺的只是 schema 与写出逻辑。此前探测误判为"不支持"。
- **SDT 下拉列表** —— `sdt` op 新增 `dropdown: [{ displayText, value }]` → `<w:dropDownList>`；`text` 作为当前值。
- **`settings.elements` 的裸名约定** —— `name` / `attrs` 键不带 `w:` 前缀（写 `docVars` 而非 `w:docVars`），命名空间由引擎补。写错前缀会报 `invalid character in qualified name "w:w:…"`。

### 边界（未做，且短期内不打算做）

| 项 | 原因 |
|---|---|
| 真 SmartArt（`dgm` 语义对象） | layout 是 Word 内置版式算法定义，无法离线可靠构造；用 `wpc` 画布 + 预设几何 + 连接线做**视觉等效**（`smartArt` op）。 |
| 真 InkML 手写笔迹 | 部件注册方式缺可验证的 XSD 覆盖；用 VML 折线等效（`drawing` 的 `ink`），代价是无笔顺回放与压感。 |
| ActiveX 控件 | 属性是二进制 OLE 流，无公开完整规范；交互控件请用 `sdt`。 |
| TOC / 图目录 / 索引的**内容**生成 | 写入的是域，页码需在 Word 里 F9 更新（设计如此）。 |
| 图表动态刷新 | `chart` op 产出静态缓存 + 内嵌工作簿。 |
| OLE 预览图的 EMF/WMF 格式 | 目前用 PNG 预览。 |

### 验证要求（未变）

写完**必须**跑两套校验器，缺一不可：

```bash
node scripts/validate.js out.docx
python pro/scripts/validate.py out.docx
```
