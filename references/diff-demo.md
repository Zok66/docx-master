# diff 演示文档（代码改动可视化）

把一份代码变更渲染成可直接演示的 Word 文档：删除行红底、新增行绿底、未改动行浅灰底、文件头灰底。一份配置、一条命令。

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

参数：`--out`（覆盖输出路径）、`--font-size`（代码字号，默认 9）、`--title`（优先于 JSON 的 `title`）、`--no-line-numbers`（关掉新旧行号两列）、`--include <glob>` / `--exclude <glob>`（按文件路径过滤，可重复）、`--dry-run`（透传 `apply`，不落盘）、`--emit-config`（产出 apply 配置后退出）。

> **标题优先级**：`--title` > JSON `title` > 默认「代码改动演示」。JSON 里的 `title` 只有在没有 `--title` 时才生效。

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
| `hunks[].status` | 否 | `modified`（默认）/ `added` / `deleted` / `renamed` / `binary`；`--from-diff` 从 `new file mode` / `deleted file mode` / `rename from` / `Binary files` 自动识别 |
| `hunks[].oldFile` | 否 | 重命名的原路径；配合 `status: "renamed"` 时文件头显示 `旧名 → 新名` |
| `hunks[].oldStart` / `newStart` | 否 | 行号列的种子值，等价于 `@@` 头里的两个起始行号；缺省则该 hunk 不显示行号 |
| `hunks[].metaOnly` | 否 | 该 hunk 只有文件级变更、没有代码行。`status: "binary"` 时自动为 `true`；纯 `chmod` / 纯重命名需显式写 `true`，否则报 `has no lines` |
| `hunks[].modeChanged` | 否 | 权限位变更（`old mode` / `new mode`），文件头显示 `权限` |
| `lead` / `title` / `fontSize` | 否 | 导语、标题、代码字号 |

**行种类**：`del` 红底、`ins` 绿底、`ctx` 浅灰底、`elide` 居中浅灰「⋯ 省略 N 行 ⋯」，且该 hunk 的文件头自动追加 `· 节选`。**没有白底裸行** —— 详见下方硬性规范。

**文件级状态**：`--from-diff` 会保留纯元数据变更（重命名不改内容、`chmod`、二进制替换），这类文件没有代码行，只渲染一行文件头（`重命名  old.py → new.py` / `权限  run.sh` / `二进制  logo.png`），且不显示增删统计。**它们不会被静默丢弃** —— 整份 patch 都是元数据变更时也能出文档。

**行号**：`--from-diff` 从 `@@ -a,b +c,d @@` 取起始行号，渲染成两列（旧 | 新）。`del` 只推进旧行号、`ins` 只推进新行号、`ctx` 双推；`elide` 按上下文行推进两侧。手写 JSON 若不给 `oldStart`/`newStart`，则退回单字符 gutter（`-` / `+` / 空格），不会编造行号。

## 内置样式与配色

脚本固定 10 个样式，不接受主题覆盖（要换配色请用 `--emit-config` 取配置后改）：

| styleId | 用途 | 底纹 | 字色 |
|---|---|---|---|
| `DocTitle` | 标题 | — | `1F2328` 18pt 粗 |
| `DocLead` | 导语 | — | `57606A` 10pt |
| `DiffFileHead` | 文件头 | `DDE2E8` | 标签 `3D4451` 粗 · 文件名 `0B4A8C` · `+N` `057A55` · `−M` `B42318` |
| `DiffDel` | 删除行 | `FDE8E8` | `B42318` |
| `DiffIns` | 新增行 | `E6F4EA` | `057A55` |
| `DiffCtx` | 上下文行 | `EEF1F4` | `24292F` |
| `DiffElide` | 省略行 | `E8ECF0` | `6E7781` 居中 |
| `Gap` | hunk 间隔 | — | 6pt 空段 |
| `SummaryTableHead` | 汇总表头 | 表格边框 | `3D4451` 粗 |
| `SummaryTableText` | 汇总表正文 | 表格边框 | `24292F` |

文件头是唯一含三种语义色的一行，各段独立成 run：**文件名深蓝**读作变更主体，**`+N` 绿**读作增长，**`−M` 红**读作丢失。整行单色会把统计数字降级成没人看的灰注释；三色与下方红/绿代码带同源，读者不必回头找定义。

代码行统一 `Consolas` / `微软雅黑` 9pt；标题与导语用 `Segoe UI` 正文字体，避免中英混排时字重不齐。

> `SummaryTableHead` / `SummaryTableText` **刻意不叫 `Diff*`**：`tests/run.mjs` 第 6 段把所有 `Diff*` 样式当成代码行，强制要求 `exact` 行距与全覆盖底纹。表格是文档结构而非 diff 色带，命名上区分开，契约才不会互相打架。

## 改动汇总表

导语下方固定插一张三线表，让读者先看到改动的形状再读代码：

| 文件 | 状态 | 新增 | 删除 |
|---|---|---|---|
| `UserService.java` | 编辑 | +13 | −6 |
| `LoginServlet.java` | 编辑 · 节选 | +6 | −1 |

状态列取自 `hunks[].status`，纯元数据文件的增删列显示 `—`。表格数据与正文渲染同源（都读同一个 hunk 数组），`--include` / `--exclude` 过滤后表格与导语同步收窄，不会出现「表里列了但正文没有」。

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

### 底纹必须全覆盖：代码行不存在「白底裸行」

红／绿／灰三色带就是 diff 的语义本身，**任何一行代码都必须落在色带里**：

| 行 | 底纹 | 语义 |
|---|---|---|
| 文件头 `DiffFileHead` | `DDE2E8` | 分隔 + 文件身份 |
| 删除行 `DiffDel` | `FDE8E8` | 改前 |
| 新增行 `DiffIns` | `E6F4EA` | 改后 |
| 上下文行 `DiffCtx` | `EEF1F4` | 未改动 |

白底上下文行是**错误**的：它与分页空白、被折叠的截断无从区分，读者会把这行读成「此处省略」而非「这行没改」，于是整份 diff 的增删对应关系断裂。`DiffCtx` 曾因未设 `shading` 而在成品里露出白底，致 `public User login(...)` 这类关键签名行看起来像被挖空。

`tests/run.mjs` 第 6 段对此设了守卫：每个 `Diff*` 样式若缺 `shading.fill` 或不是 6 位 hex，测试直接报红。

`diff_demo.js` 已把本规范写死为默认值（`lineSpacing: size × 1.45 + "pt"`，无开关可关）。手写 apply 配置时须自行遵守；需要偏离必须先说明理由。

## 四个实测过的坑（脚本已内建，手写配置时必须自己处理）

**1｜行距会被文档网格乘算，必须用固定值**

脚手架模板带 `<w:docGrid w:type="lines" w:linePitch="312"/>`（网格行高 15.6pt）。倍数行距（`lineSpacing: 1.3`，即 `w:lineRule="auto"`）是按**网格**而非字体解析的：

```
1.3 × 15.6pt = 20.3pt      渲染实测 20.5pt（9pt 字，2.28 倍，波形松散）
```

`exact` 行距不受网格吸附，所以脚本写 `"13.1pt"`（= 字号 × 1.45）。实测色带高度从 42.7px 降到 27.5px（150dpi），压缩 35%。**把 1.3 改成 1.0 没用**，仍是 15.6pt。

**2｜上下文行必须与标记列对齐**

`-` / `+` 占一列，`ctx` 行若不补占位，文字比邻行左移整一列。像素测量：文字起点 x=271（ctx）vs x=282（`-` 行），差 10.3px = 一个字符步进。

- **行号模式**（默认，`--from-diff`）：两列行号右对齐 + 标记列，`ctx` 用两个空格占标记位，前缀总宽 `2w+3`（w = 行号位数），三类行左缘天然对齐。
- **无行号模式**（`--no-line-numbers`，或手写 JSON 未给 `oldStart`）：`ctx` 前置 1 个空格作 gutter，残余 3px 为字形侧边距差异。

**3｜行首缩进必须作为真实空格保留**

Python / YAML diff 的缩进承载语义。引擎写 `w:t` 时带 `xml:space="preserve"`，前导空格会被保留——前提是文本在进入配置前没有被 trim。从截图转录时尤其容易手滑。

**4｜折叠 diff 的统计与可见行数可以不一致，但必须声明**

截图常见 `+59 −7` 却只展示 10 行。直接照抄统计会让文档自相矛盾；用 `elide` 标注后，文件头带 `· 节选`、正文有「省略 N 行」，读者才能对上账。

## 边界

- **不做 diff 语义分析**：不计算 hunk、不识别语言、不做语法高亮（等宽单色即可读；多色高亮需要 `run` 级 `color` 逐段拆，收益不抵复杂度）。
- **不做圆角卡片 / 表格容器**：段落 `w:shd` 铺满文本列宽且跨页折行连续，这是选它而非表格单元格底纹的原因；圆角需画布级形状，属 PRO 且会脱离文本流。
- **不做图片公告板**（截图贴图）：那只是插图，不提供可选文本。
- **`--include` / `--exclude` 的 `*` 跨目录**：`--exclude "*lock*"` 会命中 `sub/dir/package-lock.json`。这是刻意的——评审时想排除的正是这类散落在各层的生成物。过滤后无文件可渲染时直接报错并列出 diff 里的文件名，不产出空文档。
- **纯元数据文件没有代码行**：重命名不改内容、`chmod`、二进制替换只渲染一行文件头。二进制文件的**具体内容差异**不展示（需要二进制 diff 工具）。
- `defaultLead` 里的字体与配色不外露，改配色走 `--emit-config`。
- 输出仍是普通 docx，交付前照常跑 `validate` / `verify` / `python pro/scripts/validate.py`。
