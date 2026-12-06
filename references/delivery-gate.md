# 交付门（Delivery gate）

主控 [`SKILL.md`](../SKILL.md) 只保留 5 步骨架；本文件是完整说明——断言类型清单、变更清单读法、
最后一道人工自检。**交付前按本文件执行**。

Schema validation (`validate`, PRO `validate.py`) answers one question: *is this
file well-formed?* It cannot answer the other one: *is this what the user asked
for?* A footer carrying a title nobody requested validates perfectly. Both
questions get answered before handover, so delivery is a gate, not a final
`validate` call:

| # | Step | Command | Fails when |
|---|---|---|---|
| 1 | Probe the environment | `node scripts/doctor.js` | never — it reports which optional paths (render / soffice / pandoc) are live, so you learn at minute one instead of step nine |
| 2 | Dry-run each config edit | `node scripts/apply.js --dry-run <cfg>` | the config is invalid |
| 3 | Run the whole chain | `node scripts/pipeline.js build.json` | any step fails — the chain aborts and later steps never run |
| 4 | Assert the artifact | `node scripts/verify.js verify.json` | any assertion fails |
| 5 | Read the change manifest | `node scripts/verify.js <out.docx> --diff <src.docx>` | never — but every line must be defensible against the user's words |

Steps 3 and 4 wire together: declare `"verify"` in the pipeline manifest and a
failed assertion fails the build. A build may not finish unvalidated — if no
`validate` step is declared, the pipeline appends one for the deliverable.

**When the environment forbids child processes** (sandboxed agents), step 3
becomes `--plan` (print the resolved chain) or `--emit-script` (write a `set -e`
bash script); `bash <script>` gives the same abort-on-first-failure contract in
one command, and a non-zero exit from it *is* the build result. `doctor` reports
this capability explicitly — checked before you plan a long task, not during one.

---

## Assertions encode intent

Write assertions before the config: they are the user's requirements stated
mechanically. Their whole purpose is the defect class no schema check can see:

```json
{ "type": "notContains", "text": "My Book", "scope": "footer" },
{ "type": "footerText", "regex": "^\\s*第\\s*<PAGE>\\s*页\\s*\\/\\s*共\\s*<NUMPAGES>\\s*页\\s*$" },
{ "type": "hasField", "field": "TOC", "scope": "body" },
{ "type": "refsResolve" }
```

The first line exists because a footer carrying an unrequested title is
perfectly well-formed XML that passes every validator. `<PAGE>` is the field
marker: cached field *results* are ignored, so assertions survive repagination
and don't depend on what Word last computed.

`refsResolve` covers the other invisible class: a REF / PAGEREF / `#anchor`
pointing at a bookmark that no longer exists renders as plain text in Word
("Error! Bookmark not defined." mid-sentence, a TOC entry that stops jumping)
and satisfies every schema check on the way out. Pair it with `bookmarkProblems`
(malformed bookmark ranges, duplicate ids) whenever the task creates or edits
anchors.

### 断言类型清单

- **counts** — `sectionCount` / `paragraphCount` / `tableCount` / `imageCount` / `chartCount`（`word/charts/chartN.xml` 部件数），配 `eq` / `ne` / `min` / `max`
- **presence** — `contains` / `notContains` / `textMatches`，作用域 `body` | `header` | `footer` | `all`
- **parts** — `headerText` / `footerText`，配 `regex` / `equals` / `index`
- **fields** — `hasField` / `noField`
- **bookmarks** — `refsResolve` / `bookmarkProblems` / `bookmarkExists` / `bookmarkMissing` / `bookmarkCount` / `refCount`
- **setup** — `pageSize` / `partExists`
- **styles** — `styleExists` / `styleMissing`，按 `styleId` 或 `name`
- **metadata** — `author` / `title`
- **script** — `superscriptCount` / `subscriptCount`（按 **run** 计数，配 `eq` / `ne` / `min` / `max`；用 `min` 断言"至少 N 处"，别用 `eq`——一个可见 `[5]` 在碎片化文档里可能被切成 3 个 run）、`scriptText`（`{ "text": "[5]", "script": "superscript", "eq": 1 }`，按名字断言，比数数稳）。均支持 `scope`（`body` / `header` / `footer` / `all`）。决策与规范见 [`inline-scripts.md`](inline-scripts.md)。
- **layout** — `dataBarLayout`（`{ "type": "dataBarLayout" }` 审全部表，或加 `"tableIndex": 0` 只审一张）。逐项核对 `tblGrid` / `tblW` / `tcW` / `408/exact` 行高 / `vAlign=center` / `tblCellMar` / 段落间距 / `fixed` 布局 / 每格 `w:jc` / 画布 run 的 `w:position="-2"` / 文字 run 的 `sz=21`（标题 `23`），问题数必须等于 `eq`（默认 0）。任何问卷式数据条表格交付时都要声明这条断言；只破坏 run 级居中而几何仍正确时也必须 FAIL。
- **chart layout** — `chartLabelLayout`（`{ "type": "chartLabelLayout" }` 审全部 `word/charts/chartN.xml`）。逐图核对：饼族 `dLblPos=outEnd`、逐点 `c:dLbl` 数 = 扇区数、`%` 格式下 `showVal` 与 `showPercent` 不同开、`showLeaderLines` / `leaderLines` 只在饼族出现、**系列级 `c:leaderLines` 恰 1 处且带彩色定义（`gradFill` 色带或 `solidFill`）、逐点块内不得写非法 `leaderLines`**（`leaderLines: "slice"` 例外：见下方 slice 分支）；再按 `xMode` 分支：`factor`（环形按需引导线）检查 **短线硬上限 `|x| ≤ 0.25`** 与 `|y| ≤ 0.15`、x 落在 `{±0.10, -0.20, +0.15}` 且正负都有、每个扇区的 x 符号与 `sin(中点角)` 一致（防引导线横穿环）、**按缓存值复算拥挤集合（`v/total < 0.10`）并核对只有拥挤点 `|x|>0.10` 外置带线、不挤点贴边 `|x|=0.10`**、外置偏移只能是 `-0.20/+0.15`、顶部微推 ≤2 且只作用于拥挤点、最顶部为负；`edge`（单列）检查坐标 ∈ [0,1]、x 唯一、y 等距且顺序按 `−cos(中点角)`。问题数必须等于 `eq`（默认 0）。**任何含饼 / 环形 / 三维饼图的交付都要声明这条断言**；**环形图固化标准按 `c:holeSize` 强制**（缺 `holeSize` 即 FAIL）：粗环 `<70` 必须 `showLeaderLines=0` 且无系列级块（改由 slice 折线承担）；细环 `≥70` 必须 `showLeaderLines=1`、系列级恰 1 处、单一 `solidFill` 中性灰（各通道差 ≤24，禁 `gradFill` 与彩色）、且图表段落内不得出现 `name="引导线 N"` 形状 —— 即细环从环带中线起的原生灰线，与粗环外缘彩色折线明确区分。**slice 分支**（图表写 `<c:showLeaderLines val="0"/>`）：系列级 `c:leaderLines` 必须为 0；图表所在 `<w:p>` 内 `name="引导线 N"` 的 `wp:anchor` 数 = 按缓存值复算的拥挤扇区数；每条是 `a:custGeom` 折线（有 `lnTo`）、单一 `solidFill`、无 `gradFill`、非 `prstGeom="line"`；折线颜色多重集 = 拥挤扇区 `c:dPt` 色。标签"看着歪"、引导线过长/交叉/一条线被染成多色/端点落在环带中间或相邻扇区、但 XML 过 XSD 时必须 FAIL。标准见 [chart.md](chart.md)。

**Data-bar tables have a geometry gate.** Schema-valid does not mean the grid
matches the reference: an in-cell data bar can sit in an equal-width table with
`atLeast` row heights and inherited paragraph spacing and still pass every XSD
check, while the rendered column edges and text baselines are visibly off.
After any `dataBar` / `dataBarTable` run, walk `word/document.xml` for the seven
checks in [data-bar.md](data-bar.md) (`tblGrid` vs `tblW`, `tcW`, uniform
`408/exact`, `vAlign=center`, `tblCellMar`, cell `spacing`, rendered height),
then compare the rendered column/row edges against the reference. Do not
hand off a data-bar table on the strength of `validate.py` alone.

Check styles by `name`, not `styleId`: a writer may serialize ids as opaque
numbers (`2`, `10`, …) — this skill's own `apply` does — so the id is not a
stable identity across runs.

---

## The manifest is read by a person

`verify --diff <baseline>` prints every structural difference the run
introduced: sections, paragraph count, parts, header/footer text, fields,
styles, samples of new body text. It exists to be read, deliberately:

> Every line above is a change this run introduced. Anything here the user did
> not ask for is a defect, not a feature.

---

## Visual self-check (best-effort, not a verdict)

Everything above is mechanical: assertions, schemas, manifests. None of it can see
that a table overflowed its margins, that a heading landed alone at the foot of a
page, or that a figure drifted away from its caption. Only looking at the rendered
pages catches those — run the visual pass whenever layout matters.

```bash
python pro/scripts/render.py out.docx                      # PDF + PNG for every page
python pro/scripts/render.py out.docx --pages 1,6-8 --dpi 200
python pro/scripts/render.py out.docx --pdf-only           # stop at the PDF
python pro/scripts/render.py --probe --human               # what is installed here, with resolved identity
```

The renderer is probed at runtime — nothing is assumed about the machine:

```
PDF:   soffice → Windows COM (Word / WPS) → Word for Mac → unavailable (exit 3)
image: pymupdf → pdftoppm → ImageMagick → none (PDF kept, rasterisation skipped)
```

**Read `renderer` in the output before trusting the picture.** WPS registers itself
under the `Word.Application` ProgID and makes `Application.Name` return
`"Microsoft Word"` — only `Application.Path` (with `Build` as fallback) reveals the
truth. `render.py` resolves this and writes `wps` or `word` accordingly; a report
that says `"name": "Microsoft Word"` next to `"renderer": "wps"` is behaving correctly.

### What each check can and cannot establish

| Check | Establishes | Strength |
|---|---|---|
| `verify.js` assertions + `validate.js` | styles, numbering, fields, bookmarks, XML validity | **Objective** — identical on any machine |
| `render.py` visual pass | pagination, headers/footers, table fit, figure placement | **Subjective** — varies with the renderer |
| The user opening it in their own software | the actual delivery scenario | **Authoritative** |

A file that passes under WPS is not guaranteed to pass under Microsoft Word, or the
reverse: font metrics, line-breaking and floating-object handling all differ. So:

- state the renderer identity whenever you report a visual result;
- never let a visual pass stand in for an assertion — it supplements, it does not replace;
- before handover, verify in the software the recipient actually uses, not the one
  that happened to be installed here.

Full renderer matrix, degradation rules and the `.doc` conversion caveat:
[pro-toolchain.md](pro-toolchain.md).

---

## The last check is not a program

Before handover, restate the request as a checklist in the user's own terms and
walk the artifact against it: every requested item present, and *nothing present
that was not requested*. Self-added polish — a title in the footer, an extra
cover line, a "helpful" section — is the most common way a technically perfect
file still fails, and it is invisible to every automated check above. When the
manifest shows something you cannot trace back to the user's words, delete it.
