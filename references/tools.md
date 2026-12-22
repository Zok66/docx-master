# 工具参考（全部 CLI）

主控 [`SKILL.md`](../SKILL.md) 只保留「常用工具索引 + 何时用」；本文件是**完整清单与语义细节**，
按需查阅即可，不必随主控一起注入。

全部工具通过 `node <script> <args>` 调用，输出到 stdout。脚本位于技能根的 `scripts/`。
下面每条描述都是能力契约，措辞与主控同源——**改动本文件时同步核对 SKILL.md 的索引行**。

---

## 侦察 / 读取类

| 工具 | 调用 | 何时用 |
|------|------|--------|
| `overview` | `node scripts/overview.js <file> [--paras=A..B\|none] [--include-unused]` | 第一调用。Metadata, page setup, theme, style defs, numbering schemes (with `used by N paragraphs` count — 0 flags orphans), visual style statistics with **direct-format per fingerprint** (drives "don't redeclare" rule), document skeleton. `--paras` slices or drops the skeleton; `--include-unused` shows usage=0 styles. |
| `inspect_range` | `node scripts/inspect_range.js <file> <from> <to>` | Full text and computed styles for a paragraph range. |
| `inspect_runs` | `node scripts/inspect_runs.js <file> <para>` | Per-run rPr dump. Use for paragraphs with mixed run-level formatting OR **form-fill segments** (label + underscore-blank pattern). |
| `inspect_neighbors` | `node scripts/inspect_neighbors.js <file> <para> [--radius N]` | What surrounds a paragraph. First choice for figure-caption / table-caption / first-after-heading classification. |
| `inspect_style` | `node scripts/inspect_style.js <file> <fingerprint>` | What role a fingerprint plays. `<fingerprint>` accepts letter label or 6-char hash. |
| `inspect_style_def` | `node scripts/inspect_style_def.js <file> <styleId>` | Pre-defined styles in `styles.xml` and their `basedOn` chain. Use before reusing or overriding an existing styleId. |
| `inspect_section` | `node scripts/inspect_section.js <file> <index>` | Page setup differences between sections. |
| `inspect_table` | `node scripts/inspect_table.js <file>` | Top-level tables with `[row,col]` cell snippets and per-cell paragraph-index spans. Use before composing a `cell` locator or a `range` touching table content. |
| `inspect_blockers` | `node scripts/inspect_blockers.js <file>` | Paragraphs `apply`'s edit phase will refuse — tracked changes, complex fields, SDT controls. |
| `inspect_bookmarks` | `node scripts/inspect_bookmarks.js <file> [--json] [--problems-only] [--exit-zero] [--limit N]` | Bookmarks, every reference that names one (REF / PAGEREF / `HYPERLINK \l` / `TOC \b` / `w:anchor`), and the ones that resolve to nothing. Non-zero exit on a dangling reference or a malformed bookmark (`--exit-zero` 只报告不改退出码)。跨部件解析：页眉里的 REF 可以指向正文书签。 |
| `inspect_caption` | `node scripts/inspect_caption.js <file> [identifier]` | SEQ-based captions in the document. See [captions.md](captions.md). |
| `migrate_captions` | `node scripts/migrate_captions.js <file> [--style <styleId>]...` | Read-only detector for manually-numbered caption-shaped paragraphs (`图 2.1` typed, no SEQ). Agent uses the output to write apply config converting them to `CaptionBlock`. |
| `find_paragraphs` | `node scripts/find_paragraphs.js <file> --regex <pat> [--flags <flags>] [--limit N] [--fingerprint X]` | Cross-document paragraph regex. Validate `pattern_rules` coverage before applying. |
| `find_text` | `node scripts/find_text.js <file> <pattern> [--regex \| --literal] [--paragraph N \| --range A-B] [--limit N] [--context N] [--script superscript\|subscript\|none\|mixed]` | Character-level locator. Returns paragraph index, run index, char offset, length, structural-region annotations, and the match's super/subscript state (`(sup)` / `(sub)` / `(mixed script)`). `--script none` is the audit for "该上标却没上标". **默认字面量**（`--regex` 才按正则），与 `replace_text` 的默认相反——pattern 在两者之间搬用时把 `--literal` / `--regex` 写出来。 |
| `merge_runs` | `node scripts/merge_runs.js <file.docx> [-o out.docx] [--parts headers,footers,notes,all] [--dry-run]` | Coalesce adjacent identically-formatted runs (also strips `rsid*` attributes and `<w:proofErr>` markers). **Run before a surgical edit on a document of unknown provenance** — Word fragments a paragraph's text across many runs, so a phrase visible on the page is often not one contiguous string in the XML and `find_text` / `set-run` miss it. Rendering unchanged, revision wrappers preserved. |

## 写入类

| 工具 | 调用 | 何时用 |
|------|------|--------|
| `apply --dry-run` | `node scripts/apply.js --dry-run <config.json>` | Iterate on a config without writing. **Use between every config edit.** |
| `apply` | `node scripts/apply.js <config.json> [--overwrite]` | Unified writer. Default for any write task. 顺序见 [`SKILL.md`](../SKILL.md) `apply` pipeline order。`output` 已存在时默认**不覆盖**：保留原文件、写 `name.v2.docx` 并报告手改差异；`--overwrite`（用户明确要求重新生成）才备份后替换。见 [`hand-edits.md`](hand-edits.md)。 |
| `batch_fill` | `node scripts/batch_fill.js <template.docx> <data.csv\|data.json> --out-dir <dir> [--name "{{字段}}.docx"] [--name-field <col>] [--parts all] [--delims "{{,}}"] [--limit N] [--strict] [--dry-run] [--validate]` | Mail merge without Word: one template + one data table → one document per row. 语义细节见下节。 |
| `replace_text` | `node scripts/replace_text.js <in.docx> --pattern <regex> --replacement <str> [--literal] [--flags gi] [--parts body\|header\|footer\|notes\|all] [--out <path>] [--dry-run] [--json]` | 全文正则替换（改错别字、统一术语、换类名）。`edits[].replace` 需要逐段定位，命中多时等于手工列一遍段落号；本工具一次覆盖整个 part。 |
| `set_script` | `node scripts/set_script.js <in.docx> (--pattern <regex> --to superscript\|subscript\|baseline \| --normalize-unicode) [--preset cite] [--literal] [--flags gi] [--paragraph N] [--size 10.5] [--parts …] [--out <path>] [--dry-run] [--json]` | 批量角标：把匹配到的文字切成独立 run 并设 `w:vertAlign`。跨 run 命中逐 run 精确切分，两侧格式不变（`replace_text` 会把整段并进首 run，**不要用它改角标**）。`--normalize-unicode` 单独成模式：把 `²` `₂` `ⁿ` 这类假角标换成 ASCII + 真角标，方向由字符本身决定。`--to baseline` 撤销。幂等。语义与决策见 [`inline-scripts.md`](inline-scripts.md)。 |

## 校验 / 编排 / 交付类

| 工具 | 调用 | 何时用 |
|------|------|--------|
| `check_updates` | `node scripts/check_updates.js <file.docx> [--vs <other.docx>] [--json] [--quiet] \| --accept-baseline` | **动手改已交付文档前的第一步。** 与上次 docx-master 写入基线比对：列出被用户手改的段落（`MODIFIED`，exit 1）、只重存（exit 0）、无基线（exit 3），并报告 Word/WPS 占用（`~$` 锁 / `EBUSY`）。`--vs` 直接比两份 docx；`--accept-baseline` 把当前状态收为新基线。见 [`hand-edits.md`](hand-edits.md)。 |
| `validate` | `node scripts/validate.js <file>` | Schema-aware OOXML check. `apply` runs this automatically; standalone for spot-checking arbitrary .docx files. |
| `pipeline` | `node scripts/pipeline.js <build.json> [--plan] [--emit-script [out.sh]] [--dry-run] [--no-auto-validate] [--python <exe>]` | Runs a declared multi-step chain in order with one exit code, aborting on the first failure (`set -e` semantics when emitted as a script). Auto-appends schema validation when the manifest declares none. `--plan` prints the chain; `--emit-script` writes it as a bash script — the fallback when child processes are unavailable. |
| `verify` | `node scripts/verify.js <verify.json \| file.docx> [--diff <baseline.docx>] [--json] [--quiet]` | The delivery gate: runs declarative assertions (non-zero exit on any failure) and, with a baseline, prints the change manifest. Zero-dependency; reads the OPC package directly. 完整说明见 [`delivery-gate.md`](delivery-gate.md)。 |
| `doctor` | `node scripts/doctor.js [--json] [--python <exe>] [--strict]` | Reports which capabilities are actually available (Node engine, subprocess spawning, Python+lxml, LibreOffice, pdftoppm, pandoc, npm docx) and what each missing one disables. Exits 0 by default — it is a report, not a gate; add `--strict` to exit 1 when a real capability gap exists (for CI). |

---

## `replace_text` 语义

先 `merge_runs` 再逐 `w:t` 替换：同格式的相邻 run 合并成一个后，命中落在单个 `w:t` 内，**该 run 的字体 / 字号 / 颜色 / 加粗原样保留**——这是它比「整段重建」可靠的地方。

**跨 run 命中**（同一个短语被不同格式切成两半，通常是 Word 编辑历史或拼写标记留下的）无法在单个 `w:t` 内完成，工具退化为段落级重建：结果写进**首个 run**，其余 run 清空。这类命中会在报告里单独计数并提示目视核对——格式取首 run，不是「无损」。

```bash
# 统一术语（默认只动正文）
node scripts/replace_text.js 论文.docx --pattern "服务器" --replacement "服务端"

# 换类名，词边界 + 只动正文
node scripts/replace_text.js src.docx --pattern "\bUserService\b" --replacement "UserDao"

# 含正则元字符的字面量
node scripts/replace_text.js a.docx --pattern "req.getParameter(\"u\")" --replacement "x" --literal

# 捕获组重排
node scripts/replace_text.js a.docx --pattern "(第)(\d+)章" --replacement '$2$1'

# 连页眉页脚脚注一起换，先看命中再落盘
node scripts/replace_text.js a.docx --pattern "旧公司名" --replacement "新公司名" --parts all --dry-run
```

**边界**：`delText` / `instrText`（修订删除文本、域指令）不参与替换，避免改坏修订记录与域代码；默认输出 `<原名>_replaced.docx`，源文件不动；零命中时不写文件。替换完仍要跑 `validate` 与 `verify`。

**`--parts` 是追加语义，不是互斥选择**：`word/document.xml` **始终处理**，`--parts header` 得到的是「正文 + 页眉」，不是「只有页眉」。若正文也命中，输出会打印 `! 正文也命中 N 处` 提示。只想改页眉时收窄 `--pattern`（例如带上页眉独有的上下文），而不是指望 `--parts` 排除正文。这与 `merge_runs` / `batch_fill` 的同名参数语义一致。

**`--flags` 缺 `g` 会被自动补上**：`String.replace` 在非全局正则下只替换首个命中，而报告统计按全局计数——两者不一致会让「报告 3 处、实际改 1 处」这种假完成蒙混过去。所以 `--flags "i"` 实际按 `ig` 执行。

**空 `--pattern` 直接报错**：`new RegExp("", "g")` 匹配每个字符间隙，会把替换串插进每两个字之间（实测 40 KB 文档 1834 处），且退出码为 0。`find_text` 早已拒绝空模式，写入端必须同样严格。

---

## `batch_fill` 语义

Placeholders are matched against the **merged** layout, not the file's run fragmentation: runs are
merged once across every participating part, then a placeholder still spanning a run boundary is
stitched (a boundary only survives merging when the two runs differ in `rPr`). The value lands in the
run that carried the placeholder's **first** character, so that run's `rPr` decides how the inserted
text looks; the runs it spanned are emptied, never deleted, so bookmarks / fields / comment anchors
around them keep their positions. A placeholder with no matching column is left exactly as written
(`--strict` makes that fatal instead); `{{field|fallback}}` supplies replacement text. `{{_index}}` /
`{{_row}}` 是内置行号占位符；`\n` → `<w:br/>`、`\t` → `<w:tab/>`。headers / footers / notes 与正文
一同填充（`--parts all`）。The template itself is never modified — every row produces a fresh copy.
Pre-flight reports template-vs-column mismatches（缺失列默认原样保留，`--strict` 变致命）与未使用列。
Pass `--validate` (or run `validate.js` afterwards) before delivering a batch.

---

## 输出裁剪（省 token 的推荐用法）

侦察类工具在真实文档上动辄输出几百行。**只取当下决策需要的片段**，不要整段吞进上下文：

| 需求 | 做法 |
|---|---|
| 只要骨架的某一段 | `overview --paras=120..180`；完全不要骨架用 `--paras=none` |
| 只要样式用量分布 | `overview --include-unused` 视情况开；默认已隐藏 usage=0 |
| 只要书签问题、不要全清单 | `inspect_bookmarks --problems-only` |
| 大文档的书签清单太长 | `inspect_bookmarks --limit 50` |
| 只要匹配计数 | `find_paragraphs --limit 20` / `find_text --limit 20` |
| 交给程序再加工 | 带 `--json`（`inspect_bookmarks` / `verify` / `doctor`），让上层过滤而非全文回灌 |
| 交付门断言批量核对 | `verify --quiet`（只报失败项） |

原则：**工具负责产出全量事实，裁剪发生在调用参数上**。多处需要同一事实时，一次取够、复用，
不要在多个步骤里反复重跑同一个侦察命令。
