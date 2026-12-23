// The curation differ and the plan validation: the parsed document mapped to the marks/rewords plan the stores take,
// and the dry run that re-checks every refusal the apply must name against the layout and the stores. The diff is
// mechanical — one parsed run to one span record, never a maximal chain: a `~~~note` fence terminates its record's
// run at its block, so adjacent records stay two records. The validation is the apply's dry run: the reword
// gap/intersection/length refusals in `resolveRewordSpan`'s own wording, the spec's named reasons for the
// document-only rules, and the mark tail-guard decline against the POST-plan state. Pure module: pi-roam type-only
// at most (none at all here), so the unit tests run on a clean checkout, as `curate-doc.ts`'s do.

import type { CurateBlock } from "./curate-doc.ts";
import { markWouldTripTailGuard, type Layout } from "./layout.ts";
import type { Reword } from "./marks.ts";
import { REWORD_SUMMARY_MAX_CHARS, spanLabel } from "./reword.ts";

/** The plan the stores take: each entry list is one group's entries (marks/unmarks) or one contiguous span's entries
 *  (rewords/reverts/extracts); every list ascending. `rewords`/`extracts` carry one contiguous span each. */
export interface CuratePlan {
	/** One mark per wholly-dropped group: the group's entry ids. */
	readonly marks: readonly (readonly number[])[];
	/** One unmark per restored group: the group's entry ids. */
	readonly unmarks: readonly (readonly number[])[];
	/** One reword record per fenced run: the span's entries and the note, trimmed. */
	readonly rewords: readonly { readonly entries: readonly number[]; readonly summary: string }[];
	/** One revert per lifted record: the record's own entries (the store's revert semantics lift whole records). */
	readonly reverts: readonly { readonly entries: readonly number[] }[];
	/** One extract per unfenced run of extract blocks: the engine compiles each note later. */
	readonly extracts: readonly { readonly entries: readonly number[] }[];
}

/** The diff's answer: the plan, or every reason it refused with — all-or-nothing, nothing applied. */
export type DiffResult = { readonly ok: true; readonly plan: CuratePlan } | { readonly ok: false; readonly reasons: readonly string[] };

/** The validation's answer: ok, or every reason the dry run refuses with. */
export type ValidationResult = { readonly ok: true } | { readonly ok: false; readonly reasons: readonly string[] };

/** The entries' canonical key: sorted and joined — the store's own shape for "the same span". */
function key(entries: readonly number[]): string {
	return [...entries].sort((a, b) => a - b).join(",");
}

/** The entries sorted and deduplicated — the shape every plan list and store record carries. */
function canonical(entries: readonly number[]): number[] {
	return [...new Set(entries)].sort((a, b) => a - b);
}

/** The group holding `entry`, or undefined; the layout resolves every entry the parser could emit. */
function groupOf(layout: Layout, entry: number) {
	return layout.groups.find((group) => group.entries.includes(entry));
}

/** The records whose span holds any of `entries` — the store's intersection rule. */
function recordsHolding(rewords: readonly Reword[], entries: readonly number[]): readonly Reword[] {
	return rewords.filter((record) => record.entries.some((entry) => entries.includes(entry)));
}

/** The spec's named reason for a status change inside an existing reworded run: the two-step path. */
function rewordedSpanReason(record: Reword): string {
	return `the span ${spanLabel(record.entries)} is reworded — delete the run to revert, then re-reword`;
}

/**
 * Diff the parsed document against the stores: one block per layout group, statuses mapped to marks and unmarks,
 * deleted groups to marks (or reverts when the group lies in an existing reworded span — the store's revert
 * semantics), and each parsed run to one span record. A run is a contiguous chain of reword/extract blocks split at
 * every fenced block — the fence terminates its record's run, so two adjacent records are two runs, never one chain.
 * A fenced run maps to a rewords entry (a same-entries record rewrites its summary; an unchanged one maps to
 * nothing); an unfenced run of extract blocks maps to an extracts entry. Status changes inside an existing
 * reworded span are refused here with the spec's named reason — the plan cannot express them. Everything else the
 * stores might refuse (gaps, intersections, lengths, the tail guard) is the validation's dry run.
 */
export function diffCurate(
	blocks: readonly CurateBlock[],
	layout: Layout,
	marked: ReadonlySet<number>,
	rewords: readonly Reword[],
): DiffResult {
	const reasons: string[] = [];
	const marks: number[][] = [];
	const unmarks: number[][] = [];
	const rewordsOut: { entries: number[]; summary: string }[] = [];
	const reverts: { entries: number[] }[] = [];
	const extracts: { entries: number[] }[] = [];

	// The block's group: the layout group whose id span the anchor carries; undefined for an id-less block.
	const groupAt = (block: CurateBlock) =>
		block.first === undefined ? undefined : layout.groups.find((group) => group.entries.length > 0 && group.entries[0] === block.first && group.entries[group.entries.length - 1] === block.last);

	// The deleted groups first, in two passes: every revert lands before any mark, so a whole-run deletion (both
	// blocks of a record gone) reverts once and never re-marks the second block — the revert lifts the span, and the
	// entries are not re-marked, whichever block's header the deletion is read from. The reverts also lift a record
	// out of the later status and run checks: a record this diff reverts refuses nothing.
	const present = new Set<CurateBlock>();
	for (const block of blocks) if (block.first !== undefined) present.add(block);
	const deleted = layout.groups.filter(
		(group) => group.entries.length > 0 && group.protected === undefined && ![...present].some((block) => groupAt(block) === group),
	);
	const reverted = new Set<string>();
	for (const group of deleted) {
		const held = recordsHolding(rewords, group.entries).filter((record) => !reverted.has(key(record.entries)));
		// A deleted block of an existing reworded run reverts the whole span; the entries are not re-marked.
		for (const record of held) {
			reverted.add(key(record.entries));
			reverts.push({ entries: canonical(record.entries) });
		}
	}
	const revertedEntries = new Set<number>();
	for (const k of reverted) for (const part of k.split(",").map(Number)) revertedEntries.add(part);
	for (const group of deleted) {
		if (group.entries.every((entry) => revertedEntries.has(entry))) continue; // the revert lifts the span
		if (!group.entries.every((entry) => marked.has(entry))) marks.push(canonical(group.entries));
	}

	// The per-block statuses outside any run.
	for (const block of blocks) {
		const group = groupAt(block);
		if (group === undefined || group.entries.length === 0) continue;
		if (block.status !== "drop" && block.status !== "keep") continue;
		const held = recordsHolding(rewords, group.entries).filter((record) => !reverted.has(key(record.entries)));
		if (held.length > 0) {
			// reword→keep and reword→drop inside an existing run: the plan cannot express them — the two-step path.
			reasons.push(rewordedSpanReason(held[0]!));
			continue;
		}
		if (block.status === "drop" && !group.entries.every((entry) => marked.has(entry))) marks.push(canonical(group.entries));
		if (block.status === "keep" && group.entries.some((entry) => marked.has(entry))) unmarks.push(canonical(group.entries));
	}

	// The runs: maximal chains of reword/extract blocks, split at every fenced block — the fence terminates its
	// record's run, so adjacent records are two runs. Each run maps to one span record; a run whose entries all lie
	// in a record this diff reverts maps to nothing (the revert lifts it).
	let at = 0;
	while (at < blocks.length) {
		if (blocks[at]!.status !== "reword" && blocks[at]!.status !== "extract") {
			at += 1;
			continue;
		}
		let end = at;
		while (end + 1 < blocks.length && (blocks[end + 1]!.status === "reword" || blocks[end + 1]!.status === "extract")) end += 1;
		let start = at;
		for (let cursor = at; cursor <= end; cursor++) {
			const block = blocks[cursor]!;
			const fenced = block.note !== undefined;
			if (!fenced && cursor < end) continue; // the run continues; only a fence or the chain's end closes it
			const run = blocks.slice(start, cursor + 1);
			start = cursor + 1;
			const entries = canonical(run.flatMap((part) => groupAt(part)?.entries ?? []));
			if (entries.length > 0 && entries.every((entry) => revertedEntries.has(entry))) continue; // the revert lifts it
			if (fenced) {
				// A fenced run: a surviving record with the same entries rewrites its summary; an unchanged one maps to nothing.
				const same = rewords.find((record) => !reverted.has(key(record.entries)) && key(record.entries) === key(entries));
				const summary = block.note!.trim();
				if (same === undefined || same.summary !== summary) rewordsOut.push({ entries, summary });
			} else if (run.every((part) => part.status === "extract")) {
				extracts.push({ entries });
			} else {
				// An unfenced reword run is the authoring mistake either way, and silence is not an answer: a run
				// touching a SURVIVING record with differing entries had its fence edited away — the intersection
				// refusal names it, so an extension never reaches a store silently; a wholly new run is named as
				// the missing fence. The reverted records do not refuse — this diff lifts them, so a run over only
				// reverted entries (and anything beyond) is the missing fence. A same-entries run rewrites its
				// summary and maps to nothing, fence or no fence.
				const touching = recordsHolding(
					rewords.filter((record) => !reverted.has(key(record.entries))),
					entries,
				);
				const differing = touching.find((record) => key(record.entries) !== key(entries));
				if (differing !== undefined) {
					reasons.push(`Reword refused: ${spanLabel(differing.entries)} is already reworded; revert it first.`);
				} else if (touching.length === 0) {
					reasons.push(`the reword run over ${spanLabel(entries)} carries no ~~~note fence — every reword run's last block carries its note`);
				}
			}
		}
		at = end + 1;
	}

	if (reasons.length > 0) return { ok: false, reasons };
	return { ok: true, plan: { marks, unmarks, rewords: rewordsOut, reverts, extracts } };
}

/**
 * The apply's dry run: every refusal the apply must name, re-checked against the layout and the stores. The reword
 * refusals carry `resolveRewordSpan`'s own wording (the gap, the intersection, the length); an extract run over a
 * surviving record's entries refuses with the intersection shape under its own name (the store would otherwise push
 * an intersecting record in silence — the deferred Task-3 finding); the document-only rules
 * carry the spec's named reasons (the reworded span's two-step path, the tail-guard decline). The tail guard runs
 * against the POST-plan state: the plan's marks applied, its unmarks lifted, its reworded and extracted entries
 * leaving the marks, its reverts lifted — then `markWouldTripTailGuard` over that state.
 */
export function validateCuratePlan(
	plan: CuratePlan,
	layout: Layout,
	marked: ReadonlySet<number>,
	rewords: readonly Reword[],
): ValidationResult {
	const reasons: string[] = [];
	const reverted = new Set(plan.reverts.map((revert) => key(revert.entries)));
	const surviving = rewords.filter((record) => !reverted.has(key(record.entries)));

	/** The span checks a rewords/extracts entry shares: protection inside the span, then the gap walk. */
	const checkSpan = (entries: readonly number[]) => {
		for (const entry of entries) {
			const group = groupOf(layout, entry);
			if (group?.protected !== undefined) {
				reasons.push(`Reword refused: #${group.entries[0]} is protected (${group.protected}).`);
			}
		}
		const first = groupOf(layout, entries[0]!);
		const last = groupOf(layout, entries[entries.length - 1]!);
		if (first === undefined || last === undefined) return;
		const set = new Set(entries);
		for (let at = layout.groups.indexOf(first); at <= layout.groups.indexOf(last); at++) {
			const group = layout.groups[at]!;
			if (group.entries.length === 0) continue;
			if (group.entries.every((entry) => set.has(entry))) continue;
			// A protected group inside the range refuses with its own reason, ahead of the gap reason — the order
			// `resolveRewordSpan`'s walk runs in.
			if (group.protected !== undefined) {
				reasons.push(`Reword refused: #${group.entries[0]} is protected (${group.protected}).`);
				continue;
			}
			reasons.push(`Reword refused: ${spanLabel(group.entries)} lies inside the span and is not in it — include it, or narrow the span.`);
		}
	};

	for (const reword of plan.rewords) {
		const trimmed = reword.summary.trim();
		if (trimmed.length < 1 || trimmed.length > REWORD_SUMMARY_MAX_CHARS) {
			reasons.push(`Reword refused: the summary must be 1..${REWORD_SUMMARY_MAX_CHARS} characters.`);
		}
		checkSpan(reword.entries);
		for (const record of recordsHolding(surviving, reword.entries)) {
			if (key(record.entries) === key(reword.entries)) continue; // the same entries rewrite the summary
			reasons.push(`Reword refused: ${spanLabel(record.entries)} is already reworded; revert it first.`);
		}
	}
	for (const extract of plan.extracts) {
		checkSpan(extract.entries);
		// The deferred Task-3 finding, closed here: an extract run over a SURVIVING record's entries. The diff maps
		// an all-extract run to an extracts entry unchecked, and `store.reword` would push an intersecting record
		// without a word — the validation is the dry run that refuses it with the reword intersection's own shape.
		// The same-entries run is the rewrite path: the compiled note stands in the record, nothing refuses.
		for (const record of recordsHolding(surviving, extract.entries)) {
			if (key(record.entries) === key(extract.entries)) continue;
			reasons.push(`Extract refused: ${spanLabel(record.entries)} is already reworded; revert it first.`);
		}
	}
	for (const mark of plan.marks) {
		for (const record of recordsHolding(surviving, mark)) reasons.push(rewordedSpanReason(record));
	}

	// The tail guard against the post-plan state: the plan applied hypothetically.
	const postMarks = new Set(marked);
	for (const mark of plan.marks) for (const entry of mark) postMarks.add(entry);
	for (const unmark of plan.unmarks) for (const entry of unmark) postMarks.delete(entry);
	const postRewords: Reword[] = surviving.map((record) => ({ ...record }));
	for (const reword of plan.rewords) {
		const at = postRewords.findIndex((record) => key(record.entries) === key(reword.entries));
		const landed: Reword = { entries: canonical(reword.entries), summary: reword.summary, version: 0 };
		if (at >= 0) postRewords[at] = landed;
		else postRewords.push(landed);
		for (const entry of reword.entries) postMarks.delete(entry);
	}
	for (const extract of plan.extracts) {
		postRewords.push({ entries: canonical(extract.entries), summary: "", version: 0 });
		for (const entry of extract.entries) postMarks.delete(entry);
	}
	if (markWouldTripTailGuard(layout, postMarks, postRewords)) {
		reasons.push(
			"Plan declined: this plan would leave the request ending on an assistant message, which the projection refuses whole — drop fewer groups, or keep the current turn's.",
		);
	}

	if (reasons.length > 0) return { ok: false, reasons };
	return { ok: true };
}