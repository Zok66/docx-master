import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, isAbsolute, basename } from "node:path";
import { fileURLToPath } from "node:url";

//#region skill/tools/diff-demo-cli.ts
/**
 * `diff_demo` — a code-change demo document in one call.
 *
 * Why this tool exists rather than "just write an apply config": a code diff
 * is a *visual* artifact with a handful of failure modes that are invisible
 * in the XML and only show up on the page:
 *
 *   1. **Line height is multiplied by the document grid.** The bundled blank
 *      template declares `<w:docGrid type="lines" linePitch="312"/>` (15.6pt).
 *      A multiplier line spacing (`1.3`) is resolved against that grid, not
 *      against the font, so 9pt text renders at 1.3 × 15.6pt = 20.3pt — 2.28×
 *      the glyph height, measured at 20.5pt in the rendered PDF. Fixed
 *      (`exact`) line height is exempt from grid snapping, so this tool always
 *      emits `"<N>pt"` and never a bare multiplier.
 *
 *   2. **Context lines need a gutter.** `-`/`+` occupy one character column;
 *      a context line that starts at column 0 sits exactly one column left of
 *      every other line's text (measured: text origin x=271 vs x=282 at
 *      150dpi, a 10.3px = one-char gap). This tool prepends one space to `ctx`
 *      lines so every line's text shares a common left edge.
 *
 *   3. **Indentation must survive as real leading spaces.** Python/YAML diffs
 *      carry meaning in their indentation. The engine writes text nodes with
 *      `xml:space="preserve"`, so leading spaces are kept — but only if the
 *      author never trims them. This tool never trims.
 *
 *   4. **A folded diff contradicts its own statistics.** A screenshot may read
 *      `+59 −7` while showing 10 of those lines. Emitting the stat with no
 *      marker makes the document self-contradictory, so `elide` entries render
 *      an explicit "N lines hidden" row and the file header gains `· 节选`.
 *
 *   5. **A diff with bare white rows reads as a blank separator.** Every code
 *      row must carry shading — head `DDE2E8`, del `FDE8E8`, ins `E6F4EA`,
 *      ctx `EEF1F4` — because red/green/grey bands are the whole semantics of
 *      a diff. An unshaded context row is indistinguishable from a page break
 *      or a folded gap, so readers cannot tell "unchanged" from "cut here".
 *
 * Input (JSON) — `text` is the raw source line, WITHOUT its diff marker and
 * WITHOUT any gutter padding; the marker and the context gutter are added here:
 *
 *   {
 *     "output": "out.docx",
 *     "file": "extend.py",            // or per-hunk "file"
 *     "stat": "+6  −2",               // optional, derived from the lines
 *     "lines": [
 *       ["del", "        dropdown=spec.get(\"dropdown\"))"],
 *       ["ins", "        dropdown=spec.get(\"dropdown\"),"],
 *       ["ctx", "        nodes = insert_fragment(anchor, frag)"],
 *       ["elide", 49]
 *     ]
 *   }
 *
 *   node scripts/diff_demo.js demo.json
 *   git diff | node scripts/diff_demo.js --from-diff - --out demo.docx
 *   node scripts/diff_demo.js demo.json --emit-config demo.config.json
 */
//#endregion

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(SCRIPT_DIR);
const APPLY = join(SCRIPT_DIR, "apply.js");

/** Palette + geometry. Fixed by design: this is a diff renderer, not a theme. */
const PALETTE = {
	titleFg: "1F2328",
	leadFg: "57606A",
	headBg: "DDE2E8",
	headFg: "3D4451",
	fileNameFg: "0B4A8C",
	delBg: "FDE8E8",
	delFg: "B42318",
	insBg: "E6F4EA",
	insFg: "057A55",
	ctxBg: "EEF1F4",
	ctxFg: "24292F",
	elideBg: "E8ECF0",
	elideFg: "6E7781"
};

const LATIN = "Consolas";
const CJK = "微软雅黑";

function usage(code = 0) {
	const text = `diff_demo — code-change demo document (red/green shading) in one call

  node scripts/diff_demo.js <input.json> [options]
  git diff | node scripts/diff_demo.js --from-diff - [options]

Options
  --out <path>          override output .docx path
  --emit-config <path>  write the generated apply config and exit (no docx); "-" = stdout
  --from-diff <path|->  parse a unified diff instead of JSON ("-" = stdin)
  --font-size <pt>      code font size, default 9
  --title <text>        document title, default 代码改动演示
  --no-line-numbers     omit the old/new line-number columns
  --include <glob>      keep only matching files (repeatable); * spans directories
  --exclude <glob>      drop matching files (repeatable), applied after --include
  --dry-run             pass through to apply.js (nothing written)
  -h, --help            this text

Line kinds: del · ins · ctx · elide. See references/diff-demo.md.`;
	console.log(text);
	process.exit(code);
}

function die(msg) {
	console.error(`diff_demo: ${msg}`);
	process.exit(1);
}

// ---------- CLI ----------

const argv = process.argv.slice(2);
const opts = { out: null, emitConfig: null, fromDiff: null, fontSize: 9, title: null, lineNumbers: true, include: [], exclude: [], dryRun: false, input: null };

for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "-h" || a === "--help") usage(0);
	else if (a === "--dry-run") opts.dryRun = true;
	else if (a === "--out") opts.out = argv[++i];
	else if (a === "--emit-config") opts.emitConfig = argv[++i];
	else if (a === "--from-diff") opts.fromDiff = argv[++i];
	else if (a === "--font-size") opts.fontSize = Number(argv[++i]);
	else if (a === "--title") opts.title = argv[++i];
	else if (a === "--no-line-numbers") opts.lineNumbers = false;
	else if (a === "--include") opts.include.push(argv[++i]);
	else if (a === "--exclude") opts.exclude.push(argv[++i]);
	else if (a.startsWith("-")) die(`unknown option ${a}`);
	else opts.input = a;
}

if (!opts.input && !opts.fromDiff) usage(1);
if (!Number.isFinite(opts.fontSize) || opts.fontSize < 6 || opts.fontSize > 20) die("--font-size must be 6–20");

// ---------- unified diff parser ----------

/**
 * Parse `git diff` / unified diff text into hunk descriptors.
 * Marker characters are stripped; `text` keeps the source line verbatim
 * (leading spaces included — that is the indentation we must not lose).
 */
/** A file that changed without producing a single content row: rename with no
 *  edit, chmod, binary replacement. It still belongs in the document — "this
 *  file was renamed" is exactly what a reviewer needs to know. */
function isMetaOnly(meta) {
	return meta.status !== "modified" || meta.modeChanged === true;
}

function parseUnifiedDiff(text) {
	const hunks = [];
	let file = null;
	let cur = null;
	let consumed = false;
	// File-level status lines (`new file mode`, `deleted file mode`,
	// `rename from/to`, `old/new mode`, `Binary files`) all appear BEFORE the
	// first `@@` header. They must survive until the hunk is created, otherwise
	// the next `diff --git` resets state and the document can only say "编辑"
	// for a file that was in fact added, deleted or renamed.
	let meta = { status: "modified", oldFile: null, modeChanged: false };
	const resetMeta = () => {
		meta = { status: "modified", oldFile: null, modeChanged: false };
	};

	for (const raw of text.split(/\r?\n/)) {
		if (raw.startsWith("diff --git")) {
			// Flush the previous file if it carried only metadata. Without this
			// a rename / chmod / binary swap vanishes the moment the next
			// `diff --git` resets state — and the document silently implies
			// the file was never touched.
			if (file && !consumed && isMetaOnly(meta)) {
				hunks.push({ file, lines: [], ...meta, metaOnly: true });
			}
			cur = null;
			consumed = false;
			resetMeta();
			const m = raw.match(/^diff --git a\/(.+?) b\/(.+)$/);
			if (m) file = m[2];
			continue;
		}

		// ── file-level metadata: recorded, never emitted as a code row ──
		if (raw.startsWith("new file mode")) {
			meta.status = "added";
			continue;
		}
		if (raw.startsWith("deleted file mode")) {
			meta.status = "deleted";
			continue;
		}
		if (raw.startsWith("rename from ")) {
			meta.oldFile = raw.slice("rename from ".length).trim();
			if (meta.status === "modified") meta.status = "renamed";
			continue;
		}
		if (raw.startsWith("rename to ")) {
			if (meta.status === "modified") meta.status = "renamed";
			continue;
		}
		if (raw.startsWith("old mode ") || raw.startsWith("new mode ")) {
			meta.modeChanged = true;
			continue;
		}
		if (raw.startsWith("Binary files ") || raw === "GIT binary patch") {
			meta.status = "binary";
			continue;
		}
		if (raw.startsWith("similarity index ") || raw.startsWith("dissimilarity index ")) continue;

		if (raw.startsWith("+++ ")) {
			const cand = raw.slice(4).trim().replace(/^b\//, "");
			if (cand && cand !== "/dev/null") file = cand;
			continue;
		}
		if (raw.startsWith("--- ")) continue;

		if (raw.startsWith("@@")) {
			// Hunk header counts (`@@ -118,2 +118,3 @@`) are TOTAL lines per
			// side, not additions/deletions — deriving the stat from the visible
			// lines is the only way to keep it honest (+3 −2 vs the true +2 −1).
			// The START numbers, however, are exactly what the line-number
			// column needs: they seed the per-side counters.
			const hm = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
			cur = {
				file: file ?? "diff",
				lines: [],
				oldStart: hm ? Number(hm[1]) : null,
				newStart: hm ? Number(hm[2]) : null,
				...meta
			};
			consumed = true;
			hunks.push(cur);
			continue;
		}

		if (!cur) continue;
		if (raw.startsWith("\\")) continue; // \ No newline at end of file
		if (raw.startsWith("index ")) continue;

		const marker = raw[0];
		if (marker === "-") cur.lines.push(["del", raw.slice(1)]);
		else if (marker === "+") cur.lines.push(["ins", raw.slice(1)]);
		else if (marker === " ") cur.lines.push(["ctx", raw.slice(1)]);
		// A bare empty line is NOT a context row: git renders an empty source
		// line as " " (one space). Treating "" as ctx appended a phantom row
		// at the end of every patch whose last byte was a newline.
		else cur = null; // trailing prose / next file header
	}

	// Trailing file: same flush as the `diff --git` branch, for the last entry.
	if (file && !consumed && isMetaOnly(meta)) {
		hunks.push({ file, lines: [], ...meta, metaOnly: true });
	}

	return hunks.filter((h) => h.metaOnly || h.lines.length);
}

// ---------- input normalization ----------

/** Accept `["del", text]`, `{ t: "del", text }` and `{ elide: N }` alike. */
function normalizeLine(entry) {
	if (Array.isArray(entry)) {
		if (entry[0] === "elide") return { kind: "elide", count: Number(entry[1]) };
		return { kind: entry[0], text: entry[1] ?? "" };
	}
	if (entry && typeof entry === "object") {
		if ("elide" in entry) return { kind: "elide", count: Number(entry.elide) };
		const kind = entry.t ?? entry.kind ?? entry.type;
		return { kind, text: entry.text ?? "" };
	}
	return null;
}

const HUNK_KEYS = ["file", "stat", "lines", "status", "oldFile", "modeChanged", "metaOnly", "oldStart", "newStart"];

function normalizeHunks(rawHunks, fallbackFile, fallbackStat) {
	if (!Array.isArray(rawHunks) || !rawHunks.length) die("input has no hunks");

	return rawHunks.map((h, hi) => {
		// A misspelt key silently drops a feature: `startOld` instead of
		// `oldStart` removed the line-number column with no warning at all.
		const unknown = Object.keys(h).filter((k) => !HUNK_KEYS.includes(k));
		if (unknown.length) {
			const hint = unknown.some((k) => /^(startOld|startNew|oldLine|newLine)$/i.test(k))
				? '  hint: the seed fields are "oldStart" / "newStart".'
				: "";
			die(`hunks[${hi}]: unknown key(s) ${unknown.map((k) => `"${k}"`).join(", ")} — allowed: ${HUNK_KEYS.join(", ")}${hint}`);
		}

		const lines = (h.lines ?? [])
			.map(normalizeLine)
			.filter(Boolean)
			.map((l) => {
				if (l.kind === "elide") {
					if (!Number.isFinite(l.count) || l.count <= 0) die(`hunks[${hi}]: elide needs a positive count`);
					return { kind: "elide", count: Math.round(l.count) };
				}
				if (l.kind !== "del" && l.kind !== "ins" && l.kind !== "ctx") {
					die(`hunks[${hi}]: unknown line kind "${l.kind}" (expected del | ins | ctx | elide)`);
				}
				if (typeof l.text !== "string") die(`hunks[${hi}]: ${l.kind} line needs text`);
				return { kind: l.kind, text: l.text };
			});

		// A metadata-only file legitimately has no code rows — it renders as a
		// file header with a status word and nothing under it.
		if (!lines.length && h.metaOnly !== true && h.status !== "binary") die(`hunks[${hi}] has no lines`);

		const ins = lines.filter((l) => l.kind === "ins").length;
		const del = lines.filter((l) => l.kind === "del").length;
		const derived = `+${ins}  −${del}`;

		return {
			file: h.file ?? fallbackFile ?? "diff",
			stat: h.stat ?? fallbackStat ?? derived,
			// A stat that disagrees with the visible lines is legitimate (folded
			// diff), but only when the document says so.
			elided: lines.some((l) => l.kind === "elide"),
			// File-level status travels with the hunk so the header can say
			// 新增 / 删除 / 重命名 instead of a bare `编辑 +0 −1`.
			status: h.status ?? "modified",
			oldFile: h.oldFile ?? null,
			modeChanged: h.modeChanged === true,
			// `binary` can never carry diff lines, so honour the status instead
			// of forcing a hand-written config to also set `metaOnly` — the
			// error ("has no lines") pointed at the wrong field otherwise.
			metaOnly: h.metaOnly === true || h.status === "binary",
			// Seed values for the line-number column; null when the source
			// (hand-written JSON) carries no `@@` header to derive them from.
			oldStart: Number.isFinite(h.oldStart) ? h.oldStart : null,
			newStart: Number.isFinite(h.newStart) ? h.newStart : null,
			lines
		};
	});
}

// ---------- config synthesis ----------

function buildStyles(size) {
	const linePt = `${Math.round(size * 1.45 * 10) / 10}pt`; // exact → immune to docGrid
	const mono = { fontLatin: LATIN, fontCJK: CJK, size };
	const lineBase = {
		...mono,
		spaceBefore: 0,
		spaceAfter: 0,
		lineSpacing: linePt,
		firstLineIndent: 0
	};

	return [
		{
			id: "DocTitle",
			name: "演示标题",
			basedOn: "Normal",
			fontLatin: "Segoe UI",
			fontCJK: CJK,
			size: Math.max(14, Math.round(size * 2)),
			bold: true,
			color: PALETTE.titleFg,
			spaceBefore: 0,
			spaceAfter: 3,
			lineSpacing: 1.2 // multiplier is fine on a one-line title; grid hit is negligible
		},
		{
			id: "DocLead",
			name: "导语说明",
			basedOn: "Normal",
			fontLatin: "Segoe UI",
			fontCJK: CJK,
			size: Math.max(9, size + 1),
			color: PALETTE.leadFg,
			spaceBefore: 0,
			spaceAfter: 5,
			// 1.25 rather than 1.4: the lead is multi-line prose sitting right
			// above the summary table, and every point it spends pushes the
			// last code row onto a second page as an orphan line.
			lineSpacing: 1.1
		},
		{
			id: "DiffFileHead",
			name: "改动文件头",
			basedOn: "Normal",
			...lineBase,
			bold: true,
			color: PALETTE.headFg,
			shading: { fill: PALETTE.headBg }
		},
		{
			id: "DiffDel",
			name: "删除行",
			basedOn: "Normal",
			...lineBase,
			color: PALETTE.delFg,
			shading: { fill: PALETTE.delBg }
		},
		{
			id: "DiffIns",
			name: "新增行",
			basedOn: "Normal",
			...lineBase,
			color: PALETTE.insFg,
			shading: { fill: PALETTE.insBg }
		},
		{
			id: "DiffCtx",
			name: "上下文行",
			basedOn: "Normal",
			...lineBase,
			color: PALETTE.ctxFg,
			shading: { fill: PALETTE.ctxBg }
		},
		{
			id: "DiffElide",
			name: "省略行",
			basedOn: "Normal",
			...lineBase,
			color: PALETTE.elideFg,
			alignment: "center",
			shading: { fill: PALETTE.elideBg }
		},
		{
			id: "Gap",
			name: "间隔",
			basedOn: "Normal",
			fontLatin: "Segoe UI",
			fontCJK: CJK,
			size: 2,
			spaceBefore: 0,
			spaceAfter: 0,
			lineSpacing: 1
		},
		{
			id: "SummaryTableHead",
			name: "改动汇总表头",
			basedOn: "Normal",
			fontLatin: "Segoe UI",
			fontCJK: CJK,
			size,
			bold: true,
			color: PALETTE.headFg,
			spaceBefore: 0,
			spaceAfter: 0,
			lineSpacing: `${Math.round(size * 1.6 * 10) / 10}pt`
		},
		{
			id: "SummaryTableText",
			name: "改动汇总正文",
			basedOn: "Normal",
			fontLatin: LATIN,
			fontCJK: CJK,
			size,
			color: PALETTE.ctxFg,
			spaceBefore: 0,
			spaceAfter: 0,
			lineSpacing: `${Math.round(size * 1.6 * 10) / 10}pt`
		}
	];
}

function para(styleId, text, paraFormat) {
	const block = { type: "paragraph", styleId, text: [{ text }] };
	if (paraFormat) block.paraFormat = paraFormat;
	return block;
}

/**
 * One hunk → paragraphs. Gutter width is one character:
 * `del` gets `-`, `ins` gets `+`, `ctx` gets a space so its text origin
 * matches the text origin of the neighbouring `-`/`+` lines.
 */
const STATUS_LABEL = { added: "新增", deleted: "删除", renamed: "重命名", binary: "二进制", modified: "编辑" };

/**
 * File-header label. The stat column alone (`+0 −1`) cannot distinguish "one
 * line removed" from "the whole file was deleted", and a rename is invisible
 * entirely — so the status word is what makes the header readable.
 */
function fileHeadLabel(hunk) {
	const status = hunk.status ?? "modified";
	const label = status === "modified" && hunk.modeChanged ? "权限" : STATUS_LABEL[status] ?? "编辑";
	const name = status === "renamed" && hunk.oldFile
		? `${basename(hunk.oldFile)} → ${basename(hunk.file)}`
		: basename(hunk.file);
	return { label, name };
}

/**
 * Change summary table. The lead only lists file names; a reviewer opening the
 * document needs the shape of the change first — how many files, which were
 * added or deleted, and where the volume sits — before reading any hunk.
 */
function summaryTable(hunks) {
	const cell = (text, styleId) => ({ content: [{ type: "paragraph", styleId, text: [{ text }] }] });
	const count = (h, kind) => h.lines.filter((l) => l.kind === kind).length;

	const rows = [["文件", "状态", "新增", "删除"].map((t) => cell(t, "SummaryTableHead"))];
	for (const h of hunks) {
		const { label, name } = fileHeadLabel(h);
		const status = h.metaOnly ? label : h.elided ? `${label} · 节选` : label;
		rows.push([
			cell(name, "SummaryTableText"),
			cell(status, "SummaryTableText"),
			cell(h.metaOnly ? "—" : `+${count(h, "ins")}`, "SummaryTableText"),
			cell(h.metaOnly ? "—" : `−${count(h, "del")}`, "SummaryTableText")
		]);
	}

	return {
		type: "table",
		headerRows: 1,
		headerStyle: "SummaryTableHead",
		borders: "three-line",
		padding: "0.05cm",
		rows
	};
}

function hunkParagraphs(hunk, lineWidth) {
	const out = [];
	const { label, name } = fileHeadLabel(hunk);
	// Three colours, three meanings: file name reads as the subject, `+n` as
	// growth, `−m` as loss. A single-colour header makes the stat a grey
	// footnote nobody parses. Each token is its own run — the colour is
	// semantic, not decorative.
	const runs = [{ text: `${label}  ` }, { text: name, format: { color: PALETTE.fileNameFg } }];
	if (!hunk.metaOnly && hunk.stat) {
		runs.push({ text: "     " });
		hunk.stat.trim().split(/\s+/).filter(Boolean).forEach((tok, i) => {
			const color = tok.startsWith("+") ? PALETTE.insFg : /^[−-]/.test(tok) ? PALETTE.delFg : PALETTE.headFg;
			if (i) runs.push({ text: "  " });
			runs.push({ text: tok, format: { color } });
		});
	}
	if (hunk.elided) runs.push({ text: "   · 节选" });
	// A file header stranded at the foot of a page, cut off from the rows it
	// introduces, reads as an empty section. `keepNext` lives on paraFormat,
	// not on the style: styles[] rejects it.
	out.push({ type: "paragraph", styleId: "DiffFileHead", text: runs, paraFormat: { keepNext: true } });

	// Line numbers need a seed from the `@@` header. Hand-written JSON has no
	// header, so it keeps the bare 1-char gutter rather than inventing numbers.
	const useNumbers = opts.lineNumbers !== false
		&& Number.isFinite(hunk.oldStart) && Number.isFinite(hunk.newStart);
	let oldNo = hunk.oldStart ?? 1;
	let newNo = hunk.newStart ?? 1;
	const pad = (n) => (n === null ? " ".repeat(lineWidth) : String(n).padStart(lineWidth));

	for (const l of hunk.lines) {
		if (l.kind === "elide") {
			out.push(para("DiffElide", `⋯  省略 ${l.count} 行  ⋯`));
			// Hidden rows are overwhelmingly context, so advance both sides —
			// otherwise every row after a fold reports a wrong number.
			oldNo += l.count;
			newNo += l.count;
			continue;
		}
		const styleId = l.kind === "del" ? "DiffDel" : l.kind === "ins" ? "DiffIns" : "DiffCtx";
		let prefix;
		if (!useNumbers) {
			prefix = l.kind === "del" ? "-" : l.kind === "ins" ? "+" : " ";
		} else if (l.kind === "del") {
			prefix = `${pad(oldNo)} ${pad(null)} -`;
			oldNo += 1;
		} else if (l.kind === "ins") {
			prefix = `${pad(null)} ${pad(newNo)} +`;
			newNo += 1;
		} else {
			prefix = `${pad(oldNo)} ${pad(newNo)}  `;
			oldNo += 1;
			newNo += 1;
		}
		out.push(para(styleId, prefix + l.text));
	}
	return out;
}

function defaultLead(hunks) {
	const files = [...new Set(hunks.map((h) => basename(h.file)))].join("、");
	const elided = hunks.some((h) => h.elided);
	const tail = elided ? "省略部分以「⋯ 省略 N 行 ⋯」标注，统计数字取自原始 diff。" : "";
	const markerAt = opts.lineNumbers === false ? "行首" : "标记列";
	return `以下为${files}的变更。红底为删除行（${markerAt} −），绿底为新增行（${markerAt} +），灰底为未改动的上下文行。${tail}`;
}

function buildConfig(input) {
	const hunks = normalizeHunks(input.hunks, input.file, input.stat);
	const size = input.fontSize ?? opts.fontSize;

	const output = opts.out ?? input.output;
	if (!output) die("input has no `output` path (or pass --out)");

	const body = [];
	body.push(para("DocTitle", opts.title ?? input.title ?? "代码改动演示"));
	body.push(para("DocLead", input.lead ?? defaultLead(hunks)));
	body.push(summaryTable(hunks));
	body.push(para("Gap", " "));

	const maxLineNo = hunks.reduce((max, h) => {
		const start = Math.max(h.oldStart ?? 0, h.newStart ?? 0);
		return Math.max(max, start + h.lines.length);
	}, 0);
	const lineWidth = Math.max(3, String(Math.max(maxLineNo, 1)).length);

	hunks.forEach((h, i) => {
		if (i > 0) body.push(para("Gap", " "));
		body.push(...hunkParagraphs(h, lineWidth));
	});

	return {
		output: isAbsolute(output) ? output : resolve(process.cwd(), output),
		// Diff source text is inherently CJK ↔ Latin mixed (Chinese prose in code
		// comments, `N 行` counters, path names). Word's autoSpaceDE/DN already
		// renders those gaps; typing ASCII spaces on top makes them too wide.
		// The advisory is therefore pure noise for this document class.
		lint: { panguSpacing: false },
		styles: buildStyles(size),
		edits: [
			{
				op: "replace",
				at: { type: "range", from: 1, to: 1 },
				with: body
			}
		]
	};
}

// ---------- run ----------

/** `*` spans directories on purpose: `--exclude "*lock*"` should also catch
 *  `sub/dir/package-lock.json`, which is what a reviewer means by it. */
const globToRegex = (g) =>
	new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);

/** A whole-repo `git diff` is mostly noise: lock files, generated assets,
 *  snapshots. Filtering happens on the parsed hunks so the summary table and
 *  the lead agree with what is actually rendered. */
function filterHunks(input) {
	if (!opts.include.length && !opts.exclude.length) return input;
	const inc = opts.include.map(globToRegex);
	const exc = opts.exclude.map(globToRegex);
	const norm = (f) => String(f ?? "").replace(/\\/g, "/");

	const kept = input.hunks.filter((h) => {
		const f = norm(h.file);
		if (inc.length && !inc.some((r) => r.test(f))) return false;
		return !exc.some((r) => r.test(f));
	});
	if (!kept.length) {
		die(`no file matched --include/--exclude — the diff has ${input.hunks.length} file(s): ${input.hunks.slice(0, 5).map((h) => norm(h.file)).join(", ")}${input.hunks.length > 5 ? " …" : ""}`);
	}
	const dropped = input.hunks.length - kept.length;
	if (dropped) console.error(`diff_demo: filtered out ${dropped} of ${input.hunks.length} file(s)`);
	return { ...input, hunks: kept };
}

let input;

if (opts.fromDiff) {
	const patch =
		opts.fromDiff === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(process.cwd(), opts.fromDiff), "utf8");
	if (!patch.trim()) die("diff input is empty");
	const hunks = parseUnifiedDiff(patch);
	if (!hunks.length) die("no hunks found in the diff (is it a unified diff with @@ headers?)");
	input = { output: opts.out, hunks };
	input = filterHunks(input);
} else {
	const p = resolve(process.cwd(), opts.input);
	if (!existsSync(p)) die(`input not found: ${p}`);
	input = JSON.parse(readFileSync(p, "utf8"));
	if (input.output && !isAbsolute(input.output)) input.output = resolve(dirname(p), input.output);
	input = filterHunks(input);
}

const config = buildConfig(input);

if (opts.emitConfig) {
	// "-" = stdout, so callers (contract tests, pipelines) can inspect the
	// generated config without touching disk.
	if (opts.emitConfig === "-") {
		process.stdout.write(JSON.stringify(config, null, 2) + "\n");
	} else {
		const target = resolve(process.cwd(), opts.emitConfig);
		writeFileSync(target, JSON.stringify(config, null, 2) + "\n", "utf8");
		console.log(`config written: ${target}`);
	}
	process.exit(0);
}

const tmp = join(tmpdir(), `diff_demo_${process.pid}_${Date.now()}.json`);
writeFileSync(tmp, JSON.stringify(config, null, 2), "utf8");

let keepTmp = false;
try {
	const args = [APPLY];
	if (opts.dryRun) args.push("--dry-run");
	args.push(tmp);
	execFileSync(process.execPath, args, { stdio: "inherit", cwd: ROOT });
} catch (e) {
	// apply already printed its own diagnosis to the inherited stderr. The
	// default `Command failed: node ... /tmp/diff_demo_…json` stack buries it
	// under six frames and names a temp file we were about to delete, so the
	// user sees noise instead of the cause. Keep the config and say where.
	console.error(`diff_demo: apply failed (exit ${e.status ?? "?"}) — the generated config is kept at ${tmp}`);
	keepTmp = true;
	process.exitCode = 1;
} finally {
	if (!keepTmp) {
		try {
			unlinkSync(tmp);
		} catch {
			/* temp file cleanup is best-effort */
		}
	}
}
