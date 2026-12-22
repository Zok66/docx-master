---
name: docx-master
description: "读取、修改、生成 Word 文档（.docx / .dotx）：识别并规范化已有排版、套用模板、插入表格与图片、查找替换、设置页眉页脚与页码、处理批注与修订、题注与交叉引用、目录索引、批量邮件合并、交付前自检；也支持旧版 .doc 转换与渲染成图核对。适用于日常办公、论文、实验报告。支持 16 类原生图表（柱/条/饼/环/雷达/折线/面积/散点/气泡/股价/复合饼/三维族，含组合图与趋势线，双击可改数）与表内数据条（dataBar / dataBarTable，可编辑形状）；水印、图形、OLE、SmartArt 需 pro 分支。不用于 PDF、电子表格、纯文本或 Markdown 源（除非要输出 docx）。English: Word docx report contract resume thesis tracked changes header footer page number TOC"
---

# docx-master

Mutates Word (.docx / .dotx) OOXML directly: produce well-formed documents from messy templates, install styles + numbering, convert hand-typed prefixes to auto-numbering, insert content, audit conformance. Output is a new docx; the original is never touched. Legacy binary `.doc` is not understood by the Node engine — convert first via `python pro/scripts/soffice.py --headless --convert-to docx file.doc` (see [pro-toolchain.md](references/pro-toolchain.md)).

**How this file works.** Contract + routing index; details live in `references/` and load **on demand** — when a rule names a reference, read it *before* designing the config that depends on it.

## Thinking model

User prompt overrides everything below.

Treat a document as two kinds of paragraphs:

- **Content chrome** — paragraphs already carrying typed text. Three ops: **preserve typography** (direct `pPr` / `rPr`; selective-strip keeps it unless the new style overrides the same attribute) · **retag structure** (bind `pStyle`, strip typed prefixes via `pattern_rules`, install `numbering` — chapter / heading / list / caption markers are structure, not typography) · **don't replace, don't duplicate** — a chrome paragraph is **never the target of `replace`** and is never quoted into inserted text; content lands in the empty slot beside it (`set-run` on inline blanks, `replace` against the empty slot for separate-paragraph forms).
- **Empty slots** — blank paragraphs pre-allocated for content insertion. Bind content to a semantic style (`BodyText` / `ListNumber` / `Heading1..N`), installing it in `styles[]` if nothing fits. **`Normal` is fallback, not a body style**.

**For `styles[]`**: one style per semantic role. If a paragraph already plays that role, the entry MUST use **`fromParagraph: N`** — never redeclare top-level typography fields on represented roles (silent template override). Rationale: [standardize.md §1](references/standardize.md#1-style-roles--typography).

Typed structural signals (heading / list / caption prefixes, in-prose counters) **never appear as literal text** in the emit: strip the prefix, emit each such line as a **separate** paragraph bound to a heading / list / caption style, unless the user asked for literal typed form. Tools surface visible facts; classification and judgment are yours.

## Target state

Structure from **styles + numbering + sections + SEQ fields**, not typed text mimicking structure:

- Every paragraph carries a semantic styleId (Heading1..N / BodyText / ListNumber / Caption / …); direct format only as one-off exceptions.
- One unified multi-level scheme for headings; separate single-level schemes per list-bound style. Markers come from the scheme, never typed in `text`.
- Captions via top-level `captions` + `CaptionBlock` / `EquationBlock` — SEQ + STYLEREF, not `pattern_rules`. **Placement: figure / equation captions go below; table captions go above.** [captions.md](references/captions.md).
- Cross-references (figures / tables / sections / equations / entries) use `InlineRef`, **never typed counters** — literal counters silently desync when a target moves. Page-number cites out of scope ([cross-references.md](references/cross-references.md)).
- Heading levels nest without skipping; match content shape to slot shape — prose → body, list → `ListNumber` / `ListBullet`, figure / table / equation → their `*Block` types with `captionId` ([edit.md](references/edit.md)).
- CJK body / list items: `firstLineIndent: "2char"`; no typed spaces at CJK ↔ Latin / digit boundaries. Font sizes: [chinese-font-sizes.md](references/chinese-font-sizes.md).
- **Superscript / subscript (角标)** — `w:vertAlign`, two directions, ~10 uses. Placement follows convention, not taste: GB/T 7714 puts a cite marker after the closing quote, before the punctuation. Never fake one with `²` `₂` `ⁿ` — use `set_script --normalize-unicode` ([inline-scripts.md](references/inline-scripts.md)).
- Every write reports advisory Pangu findings (CJK ↔ Latin / digit spacing) in `lint.pangu` for `edits[]` and `headerFooter` text — **never blocks the write**. Deliberate spacing → `lint.panguSpacing: false`.

## Commands

- **`apply`** — the unified writer: install styles + numbering + theme + template, restyle by pattern / fingerprint, insert content via edits. One config, one call. Internal order: merge runs (pre-pass, only when `mergeRuns: true`) → install → edits → re-fingerprint → rules (match BOTH pre-existing chrome and agent-inserted content uniformly) → validate, write. → [standardize.md](references/standardize.md) + [edit.md](references/edit.md)
- `audit` — read-only conformance check: no CLI, uses the inspect tools. → [audit.md](references/audit.md)
- **`extend`** — for what the engine deliberately does not write: TOC / table-of-figures / index fields, page & section breaks, page numbering, footnotes & endnotes, page borders & background, images, content controls, cover pages, citations. → [extend.md](references/extend.md)
- **`pipeline`** · **`verify`** · `doctor` — multi-step rebuild (abort on first failure, auto-validate) · declarative assertions + change manifest vs baseline · capability probe. → [delivery-gate.md](references/delivery-gate.md)

**Sparse by design** — only declared blocks apply; untouched styles / numbering / paragraphs / theme stay as-is. **Declare only what's wrong, missing, or explicitly requested.**

**Creating from scratch.** Omit `source` to scaffold from the bundled blank template (one empty Normal paragraph, A4 portrait). `styles[]` must use Mode B (direct fields). Paragraph 1 is a `replace` / `insert-after` target (`insert-before` leaves a stray leading empty paragraph; `delete` would empty the body). **Incompatible with `template`**.

**Unknown-provenance files.** Word-authored files (and anything round-tripped) fragment a paragraph's text across many runs, so a phrase visible on the page is often not one contiguous string — text anchors / `set-run` silently miss it. Fix first: `node scripts/merge_runs.js <file>` or **`mergeRuns: true`** (CLI `--merge-runs`); every index you write then refers to the merged layout. Rendering unchanged; runs inside different `<w:ins>` / `<w:del>` wrappers are never joined.

Need fields / notes / page numbers / images? Run `extend` on `apply`'s output — complementary, not alternatives. It re-declares root namespaces per part, keeps rendering namespaces out of `mc:Ignorable`, handles ordering + part registration ([element-order.md](references/element-order.md), [ooxml-extension-points.md](references/ooxml-extension-points.md)).

## Workflow

0. **Guard the live file.** A target that already exists may have been hand-edited by the user: run `node scripts/check_updates.js <file>` first — see [hand-edits.md](references/hand-edits.md). Default to incremental edits on the current docx (`source: <current file>`); regenerate only when the user explicitly asks.
1. **Survey.** `overview` first. Note **structure** (heading levels, numbering schemes + consumption counts — 0 = orphan, fingerprints, skeleton); **chrome formatting** (the direct `pPr` / `rPr` those paragraphs carry — that IS the typographic convention; don't redeclare those attributes when re-tagging); **typed structural prefixes** (heading shapes `第N章` / `一、` / `1.1` → `pattern_rules`; caption shapes and in-prose counters → caption / cross-ref migration via `edits[]`); **form-fill paragraphs** (`label + gap`, `label + ____` with a `<w:u/>` run); **source content** for fill tasks.
2. **Design ONE config.** Styles first from the content's structural outline; route everything in one config (`styles` / `numbering` / `pattern_rules` / `bulk_rules` / `assignments` / `exclude` / `edits`) — [standardize.md §1–§3](references/standardize.md), [edit.md](references/edit.md). Reactive additions accrete debt.
3. **Dry-run.** `apply --dry-run`; read the report's signals (Style Resolution / Sample Affected / Implicit-keep failure / unmatched stripPrefix) against intent — [standardize.md §5](references/standardize.md).
4. **Apply.** One call, one fresh docx.

**Keep reconnaissance cheap.** These tools emit hundreds of lines — pass truncation flags (`overview --paras=A..B|none`, `--limit N`, `--problems-only`, `--json`, `--quiet`); fetch once, reuse. Full list: [tools.md](references/tools.md) § 输出裁剪.

## Asking the user

Default: don't ask. Ask only for — typed sentinel mid-prose vs. heading · bold paragraph as sub-heading vs. emphasis · missing source content for template slots · unsupported structures (manual TOC body, page-number cites) · font / spacing scope ambiguity (theme layer vs `Normal` cascade vs per-role `styles[]` — [standardize.md "Font scope layers"](references/standardize.md#font-scope-layers)).

## Out of scope

**Blocked — surface to the user:** layout-**table** restructuring, TOC body content, page-number cites. Paragraphs *inside* layout-table cells ARE indexed and editable; only the table holding them is off-limits.

**Supported, despite appearances:** footnote / endnote *bodies* via `extend` (creates part + rel + id; only *indexing* is absent — notes live in `word/footnotes.xml` / `word/endnotes.xml`); comments via PRO `comment.py`; page setup + headers / footers incl. per-section overrides ([extend.md](references/extend.md), [config-schema.md §page setup](references/config-schema.md#page-setup), [header-footer.md](references/header-footer.md)).

**Not attempted (binary part / external app):** `.dotx` · SmartArt / shapes / OLE (pro-only) · ActiveX · InkML · macros · envelope / label layouts · PDF/XPS · translation / dictation → [out-of-scope.md](references/out-of-scope.md).

## Tool index

All tools: `node <script> <args>` → stdout. **完整清单、逐工具语义、输出裁剪 → [tools.md](references/tools.md)**。高频几类：

- `overview` — 永远第一步：结构 / 页面 / 主题 / 样式 / 编号消费量 / 指纹 / 骨架
- `inspect_range` · `inspect_runs` · `inspect_style(_def)` — 段落与计算样式 · 逐 run 的 rPr · 样式定义与 `basedOn` 链
- `inspect_blockers` · `inspect_bookmarks` · `inspect_caption` · `inspect_section` · `inspect_table` — 编辑拦截项 · 书签与悬空引用 · 既有 SEQ 题注 · 分节与顶层表格
- `find_paragraphs` · `find_text` · `replace_text` · `merge_runs` · `set_script` — 定位 · 正则替换（保留 run 格式）· 碎片合并 · 批量角标
- `check_updates` — compare a delivered .docx against its last docx-master write baseline: paragraph-level hand-edit diff + Word/WPS lock state (exit 1 = modified). **Before touching any file the user may have edited.** → [hand-edits.md](references/hand-edits.md)
- `diff_demo` — JSON / `git diff` → 红绿 diff 演示文档。**代码行行距固定：`exact` = 字号 × 1.45、段前后 0、绝不用倍数**；每行都带底纹 → [diff-demo.md](references/diff-demo.md)

## PRO toolchain (optional extension)

The Node engine is the default and zero-dependency. The vendored Python toolchain under `pro/` covers only what Node cannot — **comments**, **accepting tracked changes**, **legacy `.doc` conversion**, **render-to-image verification**, **XSD / redlining check**, **element-order lookup**, docx-js footguns.

`doctor.js` reports which optional tools are missing — install them before using the render-verify, `.doc` conversion, or docx-js paths. Routing table, invocation conventions (run from `pro/scripts/`), boundary conflicts, fallback: [pro-toolchain.md](references/pro-toolchain.md).

## Delivery gate

Schema validation answers *is this file well-formed?* — never *is this what the user asked for?* Both get answered before handover:

1. Probe — `node scripts/doctor.js` (exits 0 as a report; `--strict` makes it exit 1 on a real gap)
2. Dry-run each config edit — `node scripts/apply.js --dry-run <cfg>`
3. Run the whole chain — `node scripts/pipeline.js build.json`: aborts on first failure, auto-appends validation
4. Assert the artifact — `node scripts/verify.js verify.json`: exit 1 on any failed assertion
5. Read the change manifest — `node scripts/verify.js <out.docx> --diff <src.docx>`: every line must be defensible against the user's words

**Schema-valid is not delivery-ready.** Write assertions *before* the config — the requirements stated mechanically, the only guard against the defect class no schema check can see. 全量断言类型、`--emit-script` 降级路径、变更清单读法、视觉核对 → **[delivery-gate.md](references/delivery-gate.md)**。

## Hard rules

The rules **you** must actively follow. Full text, grouped by symptom (indexing & locators · fields & bookmarks · ordering traps · validation): **[hard-rules.md](references/hard-rules.md)**. What the engine handles on your behalf — namespace repair, `settings` idempotence, `docProps` refresh, style-name preflight, restyle semantics: [engine-behavior.md](references/engine-behavior.md).

- **Original file is never modified**; every CLI writes a fresh copy and validates before keeping it. Validation is **baseline-diff** — only errors this run *introduced* are fatal.
- **A delivered file belongs to the user — the file on disk is the source of truth.** Before touching a document that was delivered or may have been hand-edited (Word / WPS), run `node scripts/check_updates.js <file>`: it diffs the current file against the last docx-master write baseline and lists hand edits (exit 1 = modified; Word/WPS lock reported too). If it changed — or no baseline exists — read the current docx and edit it incrementally (`source: <current file>` + `edits[]`, or `replace_text.js --out <new file>`); never regenerate from an earlier config over it. → [hand-edits.md](references/hand-edits.md)
- **Never overwrite a deliverable.** `apply` keeps an existing `output` untouched by default: it writes the next version beside it (`name.v2.docx`) and prints the actual path; hand edits vs. the baseline are reported so nothing is dropped unnoticed. Replacing requires an explicit user request to regenerate via `--overwrite` (config `overwrite: true`), which backs the existing file up to `name.bak-<timestamp>.docx` first and refuses while Word/WPS holds it open.
- **All `edits[]` locators resolve against the pre-edits document state** — the `#NNN` from `overview`, regardless of intervening ops. **Layout-table paragraphs are indexed**, data-table cells need a `cell` locator. **Paths resolve against CWD**.
- **A bookmark has to exist before anything names it** — three doors: Block `anchor`, `format` `anchor`, `extend bookmark`. `_Toc*` / `_Ref*` are **Word's, not yours**; the TOC field ships empty, the user right-clicks **Update Field**.
- **SDTs are inserted LAST** — `edits[]` first, `extend` after; an SDT placed early silently blocks every later edit inside it. Run `inspect_blockers` before designing.
- **Multi-step chains go through `pipeline`**, never by hand — a stale intermediate is how a wrong deliverable ships while every validator reports PASS. **`mergeRuns` renumbers runs**: reach for it *instead of* hand-written `runIndex`, never alongside.
- **Before delivering, run the PRO validator** — `python pro/scripts/validate.py out.docx` (XSD + OPC graph; non-zero = not done). **Schema-valid is not delivery-ready**: write the `verify` assertions before the config.
- **问卷式数据条表格一律按强制版式标准生成** — `dataBar` / `dataBarTable` 默认 `layout=standard`：`7.80/2.18/5.62 cm`、`408/exact`、`vAlign=center`、边距 `108`、段落间距归零；**run 级**还需画布 `w:position="-2"`（内联画布坐在基线上，否则条偏上 1 pt）、文字 `sz=21` + `rFonts`（裸 run 继承 11 pt 会偏下 0.45 pt）、每格显式 `w:jc`。标定与自检清单见 [data-bar.md](references/data-bar.md)，交付写 `dataBarLayout` 断言。
- **原生图表覆盖 15 个 CT_PlotArea 组** — XY 族的 `rows` 首列是数值 X、组合图的 `combo.series` 会被主组排除、三维族在 WPS 下降级为二维、二维 `surfaceChart` 不渲染；族清单与参数见 [chart.md](references/chart.md)。
- **饼 / 三维饼 / 环形标签有强制版式** — 实心饼 ≤6 项用 `outEnd` 贴扇区、>6 项排右侧单列（按 `−cos(中点角)` 排序、坐标 ∈ [0,1]）；环形图默认**按需引导线**：占圆周份额 `<0.10` 的拥挤扇区才用 `factor` 左右分栏外置（按 `sin(中点角)` 归属同侧、默认 −0.20/+0.15），不挤的贴扇区给 `±0.10` 小偏移而不画线，**偏移硬上限 `|x|≤0.25`**，引导线短且彩色不交叉；`c:leaderLines` 只写系列级，逐点同色在 ECMA-376 不合法。**要「一条线一个扇区色」就用 `labels.leaderLines: "slice"`**：关掉原生线、在图表同一段落逐条画可编辑的 `a:custGeom` 单色折线，从扇区**外缘**出发并带适当折角；`a:gradFill` 硬色带会被 WPS 映射到每条线自身、把一条线染成多色，只在允许渐变时用。**环形图按 `holeSize` 自动套固化标准，不用调用方声明**：粗环 `<70` 走 slice（外缘出发、逐线对应扇区纯色折线）；细环 `≥70` 保留原生引导线（环带中线起）、统一中性灰 `808080`，禁止彩色、渐变、文档层折线；显式 `labels.leaderLines` 可覆盖但交付门禁仍按 `holeSize` 强制。含饼族的交付必须声明 `chartLabelLayout` 断言，别用 XSD 通过代替视觉自检。

## Where things live

Everything else is linked where it applies. Entry points found **only** here:
[tables.md](references/tables.md) · [equations.md](references/equations.md) ·
[numbering-formats.md](references/numbering-formats.md) · **图表** → [chart.md](references/chart.md) · **表内数据条**（问卷「比例」列，可编辑矢量形状）→ [data-bar.md](references/data-bar.md) · **pro-only ops**（水印/形状/OLE/智能图形）
→ [pro-only-ops.md](references/pro-only-ops.md) · Changes → [CHANGELOG](CHANGELOG.md).

**Adding a capability.** Implement in `scripts/`, document in the matching `references/*.md`, then add **one line** here — a tool-index bullet or a command bullet, never a new section. Budget: this file stays ≤ 20 KB (`tests/run.mjs` enforces it). A feature needing more than ~150 B here belongs in its reference, with only its trigger left behind.