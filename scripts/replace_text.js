#!/usr/bin/env node
/**
 * `replace_text` — regex find & replace across a .docx without touching layout.
 *
 * Why a separate tool instead of `apply` + `edits[]`: `replace` ops need a
 * paragraph locator per hit, so "change every 服务器 to 服务端" meant running
 * `find_text`, hand-collecting paragraph numbers, and writing one op per hit.
 * The text is also fragmented across runs by Word's editing history, so a
 * phrase visible on the page is often not one contiguous `w:t` — a naive
 * per-run replace silently misses most of the hits.
 *
 * Pipeline per part: merge runs once (same-rPr neighbours become one run),
 * then replace inside each `w:t`. Matches that still span runs — genuinely
 * different formatting mid-phrase — fall back to a paragraph-level rebuild
 * that keeps the first run's formatting and reports the compromise.
 *
 * Usage:
 *   node scripts/replace_text.js in.docx --pattern "服务器" --replacement "服务端"
 *   node scripts/replace_text.js in.docx --pattern "\\bUserService\\b" --replacement "UserDao" --parts all
 *   node scripts/replace_text.js in.docx --pattern "TODO" --replacement "DONE" --dry-run
 */
import { g as DocxReader, v as serializeXml } from "./_shared/xml-utils.js";
import { mergeRunsInDocument, selectMergeParts } from "./_shared/merge-runs.js";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

const ELEMENT_NODE = 1;
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function usage(code = 0) {
	const text = `replace_text — regex find & replace across a .docx (format-preserving)

  node scripts/replace_text.js <in.docx> --pattern <regex> --replacement <str> [options]

Options
  --pattern <regex>       what to find (JavaScript regex source; see --literal)
  --replacement <str>     replacement text; $1 $2 … expand capture groups
  --literal               treat --pattern as a literal string, not a regex
  --regex                 treat --pattern as a regex (the default; mirrors
                          find_text's flag so the intent is never ambiguous)
  --flags <flags>         regex flags, default "g"; a missing "g" is added
                          (case-insensitive: pass "i" or "gi")
  --parts <list>          EXTRA parts to include, comma-separated:
                          header | footer | notes | all. word/document.xml
                          is ALWAYS processed — use a narrower --pattern if
                          you only want the header changed.
  --out <path>            output .docx, default <name>_replaced.docx
  --dry-run               report hit counts, write nothing
  --json                  machine-readable report
  -h, --help              this text

Formatting: a hit inside one run keeps that run's formatting exactly. A hit that
spans runs of different formatting is rebuilt into the first run and reported as
a compromise — check those paragraphs visually.`;
	console.log(text);
	process.exit(code);
}

function die(msg) {
	console.error(`replace_text: ${msg}`);
	process.exit(1);
}

// ---------- CLI ----------

const argv = process.argv.slice(2);
const opts = {
	input: null,
	pattern: null,
	replacement: null,
	literal: false,
	flags: "g",
	parts: "body",
	out: null,
	dryRun: false,
	json: false
};

/**
 * Take the value that follows an option. A bare `--pattern --replacement x`
 * used to swallow `--replacement` as the pattern and then die on a confusing
 * "unexpected argument x"; refuse it here instead.
 */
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
	else if (a === "--replacement") opts.replacement = takeValue(a, ++i);
	else if (a === "--literal") opts.literal = true;
	// Mirror of `--literal`, and the word `find_text` uses for its default:
	// spelling the intent out in either tool avoids the "same flag, opposite
	// default" trap when a pattern moves from search to replace.
	else if (a === "--regex") opts.literal = false;
	else if (a === "--flags") opts.flags = takeValue(a, ++i);
	else if (a === "--parts") opts.parts = takeValue(a, ++i);
	else if (a === "--out") opts.out = takeValue(a, ++i);
	else if (a === "--dry-run") opts.dryRun = true;
	else if (a === "--json") opts.json = true;
	else if (a.startsWith("-")) die(`unknown option ${a}`);
	else if (!opts.input) opts.input = a;
	else die(`unexpected argument ${a}`);
}

if (!opts.input) usage(1);
if (opts.pattern == null) die("--pattern is required");
if (opts.replacement == null) die("--replacement is required");

// An empty pattern compiles to /(?:)/g, which matches every character
// boundary: a 40 KB document becomes thousands of insertions and the run
// exits 0. `find_text` already refuses this; a writer must be stricter.
if (opts.pattern === "") {
	die('--pattern is empty — an empty pattern matches every character boundary and would insert the replacement between every character. Give it something to find.');
}

// A non-global regex replaces only the first hit per text node while
// countMatches (which forces `g`) reports every hit — the report would claim
// work that never happened. Replacing every hit is the only sane contract.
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
const source = opts.literal ? escapeRegex(opts.pattern) : opts.pattern;
let re;
try {
	re = new RegExp(source, opts.flags);
} catch (e) {
	die(`invalid regex /${source}/${opts.flags} — ${e.message}`);
}

const outAbs = opts.out
	? resolve(opts.out)
	: join(dirname(inputAbs), `${basename(inputAbs, extname(inputAbs))}_replaced.docx`);

// ---------- DOM helpers ----------

function collectParagraphs(root, out = []) {
	if (root.localName === "p" && root.namespaceURI === W_NS) out.push(root);
	for (let c = root.firstChild; c; c = c.nextSibling) {
		if (c.nodeType === ELEMENT_NODE) collectParagraphs(c, out);
	}
	return out;
}

/** `w:t` nodes of one paragraph, excluding nested paragraphs (text boxes). */
function collectTextNodes(p, out = []) {
	const walk = (node, isRoot) => {
		for (let c = node.firstChild; c; c = c.nextSibling) {
			if (c.nodeType !== ELEMENT_NODE) continue;
			if (c.namespaceURI === W_NS) {
				if (!isRoot && c.localName === "p") continue;
				if (c.localName === "t") {
					out.push(c);
					continue;
				}
				// Tracked-change / field instructions are not body text.
				if (c.localName === "delText" || c.localName === "instrText") continue;
			}
			walk(c, false);
		}
	};
	walk(p, true);
	return out;
}

function countMatches(text) {
	if (!text) return 0;
	// A fresh non-global regex is the only reliable way to count: a `g` regex
	// carries lastIndex between calls and would under-report.
	const counter = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
	return (text.match(counter) || []).length;
}

/**
 * Replace inside each `w:t` first — that path preserves every run's formatting.
 * Whatever remains is a match straddling two runs with different formatting;
 * rebuild the paragraph into its first run and report it.
 */
function replaceInParagraph(p, stats) {
	const nodes = collectTextNodes(p);
	if (nodes.length === 0) return;

	let hits = 0;
	for (const n of nodes) {
		const before = n.textContent ?? "";
		if (!before) continue;
		const after = before.replace(re, opts.replacement);
		if (after !== before) {
			hits += countMatches(before);
			n.textContent = after;
		}
	}

	if (hits > 0) {
		stats.hits += hits;
		return;
	}

	// No single node matched — try the paragraph as a whole.
	const joined = nodes.map((n) => n.textContent ?? "").join("");
	if (!joined) return;
	const rebuilt = joined.replace(re, opts.replacement);
	if (rebuilt === joined) return;

	const spanned = countMatches(joined);
	nodes[0].textContent = rebuilt;
	for (let i = 1; i < nodes.length; i++) nodes[i].textContent = "";
	stats.hits += spanned;
	stats.crossRun += spanned;
}

// ---------- run ----------

const report = {
	input: inputAbs,
	output: opts.dryRun ? null : outAbs,
	pattern: source,
	flags: opts.flags,
	replacement: opts.replacement,
	parts: [],
	hits: 0,
	crossRun: 0
};

const reader = await DocxReader.open(inputAbs);
const entries = reader.listEntries();
const parts = selectMergeParts(entries, opts.parts);
if (parts.length === 0) die("no fillable part found (word/document.xml missing?)");

const replacements = new Map();

for (const part of parts) {
	const doc = await reader.readXml(part);
	if (!doc) continue;
	const mergedRuns = mergeRunsInDocument(doc);

	const stats = { hits: 0, crossRun: 0 };
	for (const p of collectParagraphs(doc.documentElement)) replaceInParagraph(p, stats);

	report.parts.push({ part: part.replace(/^word\//, ""), hits: stats.hits, crossRun: stats.crossRun, mergedRuns });
	report.hits += stats.hits;
	report.crossRun += stats.crossRun;

	if (stats.hits > 0 && !opts.dryRun) replacements.set(part, serializeXml(doc));
}

if (!opts.dryRun && replacements.size > 0) {
	await reader.copyAndModify(outAbs, replacements);
}

if (opts.json) {
	console.log(JSON.stringify(report, null, 2));
} else {
	console.log(`replace_text — ${basename(inputAbs)}`);
	console.log(`  pattern    /${source}/${opts.flags}  →  ${JSON.stringify(opts.replacement)}`);
	for (const p of report.parts) {
		const mark = p.hits > 0 ? "✓" : "·";
		const extra = p.crossRun ? `  (${p.crossRun} 处跨 run，格式取首 run)` : "";
		console.log(`  ${mark} ${p.part.padEnd(22)} ${String(p.hits).padStart(4)} 处${extra}`);
	}
	console.log(`  total ${report.hits} 处`);
	if (report.crossRun) {
		console.log(`  ! ${report.crossRun} 处匹配跨越不同格式的 run，已并入首 run —— 请目视核对这些段落`);
	}
	// `--parts header` reads like "header only", but word/document.xml is
	// always processed. Say so when the body was hit too, otherwise the user
	// ships a document whose body changed without noticing.
	const bodyPart = report.parts.find((p) => p.part === "document.xml");
	const bodyWanted = opts.parts == null || /(^|,)\s*(body|all)\s*(,|$)/i.test(opts.parts);
	if (bodyPart && bodyPart.hits > 0 && !bodyWanted) {
		console.log(`  ! 正文也命中 ${bodyPart.hits} 处 —— word/document.xml 始终处理；只想改页眉请收窄 --pattern`);
	}
	if (opts.dryRun) console.log("  dry run — nothing written");
	else if (replacements.size === 0) console.log("  no hit — output not written (input already matches)");
	else console.log(`  output ${outAbs}`);
}

if (report.hits === 0 && !opts.dryRun) process.exitCode = 0;
