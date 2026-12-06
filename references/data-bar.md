# 表内数据条（in-cell data bar）

问卷/统计报告里「比例」列那种**蓝色胶囊条 + 灰色底槽 + 右侧百分比**的表格。
`dataBarTable`（整表生成）与 `dataBar`（给已有表格填列）两个 op，标准版可用。

## 为什么是形状，不是图片

数据条是 `wp:inline` 里 `wpc:wpc` 画布中的若干 `wps:wsp`：
一个 `roundRect`（`adj=50000`，胶囊灰槽）+ 一个 `ellipse`（左侧半圆）+ 一个 `rect`（蓝色主体）。
三者都是**可选中、可改色、可拉伸的矢量形状**，在 Word / WPS 里双击即可编辑，不是栅格化小图。
条长按 **0–100% 刻度线性映射**（9.77% 就填 9.77% 的槽），不按列内最大值归一化。

## 强制版式标准（DATABAR_LAYOUT）

**适用范围**：所有问卷/统计报告式数据条表格（跨列标题行 + 表头行 + 数据行 + 合计行）。
`dataBarTable`（整表生成）与 `dataBar`（给已有表格填列/单格）**默认都按本节执行**，
不允许因"沿用原表样式"而退化。唯一事实来源是
`scripts/extend/capabilities.py::DATABAR_LAYOUT`；别处出现第二份 `408` / `3.93` 视为缺陷。

### 标定依据

以 WPS 参考截图（1503×570）逐像素标定：表格 `x=67..1394`（宽 1327 px）、
`y=23..513`（高 490 px）、8 行、列边界 `67 / 730 / 916 / 1394`。
按 15.60 cm 表宽折算 `85.06 px/cm`，复刻结果（WPS→PDF→150 dpi PNG，按
`1327/921 = 1.4408` 归一化）与参考图的误差：

| 项目 | 参考 | 复刻（归一化后） | 误差 |
|---|---|---|---|
| 表宽 | 1327.0 px | 1327.0 px | 0.0 px |
| 表高 | 490.0 px | 489.9 px | 0.1 px（0.02%） |
| 列宽 1/2/3 | 663 / 186 / 478 px | 663.5 / 185.9 / 477.6 px | ≤0.5 px |
| 单行高 | 61.25 px | 61.23 px | 0.02 px |
| 文字中心偏移 | ≤1.5 px | ≤1.2 px | 居中达标 |

### 强制参数

| 项 | 值 | OOXML |
|---|---|---|
| 列宽（3 列） | 7.80 / 2.18 / 5.62 cm | `tblGrid` = 4422 / 1236 / 3186 twips，`tblW` = 8844 |
| 行高 | 408 twips（0.7196 cm） | 每行 `<w:trHeight w:val="408" w:hRule="exact"/>`，全表统一 |
| 单元格边距 | 左右 108、上下 0 twips | `tblCellMar` |
| 垂直对齐 | 居中 | 每格 `<w:vAlign w:val="center"/>` |
| 段落间距 | 段前 0、段后 0、单倍行距 | `<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>` |
| 表格布局 | 固定、居中 | `tblLayout=fixed`、`tblW=sum(grid)`、`jc=center` |
| 网格线 | 0.5 pt、六边 | `tblBorders` sz=4、色 `E0E0E0` |
| 底纹 | 标题行/表头行/合计行 | `shd fill=F5F5F5`（可覆盖） |
| 字号 | 10.5 pt；跨列标题 11.5 pt | 每个**文字 run** 都要有 `sz=21`（标题 `23`）+ `rFonts`，不许裸 run 继承 11 pt |
| 画布基线校正 | 下移 1.00 pt | 每个含 `w:drawing` 的 run 写 `<w:rPr><w:position w:val="-2"/></w:rPr>`（-2 半磅） |
| 列对齐 | 首列与数据条列左，中间列居中，跨列标题居中 | 每个单元格 `pPr` 都要有显式 `w:jc`，不许继承正文左对齐 |
| 数据条槽 | 3.93 × 0.34 cm | 蓝 `29A4FA` / 灰 `E3E4E6` |
| 表题段后 | 120 twips | 仅 `caption` 段落 |

多列时首列 7.80 cm、末列 5.62 cm 不变，中间数值列平分 2.18 cm
（`databar_widths(ncol)`）；不用 3 列等宽，也不用"按内容自适应"。

### 为什么垂直居中必须写成一整套约束

只写 `vAlign=center` 仍会偏：继承的段前/段后间距、`atLeast` 行高、单元格上下
内边距、含内联画布的行被 drawing 撑高，都会让文字偏离行的几何中心。
因此标准把 **`exact` 行高 + 上下边距 0 + 段落间距归零 + 单倍行距 + vAlign=center**
绑定成一个原子集合，由 `_apply_databar_layout()` 一次性写入；
`dataBar` 对已有表格先在**填条之前**执行它，再按 `spanTitle` 是否新增行修正行索引。

**单元格级约束到位后，还有 run 级两种残留偏移**（用 WPS→PDF 的文本/绘图
bbox 逐格测量，单位为 pt）：

| 内容 | 修复前相对行中心 | 修复后 | 原因 |
|---|---|---|---|
| 灰槽 / 蓝条 | −1.02（每张表每个数据行） | −0.03 ~ −0.01 | 内联画布**底边坐在基线**上，文字墨迹跨基线，画布必然偏上 |
| 已有表格的数字、文字 | +0.45（第三张表演示） | −0.13 | 裸 `<w:r><w:t>` 继承 `docDefaults` 的 11 pt / 主题字体，基线偏移 |
| 列内水平位置 | 全部继承左对齐 | 与整表生成一致 | 缺 `w:jc` |

画布偏移用 `w:position="-2"`（半磅，下移 1.00 pt）校正；实测备选方案
`distT` 无效、改 `wp:extent cy` 会连带把文字推偏 +0.30 pt、在画布内挪形状会被裁切。
文字偏移靠给每个 run 补 `rFonts` + `sz=21` + `szCs=21` 消除，同时按列补 `w:jc`。
修复后三张表 24 行 × 3 列逐格最大偏差 **0.13 pt**（≈0.27 px @150 dpi）。

`wrap_inline(..., position=...)` 提供该能力但**默认不改**，其他内联图形不受影响；
只有 `data_bar_run()` 传 `DATABAR_LAYOUT["bar_run_position"]`。

### 交付自检清单

生成后读 `word/document.xml`，逐项确认：

1. `tblGrid` 各 `gridCol` 与 `tblW` 之和一致（无 1 twip 误差）；
2. 每个 `tcW` 等于所跨列宽之和；
3. 所有 `trHeight` 均为 `408/exact`，且行数 = 标题行(可选) + 表头 + 数据 + 合计；
4. 每个 `tcPr/vAlign` 都是 `center`；
5. `tblCellMar` 为 `top=0 left=108 bottom=0 right=108`；
6. 单元格内每个 `pPr/spacing` 都是 `before=0 after=0 line=240 auto`，且每格有显式 `w:jc`；
7. 每个含 `w:drawing` 的 run 有 `w:position w:val="-2"`，文字 run 都有 `sz=21`（标题 `23`）与 `rFonts`；
8. 渲染后用红线法比对列边界与行高，表高误差 ≤0.1%、文字中心偏移 ≤2 px；
9. 用 PDF 文本/绘图 bbox 逐格比对内容中心与行中心，偏差 ≤0.15 pt；
10. 交付配置写 `{ "type": "dataBarLayout" }`（可加 `tableIndex`），机械拦截上述全部项目。

## 一键生成整表

```json
{ "source": "in.docx", "output": "out.docx",
  "operations": [
    { "op": "dataBarTable", "at": { "paragraphIndex": 0 },
      "caption": "表 1：青年对“十五五”发展蓝图了解程度分布统计表，数据来源：[问卷第 5 题]",
      "spanTitle": "青年对国家“十五五”发展蓝图（2026－2030）的了解程度",
      "columns": ["选项", "小计", "比例"],
      "rows": [["完全不了解", 13], ["听说过，不清楚内容", 34],
               ["了解一点（大概方向）", 41], ["比较了解（知道重点领域）", 32],
               ["非常了解（能说出核心要点）", 13]],
      "total": 133, "totalLabel": "本题有效填写人次" }
  ] }
```

`total` 省略时自动对 `valueColumn` 求和；每个占比与标签都由 `小计 / total` 推导，不写死数值。
`at` 用 `paragraphIndex` / `afterText` / `bookmark` 指向**占位段落**，表与表题插在它后面。

| 参数 | 默认 | 说明 |
|---|---|---|
| `columns` / `rows` | 必填 | 表头名 / 数据行（行内可为字符串或数字） |
| `caption` | 空 | 居中加粗表题段 |
| `spanTitle` | 空 | 跨列合并的标题行 |
| `total` | 自动求和 | 分母；`totalLabel` 非空时追加合计行 |
| `valueColumn` | `1` | 取哪一列的数值算占比 |
| `barColumn` | `-1` | 数据条所在列，负数从末尾数 |
| `widths` | 见上节 | 各列宽（cm），必须与列数等长；覆盖强制标准 |
| `barWidth` / `barHeight` | `3.93` / `0.34` | 槽宽 / 槽高（cm） |
| `fill` / `track` | `29A4FA` / `E3E4E6` | 蓝色前景 / 灰色底槽 |
| `headerShade` / `borderColor` | `F5F5F5` / `E0E0E0` | 表头与合计行底纹 / 网格线 |
| `numFmt` | `%.2f%%` | 数字标签格式（Python 百分号格式） |
| `font` / `size` | `宋体` / `21` | 字号为半磅（21 = 10.5pt） |

列头与数据行沿用「首列与数据条列左对齐、其余居中」。
几何、字号、配色、行高全部取自上一节的强制标准（对 WPS 样表逐像素标定），
要换风格只覆盖对应参数，不改代码、不改网格。

## 给已有表格填数据条

```json
{ "op": "dataBar", "at": { "tableIndex": 0, "column": 2 },
  "headerRows": 1, "rows": [1,2,3,4,5], "valueColumn": 1, "total": 133 }
```

- `at.tableIndex` 顶层表格序号（0 基，可为负）；`at.column` 目标列。
- `rows` 省略时自动取 `headerRows` 之后所有行；`valueColumn` 列读数值、`total` 作分母。
- 也可直接给 `values: [9.77, 25.56, ...]`；`max` 默认 `100`，改 `max` 即改条长刻度。
- 单格模式：`at` 带 `row`（+ `column`）或 `cellText`，另给 `value`。
- `label: false` 只留条不出数字；`fill` / `track` / `width` / `height` / `size` 同整表参数。
- 该 op **替换**目标单元格的段落内容，一次运行即可，别重复执行。
- **`layout`（默认 `standard`）**：填条前先对整张表执行强制版式标准——
  重建 `tblGrid` / `tcW`、统一 `408/exact` 行高、`vAlign=center`、单元格边距、
  段落间距、表头与合计行底纹。原表是等宽列、自动行高、带继承段距，
  一律重约束到标准网格，避免列边界与内容偏移。
  `layout: "keep"` 只统一行高，保留原表几何（仅在明确要保留原版式时使用）。
- `spanTitle`（可选）：表格首行不是跨列标题行时补一行标准标题行；
  `rows` 索引会自动 +1，无需手工改行号。
- `widths` / `borderColor` / `headerShade` / `font` 覆盖对应标准值，
  `widths` 给的是 cm 数组且必须与列数等长。

## 边界

- 画布内的形状是分组对象：选中时先选中整条画布，再进入组内可逐个编辑形状。
  这与 Excel 条件格式数据条不同——后者不是可编辑对象，本方案是。
- 画布是 `wp:inline`，条与数字在同一段落；列宽小于 `barWidth + 数字宽` 时数字会折行，
  先加宽该列或缩小 `barWidth`。
- 数值列读的是单元格**文本**，含千分位逗号或单位时需先清洗，或改用 `values` 直接给数。
- 只处理 `w:body` 下的顶层表格；嵌套表格用 `nestedTable` op 建好后再按 `cellText` 定位。
