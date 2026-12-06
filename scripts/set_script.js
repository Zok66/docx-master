#!/usr/bin/env node
/**
 * `set_script` — apply superscript / subscript to every text match in a .docx.
 *
 * Why a separate tool: `apply`'s `format` op carries `runFormat` but targets a
 * whole paragraph, and `set-run` targets one run at a time — so "make every
 * [1]–[7] cite superscript" meant finding each hit, splitting the run by hand,
 * and writing one op per hit. This tool does the split: it walks the paragraph's
 * character stream, matches a regex, and cuts the matched span out as its own
 * run carrying `w:vertAlign`.
 *
 * Splitting (not rebuilding) is the whole point — a match that straddles runs
 * of different formatting keeps both sides intact. `replace_text` rebuilds such
 * a paragraph into its first run, which would smear one rPr across the sentence.
 *
 * Usage:
 *   node scripts/set_script.js in.docx --pattern "\\[\\d+\\]" --to superscript
 *   node scripts/set_script.js in.docx --preset cite --to superscript
 *   node scripts/set_script.js in.docx --pattern "\\d+" --to subscript --paragraph 12
 *   node scripts/set_script.js in.docx --normalize-unicode --pattern "(?<=H)\\d+" --to subscript
 *   node scripts/set_script.js in.docx --pattern "\\[\\d+\\]" --to baseline   # undo
 */
import { g as DocxReader, v as serializeXml } from "./_shared/xml-utils.js";
import { mergeRunsInDocument, selectMergeParts } from "./_shared/merge-runs.js";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

const ELEMENT_NODE = 1;
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

/** `w:rPr` child order (ECMA-376 CT_RPr). `vertAlign` sits after `fitText`,
 * before `rtl` — inserting at the wrong slot makes Word drop the element. */
const RPR_ORDER = [
	"rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike",
	"dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid",
	"vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz",
	"szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign",
	"rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"
];

/** Presets for patterns that are easy to get subtly wrong. Only `cite` ships:
 * a wrong preset silently rewrites body text, which is worse than typing a regex. */
const PRESETS = {
	cite: "\\[\\d+(?:\\s*[,，\\-–~]\\s*\\d+)*\\]"
};

// Unicode pre-composed script characters. These LOOK like super/subscripts but
// are ordinary characters: they do not scale with the run, they break search for
// "m2", and changing the font does not affect them. `--normalize-unicode` turns
// them back into ASCII so a normal pattern can match and real formatting applies.
const SUP_CHARS = {
	"⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6",
	"⁷": "7", "⁸": "8", "⁹": "9", "⁺": "+", "⁻": "-", "⁼": "=", "⁽": "(",
	"⁾": ")", "ⁿ": "n", "ⁱ": "i"
};
const SUB_CHARS = {
	"₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5", "₆": "6",
	"₇": "7", "₈": "8", "₉": "9", "₊": "+", "₋": "-", "₌": "=", "₍": "(",
	"₎": ")", "ₐ": "a", "ₑ": "e", "ₒ": "o", "ₓ": "x", "ₔ": "ə", "ₕ": "h",
	"ₖ": "k", "ₗ": "l", "ₘ": "m", "ₙ": "n", "ₚ": "p", "ₛ": "s", "ₜ": "t"
};

function usage(code = 0) {
	const text = `set_script — batch superscript / subscript on regex matches

  node scripts/set_script.js <in.docx> --pattern <regex> --to <target> [options]
  node scripts/set_script.js <in.docx> --normalize-unicode [options]

Required (one of the two modes)
  --pattern <regex>       text to mark (JavaScript regex source; see --literal)
  --to <target>           superscript | subscript | baseline
                          (baseline = REMOVE an existing super/subscript)
  --preset <name>         shorthand for a well-known pattern; currently:
                          cite  →  [1] / [1,2] / [1-3]  (GB/T 7714 顺序编码制)
  --normalize-unicode     rewrite pre-composed script characters (¹²³ ₂ ⁿ …)
                          into ASCII + real vertAlign. Direction comes from the
                          character itself, so --to is not needed; combine with
                          --pattern only when you also want to mark plain text.

Options
  --literal               treat --pattern as a literal string
  --flags <flags>         regex flags, default "g" (a missing "g" is added)
  --paragraph <N>         only process paragraph #N (1-based, same index as overview)
  --size <len>            also set the run size (e.g. "7pt"); omit to keep the
                          run's size and let Word's ~65% superscript scale apply
  --parts <list>          EXTRA parts: header | footer | notes | all
                          (word/document.xml is ALWAYS processed)
  --out <path>            output .docx, default <name>_scripted.docx
  --dry-run               report what would change, write nothing
  --json                  machine-readable report
  -h, --help              this text

What it does NOT do: decide for you. A cite marker, a chemistry subscript and a
power exponent are the same XML — only context tells them apart. Read
references/inline-scripts.md before choosing a pattern, and prefer a pattern
narrow enough that it cannot match body prose by accident.

Idempotent: a match already carrying the requested vertAlign is counted as
"already" and left untouched, so re-running is safe.`;
	console.log(text);
	process.exit(code);
}

function die(msg) {
	console.error(`set_script: ${msg}`);
	process.exit(1);
}

// ---------- CLI ----------

const argv = process.argv.slice(2);
const opts = {
	input: null,
	pattern: null,
	preset: null,
	to: null,
	literal: false,
	flags: "g",
	paragraph: null,
	normalizeUnicode: false,
	size: null,
	parts: "body",
	out: null,
	dryRun: false,
	json: false
};

function takeValue(name, i) {
	const v = argv[i];
	if (v === undefined) die(`${name} requires a value`);
	if (/^--[a-zA-Z]/.test(v)) die(`${name} requires a value, got the next option "${v}"`);
	return v;
}

for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "-h" || a === "--help") usage(0);
	else if (a === "--pattern") opts.pattern = takeValue(a, ++i);
	else if (a === "--preset") opts.preset = takeValue(a, ++i);
	else if (a === "--to") opts.to = takeValue(a, ++i);
	else if (a === "--literal") opts.literal = true;
	else if (a === "--regex") opts.literal = false;
	else if (a === "--flags") opts.flags = takeValue(a, ++i);
	else if (a === "--paragraph") opts.paragraph = Number(takeValue(a, ++i));
	else if (a === "--normalize-unicode") opts.normalizeUnicode = true;
	else if (a === "--size") opts.size = takeValue(a, ++i);
	else if (a === "--parts") opts.parts = takeValue(a, ++i);
	else if (a === "--out") opts.out = takeValue(a, ++i);
	else if (a === "--dry-run") opts.dryRun = true;
	else if (a === "--json") opts.json = true;
	else if (a.startsWith("-")) die(`unknown option ${a}`);
	else if (!opts.input) opts.input = a;
	else die(`unexpected argument ${a}`);
}

if (!opts.input) usage(1);

const VALID_TO = ["superscript", "subscript", "baseline"];
if (opts.to != null && !VALID_TO.includes(opts.to)) {
	die(`--to "${opts.to}" is not valid — must be one of ${VALID_TO.join(" | ")}`);
}

if (opts.preset != null && opts.pattern != null) {
	die("give either --preset or --pattern, not both — --preset already supplies the pattern");
}
	if (opts.preset != null) {
		const p = PRESETS[opts.preset];
		if (!p) die(`unknown --preset "${opts.preset}" — available: ${Object.keys(PRESETS).join(", ")}`);
		opts.pattern = p;
	}

	// Two independent jobs: rewrite pre-composed script characters (direction
	// from the character), and mark regex matches (direction from --to).
	if (!opts.pattern && !opts.normalizeUnicode) {
		die("nothing to do — give --pattern (with --to) or --normalize-unicode");
	}
	if (opts.pattern != null && !opts.to) {
		die(`--pattern needs --to — one of ${VALID_TO.join(" | ")}`);
	}
	if (opts.pattern != null && opts.pattern === "") {
		die("--pattern is empty — it would match every character boundary");
	}
	if (opts.paragraph != null && (!Number.isInteger(opts.paragraph) || opts.paragraph < 1)) {
		die("--paragraph must be a positive integer (1-based paragraph index)");
	}

if (!opts.flags.includes("g")) opts.flags += "g";

const VALID_PARTS = ["body", "header", "headers", "footer", "footers", "notes", "footnotes", "endnotes", "all"];
if (opts.parts != null) {
	const bad = opts.parts
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean)
		.filter((p) => !VALID_PARTS.includes(p));
	if (bad.length) {
		die(`unknown --parts value(s) ${bad.map((b) => `"${b}"`).join(", ")} — allowed: ${VALID_PARTS.join(", ")}`);
	}
}

const inputAbs = resolve(opts.input);
if (!existsSync(inputAbs)) die(`input not found: ${inputAbs}`);
if (!/\.docx$/i.test(inputAbs)) die("input must be a .docx (convert .doc first: python pro/scripts/soffice.py --headless --convert-to docx file.doc)");

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const source = opts.pattern == null ? null : opts.literal ? escapeRegex(opts.pattern) : opts.pattern;
if (source != null) {
	try {
		new RegExp(source, opts.flags);
	} catch (e) {
		die(`invalid regex /${source}/${opts.flags} — ${e.message}`);
	}
	// A zero-length match would mark nothing but loop forever on the same offset.
	const probe = new RegExp(source, opts.flags.replace(/g/g, "") + "g");
	const m = probe.exec("x");
	if (m && m[0] === "") {
		die(`pattern /${source}/ matches the empty string — it cannot identify a span to mark`);
	}
}

const outAbs = opts.out
	? resolve(opts.out)
	: join(dirname(inputAbs), `${basename(inputAbs, extname(inputAbs))}_scripted.docx`);

// Same contract as `apply`: the input is never modified. In-place rewriting
// would leave the user with a half-written file if anything failed mid-write.
if (outAbs === inputAbs) {
	die(`--out must differ from the input — the original is never modified. Omit --out (defaults to <name>_scripted.docx) or give another path.`);
}

// ---------- DOM helpers ----------

function childrenNS(node, localName) {
	const out = [];
	for (let c = node.firstChild; c; c = c.nextSibling) {
		if (c.nodeType === ELEMENT_NODE && c.namespaceURI === W_NS && c.localName === localName) out.push(c);
	}
	return out;
}

function firstChildNS(node, localName) {
	for (let c = node.firstChild; c; c = c.nextSibling) {
		if (c.nodeType === ELEMENT_NODE && c.namespaceURI === W_NS && c.localName === localName) return c;
	}
	return null;
}

function collectParagraphs(root, out = []) {
	if (root.localName === "p" && root.namespaceURI === W_NS) out.push(root);
	for (let c = root.firstChild; c; c = c.nextSibling) {
		if (c.nodeType === ELEMENT_NODE) collectParagraphs(c, out);
	}
	return out;
}

/** Every `w:r` of one paragraph, excluding runs inside nested paragraphs. */
function collectRuns(p, out = []) {
	const walk = (node, isRoot) => {
		for (let c = node.firstChild; c; c = c.nextSibling) {
			if (c.nodeType !== ELEMENT_NODE) continue;
			if (c.namespaceURI === W_NS) {
				if (!isRoot && c.localName === "p") continue;
				if (c.localName === "r") {
					out.push(c);
					continue;
				}
			}
			walk(c, false);
		}
	};
	walk(p, true);
	return out;
}

/**
 * A run is "simple" when its only content is `w:rPr?` + exactly one `w:t`.
 * Only simple runs can be split at a character offset without guessing where
 * the other children (breaks, tabs, field chars, drawings) belong.
 */
function isSimpleRun(run) {
	const kids = [];
	for (let c = run.firstChild; c; c = c.nextSibling) {
		if (c.nodeType === ELEMENT_NODE && c.namespaceURI === W_NS) kids.push(c.localName);
	}
	return kids.length >= 1 && kids.filter((k) => k === "t").length === 1 && kids.every((k) => k === "t" || k === "rPr");
}

/** Paragraph text stream: every `w:t` in document order, with the run that owns it. */
function textItems(p) {
	const items = [];
	let pos = 0;
	const walk = (node, isRoot) => {
		for (let c = node.firstChild; c; c = c.nextSibling) {
			if (c.nodeType !== ELEMENT_NODE) continue;
			if (c.namespaceURI === W_NS) {
				if (!isRoot && c.localName === "p") continue;   // nested text box
				if (c.localName === "delText" || c.localName === "instrText") continue;
				if (c.localName === "t") {
					const run = c.parentNode;
					const text = c.textContent ?? "";
					if (text) items.push({ t: c, run, text, start: pos, simple: run && isSimpleRun(run) });
					pos += text.length;
					continue;
				}
			}
			walk(c, false);
		}
	};
	walk(p, true);
	return items;
}

function insertInOrder(parent, child, localName) {
	const idx = RPR_ORDER.indexOf(localName);
	for (let c = parent.firstChild; c; c = c.nextSibling) {
		if (c.nodeType !== ELEMENT_NODE || c.namespaceURI !== W_NS) continue;
		const other = RPR_ORDER.indexOf(c.localName);
		if (other > idx) {
			parent.insertBefore(child, c);
			return;
		}
	}
	parent.appendChild(child);
}

function setVertAlign(run, target, doc) {
	let rPr = firstChildNS(run, "rPr");
	if (!rPr) {
		rPr = doc.createElementNS(W_NS, "w:rPr");
		run.insertBefore(rPr, run.firstChild);
	}
	let va = firstChildNS(rPr, "vertAlign");
	if (target === "baseline") {
		// `w:vertAlign val="baseline"` is legal but Word shows it as an explicit
		// off-toggle; removing the element lets the style cascade decide again.
		if (va) rPr.removeChild(va);
		return;
	}
	if (!va) {
		va = doc.createElementNS(W_NS, "w:vertAlign");
		insertInOrder(rPr, va, "vertAlign");
	}
	va.setAttributeNS(W_NS, "w:val", target);
}

function runVertAlign(run) {
	const rPr = firstChildNS(run, "rPr");
	if (!rPr) return null;
	const va = firstChildNS(rPr, "vertAlign");
	if (!va) return null;
	return va.getAttributeNS(W_NS, "val") || null;
}

function setRunSize(run, size, doc) {
	const half = Math.round(size * 2);
	let rPr = firstChildNS(run, "rPr");
	if (!rPr) {
		rPr = doc.createElementNS(W_NS, "w:rPr");
		run.insertBefore(rPr, run.firstChild);
	}
	for (const name of ["sz", "szCs"]) {
		let el = firstChildNS(rPr, name);
		if (!el) {
			el = doc.createElementNS(W_NS, `w:${name}`);
			insertInOrder(rPr, el, name);
		}
		el.setAttributeNS(W_NS, "w:val", String(half));
	}
}

/** Clone a simple run with different text, preserving `xml:space` when needed. */
function cloneWithText(run, text) {
	const clone = run.cloneNode(true);
	const t = firstChildNS(clone, "t");
	t.textContent = text;
	if (/^\s|\s$/.test(text)) t.setAttributeNS(XML_NS, "xml:space", "preserve");
	else t.removeAttributeNS(XML_NS, "space");
	return clone;
}

// ---------- splitting ----------

/**
 * Cut `[from, to)` (paragraph-relative character offsets) into its own run and
 * mark it. Re-collects the stream first: a previous cut replaced run nodes, so
 * stale item references would point at detached elements.
 * Returns how many runs were marked / needed the whole-run fallback.
 */
function markRange(p, from, to, target, doc, sizePt) {
	const items = textItems(p);
	const hits = items.filter((it) => it.start < to && it.start + it.text.length > from);
	const out = { crossRun: 0, complexRuns: 0 };
	if (hits.length === 0) return out;
	out.crossRun = hits.length > 1 ? 1 : 0;

	for (const it of hits) {
		if (!it.simple) {
			// Cannot split safely — mark the whole run and report the over-reach.
			setVertAlign(it.run, target, doc);
			if (sizePt != null) setRunSize(it.run, sizePt, doc);
			out.complexRuns += 1;
			continue;
		}
		const len = it.text.length;
		const a = Math.max(0, from - it.start);
		const b = Math.min(len, to - it.start);
		if (a === 0 && b === len) {
			setVertAlign(it.run, target, doc);
			if (sizePt != null) setRunSize(it.run, sizePt, doc);
			continue;
		}
		// Cut into at most three runs; the middle one is the marked span.
		const pieces = [];
		if (a > 0) pieces.push({ text: it.text.slice(0, a), mark: false });
		pieces.push({ text: it.text.slice(a, b), mark: true });
		if (b < len) pieces.push({ text: it.text.slice(b), mark: false });

		const parent = it.run.parentNode;
		const next = it.run.nextSibling;
		for (const piece of pieces) {
			const node = cloneWithText(it.run, piece.text);
			if (piece.mark) {
				setVertAlign(node, target, doc);
				if (sizePt != null) setRunSize(node, sizePt, doc);
			}
			parent.insertBefore(node, next);
		}
		parent.removeChild(it.run);
	}
	return out;
}

/** Every match whose span already carries `target` on all its runs. */
function alreadyMarked(p, from, to, target) {
	const items = textItems(p);
	const hits = items.filter((it) => it.start < to && it.start + it.text.length > from);
	if (hits.length === 0) return false;
	if (target === "baseline") return hits.every((it) => runVertAlign(it.run) == null);
	return hits.every((it) => runVertAlign(it.run) === target);
}

/**
 * Rewrite pre-composed script characters into ASCII + real `vertAlign`.
 *
 * Direction comes from the character itself (² is a superscript, ₂ a subscript),
 * not from `--to` — a document that mixes both needs no second pass. Contiguous
 * runs of the same kind collapse into one marked run so `²³` becomes a single
 * superscript "23" instead of two adjacent runs.
 *
 * Returns { sup, sub, skipped } — characters converted, and runs left alone
 * because they carry non-text children.
 */
function normalizeRun(run, doc) {
	const out = { sup: 0, sub: 0, skipped: 0 };
	const t = firstChildNS(run, "t");
	if (!t) return out;
	const text = t.textContent ?? "";
	if (!text) return out;

	const segs = [];
	let cur = { kind: "normal", text: "" };
	for (const ch of text) {
		const kind = SUP_CHARS[ch] ? "sup" : SUB_CHARS[ch] ? "sub" : "normal";
		const ascii = SUP_CHARS[ch] ?? SUB_CHARS[ch] ?? ch;
		if (kind !== cur.kind) {
			if (cur.text) segs.push(cur);
			cur = { kind, text: ascii };
		} else {
			cur.text += ascii;
		}
	}
	if (cur.text) segs.push(cur);

	if (!segs.some((s) => s.kind !== "normal")) return out;   // nothing to do
	if (!isSimpleRun(run)) {
		out.skipped += segs.filter((s) => s.kind !== "normal").reduce((n, s) => n + s.text.length, 0);
		return out;
	}

	const parent = run.parentNode;
	const next = run.nextSibling;
	for (const seg of segs) {
		const node = cloneWithText(run, seg.text);
		if (seg.kind !== "normal") {
			setVertAlign(node, seg.kind === "sup" ? "superscript" : "subscript", doc);
			if (seg.kind === "sup") out.sup += seg.text.length;
			else out.sub += seg.text.length;
		}
		parent.insertBefore(node, next);
	}
	parent.removeChild(run);
	return out;
}

/** Count pre-composed script characters without touching anything (advisory). */
function countUnicodeScripts(p) {
	let n = 0;
	for (const it of textItems(p)) {
		for (const ch of it.text) if (SUP_CHARS[ch] || SUB_CHARS[ch]) n += 1;
	}
	return n;
}

// ---------- run ----------

const report = {
	input: inputAbs,
	output: opts.dryRun ? null : outAbs,
	pattern: source,
	flags: opts.flags,
	to: opts.to,
	preset: opts.preset,
	parts: [],
	matches: 0,
	changed: 0,
	already: 0,
	crossRun: 0,
	complexRuns: 0,
	normalizedSup: 0,
	normalizedSub: 0,
	unicodeSeen: 0
};

const reader = await DocxReader.open(inputAbs);
const entries = reader.listEntries();
const parts = selectMergeParts(entries, opts.parts);
if (parts.length === 0) die("no fillable part found (word/document.xml missing?)");

const written = new Map();

for (const part of parts) {
	const doc = await reader.readXml(part);
	if (!doc) continue;
	const mergedRuns = mergeRunsInDocument(doc);

	const paraStats = { matches: 0, changed: 0, already: 0, crossRun: 0, complexRuns: 0, normalizedSup: 0, normalizedSub: 0, unicodeSeen: 0 };
	const paragraphs = collectParagraphs(doc.documentElement);
	const bodyOnly = part === "word/document.xml";

	paragraphs.forEach((p, i) => {
		const idx = i + 1;
		if (opts.paragraph != null && (!bodyOnly || idx !== opts.paragraph)) return;

		if (opts.normalizeUnicode) {
			// Snapshot the runs first: normalizeRun replaces nodes as it goes.
			for (const run of collectRuns(p)) {
				const r = normalizeRun(run, doc);
				paraStats.normalizedSup += r.sup;
				paraStats.normalizedSub += r.sub;
				if (r.skipped) paraStats.complexRuns += 1;
			}
		} else {
			paraStats.unicodeSeen += countUnicodeScripts(p);
		}

		if (source == null) return;

		const items = textItems(p);
		if (items.length === 0) return;
		const joined = items.map((it) => it.text).join("");

		// Fresh regex per paragraph: a shared `g` regex leaks lastIndex.
		const local = new RegExp(source, opts.flags);
		const ranges = [];
		let m;
		while ((m = local.exec(joined)) !== null) {
			if (m[0].length === 0) break;
			ranges.push([m.index, m.index + m[0].length]);
			if (local.lastIndex === m.index) local.lastIndex += 1;
		}
		if (ranges.length === 0) return;

		paraStats.matches += ranges.length;

		// Back to front: cutting later spans leaves earlier offsets valid.
		for (let k = ranges.length - 1; k >= 0; k--) {
			const [from, to] = ranges[k];
			if (alreadyMarked(p, from, to, opts.to)) {
				paraStats.already += 1;
				continue;
			}
			const res = markRange(p, from, to, opts.to, doc, opts.size != null ? opts.size : null);
			paraStats.changed += 1;
			paraStats.crossRun += res.crossRun;
			paraStats.complexRuns += res.complexRuns;
		}
	});

	report.parts.push({
		part: part.replace(/^word\//, ""),
		matches: paraStats.matches,
		changed: paraStats.changed,
		already: paraStats.already,
		crossRun: paraStats.crossRun,
		complexRuns: paraStats.complexRuns,
		normalizedSup: paraStats.normalizedSup,
		normalizedSub: paraStats.normalizedSub,
		unicodeSeen: paraStats.unicodeSeen,
		mergedRuns
	});
	report.matches += paraStats.matches;
	report.changed += paraStats.changed;
	report.already += paraStats.already;
	report.crossRun += paraStats.crossRun;
	report.complexRuns += paraStats.complexRuns;
	report.normalizedSup += paraStats.normalizedSup;
	report.normalizedSub += paraStats.normalizedSub;
	report.unicodeSeen += paraStats.unicodeSeen;

	const touched = paraStats.changed > 0 || paraStats.normalizedSup > 0 || paraStats.normalizedSub > 0;
	if (touched && !opts.dryRun) {
		written.set(part, serializeXml(doc));
	}
}

if (!opts.dryRun && written.size > 0) {
	await reader.copyAndModify(outAbs, written);
}

// ---------- report ----------

if (opts.json) {
	console.log(JSON.stringify(report, null, 2));
} else {
	const targetLabel = opts.to === "baseline" ? "清除上下标" : opts.to === "superscript" ? "上标" : opts.to === "subscript" ? "下标" : "—";
	console.log(`set_script — ${basename(inputAbs)}`);
	if (source != null) console.log(`  pattern    /${source}/${opts.flags}  →  ${targetLabel}`);
	if (opts.normalizeUnicode) console.log("  mode       Unicode 假角标归一（方向由字符本身决定）");
	if (opts.paragraph != null) console.log(`  scope      仅段落 #${opts.paragraph}`);
	for (const p of report.parts) {
		const mark = p.changed > 0 || p.normalizedSup > 0 || p.normalizedSub > 0 ? "✓" : "·";
		const bits = [];
		if (source != null) {
			bits.push(`${p.changed} 处已设置`);
			if (p.already) bits.push(`${p.already} 处已是目标状态`);
			if (p.crossRun) bits.push(`${p.crossRun} 处跨 run`);
		}
		if (p.normalizedSup || p.normalizedSub) {
			bits.push(`归一 上标 ${p.normalizedSup} 字 / 下标 ${p.normalizedSub} 字`);
		}
		if (p.complexRuns) bits.push(`${p.complexRuns} 个 run 含多元素已整段处理`);
		console.log(`  ${mark} ${p.part.padEnd(22)} ${bits.join(" · ") || "无命中"}`);
	}
	if (source != null) {
		console.log(`  total 匹配 ${report.matches} 处 · 设置 ${report.changed} 处 · 跳过 ${report.already} 处`);
	}
	if (report.normalizedSup || report.normalizedSub) {
		console.log(`  归一合计：上标 ${report.normalizedSup} 字符 · 下标 ${report.normalizedSub} 字符 → 已换成 ASCII + 真 vertAlign`);
	}
	if (report.complexRuns) {
		console.log(`  ! ${report.complexRuns} 个 run 含换行/制表/域等非文本子元素，无法按字符切分，已对整个 run 设置 —— 请目视核对这些位置`);
	}
	if (report.crossRun) {
		console.log(`  · ${report.crossRun} 处匹配跨多个 run，已逐 run 精确切分（两侧格式保持不变）`);
	}
	// Advisory: pre-composed script characters look right but behave wrong —
	// they do not scale with the run, and searching for "m2" misses "m²".
	if (!opts.normalizeUnicode && report.unicodeSeen > 0) {
		console.log(`  ! 文档中有 ${report.unicodeSeen} 个 Unicode 上下标字符（² ₁ ⁿ …）—— 它们只是长得像角标，字号/检索都不跟随；加 --normalize-unicode 可换成真角标`);
	}
	const bodyPart = report.parts.find((p) => p.part === "document.xml");
	const bodyWanted = opts.parts == null || /(^|,)\s*(body|all)\s*(,|$)/i.test(opts.parts);
	if (bodyPart && (bodyPart.changed > 0 || bodyPart.normalizedSup > 0) && !bodyWanted) {
		console.log(`  ! 正文也命中 ${bodyPart.changed} 处 —— word/document.xml 始终处理；只想改页眉请收窄 --pattern`);
	}
	if (source != null && report.changed === 0 && report.already > 0 && !report.normalizedSup && !report.normalizedSub) {
		console.log("  = 所有命中已是目标状态，未做修改（幂等）");
	}
	if (opts.dryRun) console.log("  dry run — nothing written");
	else if (written.size === 0) console.log("  no change — output not written");
	else console.log(`  output ${outAbs}`);
}
