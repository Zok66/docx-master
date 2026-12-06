# Hard rules（完整版）

`SKILL.md` 的 `## Hard rules` 只保留不可让渡的骨架；本文是全部规则的展开处，按**症状**分组，出问题先在这里定位。引擎代劳的那部分（命名空间修复、`settings` 幂等、`docProps` 刷新、样式名预检、restyle 语义）不在此列 → [engine-behavior.md](engine-behavior.md)。

## 1｜不可变性与定位

- **`Original file is never modified`** —— 每次 CLI 都写新副本，校验通过才保留。校验是 **baseline-diff** 语义：只有本次运行**新引入**的错误才致命，源文档自带的既存问题不阻断（[standardize.md §Validation behavior](standardize.md#validation-behavior)）。
- **段落索引 1-based**，与 `overview` 骨架里的 `#NNN` 一致。**`Layout-table paragraphs are indexed`**；数据表单元格不在全局索引里 —— 布局表单元格用全局 `#NNN`，数据表用 `cell` 定位器（可带 `paragraph: K` / `to: M`），`set-run` 的 `RunLocator` 同样接受 cell 坐标（[edit.md 定位器表](edit.md#locators-at)）。
- **所有 `edits[]` 定位器按 pre-edits 状态解析** —— 提交时 `overview` 给出的 `#NNN` 就是基准，与中间插入/删除无关；已解析的 Element 引用在其后所有变更中持续有效。
- **`Paths resolve against CWD`** —— 若中途可能切换工作目录，一律写绝对路径。

## 2｜字段与书签

- 域代码（`STYLEREF` / `TOC` / `REF` / `DATE` / …）原样保留，域内不可编辑。TOC 正文不会重新生成 —— 交付时告知用户右键 **Update Field**。
- **书签 `has to exist before anything names it`**。三扇门创建：Block 的 `anchor`（本次产出内容，已预扫描，前向引用可用）、`format` 的 `anchor`（磁盘上已有段落）、`extend` 的 `bookmark` op（任意段落或 `from`/`to` 区间）。接线方式：`refTo` → REF、`{ "link": "#name" }` → 页内跳转、`extend field` → `PAGEREF` / `TOC \b name`；`display: "number"` 要求目标是自动编号项，否则只能 `"full"`（[cross-references.md](cross-references.md#creating-an-anchor--the-three-doors)）。
- `_Toc*` / `_Ref*` / `_GoBack` 是 **`Word's, not yours`** —— Word 更新域时写入。TOC 域按设计初始为空（[toc_field](extend.md)），可点击目录背后的 `_Toc*` + PAGEREF + HYPERLINK 三元组只在 Word 重算后出现。**永不引用、永不手改**；`_Toc*` 指向的书签已消失即为缺陷 —— `inspect_bookmarks` 与 `refsResolve` 正是抓这个。

## 3｜顺序与陷阱

- 编辑拦截：编辑阶段拒绝落在既有修订 / 复杂域 / SDT 内的段落 —— 先跑 `inspect_blockers`。由此得出的顺序规则：**SDT 必须 inserted LAST** —— 所有 `edits[]` 先跑，再 `extend` / 原始片段。SDT 若先落，会静默挡住其后所有指向其内部段落的编辑。
- **多步链一律走 `pipeline`，不手搓**（原文规则：Multi-step chains go through `pipeline`）。凭记忆分别执行 `apply` / `extend` 是旧中间产物被交付的典型路径：改了配置**源**却忘了重新生成 JSON，写入器就用上一版配置重写，而所有校验器都报 PASS。
- **`mergeRuns` renumbers runs** —— 它是唯一在设计决策之前改动源 DOM 的前置步骤，所以按碎片原文写的 `set-run` 定位器会整体移位。需要它时**用它代替**手写 `runIndex`，不要并用。幂等。

## 4｜校验与交付

- **交付前 run the PRO validator** —— `python pro/scripts/validate.py out.docx`，查 XSD + OPC 图；`validate.js` 只做 Node schema 一遍。非零退出 = 未完成。这是半个门，另一半是 `verify`。
- **XSD 校验不触网** —— 内置 schema 在 `no_network=True` 下编译；改过 `pro/schemas/` 后 `python pro/scripts/schema_selfcheck.py` 必须退出 0（[pro-toolchain.md §8](pro-toolchain.md)）。
- **`Schema-valid is not delivery-ready`** —— 结构合法只回答「文件是否成形」，不回答「是否符合用户所托」。断言要在写配置**之前**写好：把需求机械化，这是 schema 检查永远看不见的那类缺陷的唯一防线。
