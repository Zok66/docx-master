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
	headBg: "F2F3F5",
	headFg: "3D4451",
	delBg: "FDE8E8",
	delFg: "B42318",
	insBg: "E6F4EA",
	insFg: "057A55",
	ctxFg: "24292F",
	elideBg: "F6F8FA",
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
const opts = { out: null, emitConfig: null, fromDiff: null, fontSize: 9, title: "代码改动演示", dryRun: false, input: null };

for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "-h" || a === "--help") usage(0);
	else if (a === "--dry-run") opts.dryRun = true;
	else if (a === "--out") opts.out = argv[++i];
	else if (a === "--emit-config") opts.emitConfig = argv[++i];
	else if (a === "--from-diff") opts.fromDiff = argv[++i];
	else if (a === "--font-size") opts.fontSize = Number(argv[++i]);
	else if (a === "--title") opts.title = argv[++i];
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
function parseUnifiedDiff(text) {
	const hunks = [];
	let file = null;
	let cur = null;

	for (const raw of text.split(/\r?\n/)) {
		if (raw.startsWith("diff --git")) {
			cur = null;
			const m = raw.match(/^diff --git a\/(.+?) b\/(.+)$/);
			if (m) file = m[2];
			continue;
		}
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
			cur = { file: file ?? "diff", lines: [] };
			hunks.push(cur);
			continue;
		}

		if (!cur) continue;
		if (raw.startsWith("\\")) continue; // \ No newline at end of file
		if (raw.startsWith("index ") || raw.startsWith("new file") || raw.startsWith("deleted file")) continue;

		const marker = raw[0];
		if (marker === "-") cur.lines.push(["del", raw.slice(1)]);
		else if (marker === "+") cur.lines.push(["ins", raw.slice(1)]);
		else if (marker === " ") cur.lines.push(["ctx", raw.slice(1)]);
		else if (raw === "") cur.lines.push(["ctx", ""]);
		else cur = null; // trailing prose / next file header
	}

	return hunks.filter((h) => h.lines.length);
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

function normalizeHunks(rawHunks, fallbackFile, fallbackStat) {
	if (!Array.isArray(rawHunks) || !rawHunks.length) die("input has no hunks");

	return rawHunks.map((h, hi) => {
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

		if (!lines.length) die(`hunks[${hi}] has no lines`);

		const ins = lines.filter((l) => l.kind === "ins").length;
		const del = lines.filter((l) => l.kind === "del").length;
		const derived = `+${ins}  −${del}`;

		return {
			file: h.file ?? fallbackFile ?? "diff",
			stat: h.stat ?? fallbackStat ?? derived,
			// A stat that disagrees with the visible lines is legitimate (folded
			// diff), but only when the document says so.
			elided: lines.some((l) => l.kind === "elide"),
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
			spaceAfter: 6,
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
			spaceAfter: 10,
			lineSpacing: 1.4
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
			color: PALETTE.ctxFg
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
			size: 6,
			spaceBefore: 0,
			spaceAfter: 0,
			lineSpacing: 1
		}
	];
}

function para(styleId, text) {
	return { type: "paragraph", styleId, text: [{ text }] };
}

/**
 * One hunk → paragraphs. Gutter width is one character:
 * `del` gets `-`, `ins` gets `+`, `ctx` gets a space so its text origin
 * matches the text origin of the neighbouring `-`/`+` lines.
 */
function hunkParagraphs(hunk) {
	const out = [];
	const head = `编辑  ${basename(hunk.file)}     ${hunk.stat}${hunk.elided ? "   · 节选" : ""}`;
	out.push(para("DiffFileHead", head));

	for (const l of hunk.lines) {
		if (l.kind === "elide") {
			out.push(para("DiffElide", `⋯  省略 ${l.count} 行  ⋯`));
			continue;
		}
		const gutter = l.kind === "del" ? "-" : l.kind === "ins" ? "+" : " ";
		const styleId = l.kind === "del" ? "DiffDel" : l.kind === "ins" ? "DiffIns" : "DiffCtx";
		out.push(para(styleId, gutter + l.text));
	}
	return out;
}

function defaultLead(hunks) {
	const files = [...new Set(hunks.map((h) => basename(h.file)))].join("、");
	const elided = hunks.some((h) => h.elided);
	const tail = elided ? "省略部分以「⋯ 省略 N 行 ⋯」标注，统计数字取自原始 diff。" : "";
	return `以下为${files}的变更。红底为删除行（行首 −），绿底为新增行（行首 +），白底为未改动的上下文行。${tail}`;
}

function buildConfig(input) {
	const hunks = normalizeHunks(input.hunks, input.file, input.stat);
	const size = input.fontSize ?? opts.fontSize;

	const output = opts.out ?? input.output;
	if (!output) die("input has no `output` path (or pass --out)");

	const body = [];
	body.push(para("DocTitle", opts.title ?? input.title ?? "代码改动演示"));
	body.push(para("DocLead", input.lead ?? defaultLead(hunks)));

	hunks.forEach((h, i) => {
		if (i > 0) body.push(para("Gap", " "));
		body.push(...hunkParagraphs(h));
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

let input;

if (opts.fromDiff) {
	const patch =
		opts.fromDiff === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(process.cwd(), opts.fromDiff), "utf8");
	if (!patch.trim()) die("diff input is empty");
	const hunks = parseUnifiedDiff(patch);
	if (!hunks.length) die("no hunks found in the diff (is it a unified diff with @@ headers?)");
	input = { output: opts.out, hunks };
} else {
	const p = resolve(process.cwd(), opts.input);
	if (!existsSync(p)) die(`input not found: ${p}`);
	input = JSON.parse(readFileSync(p, "utf8"));
	if (input.output && !isAbsolute(input.output)) input.output = resolve(dirname(p), input.output);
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

try {
	const args = [APPLY];
	if (opts.dryRun) args.push("--dry-run");
	args.push(tmp);
	execFileSync(process.execPath, args, { stdio: "inherit", cwd: ROOT });
} finally {
	try {
		unlinkSync(tmp);
	} catch {
		/* temp file cleanup is best-effort */
	}
}
