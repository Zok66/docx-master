#!/usr/bin/env node
/**
 * check_updates — has this .docx been changed since docx-master last wrote it?
 *
 * A delivered document belongs to the user: they open it in Word / WPS and
 * edit it by hand. Before touching it again, run this tool. It compares the
 * file on disk with the baseline recorded at the last docx-master write
 * (`~/.docx-master/baselines/`, override DOCX_MASTER_STATE_DIR) and lists the
 * paragraph-level hand edits. Also reports whether Word/WPS currently has the
 * file locked (`~$…` / sharing violation).
 *
 * Usage:
 *   node scripts/check_updates.js <file.docx> [--vs <other.docx>] [--json] [--quiet]
 *   node scripts/check_updates.js <file.docx> --accept-baseline
 *
 * Exit codes:
 *   0  unchanged (or re-saved only: bytes differ, paragraph text identical)
 *   1  MODIFIED — paragraph text differs from the baseline (or from --vs)
 *   2  error (bad arguments, unreadable file)
 *   3  no baseline recorded — provenance unknown; treat the file as live
 *
 * After a MODIFIED result the safe move is: use the current file as `source`
 * for incremental edits (apply with `source: <file>` + `edits[]`, or
 * replace_text.js --out <new file>), never regenerate from an older config.
 * `--accept-baseline` snapshots the current state as the new baseline (use
 * after you have merged/verified the hand edits).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	baselinePathFor,
	checkAgainstBaseline,
	detectOfficeLock,
	diffParagraphs,
	formatDiffLines,
	recordBaseline,
	snapshotFile
} from "./_shared/live-doc.js";

const argv = process.argv.slice(2);
const wantJson = argv.includes("--json");
const quiet = argv.includes("--quiet");
const accept = argv.includes("--accept-baseline");
const vsIdx = argv.indexOf("--vs");
const vsArg = vsIdx !== -1 ? argv[vsIdx + 1] : null;
const positional = [];
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "--vs") {
		i++;
		continue;
	}
	if (a.startsWith("--")) continue;
	positional.push(a);
}
const fileArg = positional[0];
if (!fileArg) {
	console.error("Usage: node scripts/check_updates.js <file.docx> [--vs <other.docx>] [--json] [--quiet] | --accept-baseline");
	process.exit(2);
}
const file = resolve(fileArg);
if (!existsSync(file)) {
	console.error(`file not found: ${file}`);
	process.exit(2);
}

if (accept) {
	try {
		const b = await recordBaseline(file, { generator: "check_updates --accept-baseline" });
		if (wantJson) console.log(JSON.stringify({ file, status: "baseline-accepted", paragraphCount: b.paragraphCount, sha256: b.sha256, savedAt: b.savedAt }, null, 2));
		else if (!quiet) console.log(`Baseline accepted for ${file}\n  paragraphs: ${b.paragraphCount}\n  sha256:     ${b.sha256.slice(0, 16)}…\n  saved:      ${baselinePathFor(file)}`);
		process.exit(0);
	} catch (e) {
		console.error(`cannot record baseline: ${e.message}`);
		process.exit(2);
	}
}

let out;
try {
	if (vsArg) {
		const vs = resolve(vsArg);
		if (!existsSync(vs)) {
			console.error(`--vs file not found: ${vs}`);
			process.exit(2);
		}
		const a = await snapshotFile(vs);
		const b = await snapshotFile(file);
		const diff = diffParagraphs(a, b);
		out = {
			file,
			comparedWith: vs,
			status: diff.changed ? "modified" : "unchanged",
			locked: detectOfficeLock(file),
			counts: diff.counts,
			items: diff.items,
			diff
		};
	} else {
		const st = await checkAgainstBaseline(file);
		if (!st.exists) {
			console.error(`file not found: ${file}`);
			process.exit(2);
		}
		const baseInfo = st.baseline ? { savedAt: st.baseline.savedAt, generator: st.baseline.generator, sha256: st.baseline.sha256, paragraphCount: st.baseline.paragraphCount } : null;
		if (!st.baselineFound) out = { file, status: "no-baseline", locked: st.locked, baseline: null, counts: null, items: [] };
		else if (!st.shaChanged) out = { file, status: "unchanged", locked: st.locked, baseline: baseInfo, counts: { modified: 0, added: 0, removed: 0 }, items: [] };
		else if (st.textChanged === false) out = { file, status: "resaved", locked: st.locked, baseline: baseInfo, counts: { modified: 0, added: 0, removed: 0 }, items: [] };
		else if (st.textChanged === true && st.diff) out = { file, status: "modified", locked: st.locked, baseline: baseInfo, counts: st.diff.counts, items: st.diff.items, diff: st.diff };
		else out = { file, status: "error", locked: st.locked, baseline: baseInfo, error: st.error || "unreadable", counts: null, items: [] };
	}
} catch (e) {
	console.error(`check_updates failed: ${e.message}`);
	process.exit(2);
}

const code = out.status === "modified" ? 1 : out.status === "no-baseline" ? 3 : out.status === "error" ? 2 : 0;

if (wantJson) {
	const { diff, ...rest } = out;
	console.log(JSON.stringify({ ...rest, exit: code }, null, 2));
	process.exit(code);
}

if (!quiet) {
	const lines = [];
	lines.push(`file:   ${out.file}`);
	lines.push(`lock:   ${out.locked ? `LOCKED — ${out.locked} (close Word/WPS before writing)` : "none"}`);
	if (out.comparedWith) lines.push(`against: ${out.comparedWith} (--vs)`);
	if (out.baseline) lines.push(`baseline: ${out.baseline.savedAt} by ${out.baseline.generator || "docx-master"} (sha256 ${String(out.baseline.sha256 || "").slice(0, 12)}…)`);
	if (out.status === "unchanged") {
		lines.push("status: UNCHANGED — identical to the last docx-master write");
	} else if (out.status === "resaved") {
		lines.push("status: RE-SAVED — bytes differ, paragraph text identical (format-only edits or a Word/WPS re-save, no text hand edits)");
	} else if (out.status === "modified") {
		const c = out.counts || { modified: 0, added: 0, removed: 0 };
		lines.push(`status: MODIFIED — ${c.modified + c.added + c.removed} paragraph(s) differ (${c.modified} modified, ${c.added} added, ${c.removed} removed)`);
		for (const l of formatDiffLines(out.diff, 30)) lines.push("  " + l);
		lines.push("next:   the file on disk is the source of truth — edit it incrementally (apply with source: <this file> + edits[], or replace_text.js --out <new file>); do NOT regenerate from an older config over it.");
	} else if (out.status === "no-baseline") {
		lines.push("status: NO BASELINE — docx-master has no recorded write for this file");
		lines.push("note:   cannot tell whether it was hand-edited. Treat the file on disk as the source of truth: read it (overview) and edit incrementally.");
	} else {
		lines.push(`status: ERROR — ${out.error || "could not compare"}`);
	}
	console.log(lines.join("\n"));
}
process.exit(code);
