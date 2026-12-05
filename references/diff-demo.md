# diff 演示文档（代码改动可视化）

把一份代码变更渲染成可直接演示的 Word 文档：删除行红底、新增行绿底、未改动行白底、文件头灰底。一份配置、一条命令。

**何时用它**：用户给出代码 diff（截图、`git diff` 输出、PR 变更）并要求「做成文档 / 演示 / 给不懂代码的人看」；或需要展示"改了什么"的评审材料。**不适用**于生成普通正文（走 `apply`），也不是变更日志生成器——它只渲染给定的行，不做摘要。

## 快速调用

```bash
# 1) 结构化输入（推荐：可控，适合手写或从截图转录）
node scripts/diff_demo.js demo.json

# 2) 直接吃 git diff —— 全仓库、单文件、或管道皆可
git diff HEAD~1 > p.patch && node scripts/diff_demo.js --from-diff p.patch --out 演示.docx
git diff | node scripts/diff_demo.js --from-diff - --out 演示.docx

# 3) 只要配置，自己再调参 / 走 pipeline
node scripts/diff_demo.js demo.json --emit-config demo.config.json
```

参数：`--out`（覆盖输出路径）、`--font-size`（代码字号，默认 9）、`--title`、`--dry-run`（透传 `apply`，不落盘）、`--emit-config`（产出 apply 配置后退出）。

脚本产出的是**普通 apply 配置**，因此仍受完整交付门约束：`diff_demo` 只负责「把 diff 描述翻译成配置并调用 apply」，`validate` / `verify` / PRO 校验一步都不能省。

## 输入格式

`text` 是**源码原行**——不含 diff 标记、不含 gutter 占位，缩进原样保留。标记（`-` / `+`）与上下文占位由脚本补。

```json
{
  "output": "out.docx",
  "title": "代码改动演示",
  "lead": "可选，覆盖默认导语",
  "file": "extend.py",
  "fontSize": 9,
  "hunks": [
    {
      "file": "extend.py",
      "stat": "+6  −2",
      "lines": [
        ["del", "        dropdown=spec.get(\"dropdown\"))"],
        ["ins", "        dropdown=spec.get(\"dropdown\"),"],
        ["ctx", "        nodes = insert_fragment(anchor, frag)"],
        ["elide", 49]
      ]
    }
  ]
}
```

| 字段 | 必需 | 说明 |
|---|---|---|
| `output` | 是（或用 `--out`） | 输出 docx 路径，相对路径按输入文件所在目录解析 |
| `hunks[]` | 是 | 一个 hunk = 一个文件头 + 一段连续行；多个 hunk 之间自动插间隔段 |
| `hunks[].file` | 否 | 缺省回落到顶层 `file`，仅取 basename 显示 |
| `hunks[].stat` | 否 | 显示在文件头右侧；缺省按可见行自动统计 `+N  −M`。`--from-diff` 亦按可见行算，**不采信 hunk 头的 `-a,b +c,d`**——那是每侧总行数（`@@ -118,2 +118,3 @@` 曾因此输出 `+3 −2`，真值是 `+2 −1`） |
| `lines[]` | 是 | `["del"\|"ins"\|"ctx", text]` 或 `{t, text}`；`["elide", N]` 或 `{elide: N}` |
| `lead` / `title` / `fontSize` | 否 | 导语、标题、代码字号 |

**行种类**：`del` 红底、`ins` 绿底、`ctx` 白底（脚本前置 1 个空格作为 gutter）、`elide` 居中浅灰「⋯ 省略 N 行 ⋯」，且该 hunk 的文件头自动追加 `· 节选`。

## 内置样式与配色

脚本固定 8 个样式，不接受主题覆盖（要换配色请用 `--emit-config` 取配置后改）：

| styleId | 用途 | 底纹 | 字色 |
|---|---|---|---|
| `DocTitle` | 标题 | — | `1F2328` 18pt 粗 |
| `DocLead` | 导语 | — | `57606A` 10pt |
| `DiffFileHead` | 文件头 | `F2F3F5` | `3D4451` 粗 |
| `DiffDel` | 删除行 | `FDE8E8` | `B42318` |
| `DiffIns` | 新增行 | `E6F4EA` | `057A55` |
| `DiffCtx` | 上下文行 | — | `24292F` |
| `DiffElide` | 省略行 | `F6F8FA` | `6E7781` 居中 |
| `Gap` | hunk 间隔 | — | 6pt 空段 |

代码行统一 `Consolas` / `微软雅黑` 9pt；标题与导语用 `Segoe UI` 正文字体，避免中英混排时字重不齐。

## 硬性规范：代码 diff 演示的行距必须紧凑（不可协商）

**这不是风格偏好，是本需求类型的技术要求。** 代码改动演示的价值在于「一屏内看到整段改动的形状」——行与行是同一条 diff 的连续上下文，行距一旦发散，读者需要靠视线逐行追踪才能对应增删关系，比对成本直接翻倍。因此：

| 项 | 规定值 | 说明 |
|---|---|---|
| 行距模式 | **`exact` 固定值** | 即 `w:lineRule="exact"`；**禁止**使用倍数（`auto`）与最小值（`atLeast`） |
| 行距数值 | **字号 × 1.45** | 9pt 字 → `13.1pt`；11pt → `16pt`；12pt → `17.4pt` |
| 段前 / 段后 | `0` / `0` | 相邻代码行必须零间距，底纹才能连续无白缝 |
| 验收阈值 | 单行色带 ≤ 字号 × 1.6 pt | @150dpi 换算 px = `pt / 72 × 150`；9pt 字上限 ≈ 30px |

**达标与不达标的实测对照**（9pt，150dpi 渲染，同一份内容）：

```
不合格  倍数 1.3  → w:line="312" auto → 1.3 × 15.6pt = 20.3pt  实测色带 42.7px
合格    exact 13.1pt → 13.1pt 精确命中                        实测色带 27.5px
```

不达标时**不要微调倍数**：`1.3` 改 `1.0` 仍是 15.6pt（网格行高），依旧偏松。倍数与网格是乘法关系，唯一出路是切到固定值。

**适配非默认网格**：本规范按脚手架默认 `docGrid linePitch="312"`（15.6pt）校准。若目标文档的网格不同（`linePitch` 876twips = 43.8pt 等），固定值仍然免疫吸附，沿用「字号 × 1.45」不受影响；**但绝不能因为网格变了就退回倍数行距**。

代码行样式（`DiffDel` / `DiffIns` / `DiffCtx` / `DiffFileHead`）**全部**适用本规范，包括文件头行——否则灰底与首条代码行之间会出现一道宽缝。标题与导语不受限（单行文本，网格影响可忽略）。

`diff_demo.js` 已把本规范写死为默认值（`lineSpacing: size × 1.45 + "pt"`，无开关可关）。手写 apply 配置时须自行遵守；需要偏离必须先说明理由。

## 四个实测过的坑（脚本已内建，手写配置时必须自己处理）

**1｜行距会被文档网格乘算，必须用固定值**

脚手架模板带 `<w:docGrid w:type="lines" w:linePitch="312"/>`（网格行高 15.6pt）。倍数行距（`lineSpacing: 1.3`，即 `w:lineRule="auto"`）是按**网格**而非字体解析的：

```
1.3 × 15.6pt = 20.3pt      渲染实测 20.5pt（9pt 字，2.28 倍，波形松散）
```

`exact` 行距不受网格吸附，所以脚本写 `"13.1pt"`（= 字号 × 1.45）。实测色带高度从 42.7px 降到 27.5px（150dpi），压缩 35%。**把 1.3 改成 1.0 没用**，仍是 15.6pt。

**2｜上下文行必须补 1 字符 gutter**

`-` / `+` 占一列，`ctx` 行若不补空格，文字比邻行左移整一列。像素测量：文字起点 x=271（ctx）vs x=282（`-` 行），差 10.3px = 一个字符步进。脚本给 `ctx` 前置 1 空格后，差值降到 3px（纯字形侧边距差异）。

**3｜行首缩进必须作为真实空格保留**

Python / YAML diff 的缩进承载语义。引擎写 `w:t` 时带 `xml:space="preserve"`，前导空格会被保留——前提是文本在进入配置前没有被 trim。从截图转录时尤其容易手滑。

**4｜折叠 diff 的统计与可见行数可以不一致，但必须声明**

截图常见 `+59 −7` 却只展示 10 行。直接照抄统计会让文档自相矛盾；用 `elide` 标注后，文件头带 `· 节选`、正文有「省略 N 行」，读者才能对上账。

## 边界

- **不做 diff 语义分析**：不计算 hunk、不识别语言、不做语法高亮（等宽单色即可读；多色高亮需要 `run` 级 `color` 逐段拆，收益不抵复杂度）。
- **不做圆角卡片 / 表格容器**：段落 `w:shd` 铺满文本列宽且跨页折行连续，这是选它而非表格单元格底纹的原因；圆角需画布级形状，属 PRO 且会脱离文本流。
- **不做图片公告板**（截图贴图）：那只是插图，不提供可选文本。
- `defaultLead` 里的字体与配色不外露，改配色走 `--emit-config`。
- 输出仍是普通 docx，交付前照常跑 `validate` / `verify` / `python pro/scripts/validate.py`。
