// The reword route's pure half: the addressing (entry ids and a range to whole groups over the layout) and the
// refusals with their pinned texts — the rules the curation document's plan validation rides beside. Pure data:
// type-only imports of pi-roam at most (none at all here), so the unit tests run on a clean checkout, as `marks.ts`'s
// and `projection.ts`'s do. (The reword tool's own description, argument check and answers went with the tool — kind
// version 7 retired it; `curate_apply`'s reword runs are the only route that writes here now.)

import type { GroupView, Layout } from "./layout.ts";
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

