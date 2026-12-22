/**
 * live-doc — guards a deliverable .docx against losing the user's hand edits.
 *
 * A .docx handed to the user stops being a build artifact: from then on the
 * FILE ON DISK is the source of truth (the user edits it in Word / WPS).
 * Configs, source docs and templates are build-time inputs only. This module
 * gives the CLI tools the memory and the vocabulary they need to respect that:
 *
 *   - baseline: after every successful docx-master write we record {sha256,
 *     saved-at, paragraph text snapshot} for the written file under
 *     `~/.docx-master/baselines/` (override: DOCX_MASTER_STATE_DIR).
 *   - checkAgainstBaseline(): is the file still the one we wrote, re-saved
 *     only (bytes differ, text identical), or hand-edited (paragraph diff)?
 *   - nextVersionPath() / backupPathFor(): never overwrite a deliverable —
 *     write a new version beside it; explicit regeneration backs up first.
 *   - diffParagraphs() / formatDiffLines(): paragraph-level diff (1-based
 *     paragraph numbers, same numbering the overview tool prints).
 *
 * Text snapshot covers ALL body paragraphs — top-level ones AND those inside
 * data tables / sdts — because hand edits land in tables just as often.
 */
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { g as DocxReader, h as NS, i as descendantsNS, o as getChildren, s as getChildrenNS } from "./xml-utils.js";

export const STATE_DIR = process.env.DOCX_MASTER_STATE_DIR || join(homedir(), ".docx-master");

function baselinesDir() {
	return join(STATE_DIR, "baselines");
}
function pathKey(absPath) {
	return createHash("sha1").update(absPath).digest("hex");
}
export function baselinePathFor(file) {
	return join(baselinesDir(), pathKey(resolve(file)) + ".json");
}

export function sha256File(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Paragraph text of a single <w:p> element (visible <w:t> runs, tabs, breaks). */
function paragraphText(p) {
	let out = "";
	for (const t of descendantsNS(p, NS.w, "t")) out += t.textContent || "";
	return out;
}

/** Every body paragraph text in document order — including table cells & sdt. */
export function collectParagraphTexts(documentDoc) {
	const root = documentDoc && documentDoc.documentElement;
	if (!root) return [];
	const body = getChildren(root).find((e) => e.namespaceURI === NS.w && e.localName === "body");
	if (!body) return [];
	const out = [];
	const walkContainer = (parent) => {
		for (const el of getChildren(parent)) {
			if (el.namespaceURI !== NS.w) continue;
			const ln = el.localName;
			if (ln === "p") out.push(paragraphText(el));
			else if (ln === "tbl") {
				for (const tr of getChildrenNS(el, NS.w, "tr"))
					for (const tc of getChildrenNS(tr, NS.w, "tc")) walkContainer(tc);
			} else if (ln === "sdt") {
				const c = getChildrenNS(el, NS.w, "sdtContent")[0];
				if (c) walkContainer(c);
			}
		}
	};
	walkContainer(body);
	return out;
}

/** Snapshot paragraph texts of a .docx file. */
export async function snapshotFile(file) {
	const reader = await DocxReader.open(file);
	const documentDoc = await reader.readXml("word/document.xml");
	if (!documentDoc) throw new Error(`word/document.xml not found in ${file}`);
	return collectParagraphTexts(documentDoc);
}

// ── baseline persistence ──────────────────────────────────────────────────

export function loadBaseline(file) {
	try {
		const abs = resolve(file);
		const j = JSON.parse(readFileSync(baselinePathFor(abs), "utf8"));
		if (j && j.version === 1 && j.path === abs && Array.isArray(j.paragraphs)) return j;
	} catch {}
	return null;
}

export function saveBaseline(file, data) {
	const abs = resolve(file);
	const dir = baselinesDir();
	mkdirSync(dir, { recursive: true });
	const payload = { version: 1, path: abs, savedAt: new Date().toISOString(), ...data };
	const p = baselinePathFor(abs);
	const tmp = `${p}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(payload), "utf8");
	renameSync(tmp, p);
	return payload;
}

/** Snapshot + record the current file as the new baseline (after a write / accept). */
export async function recordBaseline(file, meta = {}) {
	const paragraphs = await snapshotFile(file);
	return saveBaseline(file, {
		sha256: sha256File(file),
		paragraphCount: paragraphs.length,
		paragraphs,
		generator: meta.generator || "docx-master",
		source: meta.source ?? null,
		config: meta.config ?? null
	});
}

// ── lock detection ────────────────────────────────────────────────────────

/** Returns a lock hint string when the file looks open in Word / WPS, else null. */
export function detectOfficeLock(file) {
	const abs = resolve(file);
	const dir = dirname(abs);
	const base = basename(abs);
	for (const c of ["~$" + base, "~$" + base.slice(2)]) {
		if (c.length > 2) {
			const p = join(dir, c);
			if (existsSync(p)) return p;
		}
	}
	// Windows sharing violation probe: a file held open by Word/WPS cannot be
	// opened for writing. EBUSY is the reliable sharing-violation signal.
	try {
		const fd = openSync(abs, "r+");
		closeSync(fd);
	} catch (e) {
		if (e && (e.code === "EBUSY" || e.code === "EACCES")) return `locked (${e.code})`;
	}
	return null;
}

// ── paragraph diff ────────────────────────────────────────────────────────

function norm(s) {
	return String(s ?? "").trim();
}

export function clipText(s, max = 90) {
	const t = norm(s).replace(/\s+/g, " ");
	return t.length > max ? t.slice(0, max) + "…" : t;
}

/**
 * Paragraph-level diff of two text snapshots.
 * Returns { changed, counts:{modified,added,removed}, items:[...] }.
 * Indices are 1-based paragraph numbers in document order, counting ALL body
 * paragraphs including table-cell ones (so after a table they run ahead of
 * overview's top-level #NNN — locate by text, not by number).
 */
export function diffParagraphs(oldParas, newParas) {
	const a = (oldParas || []).map(norm);
	const b = (newParas || []).map(norm);
	let pre = 0;
	while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
	let suf = 0;
	while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
	const an = a.length - pre - suf;
	const bn = b.length - pre - suf;
	const empty = { changed: false, counts: { modified: 0, added: 0, removed: 0 }, items: [] };
	if (an === 0 && bn === 0) return empty;

	let ops = [];
	if (an * bn <= 4_000_000) {
		const n = an;
		const m = bn;
		const W = m + 1;
		const dp = new Int32Array((n + 1) * W);
		for (let i = n - 1; i >= 0; i--)
			for (let j = m - 1; j >= 0; j--)
				dp[i * W + j] = a[pre + i] === b[pre + j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
		let i = 0;
		let j = 0;
		while (i < n && j < m) {
			if (a[pre + i] === b[pre + j]) {
				i++;
				j++;
			} else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) {
				ops.push({ t: "del", ai: pre + i });
				i++;
			} else {
				ops.push({ t: "ins", bj: pre + j });
				j++;
			}
		}
		while (i < n) ops.push({ t: "del", ai: pre + i++ });
		while (j < m) ops.push({ t: "ins", bj: pre + j++ });
	} else {
		// Very large changed region: fall back to a positional diff.
		for (let i = 0; i < an; i++) ops.push({ t: "del", ai: pre + i });
		for (let j = 0; j < bn; j++) ops.push({ t: "ins", bj: pre + j });
	}

	const counts = { modified: 0, added: 0, removed: 0 };
	const items = [];
	let k = 0;
	while (k < ops.length) {
		const dels = [];
		const inss = [];
		while (k < ops.length) {
			if (ops[k].t === "del") dels.push(ops[k].ai);
			else inss.push(ops[k].bj);
			k++;
		}
		const pair = Math.min(dels.length, inss.length);
		for (let x = 0; x < pair; x++) {
			counts.modified++;
			items.push({ kind: "modify", oldIndex: dels[x], newIndex: inss[x], oldText: a[dels[x]], newText: b[inss[x]] });
		}
		for (let x = pair; x < dels.length; x++) {
			counts.removed++;
			items.push({ kind: "delete", oldIndex: dels[x], oldText: a[dels[x]] });
		}
		for (let x = pair; x < inss.length; x++) {
			counts.added++;
			items.push({ kind: "add", newIndex: inss[x], newText: b[inss[x]] });
		}
	}
	return { changed: items.length > 0, counts, items };
}

/** Human-readable diff lines (paragraph numbers are 1-based). */
export function formatDiffLines(diff, max = 10) {
	if (!diff || !diff.changed) return [];
	const lines = [];
	for (const it of diff.items.slice(0, max)) {
		if (it.kind === "modify") lines.push(`~ #${it.oldIndex + 1} → #${it.newIndex + 1}: "${clipText(it.oldText)}" → "${clipText(it.newText)}"`);
		else if (it.kind === "add") lines.push(`+ #${it.newIndex + 1}: "${clipText(it.newText)}"`);
		else lines.push(`- #${it.oldIndex + 1}: "${clipText(it.oldText)}"`);
	}
	if (diff.items.length > max) lines.push(`… and ${diff.items.length - max} more paragraph change(s)`);
	return lines;
}

// ── guard helpers ─────────────────────────────────────────────────────────

/**
 * Compare an existing file against its recorded baseline.
 * Returns { exists, locked, baselineFound, shaChanged, textChanged, diff }.
 * textChanged === null means "unknown" (no baseline, or unreadable).
 */
export async function checkAgainstBaseline(file) {
	const abs = resolve(file);
	if (!existsSync(abs)) return { exists: false, locked: null, baselineFound: false, shaChanged: false, textChanged: false, diff: null };
	const locked = detectOfficeLock(abs);
	const base = loadBaseline(abs);
	const curSha = sha256File(abs);
	if (!base) return { exists: true, locked, baselineFound: false, shaChanged: true, textChanged: null, diff: null };
	if (base.sha256 === curSha) return { exists: true, locked, baselineFound: true, shaChanged: false, textChanged: false, diff: null, baseline: base };
	try {
		const cur = await snapshotFile(abs);
		const diff = diffParagraphs(base.paragraphs, cur);
		return { exists: true, locked, baselineFound: true, shaChanged: true, textChanged: diff.changed, diff, baseline: base };
	} catch (e) {
		return { exists: true, locked, baselineFound: true, shaChanged: true, textChanged: null, diff: null, baseline: base, error: String((e && e.message) || e) };
	}
}

/** `name.v2.docx`, `name.v3.docx` … — first free version beside the original. */
export function nextVersionPath(file) {
	const abs = resolve(file);
	const ext = extname(abs) || ".docx";
	const stem = abs.slice(0, abs.length - ext.length);
	for (let i = 2; i < 1000; i++) {
		const cand = `${stem}.v${i}${ext}`;
		if (!existsSync(cand)) return cand;
	}
	throw new Error(`no free version path beside ${abs}`);
}

function stamp(d = new Date()) {
	const p = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** `name.bak-YYYYMMDD-HHmmss.docx` — backup target before an explicit overwrite. */
export function backupPathFor(file) {
	const abs = resolve(file);
	const ext = extname(abs) || ".docx";
	const stem = abs.slice(0, abs.length - ext.length);
	let cand = `${stem}.bak-${stamp()}${ext}`;
	let n = 1;
	while (existsSync(cand)) cand = `${stem}.bak-${stamp()}-${n++}${ext}`;
	return cand;
}

export function backupExisting(file) {
	const bak = backupPathFor(file);
	copyFileSync(file, bak);
	return bak;
}
