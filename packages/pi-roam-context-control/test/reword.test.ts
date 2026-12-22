// Unit tests of the reword tool's pure half: the addressing (ids and range to whole groups), the refusals with
// their pinned texts, the two answers and the argument checks. Pure data, no pi-roam at runtime.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { GroupView, Layout } from "../layout.ts";
import {
	REWORD_SUMMARY_MAX_CHARS,
	formatRevert,
	formatReword,
	rewordArgsError,
	rewordedEntries,
	resolveRewordSpan,
	spanGroupsOf,
	spanLabel,
} from "../reword.ts";

/** A group view fixture: entries, a weight, unprotected unless told. */
function g(entries: number[], extra: Partial<GroupView> = {}): GroupView {
	return { entries, roles: entries.length > 1 ? "assistant+results" : "assistant", estTokens: 100 * entries.length, preview: "", ...extra };
}

/** A layout of the given groups. */
function layoutOf(...groups: GroupView[]): Layout {
	return { asOf: groups.at(-1)?.entries.at(-1), groups, measured: undefined };
}

it("spanLabel names a span by its first and last entry", () => {
	assert.equal(spanLabel([193, 195, 203]), "#193–#203");
	assert.equal(spanLabel([7]), "#7");
});

it("spanGroupsOf returns the groups holding an entry, in list order; rewordedEntries unions the records", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]), g([5, 6]));
	assert.deepEqual(spanGroupsOf(layout, [4]).map((x) => x.entries), [[4]]);
	assert.deepEqual(spanGroupsOf(layout, [6, 2]).map((x) => x.entries), [
		[2, 3],
		[5, 6],
	]);
	assert.deepEqual(spanGroupsOf(layout, [42]), []);
	assert.deepEqual([...rewordedEntries([{ entries: [2, 3], summary: "a", version: 1 }, { entries: [9], summary: "b", version: 2 }])], [2, 3, 9]);
});

it("selects by ids and by range, whole groups, and reports the ids the layout does not know", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]), g([5, 6]));
	const byIds = resolveRewordSpan(layout, [], { entries: [3, 4, 99] });
	assert.equal(byIds.ok, true);
	if (!byIds.ok) return;
	assert.deepEqual(byIds.entries, [2, 3, 4]);
	assert.deepEqual(byIds.unknown, [99]);
	const byRange = resolveRewordSpan(layout, [], { from: 3, to: 5 });
	assert.equal(byRange.ok, true);
	if (!byRange.ok) return;
	assert.deepEqual(byRange.entries, [2, 3, 4, 5, 6], "a group with an entry inside the range goes whole");
	assert.deepEqual(byRange.unknown, []);
});

it("refuses a gap, naming it", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]), g([5, 6]));
	const out = resolveRewordSpan(layout, [], { entries: [3, 5] });
	assert.deepEqual(out, { ok: false, refused: "Reword refused: #4 lies inside the span and is not in it — include it, or narrow the span." });
});

it("refuses a protected group inside the span with its reason, and a protected selected one", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4], { protected: "last user message" }), g([5, 6]));
	assert.deepEqual(resolveRewordSpan(layout, [], { entries: [2, 5] }), {
		ok: false,
		refused: "Reword refused: #4 is protected (last user message).",
	});
	assert.deepEqual(resolveRewordSpan(layout, [], { entries: [4] }), {
		ok: false,
		refused: "Reword refused: #4 is protected (last user message).",
	});
});

it("refuses an already reworded span unless the new span is the same", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]));
	const rewords = [{ entries: [2, 3], summary: "old", version: 1 }];
	assert.deepEqual(resolveRewordSpan(layout, rewords, { entries: [2, 4] }), {
		ok: false,
		refused: "Reword refused: #2–#3 is already reworded; revert it first.",
	});
	const same = resolveRewordSpan(layout, rewords, { entries: [3] });
	assert.equal(same.ok, true);
});

it("refuses when nothing resolves, including from greater than to", () => {
	const layout = layoutOf(g([1]), g([2, 3]));
	assert.deepEqual(resolveRewordSpan(layout, [], { entries: [42] }), {
		ok: false,
		refused: "Reword refused: nothing to reword — the ids resolve to no group of the layout.",
	});
	assert.deepEqual(resolveRewordSpan(layout, [], { from: 3, to: 2 }), {
		ok: false,
		refused: "Reword refused: nothing to reword — the ids resolve to no group of the layout.",
	});
});

it("rewordArgsError: the shape, the revert form and the summary bound", () => {
	assert.equal(rewordArgsError({ entries: [7], summary: "s" }), undefined);
	assert.equal(rewordArgsError({ from: 1, to: 9, summary: "s" }), undefined);
	assert.equal(rewordArgsError({ entries: [7], revert: true }), undefined);
	assert.equal(rewordArgsError({ revert: true }), "Pass { entries } to revert.");
	assert.equal(rewordArgsError({ summary: "s" }), "Pass { entries } or { from, to } and { summary } (1..4000 characters).");
	assert.equal(rewordArgsError({ entries: [7], summary: "  " }), "Reword refused: the summary must be 1..4000 characters.");
	assert.equal(rewordArgsError({ entries: [7], summary: "x".repeat(REWORD_SUMMARY_MAX_CHARS + 1) }), "Reword refused: the summary must be 1..4000 characters.");
});

it("formatReword: the yield, the expansion, the unknown ids, the heavier note, the closing line", () => {
	const text = formatReword({ entries: [193, 195, 203], groups: 3, spanEstTokens: 16000, noteEstTokens: 300, expanded: [{ requested: 195, entries: [195, 196, 197] }], unknown: [42] });
	assert.equal(
		text,
		"Reworded: #193–#203, 3 entries in 3 groups (≈16.0k tokens by estimate) replaced by a note of ≈300 — " +
			"≈15.7k leave your requests from the next request on; call context_usage after your next reply for the " +
			"real numbers. Expanded 195 → [195, 196, 197]. Unknown to the layout: 42. Transcript intact; revert " +
			'with { entries: [...], revert: true }.',
	);
	const heavy = formatReword({ entries: [7], groups: 1, spanEstTokens: 20, noteEstTokens: 3000, expanded: [], unknown: [] });
	assert.ok(heavy.includes("replaced by a note of ≈3.0k. The note is heavier than what it replaces."), heavy);
	assert.ok(!heavy.includes("leave your requests"), heavy);
});

it("formatRevert: both forms", () => {
	assert.equal(formatRevert(["#193–#203"], [], [203]), "Reverted: #193–#203 returned to your view. Reworded now: nothing. Transcript intact.");
	assert.equal(
		formatRevert(["#193–#203"], [{ entries: [7, 8], summary: "b", version: 2 }], [203]),
		"Reverted: #193–#203 returned to your view. Reworded now: 2 entries in 1 span. Transcript intact.",
	);
	assert.equal(formatRevert([], [{ entries: [7], summary: "b", version: 2 }], [42, 43]), "Nothing to revert: no reword holds 42, 43.");
});
