// The reword tool's pure half: the addressing (entry ids and a range to whole groups over the layout), the refusals
// with their pinned texts, the two answers, and the argument-shape checks the tool's `prepareArguments` runs before
// Durable's coercion. Pure data: type-only imports of pi-roam at most (none at all here), so the unit tests run on a
// clean checkout, as `marks.ts`'s and `projection.ts`'s do.

import { fmt } from "./fmt.ts";
import type { Expansion, GroupView, Layout } from "./layout.ts";
import type { Reword } from "./marks.ts";

/** The summary's bound, once trimmed: 1 to this many characters, outside of which the call is refused. */
export const REWORD_SUMMARY_MAX_CHARS = 4000;

/** The span's name in an answer: its first and last entry, `#a` for a single-entry span. */
export function spanLabel(entries: readonly number[]): string {
	const sorted = [...entries].sort((a, b) => a - b);
	if (sorted.length <= 1) return `#${sorted[0] ?? 0}`;
	return `#${sorted[0]}–#${sorted[sorted.length - 1]}`;
}

/** The groups holding any of `entries`, in list order — the span's groups, as the layout sees them. */
export function spanGroupsOf(layout: Layout, entries: readonly number[]): GroupView[] {
	return layout.groups.filter((group) => group.entries.some((entry) => entries.includes(entry)));
}

/** Every entry id the conversation's reword records hold: the set `inspect` flags and the guard skips by. */
export function rewordedEntries(rewords: readonly Reword[]): ReadonlySet<number> {
	const set = new Set<number>();
	for (const reword of rewords) for (const entry of reword.entries) set.add(entry);
	return set;
}

/**
 * Resolve the call's selection to whole groups of the layout: the groups with an entry in `entries`, plus — when a
 * range is given — the groups with an entry inside `[from, to]` (the inspect tool's range rule, so what a range
 * lists is what a range replaces), in list order. The ids the layout does not resolve are reported, never fatal.
 *
 * The refusals, in order: nothing selected (including `from` greater than `to`, which selects nothing); a selected
 * group carrying a protection reason; a selected group holding an entry of an existing record whose span differs from
 * the new one (the record is named; an identical span rewrites its summary instead); then the walk from the first
 * selected group to the last — a protected group in between refuses with its reason, a group with entries that is
 * not selected refuses as the gap it is, and a group resolving no entry is neutral and rides with the span.
 */
export function resolveRewordSpan(
	layout: Layout,
	rewords: readonly Reword[],
	args: { entries?: readonly number[]; from?: number; to?: number },
): { ok: true; groups: GroupView[]; entries: number[]; unknown: number[] } | { ok: false; refused: string } {
	const wanted = new Set(args.entries ?? []);
	const hasRange = args.from !== undefined || args.to !== undefined;
	const from = args.from ?? 1;
	const to = args.to ?? Number.MAX_SAFE_INTEGER;
	const selected = layout.groups.filter((group) =>
		group.entries.some((entry) => wanted.has(entry) || (hasRange && entry >= from && entry <= to)),
	);
	const unknown = [...wanted]
		.filter((id) => !layout.groups.some((group) => group.entries.includes(id)))
		.sort((a, b) => a - b);
	if (selected.length === 0) {
		return { ok: false, refused: "Reword refused: nothing to reword — the ids resolve to no group of the layout." };
	}
	for (const group of selected) {
		if (group.protected !== undefined) {
			return { ok: false, refused: `Reword refused: #${group.entries[0]} is protected (${group.protected}).` };
		}
	}
	const entries = [...new Set(selected.flatMap((group) => group.entries))].sort((a, b) => a - b);
	for (const record of rewords) {
		const intersects = record.entries.some((entry) => entries.includes(entry));
		const same = record.entries.length === entries.length && record.entries.every((entry, at) => entry === entries[at]);
		if (intersects && !same) {
			return { ok: false, refused: `Reword refused: ${spanLabel(record.entries)} is already reworded; revert it first.` };
		}
	}
	const firstAt = layout.groups.indexOf(selected[0]!);
	const lastAt = layout.groups.indexOf(selected[selected.length - 1]!);
	for (let at = firstAt; at <= lastAt; at++) {
		const group = layout.groups[at]!;
		if (selected.includes(group)) continue;
		if (group.protected !== undefined) {
			return { ok: false, refused: `Reword refused: #${group.entries[0]} is protected (${group.protected}).` };
		}
		if (group.entries.length > 0) {
			return {
				ok: false,
				refused: `Reword refused: ${spanLabel(group.entries)} lies inside the span and is not in it — include it, or narrow the span.`,
			};
		}
	}
	return { ok: true, groups: selected, entries, unknown };
}

/**
 * The reword answer: the span, its weight and the note's by estimate, the net that leaves the requests (or the
 * period when the note is not lighter), the expansions whole-group addressing made, the ids the layout does not
 * know, the heavier-note warning when it applies, and the closing line — the loop closed by `context_usage` after
 * the next reply.
 */
export function formatReword(out: {
	entries: readonly number[];
	groups: number;
	spanEstTokens: number;
	noteEstTokens: number;
	expanded: readonly Expansion[];
	unknown: readonly number[];
}): string {
	const { entries, groups, spanEstTokens, noteEstTokens, expanded, unknown } = out;
	let text =
		`Reworded: ${spanLabel(entries)}, ${entries.length} ${entries.length === 1 ? "entry" : "entries"} in ` +
		`${groups} ${groups === 1 ? "group" : "groups"} (≈${fmt(spanEstTokens)} tokens by estimate) replaced by a ` +
		`note of ≈${fmt(noteEstTokens)}`;
	const net = spanEstTokens - noteEstTokens;
	text +=
		net > 0
			? ` — ≈${fmt(net)} leave your requests from the next request on; call context_usage after your next reply for the real numbers.`
			: ".";
	// The expansions worth naming, as `formatMark`'s: a group of more than one entry, each once however many of its
	// ids were asked.
	const seen = new Set<string>();
	const clauses: string[] = [];
	for (const expansion of expanded) {
		if (expansion.entries.length < 2) continue;
		const key = expansion.entries.join(",");
		if (seen.has(key)) continue;
		seen.add(key);
		clauses.push(`${expansion.requested} → [${expansion.entries.join(", ")}]`);
	}
	if (clauses.length > 0) text += ` Expanded ${clauses.join("; ")}.`;
	if (unknown.length > 0) text += ` Unknown to the layout: ${unknown.join(", ")}.`;
	if (noteEstTokens > spanEstTokens) text += " The note is heavier than what it replaces.";
	text += " Transcript intact; revert with { entries: [...], revert: true }.";
	return text;
}

/** The revert answer: the spans that lifted, what is reworded now, or — when no record held the entries — that
 *  there was nothing to revert. Not an error: a revert of an id no span holds changes nothing and says so. */
export function formatRevert(reverted: readonly string[], remaining: readonly Reword[], asked: readonly number[]): string {
	if (reverted.length === 0) {
		return `Nothing to revert: no reword holds ${asked.join(", ")}.`;
	}
	const entries = remaining.reduce((sum, record) => sum + record.entries.length, 0);
	const spans = remaining.length;
	const now =
		spans === 0
			? "nothing"
			: `${entries} ${entries === 1 ? "entry" : "entries"} in ${spans} ${spans === 1 ? "span" : "spans"}`;
	return `Reverted: ${reverted.join(", ")} returned to your view. Reworded now: ${now}. Transcript intact.`;
}

/**
 * The argument-shape check, as the mark tool's runs before Durable's coercion: `revert: true` needs a non-empty
 * integer `entries`; otherwise a selection — a non-empty integer `entries`, or `from`/`to` as integers ≥ 1 — and a
 * `summary` whose trimmed length is 1..`REWORD_SUMMARY_MAX_CHARS`. The errors are the throws; everything else is a
 * normal answer or a call-time refusal.
 */
export function rewordArgsError(args: {
	entries?: unknown;
	from?: unknown;
	to?: unknown;
	summary?: unknown;
	revert?: unknown;
}): string | undefined {
	const isInt = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
	if (args.revert === true) {
		if (!Array.isArray(args.entries) || args.entries.length === 0 || !args.entries.every(isInt)) {
			return "Pass { entries } to revert.";
		}
		return undefined;
	}
	const hasEntries = Array.isArray(args.entries) && args.entries.length > 0 && args.entries.every(isInt);
	const hasRange =
		(args.from !== undefined && isInt(args.from) && args.from >= 1) || (args.to !== undefined && isInt(args.to) && args.to >= 1);
	if (!hasEntries && !hasRange) {
		return "Pass { entries } or { from, to } and { summary } (1..4000 characters).";
	}
	const trimmed = typeof args.summary === "string" ? args.summary.trim() : "";
	if (trimmed.length < 1 || trimmed.length > REWORD_SUMMARY_MAX_CHARS) {
		return "Reword refused: the summary must be 1..4000 characters.";
	}
	return undefined;
}

/**
 * The tool's description: the protocol the model reads before calling — how the span is addressed (ids or a range,
 * whole groups), what it is worth (the answer's estimate), how the loop closes (`context_usage` after the next
 * reply), the refusals by name, the revert, and the boundary with mark and prune. Wording follows
 * `MARK_DESCRIPTION`'s shape (one paragraph, the rules in order), naming this tool's own contract.
 */
export const REWORD_DESCRIPTION =
	"Replace a contiguous span of whole groups of your own conversation with one note you write: select the span by " +
	"entry ids (`entries`, any id of a group takes the group) or by a range (`from`/`to`, the groups with an entry " +
	"inside, as the inspect tool lists them), and give its conclusion in `summary` (1..4000 characters). From the next " +
	"request on, the span's messages leave your request and one note stands in their place, while the transcript stays " +
	"intact and recallable — search and read still return them. The answer names the span, its weight and the note's " +
	"by estimate; context_usage after your next reply gives the real numbers. A group inside the span that is not " +
	"selected, a protected group (the system message, the context's head, the last user message, the current turn), or " +
	"a span already reworded is refused by name; nothing is changed. Revert with { entries: [...], revert: true }: the " +
	"groups return. Use it to draw the line under a settled stretch — the conclusion in place of the investigation; to " +
	"drop dead weight outright, mark; for the hard cut at a task boundary, prune.";
