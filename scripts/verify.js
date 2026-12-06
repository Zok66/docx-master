#!/usr/bin/env node
/**
 * `verify` — the delivery gate. Two jobs, both aimed at the same blind spot:
 * schema validation proves a file is well-formed; it says nothing about
 * whether the file is *what the user asked for*.
 *
 * 1. ASSERTIONS. Declarative expectations about the finished artifact, checked
 *    mechanically, with a non-zero exit on any failure. This is what catches
 *    the class of defect no XSD can see — e.g. a footer that carries an extra
 *    title nobody asked for:
 *
 *      { "type": "notContains", "text": "My Book", "scope": "footer" }
 *
 * 2. CHANGE MANIFEST. A structural diff of output vs. baseline that spells out
 *    every difference the run introduced: sections, paragraph count, parts,
 *    header/footer text, fields, styles. It exists to be READ. Each line is a
 *    change you made; anything on the list the user did not ask for is a
 *    defect, not a feature.
 *
 * Zero dependencies — reads the OPC package directly (Node's zlib only).
 *
 * Usage:
 *   node scripts/verify.js <verify.json> [--diff <baseline.docx>] [--json] [--quiet]
 *   node scripts/verify.js <file.docx> [--diff <baseline.docx>]      # analysis + manifest only
 *
 * verify.json:
 * {
 *   "file": "out.docx",              // required — the artifact to check
 *   "baseline": "src.docx",          // optional — enables the change manifest
 *   "assert": [
 *     { "type": "sectionCount", "eq": 3 },
 *     { "type": "paragraphCount", "min": 400 },
 *     { "type": "headerText", "regex": "佐罗斯" },
 *     { "type": "notContains", "text": "Linux 基础命令笔记", "scope": "footer" },
 *     { "type": "footerText", "regex": "^\\s*第\\s*<PAGE>\\s*页\\s*\\/\\s*共\\s*<NUMPAGES>\\s*页\\s*$" },
 *     { "type": "hasField", "field": "TOC", "scope": "body" },
 *     { "type": "pageSize", "w": 11906, "h": 16838 },
 *     { "type": "styleExists", "styleId": "Heading1" },
 *     { "type": "bookmarkExists", "name": "chap1" },
 *     { "type": "refsResolve" }
 *   ]
 * }
 *
 * Assertion types
 *   Counts      sectionCount · paragraphCount · tableCount · imageCount
 *   Presence    contains · notContains · textMatches       (scope: body | header | footer | all)
 *   Parts       headerText · footerText                    (regex / equals, <PAGE> = field marker)
 *   Fields      hasField · noField
 *   Bookmarks   refsResolve · bookmarkProblems · bookmarkExists · bookmarkMissing
 *               bookmarkCount · refCount
 *   Setup       pageSize {w,h} · partExists {name}
 *   Styles      styleExists · styleMissing
 *   Metadata    author · title
 *
 * Comparison keys on count-ish assertions: eq · ne · min · max
 * Exit code: 0 all assertions passed; 1 any failed (or the file is unreadable).
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname, isAbsolute } from "node:path";
import { openZip, referenceBearingParts } from "./_shared/opc.js";
import { analyzeParts, originOf } from "./_shared/bookmarks.js";

// Package reading lives in _shared/opc.js so every diagnostic tool (verify,
// inspect_bookmarks) opens a docx exactly the same way.

// ── XML text extraction (regex-based; sufficient for auditing, not editing) ─

function decode(s) {
	return s
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
		.replace(/&amp;/g, "&");
}

/**
 * Token scanner for the visible-text extractor.
 *
 * Order matters: the self-closed forms `<w:t .../>` and `<w:instrText .../>`
 * MUST be matched before their paired forms. Otherwise the attribute class
 * `[^>]*` swallows the trailing `/` of `<w:t xml:space="preserve"/>`, the
 * scanner treats it as an opening tag, and everything up to the next
 * `</w:t>` — including whole paragraphs of body text — is consumed as if it
 * were a field result and dropped. `apply` emits exactly that node when it
 * writes the hidden chapter counter behind `captions[].chapterPrefix`, so
 * every chapter-numbered caption document used to trip this.
 */
const TOKEN_RE =
	/<w:t(?:\s[^>]*)?\/>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:instrText(?:\s[^>]*)?\/>|<w:instrText(?:\s[^>]*)?>([\s\S]*?)<\/w:instrText>|<w:fldChar\b[^>]*\bw:fldCharType="(\w+)"[^>]*?\/?>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>/g;

function fieldName(instr) {
	const m = instr.trim().match(/^\\?\s*([A-Za-z]+)/);
	return m ? m[1].toUpperCase() : "";
}

/**
 * Ordered visible text of a part. Fields render as `<FIELDNAME>`.
 *
 * Field *results* are skipped: the text between `separate` and `end` is a
 * cache of whatever Word last computed (the literal "1" behind a PAGE field,
 * the entry list behind a TOC). It is not part of the document's authored
 * content and changes on every repagination, so including it would make both
 * text assertions and the change manifest jitter. The field itself is what
 * the document actually declares — that is what gets compared.
 */
function textOf(xml) {
	if (!xml) return "";
	// Ruby readings (`w:rt`) are annotation, not body text. Left in place,
	// they interleave with the base text in this linear scan and break every
	// `contains` assertion over annotated paragraphs — "拼音注音" would
	// extract as "pīn 拼yīn 音…". Stripping `w:rt` leaves `w:rubyBase`'s
	// runs, which the tokenizer picks up as ordinary body text (P2-20).
	xml = xml.replace(/<w:rt(?:\s[^>]*)?\/>|<w:rt(?:\s[^>]*)?>[\s\S]*?<\/w:rt>/g, "");
	let out = "";
	let depth = 0;
	let inResult = false;
	let m;
	TOKEN_RE.lastIndex = 0;
	while ((m = TOKEN_RE.exec(xml))) {
		if (m[1] !== undefined) {
			if (!inResult) out += decode(m[1]);
		} else if (m[2] !== undefined) {
			const f = fieldName(m[2]);
			if (f && !inResult) out += `<${f}>`;
		} else if (m[3] !== undefined) {
			const type = m[3].toLowerCase();
			if (type === "begin") depth++;
			else if (type === "separate") inResult = true;
			else if (type === "end") {
				depth = Math.max(0, depth - 1);
				if (depth === 0) inResult = false;
			}
		} else if (m[0].startsWith("<w:tab")) {
			if (!inResult) out += "\t";
		} else if (m[0].startsWith("<w:t") || m[0].startsWith("<w:instrText")) {
			// Self-closed `<w:t/>` / `<w:instrText/>`: an empty node. It
			// carries no text and must not be mistaken for a line break.
		} else if (!inResult) out += "\n";
	}
	return out;
}

/** Field names appearing anywhere in a part (including complex-field runs). */
function fieldsOf(xml) {
	const names = new Set();
	if (!xml) return names;
	const re = /<w:instrText(?:\s[^>]*)?>([\s\S]*?)<\/w:instrText>|<w:fldSimple\b[^>]*\bw:instr="([^"]*)"/g;
	let m;
	while ((m = re.exec(xml))) {
		const f = fieldName(m[1] !== undefined ? m[1] : m[2] || "");
		if (f) names.add(f);
	}
	return names;
}

function paragraphsOf(xml) {
	if (!xml) return [];
	const re = /<w:p\b[^>]*\/>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
	const list = [];
	let m;
	while ((m = re.exec(xml))) list.push(m[0]);
	return list;
}

function countMatches(xml, re) {
	if (!xml) return 0;
	return (xml.match(re) || []).length;
}

/**
 * Runs carrying `w:vertAlign val=<kind>`, and the text they hold.
 *
 * Two different units, deliberately:
 *   - `runs` counts each marked run. One visible `[5]` is one run in a clean
 *     document and three after `set_script` splits it out of a fragmented
 *     paragraph, so assert with `min`, never `eq`.
 *   - `texts` joins ADJACENT runs of the same kind within a paragraph before
 *     recording. Splitting is invisible to the reader, so `scriptText "[5]"`
 *     must match the reconstructed "[5]", not three fragments.
 */
function scanScriptRuns(xml, kind) {
	const out = { runs: 0, texts: [] };
	if (!xml) return out;
	for (const para of paragraphsOf(xml)) {
		const re = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;
		let acc = null;
		let m;
		while ((m = re.exec(para)) !== null) {
			const inner = m[1];
			const rPr = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(inner);
			const va = rPr ? /<w:vertAlign\b[^>]*w:val="([^"]+)"/.exec(rPr[1]) : null;
			if (!va || va[1] !== kind) {
				if (acc !== null) {
					out.texts.push(acc);
					acc = null;
				}
				continue;
			}
			out.runs += 1;
			const texts = inner.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g) || [];
			const t = texts.map((x) => textOf(x)).join("");
			acc = acc === null ? t : acc + t;
		}
		if (acc !== null) out.texts.push(acc);
	}
	return out;
}

// ── document analysis ──────────────────────────────────────────────────────

function parseRels(xml) {
	const out = [];
	if (!xml) return out;
	const re = /<Relationship\b([^>]*)\/?>/g;
	let m;
	while ((m = re.exec(xml))) {
		const attrs = m[1];
		const id = (attrs.match(/Id="([^"]*)"/) || [])[1] || "";
		const type = (attrs.match(/Type="([^"]*)"/) || [])[1] || "";
		const target = (attrs.match(/Target="([^"]*)"/) || [])[1] || "";
		if (target && !target.startsWith("http")) out.push({ id, type, target: target.replace(/^\/?word\//, "").replace(/^\//, "") });
	}
	return out;
}

function analyze(file) {
	if (!existsSync(file)) throw new Error(`file not found: ${file}`);
	const zip = openZip(file);
	const bodyXml = zip.readText("word/document.xml");
	if (!bodyXml) throw new Error("word/document.xml missing — not a Word document?");

	const rels = parseRels(zip.readText("word/_rels/document.xml.rels"));
	const headers = [];
	const footers = [];
	for (const r of rels) {
		if (/\/header$/.test(r.type)) {
			const t = zip.readText(`word/${r.target}`);
			if (t) headers.push({ target: r.target, xml: t });
		} else if (/\/footer$/.test(r.type)) {
			const t = zip.readText(`word/${r.target}`);
			if (t) footers.push({ target: r.target, xml: t });
		}
	}
	// Fallback for packages with missing/odd rels: scan by conventional name.
	for (const n of zip.names) {
		if (/^word\/header\d*\.xml$/.test(n) && !headers.some((h) => `word/${h.target}` === n)) {
			headers.push({ target: n.replace("word/", ""), xml: zip.readText(n) });
		}
		if (/^word\/footer\d*\.xml$/.test(n) && !footers.some((f) => `word/${f.target}` === n)) {
			footers.push({ target: n.replace("word/", ""), xml: zip.readText(n) });
		}
	}

	const stylesXml = zip.readText("word/styles.xml") || "";
	const coreXml = zip.readText("docProps/core.xml") || "";
	const paragraphs = paragraphsOf(bodyXml);

	// Page size: prefer the body-level sectPr (last one in the part).
	const sectPrs = bodyXml.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g) || [];
	const sizes = sectPrs
		.map((s) => {
			const m = s.match(/<w:pgSz\b[^>]*>/);
			if (!m) return null;
			const w = (m[0].match(/w:w="(\d+)"/) || [])[1];
			const h = (m[0].match(/w:h="(\d+)"/) || [])[1];
			const orient = (m[0].match(/w:orient="(\w+)"/) || [])[1] || "portrait";
			return w && h ? { w: +w, h: +h, orient } : null;
		})
		.filter(Boolean);

	// Style ids are engine-internal (a writer may emit `2`, `10`, … — including
	// this skill's own `apply`); the *name* is the semantic identity a human
	// checks against. Collect both, and let assertions use either.
	const styleIds = new Set();
	const styleNames = new Set();
	const styleIdToName = new Map();
	{
		const re = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g;
		let m;
		while ((m = re.exec(stylesXml))) {
			const id = (m[1].match(/w:styleId="([^"]*)"/) || [])[1];
			const name = (m[2].match(/<w:name\b[^>]*w:val="([^"]*)"/) || [])[1];
			if (id) styleIds.add(id);
			if (name && name !== id) styleNames.add(name);
			if (id && name) styleIdToName.set(id, name);
		}
	}

	const allFields = new Set([...fieldsOf(bodyXml)]);
	for (const h of headers) for (const name of fieldsOf(h.xml)) allFields.add(name);
	for (const ft of footers) for (const name of fieldsOf(ft.xml)) allFields.add(name);

	// Bookmarks and the references that name them. Nothing above this line can
	// see a broken one: XML stays well-formed, the XSD is satisfied, and Word
	// still renders "Error! Bookmark not defined." into the middle of a
	// sentence. Scanned package-wide because a header REF may target a body
	// bookmark and vice versa.
	const bookmarkScan = analyzeParts(referenceBearingParts(zip));

	// Comments. `word/comments.xml` defines the comment text; `document.xml`
	// carries the anchors (commentRangeStart / commentRangeEnd /
	// commentReference). A comment defined but not anchored is an orphan: it
	// exists in the file, Word's review pane shows nothing, and no other
	// check notices — exactly the shape of the P1-13 defect. Anchors are
	// scanned across body + headers + footers, since a comment can live in a
	// header too.
	const commentsXml = zip.readText("word/comments.xml") || "";
	const commentScan = (() => {
		const ids = (xml, tag) => [...xml.matchAll(new RegExp(`<w:${tag}\\b[^>]*\\bw:id="([^"]*)"`, "g"))].map((m) => m[1]);
		const defined = new Set(ids(commentsXml, "comment"));
		const anchored = new Set();
		const referenced = new Set();
		const parts = [bodyXml, ...headers.map((h) => h.xml), ...footers.map((f) => f.xml)];
		for (const xml of parts) {
			for (const id of ids(xml, "commentRangeStart")) anchored.add(id);
			for (const id of ids(xml, "commentRangeEnd")) anchored.add(id);
			for (const id of ids(xml, "commentReference")) referenced.add(id);
		}
		const orphans = [...defined].filter((id) => !anchored.has(id) || !referenced.has(id));
		const danglingRefs = [...referenced].filter((id) => !defined.has(id));
		const openRanges = [...anchored].filter((id) => !defined.has(id));
		return { defined, anchored, referenced, orphans, danglingRefs, openRanges, count: defined.size };
	})();

	const supBody = scanScriptRuns(bodyXml, "superscript");
	const subBody = scanScriptRuns(bodyXml, "subscript");
	const supHeader = headers.reduce((acc, h) => {
		const s = scanScriptRuns(h.xml, "superscript");
		acc.runs += s.runs;
		acc.texts.push(...s.texts);
		return acc;
	}, { runs: 0, texts: [] });
	const subHeader = headers.reduce((acc, h) => {
		const s = scanScriptRuns(h.xml, "subscript");
		acc.runs += s.runs;
		acc.texts.push(...s.texts);
		return acc;
	}, { runs: 0, texts: [] });
	const supFooter = footers.reduce((acc, f) => {
		const s = scanScriptRuns(f.xml, "superscript");
		acc.runs += s.runs;
		acc.texts.push(...s.texts);
		return acc;
	}, { runs: 0, texts: [] });
	const subFooter = footers.reduce((acc, f) => {
		const s = scanScriptRuns(f.xml, "subscript");
		acc.runs += s.runs;
		acc.texts.push(...s.texts);
		return acc;
	}, { runs: 0, texts: [] });

	return {
		file,
		zip,
		parts: { body: bodyXml, headers, footers },
		bookmarkScan,
		commentScan,
		scriptScan: {
			superscript: { body: supBody, header: supHeader, footer: supFooter },
			subscript: { body: subBody, header: subHeader, footer: subFooter }
		},
		sectionCount: sectPrs.length,
		paragraphCount: paragraphs.length,
		paragraphTexts: paragraphs.map(textOf),
		tableCount: countMatches(bodyXml, /<w:tbl(?: [^>]*)?>/g),
		imageCount: zip.names.filter((n) => /^word\/media\//.test(n)).length,
		chartCount: zip.names.filter((n) => /^word\/charts\/chart\d+\.xml$/.test(n)).length,
		styles: styleIds,
		styleNames,
		styleIdToName,
		fields: allFields,
		pageSizes: sizes,
		author: (coreXml.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/) || [])[1] || "",
		title: (coreXml.match(/<dc:title>([\s\S]*?)<\/dc:title>/) || [])[1] || "",
		headerText: headers.map((h) => textOf(h.xml)),
		footerText: footers.map((f) => textOf(f.xml)),
		bodyText: textOf(bodyXml)
	};
}

// ── assertion engine ───────────────────────────────────────────────────────

function scopeTexts(a, scope = "all") {
	if (scope === "body") return [a.bodyText];
	if (scope === "header") return a.headerText;
	if (scope === "footer") return a.footerText;
	return [a.bodyText, ...a.headerText, ...a.footerText];
}

/** Merged super/subscript run scan for one scope. */
function scriptOf(a, kind, scope = "all") {
	const s = a.scriptScan[kind];
	if (scope === "body") return s.body;
	if (scope === "header") return s.header;
	if (scope === "footer") return s.footer;
	return {
		runs: s.body.runs + s.header.runs + s.footer.runs,
		texts: [...s.body.texts, ...s.header.texts, ...s.footer.texts]
	};
}

function scopeFields(a, scope = "all") {	if (scope === "body") return fieldsOf(a.parts.body);
	if (scope === "header") return new Set(a.parts.headers.flatMap((h) => [...fieldsOf(h.xml)]));
	if (scope === "footer") return new Set(a.parts.footers.flatMap((f) => [...fieldsOf(f.xml)]));
	return a.fields;
}

/**
 * Geometry audit for questionnaire-style data-bar tables. Schema-valid is not
 * delivery-ready: an equal-width grid with `atLeast` rows passes XSD but is
 * visibly offset. See references/data-bar.md (DATABAR_LAYOUT).
 */
function dataBarLayoutOf(a, index) {
	const STD = { grid: "4422/1236/3186", total: 8844, row: 408, lr: 108 };
	// Inserted fragments may carry `xmlns:a` on <w:tbl>; a literal `<w:tbl>`
	// would then see only the tables without that declaration.
	const tbls = a.parts.body.match(/<w:tbl(?: [^>]*)?>[\s\S]*?<\/w:tbl>/g) || [];
	const picked = index === undefined ? tbls.map((t, i) => [i, t]) : [[index, tbls[index] || ""]];
	const issues = [];
	for (const [i, t] of picked) {
		const at = `表${i}`;
		if (!t) { issues.push(`${at} 不存在`); continue; }
		const grid = [...t.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((m) => +m[1]);
		if (grid.join("/") !== STD.grid) issues.push(`${at} tblGrid=${grid.join("/")} ≠ ${STD.grid}`);
		const tw = +(t.match(/<w:tblW w:w="(\d+)"/) || [0, 0])[1];
		if (tw !== grid.reduce((x, y) => x + y, 0) || tw !== STD.total)
			issues.push(`${at} tblW=${tw} ≠ sum(grid)`);
		const trs = (t.match(/<w:tr>/g) || []).length;
		const hs = [...t.matchAll(/<w:trHeight w:val="(\d+)" w:hRule="(\w+)"\/>/g)];
		if (trs !== hs.length || hs.some((m) => +m[1] !== STD.row || m[2] !== "exact"))
			issues.push(`${at} 行高 ${hs.length}/${trs} 非 ${STD.row}/exact`);
		const tcs = (t.match(/<w:tc>/g) || []).length;
		const vas = (t.match(/<w:vAlign w:val="center"\/>/g) || []).length;
		if (vas !== tcs) issues.push(`${at} 垂直居中 ${vas}/${tcs}`);
		if (!/<w:tblLayout w:type="fixed"\/>/.test(t)) issues.push(`${at} 非 fixed 布局`);
		const mar = (t.match(/<w:tblCellMar>[\s\S]*?<\/w:tblCellMar>/) || [""])[0];
		if (!/top w:w="0"/.test(mar) || !/bottom w:w="0"/.test(mar) ||
		    !/left w:w="108"/.test(mar) || !/right w:w="108"/.test(mar))
			issues.push(`${at} 单元格边距非 0/108/0/108`);
		const bad = t.match(/w:before="(?!0")[^"]*"|w:after="(?!0")[^"]*"|w:line="(?!240")[^"]*"/g) || [];
		if (bad.length) issues.push(`${at} ${bad.length} 处段落间距/行距非标准`);
		// Run-level vertical centring: an inline canvas sits on the baseline
		// (~1 pt high) and an inherited 11 pt font shifts text ~0.45 pt low.
		const runs = t.match(/<w:r>[\s\S]*?<\/w:r>/g) || [];
		const draws = runs.filter((r) => /<w:drawing>/.test(r));
		const shifted = draws.filter((r) => /<w:position w:val="-2"\/>/.test(r));
		if (shifted.length !== draws.length)
			issues.push(`${at} 画布基线校正 ${shifted.length}/${draws.length}`);
		// 21 half-points = 10.5 pt; the spanning title row is 23 (11.5 pt).
		const textRuns = runs.filter((r) => !/<w:drawing>/.test(r) && /<w:t[ >]/.test(r));
		const sized = textRuns.filter((r) => /<w:sz w:val="(?:21|23)"\/>/.test(r));
		if (sized.length !== textRuns.length)
			issues.push(`${at} 字号归一 ${sized.length}/${textRuns.length}`);
		// Count jc inside pPr only: tblPr also carries `<w:jc w:val="center"/>`.
		const pprs = t.match(/<w:pPr(?: [^>]*)?>[\s\S]*?<\/w:pPr>/g) || [];
		const jcs = pprs.filter((p) => /<w:jc w:val="(?:left|center)"\/>/.test(p));
		if (jcs.length !== pprs.length) issues.push(`${at} 段落对齐 ${jcs.length}/${pprs.length}`);
	}
	return issues;
}

/**
 * Label-layout audit for native DrawingML pie / doughnut charts. The XML can
 * be schema-valid while the labels are visibly skewed: a negative manualLayout
 * x makes WPS drop the whole c:dLbl, an x-ordered column puts a label beside
 * the wrong wedge, and showVal + showPercent with a "%" numFmt prints the same
 * figure twice. See references/chart.md (LABEL_RING_FIT_MAX).
 */
/** `leader_lines: "slice"`: one solid-colour editable line per crowded wedge. */
function sliceLeaderIssues(a, chartXml, part, at, vals) {
	const issues = [];
	const rels = a.zip.readText('word/_rels/document.xml.rels') || '';
	const doc = a.zip.readText('word/document.xml') || '';
	const target = part.replace(/^word\//, '');
	const rel = (rels.match(/<Relationship\b[^>]*>/g) || [])
		.find((r) => r.includes(`Target="${target}"`));
	const rid = rel && (rel.match(/Id="([^"]+)"/) || [])[1];
	if (!rid) return [`${at} slice 模式找不到 ${target} 的文档关系`];
	const para = (doc.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [])
		.find((p) => p.includes(`r:id="${rid}"`)) || '';
	if (!para) return [`${at} slice 模式找不到图表所在段落（线条会漂走）`];
	const leaders = (para.match(/<wp:anchor\b[\s\S]*?<\/wp:anchor>/g) || [])
		.filter((s) => /name="引导线 \d+"/.test(s));
	const total = vals.reduce((s, v) => s + Math.max(v, 0), 0) || 1;
	const crowded = new Set();
	vals.forEach((v, i) => { if (v / total < 0.10) crowded.add(i); });
	const dpt = new Map();
	for (const b of chartXml.match(/<c:dPt>[\s\S]*?<\/c:dPt>/g) || []) {
		const i = (b.match(/<c:idx val="(\d+)"\/>/) || [])[1];
		const c = (b.match(/<a:srgbClr val="([0-9A-Fa-f]{6})"/) || [])[1];
		if (i !== undefined && c) dpt.set(+i, c.toUpperCase());
	}
	const want = [...crowded].map((i) => dpt.get(i)).filter(Boolean).sort();
	if (leaders.length !== crowded.size)
		issues.push(`${at} 单色引导线 ${leaders.length} 条 ≠ 拥挤扇区 ${crowded.size} 个`);
	if (leaders.some((s) => /<a:gradFill/.test(s)))
		issues.push(`${at} 单色引导线里出现 gradFill（WPS 会把一条线染成多色）`);
	if (leaders.some((s) => !/<a:custGeom>[\s\S]*?<a:path\b/.test(s)))
		issues.push(`${at} 引导线不是可编辑的 a:custGeom 折线形状`);
	if (leaders.some((s) => (s.match(/<a:lnTo>/g) || []).length < 1))
		issues.push(`${at} 引导线缺折线路径点（起点落不到扇区外缘）`);
	const got = leaders
		.map((s) => (s.match(/<a:ln\b[^>]*><a:solidFill><a:srgbClr val="([0-9A-Fa-f]{6})"\/><\/a:solidFill>/) || [])[1])
		.filter(Boolean).map((c) => c.toUpperCase());
	if (got.length !== leaders.length)
		issues.push(`${at} 有引导线缺单个 solidFill 纯色（${got.length}/${leaders.length}）`);
	if (want.length === crowded.size && JSON.stringify([...got].sort()) !== JSON.stringify(want))
		issues.push(`${at} 引导线颜色与拥挤扇区色不符（${got.join(',')} vs ${want.join(',')}）`);
	return issues;
}

function chartLabelLayoutOf(a) {
	const issues = [];
	const names = a.zip.names
		.filter((n) => /^word\/charts\/chart\d+\.xml$/.test(n))
		.sort((p, q) => +p.match(/chart(\d+)/)[1] - +q.match(/chart(\d+)/)[1]);
	for (const name of names) {
		const x = a.zip.readText(name) || "";
		const at = `图表${name.match(/chart(\d+)/)[1]}`;
		const isPie = /<c:(?:pieChart|pie3DChart|doughnutChart)>/.test(x);
		if (!isPie) {
			if (/<c:showLeaderLines val="1"\/>|<c:leaderLines>/.test(x))
				issues.push(`${at} 非饼族仍写 showLeaderLines / leaderLines`);
			continue;
		}
		const cache = (x.match(/<c:val>[\s\S]*?<\/c:val>/) || [""])[0];
		const vals = [...cache.matchAll(/<c:v>(-?[\d.]+)<\/c:v>/g)].map((m) => +m[1]);
		if (!vals.length) continue;
		if (!/<c:dLblPos val="outEnd"\/>/.test(x))
			issues.push(`${at} 饼族标签非 dLblPos=outEnd`);
		const blocks = x.match(/<c:dLbl>[\s\S]*?<\/c:dLbl>/g) || [];
		if (blocks.length && blocks.length !== vals.length)
			issues.push(`${at} 逐点 c:dLbl ${blocks.length} ≠ 扇区 ${vals.length}`);
		if (/<c:numFmt formatCode="[^"]*%/.test(x) &&
		    /<c:showPercent val="1"\/>/.test(x) && /<c:showVal val="1"\/>/.test(x))
			issues.push(`${at} % 格式下 showVal 与 showPercent 同开（数字重复）`);
		// Two legal colouring modes. `CT_DLbl` has NO leaderLines child in
		// ECMA-376, so native colour is series-level only (one a:ln for all):
		//   native — hard-edged gradient bands on that single a:ln;
		//   slice  — native lines OFF, one editable solid-colour shape per
		//            crowded wedge, anchored to the chart's own paragraph.
		// WPS maps a:gradFill onto EACH line's bounding box, so the native
		// mode paints every line with every band; slice is the only way to
		// get "one line = one pure colour matching its wedge".
		const nLine = (x.match(/<c:leaderLines>/g) || []).length;
		if (blocks.some((b) => /<c:leaderLines>/.test(b)))
			issues.push(`${at} 逐点 c:dLbl 内写了非法 leaderLines（WPS 会整块丢弃）`);
		// FIXED RING STANDARD, keyed on c:holeSize (see references/chart.md):
		//   粗环 hole < 70  — slice: native leaders off, one solid-colour
		//     editable polyline per crowded wedge starting at the outer edge.
		//   细环 hole >= 70 — native leaders on (they start at the MIDDLE of
		//     the ring band), one neutral colour, no gradient, no shapes.
		const holeM = x.match(/<c:holeSize val="(\d+)"\/>/);
		const isRing = /<c:doughnutChart>/.test(x);
		const thickRing = isRing && holeM && +holeM[1] < 70;
		const thinRing = isRing && holeM && +holeM[1] >= 70;
		if (isRing && !holeM)
			issues.push(`${at} 环形图缺 c:holeSize，无法判定粗环/细环标准`);
		if (thickRing && !/<c:showLeaderLines val="0"\/>/.test(x))
			issues.push(`${at} 粗环图必须走 slice 标准（外缘出发的逐线单色折线），不得用原生色带引导线`);
		if (thinRing) {
			if (!/<c:showLeaderLines val="1"\/>/.test(x) || nLine !== 1)
				issues.push(`${at} 细环图必须保留原生引导线（环带中线起）且系列级恰 1 处`);
			if (/<a:gradFill/.test(x))
				issues.push(`${at} 细环图引导线不得用渐变色带（会被 WPS 染成彩色）`);
			const solid = (x.match(/<c:leaderLines>[\s\S]*?<a:solidFill><a:srgbClr val="([0-9A-Fa-f]{6})"\/>/) || [])[1];
			if (!solid)
				issues.push(`${at} 细环图引导线缺统一 solidFill 中性色`);
			else {
				const p = [0, 2, 4].map((i) => parseInt(solid.substr(i, 2), 16));
				if (Math.max(...p) - Math.min(...p) > 24)
					issues.push(`${at} 细环图引导线 ${solid} 是彩色，必须改中性灰`);
			}
			const doc = a.zip.readText('word/document.xml') || '';
			const rels = a.zip.readText('word/_rels/document.xml.rels') || '';
			const target = name.replace(/^word\//, '');
			const rid = ((rels.match(/<Relationship\b[^>]*>/g) || [])
				.find((r) => r.includes(`Target="${target}"`)) || '').match(/Id="([^"]+)"/);
			const para = rid ? ((doc.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [])
				.find((p2) => p2.includes(`r:id="${rid[1]}"`)) || '') : '';
			if (/name="引导线 \d+"/.test(para))
				issues.push(`${at} 细环图不得用 slice 外缘折线（应与粗环有区别）`);
		}
		if (/<c:showLeaderLines val="0"\/>/.test(x)) {
			if (nLine) issues.push(`${at} slice 模式不得保留系列级 c:leaderLines（实际 ${nLine}）`);
			issues.push(...sliceLeaderIssues(a, x, name, at, vals));
		} else {
			if (nLine !== 1) issues.push(`${at} 系列级引导线应恰为 1 处，实际 ${nLine}`);
			if (nLine === 1 && !/<a:gradFill[\s\S]*?<a:gsLst>|<a:solidFill>/.test(x))
				issues.push(`${at} 系列级引导线缺彩色定义（gradFill 色带或 solidFill）`);
		}
		const byIdx = new Map();
		for (const b of blocks) {
			const m = b.match(/<c:idx val="(\d+)"\/>/);
			const c = b.match(/<c:x val="(-?[\d.]+)"\/><c:y val="(-?[\d.]+)"\/>/);
			if (m && c) byIdx.set(+m[1], [+c[1], +c[2]]);
		}
		const coords = [...byIdx.values()];
		if (!coords.length) continue;               // small ring: renderer's outEnd
		if (coords.length !== vals.length)
			issues.push(`${at} 手动坐标 ${coords.length} ≠ 扇区 ${vals.length}`);
		// Wedge geometry: OOXML firstSliceAng runs clockwise from 12 o'clock,
		// so screen x ∝ sin(mid) and screen y ∝ -cos(mid).
		const total = vals.reduce((s, v) => s + Math.max(v, 0), 0) || 1;
		let acc = +((x.match(/<c:firstSliceAng val="(\d+)"\/>/) || [0, 0])[1]);
		const mids = vals.map((v) => {
			const m = (acc + (v / total) * 180) * Math.PI / 180;
			acc += (v / total) * 360;
			return m;
		});
		const order = [...mids.keys()].sort((i, j) => Math.cos(mids[j]) - Math.cos(mids[i]));
		const mode = (x.match(/<c:xMode val="(\w+)"\/>/) || [0, "edge"])[1];
		if (mode === "factor") {
			// Two-sided doughnut layout (auto_label_offsets). x/y are offsets
			// from the label's default position, so a NEGATIVE x is required
			// on the left, y stays ~0, and the renderer owns vertical order.
			// |x| <= 0.25 is the short-leader cap: WPS render sweeps showed
			// -0.35/-0.45 produce needlessly long horizontal segments, while
			// -0.10 puts the top-left callouts back on the ring.
			if (coords.some((c) => Math.abs(c[0]) > 0.25 || Math.abs(c[1]) > 0.15))
				issues.push(`${at} factor 偏移超短线上限（|x|≤0.25, |y|≤0.15，引导线会过长）`);
			// "Only crowded slices get a leader line": WPS draws a line only
			// when |x| exceeds the calm offset (0.10); 0.13+ was measured to
			// spawn extra lines on an uncrowded wedge. Recompute the crowd set
			// from the cached values and check it point by point.
			const CALM = 0.10;
			const crowded = new Set();
			vals.forEach((v, i) => { if (v / total < 0.10) crowded.add(i); });
			const xs = [...new Set(coords.map((c) => c[0]))];
			if (!xs.some((v) => v < 0) || !xs.some((v) => v > 0))
				issues.push(`${at} 左右分流 x 未同时含正负，实际 ${xs.join(",")}`);
			const outer = [...new Set([...byIdx.values()]
				.filter((c) => Math.abs(c[0]) > CALM + 1e-6).map((c) => c[0]))];
			if (outer.length > 2 || outer.some((v) => Math.abs(v + 0.20) > 1e-4 && Math.abs(v - 0.15) > 1e-4))
				issues.push(`${at} 外置列偏移非 -0.20/+0.15（${outer.join(",")}）`);
			for (const [i, c] of byIdx) {
				const right = Math.sin(mids[i]) >= 0;
				if ((c[0] > 0) !== right)
					issues.push(`${at} 扇区${i} 被分到错误的一侧（引导线会横穿环）`);
				if (crowded.has(i) !== (Math.abs(c[0]) > CALM + 1e-6))
					issues.push(`${at} 扇区${i} 违反按需引导线规则（拥挤=${crowded.has(i)}, x=${c[0]}）`);
				if (Math.abs(c[0]) <= CALM + 1e-6 && Math.abs(Math.abs(c[0]) - CALM) > 1e-4)
					issues.push(`${at} 扇区${i} 贴边偏移应为 ±0.10，实际 ${c[0]}`);
			}
			const nudged = [...byIdx].filter(([, c]) => c[1] !== 0);
			if (nudged.length > 2 || nudged.some(([i]) => !crowded.has(i)) ||
			    (nudged.length && byIdx.get(order[0])?.[1] >= 0))
				issues.push(`${at} 顶部微推不符合垂直均布规则`);
		} else {
			// Legacy single right-hand column: absolute plot fractions.
			if (coords.some((c) => c[0] < 0 || c[0] > 1 || c[1] < 0 || c[1] > 1))
				issues.push(`${at} manualLayout 坐标越出 [0,1]`);
			if (new Set(coords.map((c) => c[0])).size !== 1)
				issues.push(`${at} 标签列 x 不唯一`);
			const ys = coords.map((c) => c[1]).sort((p, q) => p - q);
			const gaps = ys.slice(1).map((v, i) => +(v - ys[i]).toFixed(3));
			if (gaps.some((g) => g <= 0) || new Set(gaps).size !== 1)
				issues.push(`${at} 单列 y 非等距（${gaps.join(",")}）`);
			const seq = order.map((i) => (byIdx.get(i) || [0, NaN])[1]);
			if (seq.some((v, i) => !Number.isFinite(v) || (i && v <= seq[i - 1])))
				issues.push(`${at} 标签 y 顺序与扇区垂直位置不一致（顺序被 sin/水平坐标打乱）`);
		}
	}
	return issues;
}

function countCmp(actual, spec) {
	if (spec.eq !== undefined) return { pass: actual === spec.eq, want: `= ${spec.eq}` };
	if (spec.ne !== undefined) return { pass: actual !== spec.ne, want: `≠ ${spec.ne}` };
	const parts = [];
	let pass = true;
	if (spec.min !== undefined) {
		parts.push(`≥ ${spec.min}`);
		pass = pass && actual >= spec.min;
	}
	if (spec.max !== undefined) {
		parts.push(`≤ ${spec.max}`);
		pass = pass && actual <= spec.max;
	}
	return { pass, want: parts.join(" and ") || "(no constraint)" };
}

function evalAssertion(a, spec) {
	const t = spec.type;
	const label = () => {
		const scope = spec.scope && spec.scope !== "all" ? ` [${spec.scope}]` : "";
		switch (t) {
			case "contains":
			case "notContains":
				return `${t} ${spec.regex ? `/${spec.regex}/` : JSON.stringify(spec.text)}${scope}`;
			case "textMatches":
				return `textMatches /${spec.regex}/${scope}`;
			case "headerText":
				return `headerText ${spec.regex ? `/${spec.regex}/` : JSON.stringify(spec.equals)}`;
			case "footerText":
				return `footerText ${spec.regex ? `/${spec.regex}/` : JSON.stringify(spec.equals)}`;
			case "hasField":
			case "noField":
				return `${t} ${spec.field}${scope}`;
			case "bookmarkExists":
			case "bookmarkMissing":
				return `${t} ${JSON.stringify(spec.name)}`;
			case "refsResolve":
				return "refsResolve — every REF / PAGEREF / \\l anchor resolves";
			case "bookmarkProblems":
				return `bookmarkProblems ${spec.eq !== undefined ? `= ${spec.eq}` : "= 0"}`;
			case "bookmarkCount":
			case "refCount": {
				const bits = [];
				if (spec.eq !== undefined) bits.push(`= ${spec.eq}`);
				if (spec.ne !== undefined) bits.push(`≠ ${spec.ne}`);
				if (spec.min !== undefined) bits.push(`≥ ${spec.min}`);
				if (spec.max !== undefined) bits.push(`≤ ${spec.max}`);
				return `${t} ${bits.join(" and ") || "(no constraint)"}`;
			}
			case "styleExists":
			case "styleMissing":
				return `${t} ${spec.styleId || spec.name}`;
			case "commentCount": {
				const bits = [];
				if (spec.eq !== undefined) bits.push(`= ${spec.eq}`);
				if (spec.ne !== undefined) bits.push(`≠ ${spec.ne}`);
				if (spec.min !== undefined) bits.push(`≥ ${spec.min}`);
				if (spec.max !== undefined) bits.push(`≤ ${spec.max}`);
				return `${t} ${bits.join(" and ") || "(no constraint)"}`;
			}
			case "commentsIntact":
				return `commentsIntact ${spec.eq !== undefined ? `= ${spec.eq}` : "= 0 orphans; every comment anchored"}`;
			case "partExists":
				return `partExists ${spec.name}`;
			case "pageSize":
				return `pageSize ${spec.w ?? "?"}×${spec.h ?? "?"}${spec.orient ? ` ${spec.orient}` : ""}`;
			case "scriptText":
				return `scriptText ${spec.regex ? `/${spec.regex}/` : JSON.stringify(spec.text)} as ${spec.script || "superscript"}${scope}`;
			case "dataBarLayout":
				return `dataBarLayout${spec.tableIndex !== undefined ? ` [表${spec.tableIndex}]` : " [全部表]"}`;
			case "chartLabelLayout":
				return "chartLabelLayout [全部图表]";
			case "superscriptCount":
			case "subscriptCount":
			case "sectionCount":
			case "paragraphCount":
			case "tableCount":
			case "chartCount":
			case "imageCount": {
				const bits = [];
				if (spec.eq !== undefined) bits.push(`= ${spec.eq}`);
				if (spec.ne !== undefined) bits.push(`≠ ${spec.ne}`);
				if (spec.min !== undefined) bits.push(`≥ ${spec.min}`);
				if (spec.max !== undefined) bits.push(`≤ ${spec.max}`);
				return `${t} ${bits.join(" and ") || "(no constraint)"}`;
			}
			case "author":
			case "title":
				return `${t} ${spec.regex ? `/${spec.regex}/` : JSON.stringify(spec.equals)}`;
			default:
				return `${t} ${JSON.stringify(spec).slice(0, 70)}`;
		}
	};

	const texts = scopeTexts(a, spec.scope);
	const joined = texts.join("\n");

	switch (t) {
		case "sectionCount": {
			const r = countCmp(a.sectionCount, spec);
			return { label: label(), pass: r.pass, detail: `actual ${a.sectionCount}, expected ${r.want}` };
		}
		case "paragraphCount": {
			const r = countCmp(a.paragraphCount, spec);
			return { label: label(), pass: r.pass, detail: `actual ${a.paragraphCount}, expected ${r.want}` };
		}
		case "tableCount": {
			const r = countCmp(a.tableCount, spec);
			return { label: label(), pass: r.pass, detail: `actual ${a.tableCount}, expected ${r.want}` };
		}
		case "imageCount": {
			const r = countCmp(a.imageCount, spec);
			return { label: label(), pass: r.pass, detail: `actual ${a.imageCount}, expected ${r.want}` };
		}
		case "chartCount": {
			const r = countCmp(a.chartCount, spec);
			return { label: label(), pass: r.pass, detail: `actual ${a.chartCount}, expected ${r.want}` };
		}
		case "superscriptCount":
		case "subscriptCount": {
			const kind = t === "superscriptCount" ? "superscript" : "subscript";
			const s = scriptOf(a, kind, spec.scope);
			const r = countCmp(s.runs, spec);
			return { label: label(), pass: r.pass, detail: `actual ${s.runs} run(s), expected ${r.want}` };
		}
		case "dataBarLayout": {
			const issues = dataBarLayoutOf(a, spec.tableIndex);
			const want = spec.eq !== undefined ? spec.eq : 0;
			return {
				label: label(),
				pass: issues.length === want,
				detail: issues.length
					? `${issues.length} 项不符（期望 ${want}）：${issues.slice(0, 6).join("; ")}${issues.length > 6 ? "; …" : ""}`
					: "全部表符合强制版式标准（网格/行高/垂直居中/边距/段距/画布基线/字号/列对齐）"
			};
		}
		case "chartLabelLayout": {
			const issues = chartLabelLayoutOf(a);
			const want = spec.eq !== undefined ? spec.eq : 0;
			return {
				label: label(),
				pass: issues.length === want,
				detail: issues.length
					? `${issues.length} 项不符（期望 ${want}）：${issues.slice(0, 6).join("; ")}${issues.length > 6 ? "; …" : ""}`
					: "全部图表符合标签版式标准（饼族 outEnd / 逐点数量 / factor 按需引导线：拥挤扇区才外置且 |x|≤0.25、不挤的贴边，或 edge 单列坐标 [0,1] 等距且按 −cos 排序 / 无重复数字 / 粗环 slice 外缘逐线单色折线、细环原生中线起统一中性灰、其它色带模式系列级恰 1 处）"
			};
		}
		case "scriptText": {
			const kind = spec.script === "subscript" ? "subscript" : "superscript";
			const s = scriptOf(a, kind, spec.scope);
			const test = (txt) => (spec.regex ? new RegExp(spec.regex).test(txt) : txt.includes(spec.text ?? ""));
			const hit = s.texts.filter(test).length;
			const r = countCmp(hit, spec);
			const sample = s.texts.slice(0, 6).map((x) => JSON.stringify(x)).join(", ");
			return {
				label: label(),
				pass: r.pass,
				detail: `actual ${hit} ${kind} run(s) containing it, expected ${r.want}${s.texts.length ? ` — ${kind} runs: ${sample}${s.texts.length > 6 ? ", …" : ""}` : " — no such run at all"}`
			};
		}
		case "contains":
		case "notContains": {
			const hit = spec.regex ? new RegExp(spec.regex).test(joined) : joined.includes(spec.text ?? "");
			const pass = t === "contains" ? hit : !hit;
			const detail = hit
				? `found in ${spec.scope || "all"}`
				: `not found in ${spec.scope || "all"}`;
			return { label: label(), pass, detail: `${detail}${pass ? "" : "  ← the defect this assertion exists to catch"}` };
		}
		case "textMatches": {
			const pass = new RegExp(spec.regex).test(joined);
			return { label: label(), pass, detail: pass ? "matched" : "no match" };
		}
		case "headerText":
		case "footerText": {
			const arr = t === "headerText" ? a.headerText : a.footerText;
			const test = (txt) => (spec.regex ? new RegExp(spec.regex).test(txt) : txt === (spec.equals ?? ""));
			// No `index`: any part matching is a pass (a document may hold several
			// parts — cover-page blanks, per-section overrides — and "the footer
			// shows a page number" is satisfied by one of them). With `index`,
			// that exact part must match.
			if (spec.index === undefined) {
				if (!arr.length) return { label: label(), pass: false, detail: `no ${t === "headerText" ? "header" : "footer"} part at all` };
				const hit = arr.findIndex(test);
				return {
					label: label(),
					pass: hit !== -1,
					detail: hit !== -1 ? `matched part[${hit}]` : `no part matched — parts: ${arr.map((x) => JSON.stringify(x)).join(", ")}`
				};
			}
			const actual = arr[spec.index];
			if (actual === undefined) {
				return { label: label(), pass: false, detail: `no ${t === "headerText" ? "header" : "footer"} part at index ${spec.index} (found ${arr.length})` };
			}
			const pass = test(actual);
			return { label: label(), pass, detail: `${pass ? "ok" : "mismatch"} — actual ${JSON.stringify(actual)}` };
		}
		case "hasField":
		case "noField": {
			const has = scopeFields(a, spec.scope).has(String(spec.field).toUpperCase());
			const pass = t === "hasField" ? has : !has;
			return { label: label(), pass, detail: pass ? "ok" : `${t === "hasField" ? "missing" : "unexpectedly present"} in ${spec.scope || "all"}` };
		}
		case "styleExists":
		case "styleMissing": {
			const byId = spec.styleId ? a.styles.has(spec.styleId) : null;
			const byName = spec.name ? a.styleNames.has(spec.name) : null;
			if (byId === null && byName === null) {
				return { label: label(), pass: false, detail: "assertion needs styleId or name" };
			}
			const has = byId !== null && byName !== null ? byId && byName : byId !== null ? byId : byName;
			const pass = t === "styleExists" ? has : !has;
			const what = spec.styleId || spec.name;
			return { label: label(), pass, detail: pass ? "ok" : `${what} ${has ? "present" : "absent"}` };
		}
		case "partExists": {
			const pass = a.zip.has(spec.name);
			return { label: label(), pass, detail: pass ? "present" : "missing from package" };
		}
		case "bookmarkCount":
		case "refCount": {
			const actual = t === "bookmarkCount" ? a.bookmarkScan.bookmarks.length : a.bookmarkScan.refs.length;
			const r = countCmp(actual, spec);
			return { label: label(), pass: r.pass, detail: `actual ${actual}, expected ${r.want}` };
		}
		case "commentCount": {
			const actual = a.commentScan.count;
			const r = countCmp(actual, spec);
			return { label: label(), pass: r.pass, detail: `actual ${actual}, expected ${r.want}` };
		}
		case "commentsIntact": {
			// The assertion that would have caught P1-13: every comment defined
			// in comments.xml must be both ranged and referenced in the body.
			const { orphans, danglingRefs, openRanges, count } = a.commentScan;
			const pass = orphans.length === 0 && danglingRefs.length === 0 && openRanges.length === 0;
			const bits = [];
			if (orphans.length) bits.push(`${orphans.length} orphan comment(s) [${orphans.slice(0, 6).join(", ")}] — defined in comments.xml but never anchored`);
			if (danglingRefs.length) bits.push(`${danglingRefs.length} reference(s) to undefined comment(s) [${danglingRefs.slice(0, 6).join(", ")}]`);
			if (openRanges.length) bits.push(`${openRanges.length} anchor(s) with no comment body [${openRanges.slice(0, 6).join(", ")}]`);
			return {
				label: label(),
				pass,
				detail: pass ? `${count} comment(s), all anchored and referenced` : bits.join("; ")
			};
		}
		case "bookmarkExists":
		case "bookmarkMissing": {
			const name = String(spec.name ?? "");
			const hit = a.bookmarkScan.names.has(name);
			const pass = t === "bookmarkExists" ? hit : !hit;
			const authored = a.bookmarkScan.bookmarks.filter((b) => originOf(b.name) === "custom");
			return {
				label: label(),
				pass,
				detail: pass
					? "ok"
					: `"${name}" ${hit ? "present" : "absent"} — ${a.bookmarkScan.bookmarks.length} bookmark(s) in the package, ${authored.length} authored (${authored.slice(0, 4).map((b) => b.name).join(", ") || "none"})`
			};
		}
		case "refsResolve": {
			// The assertion this whole module exists for: a reference that points
			// at nothing is invisible in every other check.
			const dangling = a.bookmarkScan.dangling;
			const pass = dangling.length === 0;
			const show = dangling.slice(0, 4).map((d) => `${d.refKind || "reference"} → "${d.name}" (${d.part} p#${d.para})`).join("; ");
			return {
				label: label(),
				pass,
				detail: pass
					? `all ${a.bookmarkScan.refs.length} reference(s) resolve`
					: `${dangling.length} dangling — ${show}${dangling.length > 4 ? ` … +${dangling.length - 4} more` : ""}`
			};
		}
		case "bookmarkProblems": {
			// `unclosed-field` is advisory (a field can legally open in one part and
			// close in another); everything else is a malformed bookmark.
			const bad = a.bookmarkScan.problems.filter((p) => p.kind !== "unclosed-field");
			const r = countCmp(bad.length, { eq: 0, ...spec });
			return {
				label: label(),
				pass: r.pass,
				detail: bad.length
					? `actual ${bad.length}, expected ${r.want} — ${bad.slice(0, 3).map((p) => `${p.kind}: ${p.detail}`).join("; ")}`
					: `actual 0, expected ${r.want}`
			};
		}
		case "pageSize": {
			const idx = spec.index ?? a.pageSizes.length - 1;
			const ps = a.pageSizes[idx];
			if (!ps) return { label: label(), pass: false, detail: "no pgSz found" };
			const pass = (!spec.w || ps.w === spec.w) && (!spec.h || ps.h === spec.h) && (!spec.orient || ps.orient === spec.orient);
			return { label: label(), pass, detail: `actual ${ps.w}×${ps.h} ${ps.orient}` };
		}
		case "author":
		case "title": {
			const actual = a[t];
			const pass = spec.regex ? new RegExp(spec.regex).test(actual) : actual === (spec.equals ?? "");
			return { label: label(), pass, detail: `${pass ? "ok" : "mismatch"} — actual ${JSON.stringify(actual)}` };
		}
		default:
			return { label: label(), pass: false, detail: `unknown assertion type "${t}"` };
	}
}

// ── change manifest (the part a human must read) ────────────────────────────

function manifest(base, cur) {
	const lines = [];
	const arrow = (from, to) => {
		if (from === to) return `${from} (unchanged)`;
		const d = typeof to === "number" && typeof from === "number" ? (to - from >= 0 ? ` (+${to - from})` : ` (${to - from})`) : "  ← changed";
		return `${from} → ${to}${d}`;
	};
	lines.push(["sections", arrow(base.sectionCount, cur.sectionCount)]);
	lines.push(["paragraphs", arrow(base.paragraphCount, cur.paragraphCount)]);
	lines.push(["tables", arrow(base.tableCount, cur.tableCount)]);
	lines.push(["images", arrow(base.imageCount, cur.imageCount)]);
	lines.push([
		"page size",
		base.pageSizes.length && cur.pageSizes.length
			? arrow(`${base.pageSizes[base.pageSizes.length - 1].w}×${base.pageSizes[base.pageSizes.length - 1].h}`, `${cur.pageSizes[cur.pageSizes.length - 1].w}×${cur.pageSizes[cur.pageSizes.length - 1].h}`)
			: `${cur.pageSizes.length} (new)`
	]);
	lines.push(["header parts", arrow(base.headerText.length, cur.headerText.length)]);
	lines.push(["footer parts", arrow(base.footerText.length, cur.footerText.length)]);
	lines.push(["bookmarks", arrow(base.bookmarkScan.bookmarks.length, cur.bookmarkScan.bookmarks.length)]);
	if (base.bookmarkScan.refs.length || cur.bookmarkScan.refs.length) {
		lines.push(["references", arrow(base.bookmarkScan.refs.length, cur.bookmarkScan.refs.length)]);
	}
	if (cur.bookmarkScan.dangling.length) {
		const show = cur.bookmarkScan.dangling.slice(0, 3).map((d) => `${d.refKind || "reference"} → "${d.name}"`).join("; ");
		lines.push(["dangling refs", `${cur.bookmarkScan.dangling.length} — ${show}${cur.bookmarkScan.dangling.length > 3 ? " …" : ""}   ← a dead reference renders as text in Word`]);
	}
	for (let i = 0; i < cur.headerText.length; i++) {
		const before = base.headerText[i];
		if (before !== cur.headerText[i]) lines.push([`  header[${i}]`, before === undefined ? `(new) ${JSON.stringify(cur.headerText[i])}` : `${JSON.stringify(before)} → ${JSON.stringify(cur.headerText[i])}`]);
	}
	for (let i = 0; i < cur.footerText.length; i++) {
		const before = base.footerText[i];
		if (before !== cur.footerText[i]) lines.push([`  footer[${i}]`, before === undefined ? `(new) ${JSON.stringify(cur.footerText[i])}` : `${JSON.stringify(before)} → ${JSON.stringify(cur.footerText[i])}`]);
	}

	const fieldsAdded = [...cur.fields].filter((f) => !base.fields.has(f));
	const fieldsRemoved = [...base.fields].filter((f) => !cur.fields.has(f));
	if (fieldsAdded.length || fieldsRemoved.length) {
		lines.push(["fields", `${[...cur.fields].join(", ") || "(none)"}${fieldsAdded.length ? `   added: ${fieldsAdded.join(", ")}` : ""}${fieldsRemoved.length ? `   removed: ${fieldsRemoved.join(", ")}` : ""}`]);
	}
	// Compare styles by NAME, not styleId: a writer may renumber ids on every
	// run (this skill's own apply does), which would otherwise report every
	// style as both added and removed — pure noise in a report a human reads.
	const styleLabels = (a) => new Set([...a.styles].map((id) => a.styleIdToName.get(id) || id));
	const baseStyles = styleLabels(base);
	const curStyles = styleLabels(cur);
	const stylesAdded = [...curStyles].filter((s) => !baseStyles.has(s));
	if (stylesAdded.length) lines.push(["styles added", stylesAdded.join(", ")]);
	const stylesRemoved = [...baseStyles].filter((s) => !curStyles.has(s));
	if (stylesRemoved.length) lines.push(["styles removed", stylesRemoved.join(", ")]);

	const baseSet = new Set(base.paragraphTexts.map((t) => t.trim()).filter(Boolean));
	const newTexts = cur.paragraphTexts.map((t) => t.trim()).filter((t) => t && !baseSet.has(t));
	if (newTexts.length) {
		const shown = newTexts.slice(0, 12).map((t) => (t.length > 68 ? `${t.slice(0, 68)}…` : t));
		lines.push([`body text added (~${newTexts.length} para)`, shown.join("\n" + " ".repeat(24))]);
	}
	return lines;
}

// ── CLI ────────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const quiet = argv.includes("--quiet");
let diffFlag = null;
const di = argv.indexOf("--diff");
if (di !== -1) diffFlag = argv[di + 1];
const target = argv.find((x) => !x.startsWith("--") && x !== diffFlag);

if (!target) {
	console.error("Usage: node scripts/verify.js <verify.json | file.docx> [--diff <baseline.docx>] [--json] [--quiet]");
	process.exit(1);
}

const targetAbs = resolve(target);
let config = null;
if (/\.json$/i.test(targetAbs)) {
	if (!existsSync(targetAbs)) {
		console.error(`verify config not found: ${targetAbs}`);
		process.exit(1);
	}
	try {
		config = JSON.parse(readFileSync(targetAbs, "utf8"));
	} catch (e) {
		console.error(`verify config is not valid JSON: ${e.message}`);
		process.exit(1);
	}
}
// A config that silently verifies nothing is worse than a failing one: it
// reports exit 0, the caller believes the artifact was checked, and the real
// defect ships. Every path that would end with zero assertions is refused here
// instead — misspelt top-level key, non-array `assert`, empty array, or a
// config that declares neither assertions nor a baseline.
const CONFIG_KEYS = ["file", "baseline", "assert"];
if (config) {
	if (Array.isArray(config)) {
		console.error('verify: config must be an object, not an array — did you mean {"assert": [...]}?');
		process.exit(1);
	}
	const unknown = Object.keys(config).filter((k) => !CONFIG_KEYS.includes(k));
	if (unknown.length) {
		const hint = unknown.includes("assertions")
			? '  hint: the assertion array is named "assert", not "assertions".'
			: "";
		console.error(`verify: unknown config key(s) ${unknown.map((k) => `"${k}"`).join(", ")} — allowed: ${CONFIG_KEYS.join(", ")}${hint ? `\n${hint}` : ""}`);
		process.exit(1);
	}
	if ("assert" in config && !Array.isArray(config.assert)) {
		console.error(`verify: "assert" must be an array of assertion objects, got ${typeof config.assert}`);
		process.exit(1);
	}
	if (Array.isArray(config.assert) && config.assert.length === 0) {
		console.error('verify: "assert" is empty — this config would verify nothing and pass vacuously');
		process.exit(1);
	}
	if (!config.assert && !config.baseline) {
		console.error('verify: config declares neither "assert" nor "baseline" — nothing would be checked');
		process.exit(1);
	}
}

const baseDir = config ? dirname(targetAbs) : process.cwd();
const fileAbs = config && config.file ? (isAbsolute(config.file) ? config.file : resolve(baseDir, config.file)) : targetAbs;
const baselineRel = diffFlag || (config && config.baseline) || null;
const baselineAbs = baselineRel ? (isAbsolute(baselineRel) ? baselineRel : resolve(baseDir, baselineRel)) : null;

let cur;
try {
	cur = analyze(fileAbs);
} catch (e) {
	console.error(`verify: ${e.message}`);
	if (process.env.DOCX_MASTER_DEBUG) console.error(e.stack);
	process.exit(1);
}

const results = [];
if (config && Array.isArray(config.assert)) {
	for (const spec of config.assert) results.push(evalAssertion(cur, spec));
}

let base = null;
if (baselineAbs) {
	try {
		base = analyze(baselineAbs);
	} catch (e) {
		console.error(`verify: baseline unreadable — ${e.message}`);
		process.exit(1);
	}
}

const failed = results.filter((r) => !r.pass);

if (asJson) {
	console.log(JSON.stringify({
		file: fileAbs,
		baseline: baselineAbs,
		summary: { total: results.length, passed: results.length - failed.length, failed: failed.length },
		assertions: results,
		manifest: base ? manifest(base, cur) : null
	}, null, 2));
	process.exit(failed.length ? 1 : 0);
}

// ── report ─────────────────────────────────────────────────────────────────

if (!quiet) {
	console.log(`verify — ${fileAbs}`);
	console.log(`  sections ${cur.sectionCount} · paragraphs ${cur.paragraphCount} · tables ${cur.tableCount} · images ${cur.imageCount}`);
	console.log(`  header parts ${cur.headerText.length} · footer parts ${cur.footerText.length} · fields ${[...cur.fields].join(", ") || "(none)"}`);
	console.log(`  bookmarks ${cur.bookmarkScan.bookmarks.length} · references ${cur.bookmarkScan.refs.length} · dangling ${cur.bookmarkScan.dangling.length}`);
}

if (base) {
	console.log(`\nCHANGE MANIFEST   ${baselineAbs}\n                  → ${fileAbs}`);
	console.log("─".repeat(78));
	for (const [k, v] of manifest(base, cur)) console.log(`  ${String(k).padEnd(22)} ${v}`);
	console.log("─".repeat(78));
	console.log("  Every line above is a change this run introduced.");
	console.log("  Read it against the user's own words: anything here they did not ask");
	console.log("  for is a defect, not a feature — remove it before delivering.\n");
}

if (results.length) {
	console.log(`ASSERTIONS (${results.length - failed.length}/${results.length} passed)`);
	console.log("─".repeat(78));
	for (const r of results) console.log(`  [${r.pass ? "PASS" : "FAIL"}] ${r.label}\n         ${r.detail}`);
	console.log("─".repeat(78));
}

if (failed.length) {
	console.log(`\n✗ ${failed.length} assertion(s) FAILED — the artifact does not meet the declared spec.`);
	console.log("  Delivery blocked. Fix the config and re-run the pipeline.");
	process.exit(1);
}
if (results.length) console.log(`\n✓ all ${results.length} assertion(s) passed.`);
