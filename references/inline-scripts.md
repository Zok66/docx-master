# 角标：上标与下标

「角标」是标在文字右角边、字号更小、基线偏移的文字。只有两个方向，但用途完全不同——**同一个 XML 元素（`w:vertAlign`），语义由上下文决定**。选错方向的文档不会报错，只会看起来不专业。

## 1 分类与用途

| 方向 | `w:vertAlign` | 典型用途 | 例子 |
|---|---|---|---|
| **上标** | `superscript` | 参考文献引用标号 | 研究表明…`[5]` |
| | | 脚注 / 尾注编号 | 正文…`①` `*` `†` |
| | | 幂次、科学计数法 | `x²`、`10⁻¹⁸` |
| | | 单位中的指数 | `m²`、`cm³`、`s⁻¹` |
| | | 温度单位 | `°C` 的 `°`（严格说是度符号，非上标） |
| | | 商标 / 版权 / 注册商标 | `™` `©` `®` |
| | | 序数后缀（西文） | `1ˢᵗ`、`2ⁿᵈ`（风格指南不推荐） |
| | | 核素质量数、电荷 | `¹⁴C`、`Ca²⁺` |
| **下标** | `subscript` | 化学式原子个数 | `H₂O`、`H₂SO₄`、`CO₂` |
| | | 变量 / 序列索引 | `xᵢ`、`a₁`、`yⱼ` |
| | | 对数底 | `log₂`、`log₁₀` |
| | | 同位素 / 核素原子序数 | `₆C` |
| | | 矩阵元素、张量指标 | `aᵢⱼ` |

**上下标可同时出现在同一基字符上**（核素记法 `²³⁵₉₂U`），但 Word 的 `vertAlign` 一个 run 只能取一个值，必须拆成两个 run 分别设置。

## 2 决策表：该不该用

拿到一段文字，按顺序问：

| 问题 | 是 | 否 |
|---|---|---|
| 是参考文献引用标号吗？ | 上标 + `[n]` 方括号，见 §3 位置规则 | 下一问 |
| 是脚注 / 注释编号吗？ | 上标，符号用 `①②③` 或 `*†‡`，**每页重编** | 下一问 |
| 是化学式的原子个数吗？ | 下标 | 下一问 |
| 是幂次 / 单位指数吗？ | 上标 | 下一问 |
| 是变量索引 / 对数底吗？ | 下标 | 下一问 |
| 是商标符号 ™®© 吗？ | 上标（部分字体已内置为单字符，优先用字符本身） | 下一问 |
| 只是「看起来小一号的字」？ | **不用角标**——那是字号问题，用 `size` | 不用角标 |

**反例（常见误用）**：

- 把整个编号 `1.` `2.` 做成上标当列表标记 → 列表用 `numbering`，角标不是编号机制
- 把英文序数 `1st` 的 `st` 做上标 → 主流风格指南要求写 `1st` 正体
- 用上标实现「上标式脚注」却忘了脚注本体 → 只有标号没有注释，是缺陷
- 中文正文里用上标表示强调 → 用加粗或着重号

## 3 GB/T 7714 顺序编码制：标号位置

国内学术论文的主流是**顺序编码制**：正文里上标 `[n]`，文末按引用先后列参考文献表。位置规则比格式更容易错：

| 情形 | 标号位置 |
|---|---|
| 引用整句 / 整段 | 句末标点**之后**，右上角 |
| 引用句中某个词、数据、概念 | 该词后、标点**之前** |
| 直接引语（带引号） | 后引号**之后**，其他标点之前 |
| 同一处引用多篇 | 方括号内逗号分隔：`[2,3]`；连续序号用短横：`[5-7]` |
| 同一文献多次引用 | 始终用**首次**出现的序号，页码标在方括号**之外**：`[5]32` |
| 标号本身作句子成分 | 可与正文同大小，不作上标（少见，需显式说明） |

方括号用**半角** `[ ]`，不是全角 `［ ］`。序号内不空格：`[5]` 而非 `[ 5 ]`。

`--preset cite` 匹配的正是这套形态：`[1]`、`[1,2]`、`[5-7]`、`[1，2]`（容忍中文逗号）。

## 4 Unicode 假角标：最容易踩的坑

从 PDF、网页、微信复制来的文本常带**预组合上标字符**：`²`（U+00B2）、`³`、`¹`、`⁰`、`₀`、`₂`、`ⁿ`。它们长得像角标，但只是普通字符：

| | 真角标（`vertAlign`） | Unicode 字符（`²`） |
|---|---|---|
| 字号随正文变化 | 是（约 65% 自动缩放） | **否**，绝对大小不变 |
| 搜索 `m2` 能否命中 `m²` | 能（底层文本是 `2`） | **不能**（字符是 U+00B2） |
| 改字体 / 字号是否跟随 | 是 | 是（但比例失真） |
| 复制到纯文本环境 | 丢失格式，变 `m2` | 保留 `m²` |
| 适合场景 | 正式文档、论文、公文 | 纯文本、Markdown、聊天 |

**判据**：`find_text` 搜不到你在页面上看到的数字 → 它是 Unicode 字符，不是真角标。

```bash
# 一次性把全文假角标换成真角标（方向由字符本身决定：² → 上标，₂ → 下标）
node scripts/set_script.js in.docx --normalize-unicode

# 报告里有几个假角标但不动它（只提示）
node scripts/set_script.js in.docx --preset cite --to superscript --dry-run
```

## 5 字号与基线：两种实现，别混用

| 方式 | XML | 行为 | 何时用 |
|---|---|---|---|
| `vertAlign` | `<w:vertAlign w:val="superscript"/>` | 渲染器自动缩放（Word 约 65%）并上移 | **默认选择**——语义正确，Word「上标」按钮识别的就是它 |
| `position` | `<w:position w:val="12"/>`（半磅） | 只移基线，**不缩放** | 需要精确控制位移时（如与 PDF 逐像素对齐）；必须同时设 `size` |

`apply` 的 `runFormat` 两者都支持：`vertAlign: "superscript"` / `position: "6pt"`。

**PDF 重建场景的实测数据**：原稿正文 14pt、引用标号 6.95pt（≈50%）。用 `vertAlign` + 显式 `size: 10.5pt` 渲染后得 6.85pt，与 6.95pt 相差 0.1pt——`10.5 × 0.65 ≈ 6.8`。若只写 `vertAlign` 不写 `size`，得到 9.1pt，偏大 30%。所以：

```bash
node scripts/set_script.js in.docx --preset cite --to superscript --size 10.5
```

不需要精确匹配时省略 `--size`，让渲染器按 65% 处理即可。

## 6 工具路径

| 任务 | 命令 |
|---|---|
| 已有正文标号批量转上标 | `set_script.js in.docx --preset cite --to superscript` |
| 化学式下标 | `set_script.js in.docx --pattern "(?<=H)\d+" --to subscript` |
| 幂次 / 单位指数 | `set_script.js in.docx --pattern "(?<=[0-9a-zA-Z])\d+" --to superscript` |
| 撤销错误上标 | `set_script.js in.docx --preset cite --to baseline` |
| 假角标归一 | `set_script.js in.docx --normalize-unicode` |
| 只处理某一段 | 加 `--paragraph N` |
| 新建内容时就带上标 | `apply` 的 `{ "text": "[5]", "format": { "vertAlign": "superscript" } }` |
| 改已有某个 run | `apply` 的 `set-run` + `format.vertAlign` |
| 审计：哪些该上标却没上标 | `find_text.js in.docx "\[\d+\]" --regex --script none` |
| 交付断言 | `verify.json` → `superscriptCount` / `subscriptCount` / `scriptText` |
| 目视核对 | `inspect_runs.js in.docx <段号>`，看 `rPr={ vertAlign=superscript }` |

**审计结果怎么读**：`--script none` 会把文末参考文献表的条目编号一并列出——那些 `[1]` `[2]` 是正文大小的序号，**本来就不该上标**。看 `ch=` 列：`ch=0`（行首）的是参考文献条目，会带 `line-start — 参考文献条目？不必上标` 标注；真正要修的是夹在句中的那些（`ch` 非 0）。只想看正文时加 `--range 1-N`（N = 参考文献标题所在段号）。

**接进 pipeline**：`set_script` 不是 `apply` 的内置步骤，用 `run` 串在 apply 与 validate 之间。输入永不修改，`--out` 必须给新路径：

```json
{ "steps": [
  { "apply": "cfg.json", "out": "build/a.docx" },
  { "run": "node scripts/set_script.js build/a.docx --preset cite --to superscript --out build/b.docx" },
  { "validate": "build/b.docx" }
] }
```

### verify 断言示例

```json
{ "assert": [
  { "type": "scriptText", "text": "[5]", "script": "superscript", "eq": 1 },
  { "type": "superscriptCount", "min": 7 },
  { "type": "subscriptCount", "eq": 0, "scope": "body" }
] }
```

- `scriptText` — 名字比数数稳：一个 `[5]` 在干净文档里是 1 个 run，在碎片化文档里被切分后可能是 3 个。
- `superscriptCount` — 按 **run** 计数，不是字符数。用 `min` 断言"至少 N 处"，别用 `eq`。
- `scope` — `body`（默认 all）· `header` · `footer`。

## 7 陷阱清单

1. **跨 run 匹配**：`[5]` 被 Word 拆成 `[` `5` `]` 三个 run 是常态。`set_script` 逐 run 切分并保留两侧格式；`replace_text` 会把整段并进首 run（格式被冲掉），**不要用 replace_text 改角标**。
2. **`w:vertAlign` 元素顺序**：`rPr` 子元素有固定顺序，`vertAlign` 必须在 `fitText` 之后、`rtl` 之前。顺序错了 Word 直接丢弃该元素——手写 XML 时最容易翻车。
3. **`styles[]` 里的 `vertAlign`**：这是**字符样式**用法，作用于整个样式绑定的 run；不要用它给正文样式设上标（会全篇上标）。
4. **脚注编号不要手打上标**：脚注用 `extend` 的 `{"op": "footnote"}` 生成真脚注，Word 自动编号并上标。手打 `[1]` 只是长得像脚注。
5. **`[n]` 与 `①` 不能混用**：同一文档只用一种。参考文献用 `[n]`，注释用 `①`，两者体系不同。
6. **`--pattern` 过宽会误伤**：`\d+` 会把「2026 年」「71.73%」一起标成上标。用上下文锚定：`(?<=文献)\[\d+\]`、`(?<=m)\d+`。先 `--dry-run` 看命中数。
7. **PDF 转 docx 时角标必丢**：文本提取按行合并 span，字号与基线信息一并丢失。重建时必须按 span 判断（字号 < 主字号 × 0.75 且基线抬升 > 0.8pt），不能按行。
