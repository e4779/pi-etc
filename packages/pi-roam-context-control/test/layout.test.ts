// Unit tests of the layout: the group view over a message list with entry ids, estimated weights, previews and
// protection reasons, plus the inspect and mark answers built over it. P4-free at runtime (type-only imports), as
// `projection.test.ts`'s are.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { AssistantMessage, Message, SystemMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-roam/v1/worker";
import { buildKeyMap } from "../projection.ts";
import type { MeterReading } from "../meter.ts";
import {
	buildLayout,
	expandToGroups,
	formatInspect,
	formatMark,
	layoutSummary,
	markWouldTripTailGuard,
	DEFAULT_TOP,
	MAX_RANGE_LINES,
	MAX_TOP,
	PREVIEW_CHARS,
	type GroupView,
	type Layout,
} from "../layout.ts";

/** A text-only assistant fixture, zero usage. */
function assistantText(timestamp: number, text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "test",
		model: "m",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

/** A user fixture. */
function user(timestamp: number, text: string): UserMessage {
	return { role: "user", content: text, timestamp };
}

/** A tool-result fixture. */
function result(timestamp: number, toolCallId: string, text: string, toolName = "t"): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text }],
		isError: false,
		timestamp,
	};
}

/** An assistant fixture calling the given names. */
function assistantCalls(timestamp: number, names: readonly string[]): AssistantMessage {
	return {
		...assistantText(timestamp, ""),
		content: names.map((name, at) => ({ type: "toolCall", id: `c${at}`, name, arguments: {} })),
	} as AssistantMessage;
}

/**
 * The six-group fixture: user, assistant+results, text assistant, system, user (the last), assistant+results
 * (trailing). The key map resolves only the first three messages' entries (ids 10, 11, 12); the rest stay
 * unresolved, as entries committed after the last request are.
 *
 * Weights, stated inline: u1 "q"*70 → 20; a1 read({}) + bash({}) = 12 chars → 4, r1 "r"*140 → 40, group 44;
 * a2 "a"*350 → 100; sys "s"*70 → 20; u2 "u"*70 → 20; a3 grep({}) = 6 chars → 2, r3 "e"*35 → 10, group 12.
 * Total 20 + 44 + 100 + 20 + 20 + 12 = 216.
 */
function fixture() {
	const u1 = user(1, "q".repeat(70));
	const a1 = assistantCalls(2, ["read", "bash"]);
	const r1 = result(3, "c0", "r".repeat(140), "read");
	const a2 = assistantText(4, "a".repeat(350));
	const sys: SystemMessage = { role: "system", content: "s".repeat(70), timestamp: 5 };
	const u2 = user(6, "u".repeat(70));
	const a3 = assistantCalls(7, ["grep"]);
	const r3 = result(8, "c0", "e".repeat(35), "grep");
	const messages: readonly Message[] = [u1, a1, r1, a2, sys, u2, a3, r3];
	const keyMap = buildKeyMap([
		{ id: 10, kind: "user", model: [u1] },
		{ id: 11, kind: "assistant", model: [a1, r1] },
		{ id: 12, kind: "assistant", model: [a2] },
	]);
	const measured: MeterReading = {
		tokens: 140_000,
		contextWindow: 200_000,
		output: 0,
		totalTokens: 140_000,
		stamp: 0,
	};
	return { messages, keyMap, measured };
}

it("partitions the list into groups with entry ids and weights", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	assert.equal(layout.groups.length, 6, "six groups over eight messages");
	assert.equal(layout.asOf, 12, "the newest resolved entry id");
	const heavy = layout.groups[1]!;
	assert.deepEqual(heavy.entries, [11], "assistant and its result share entry 11");
	assert.equal(heavy.roles, "assistant+results");
	assert.equal(heavy.estTokens, 44, "4 (the calls) + 40 (the result)");
	assert.equal(layout.groups[0]!.entries.length, 1);
	assert.deepEqual(layout.groups[0]!.entries, [10]);
	assert.equal(layout.groups[3]!.protected, "system message");
	assert.equal(layout.measured, measured, "the measured reading rides the layout");
});

it("previews the first text of a group, collapsed and cut", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	const preview = layout.groups[2]!.preview;
	assert.equal(preview.length, PREVIEW_CHARS + 1, "cut at 80 chars with the ellipsis");
	assert.ok(preview.endsWith("…"), `ends with the ellipsis: ${preview}`);
	assert.ok(preview.startsWith("aaa"), "the first text of the group");
	// Whitespace collapses; a short preview carries no ellipsis.
	const messy = buildLayout(
		[assistantText(1, "  the   plan\n\tis ready  ")],
		new Map(),
		undefined,
		undefined,
	);
	assert.equal(messy.groups[0]!.preview, "the plan is ready");
	// A group whose first message is a toolResult previews its text too.
	const stray = buildLayout([result(1, "c", "the stray result text")], new Map(), undefined, undefined);
	assert.equal(stray.groups[0]!.preview, "the stray result text");
	assert.equal(stray.groups[0]!.roles, "tool-results");
});

it("lists the tool names of an assistant+results group", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	assert.deepEqual(layout.groups[1]!.toolNames, ["read", "bash"], "in call order");
	assert.equal(layout.groups[2]!.toolNames, undefined, "a text-only assistant lists none");
});

it("marks groups protected by the shared predicate", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	assert.equal(layout.groups[4]!.protected, "last user message");
	assert.equal(layout.groups[5]!.protected, "trailing group");
	// An entry whose kind restarts the context protects its group.
	const restarted = buildLayout(
		messages,
		keyMap,
		new Map([
			[10, "pi.compaction"],
			[12, "pi.reset"],
		]),
		measured,
	);
	assert.equal(restarted.groups[0]!.protected, "context restart");
	assert.equal(restarted.groups[2]!.protected, "context restart");
	assert.equal(restarted.groups[1]!.protected, undefined, "an unmarked kind protects nothing");
});

it("summarises the marked groups by weight", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	const summary = layoutSummary(layout, new Set([11]));
	assert.equal(summary.groups, 6, "the layout's own group count");
	assert.equal(summary.markedGroups, 1);
	assert.equal(summary.markedEstTokens, 44);
	assert.equal(summary.markedEntries, 1);
	assert.equal(summary.estTokens, 216, "the whole layout's weight");
	// A group half-marked is not counted: an assistant and its result in separate entries.
	const a = assistantCalls(1, ["read"]);
	const r = result(2, "c0", "x".repeat(70), "read");
	const keyed = buildLayout([a, r], buildKeyMap([
		{ id: 21, kind: "assistant", model: [a] },
		{ id: 22, kind: "toolResult", model: [r] },
	]), undefined, undefined);
	assert.deepEqual(keyed.groups[0]!.entries, [21, 22]);
	const half = layoutSummary(keyed, new Set([21]));
	assert.equal(half.markedGroups, 0, "half a group is not a marked group");
	assert.equal(half.markedEntries, 0);
	const whole = layoutSummary(keyed, new Set([21, 22]));
	assert.equal(whole.markedGroups, 1);
	assert.equal(whole.markedEntries, 2);
});

it("expands ids to groups and reports unknown and protected", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	assert.deepEqual(expandToGroups(layout, [11]), { known: [11], unknown: [], protected: [], groups: [{ requested: 11, entries: [11] }] });
	assert.deepEqual(expandToGroups(layout, [99]), { known: [], unknown: [99], protected: [], groups: [] });
	// A protected group's id: reported with its reason, and the group is not in `known`.
	const restarted = buildLayout(
		messages,
		keyMap,
		new Map([[10, "pi.compaction"]]),
		measured,
	);
	const out = expandToGroups(restarted, [10]);
	assert.deepEqual(out.protected, [{ entry: 10, reason: "context restart" }]);
	assert.deepEqual(out.known, []);
});

it("formats inspect with the heaviest groups by default and a range on request", () => {
	const { messages, keyMap, measured } = fixture();
	const layout = buildLayout(messages, keyMap, undefined, measured);
	const plain = formatInspect(layout, new Set(), {});
	assert.ok(plain.text.includes("layout as of entry 12"), `the as-of line: ${plain.text}`);
	assert.ok(plain.text.includes("6 groups"), "the group count");
	assert.ok(plain.text.includes("≈216 by estimate"), `the estimated total: ${plain.text}`);
	assert.ok(plain.text.includes("measured at the last reply: 140.0k of 200.0k (70.0%)"), `the measured line: ${plain.text}`);
	assert.ok(plain.text.includes("Discard set: 0 entries in 0 groups"), `the discard summary: ${plain.text}`);
	assert.equal(plain.discardEstTokens, 0);
	assert.equal(plain.groups.length, 6, "fewer groups than the default top: all of them");
	// The default top is ten, and the heaviest ones come first — but listed ascending by position.
	assert.equal(DEFAULT_TOP, 10);
	assert.equal(MAX_TOP, 50);
	const top2 = formatInspect(layout, new Set([12]), { top: 2 });
	assert.equal(top2.groups.length, 2, "the two heaviest: the 100-token text assistant and the 44-token pair");
	assert.deepEqual(top2.groups.map((g) => g.estTokens), [44, 100], "the heaviest two, listed ascending by position");
	assert.ok(top2.discardEstTokens === 100);
	// A range wins over top: the groups with an entry id inside it, ascending.
	const range = formatInspect(layout, new Set(), { from: 10, to: 11 });
	assert.deepEqual(range.groups.map((g) => g.entries), [[10], [11]]);
	// The formatter takes what it is given: top above the max is not refused here (the tool's prepareArguments does that).
	const fat = formatInspect(layout, new Set(), { top: 60 });
	assert.equal(fat.groups.length, 6);
	// The range truncates at the line bound, and says so.
	assert.equal(MAX_RANGE_LINES, 60);
	const many: Layout = {
		asOf: 500,
		measured: undefined,
		groups: Array.from({ length: 100 }, (_, i) => ({
			entries: [i + 1],
			roles: "user" as const,
			estTokens: 10,
			preview: `group ${i}`,
		})),
	};
	const truncated = formatInspect(many, new Set(), { from: 1, to: 100 });
	assert.equal(truncated.groups.length, 60, "the range caps at 60 lines");
	assert.ok(truncated.text.includes("truncated"), `the truncation line: ${truncated.text}`);
	// An unknown measured reading says unknown, not a number.
	const unmeasured = formatInspect({ ...layout, measured: undefined }, new Set(), {});
	assert.ok(unmeasured.text.includes("measured at the last reply: unknown"), `the unknown line: ${unmeasured.text}`);
});

it("orders a group with no resolved entries without NaN", () => {
	// A group whose messages resolve to no entry (the key map knows none of them) sorts as position 0: the
	// comparator must not feed NaN to the sort and leave the order undefined.
	const layout: Layout = {
		asOf: 9,
		measured: undefined,
		groups: [
			{ entries: [], roles: "user", estTokens: 10, preview: "the unresolved" },
			{ entries: [3], roles: "user", estTokens: 10, preview: "a" },
			{ entries: [1], roles: "user", estTokens: 10, preview: "b" },
		],
	};
	const out = formatInspect(layout, new Set(), {});
	assert.deepEqual(out.groups.map((g) => g.entries), [[], [1], [3]], "the empty group first, then ascending");
});

it("formats the mark answer with the yield and the ignored protected", () => {
	// The whole discard set after the call, the yield by estimate, and the ignored protected — the spec's shape with
	// the fixture's numbers: two entries in two groups, ≈64 tokens.
	const answer = formatMark([10, 11], 2, 64, { known: [], unknown: [], protected: [], groups: [] });
	assert.equal(
		answer,
		"Discard set: 2 entries in 2 groups, ≈64 tokens by estimate — they leave your requests from the next " +
			'request on; call context_usage after your next reply for the real numbers. ' +
			'Transcript intact; unmark with { "discard": false }.',
	);
	// An expansion says what the id became; an ignored protected group is named with its reason; unknown ids are reported.
	const withAll = formatMark([10, 11, 21, 22], 2, 64, {
		known: [21, 22],
		unknown: [99],
		protected: [{ entry: 10, reason: "context restart" }],
		groups: [
			{ requested: 21, entries: [21, 22] },
			{ requested: 22, entries: [21, 22] },
		],
	});
	assert.ok(withAll.includes("Expanded 21 → [21, 22]."), `the expansion: ${withAll}`);
	assert.ok(!withAll.includes("22 → [21, 22]"), "the twin of an expansion is not listed twice");
	assert.ok(withAll.includes("Ignored, protected: 10 (context restart)."), `the ignored: ${withAll}`);
	assert.ok(withAll.includes("Unknown to the layout: 99"), `the unknown: ${withAll}`);
	assert.ok(withAll.endsWith('Transcript intact; unmark with { "discard": false }.'));
});
/** A group view fixture: entries, a weight, unprotected unless told. */
function g(entries: number[], extra: Partial<GroupView> = {}): GroupView {
	return { entries, roles: entries.length > 1 ? "assistant+results" : "assistant", estTokens: 100 * entries.length, preview: "", ...extra };
}

/** A layout of the given groups. */
function layoutOf(...groups: GroupView[]): Layout {
	return { asOf: groups.at(-1)?.entries.at(-1), groups, measured: undefined };
}

it("flags reworded groups and summarizes them beside the discard set", () => {
	const layout = layoutOf(
		g([1]),
		g([2, 3]),
		g([4], { protected: "last user message" }),
	);
	const rewords = [{ entries: [2, 3], summary: "done", version: 1 }];
	const out = formatInspect(layout, new Set(), {}, rewords);
	assert.ok(out.text.includes("Reworded: 2 entries in 1 span, ≈200 by estimate replaced by notes of ≈"), out.text);
	const line = out.text.split("\n").find((l) => l.startsWith("#2–3"))!;
	assert.ok(line.includes("[reworded]"), line);
	assert.ok(!out.text.split("\n").find((l) => l.startsWith("#4"))!.includes("[reworded]"));
	assert.deepEqual([...out.reworded], [2, 3]);
	assert.equal(formatInspect(layout, new Set(), {}).text.includes("Reworded:"), false, "no rewords, no line");
});

it("does not count a marked group inside a reword span in the discard set", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]));
	const rewords = [{ entries: [2, 3], summary: "done", version: 1 }];
	// The group [2,3] is wholly marked but inside the span: the projection replaces it by the note, never drops it,
	// so the discard set's yield does not count it — the guard's rule, the weight is the reword's.
	const withSpan = formatInspect(layout, new Set([2, 3]), {}, rewords);
	assert.ok(withSpan.text.includes("Discard set: 0 entries in 0 groups, ≈0 of it."), withSpan.text);
	// Without the reword the same marks count: the skip is the reword's, not the marks'.
	const plain = formatInspect(layout, new Set([2, 3]), {});
	assert.ok(plain.text.includes("Discard set: 2 entries in 1 groups, ≈200 of it."), plain.text);
});

it("markWouldTripTailGuard refuses a mark that would end the request on an assistant", () => {
	// The trailing group is protected, so the emitted list always ends on it. The projection refuses a mark only
	// when that group is an assistant message — the shape the model cannot answer; a system tail is the harness's
	// own (the usage-line section, an injection) and is tolerated.
	const trailingAssistant = layoutOf(
		g([1], { roles: "user" }),
		g([2], { roles: "assistant", protected: "trailing group" }),
	);
	assert.equal(markWouldTripTailGuard(trailingAssistant, new Set([1]), []), true);
	// A user trailing group is provider-well-formed: the mark lands.
	const trailingUser = layoutOf(
		g([1]),
		g([2], { roles: "user", protected: "trailing group" }),
	);
	assert.equal(markWouldTripTailGuard(trailingUser, new Set([1]), []), false);
	// No drop — the only wholly-marked group is protected — so there is nothing to refuse.
	const onlyProtected = layoutOf(
		g([1], { roles: "assistant", protected: "last user message" }),
		g([2], { roles: "assistant", protected: "trailing group" }),
	);
	assert.equal(markWouldTripTailGuard(onlyProtected, new Set([1]), []), false);
	// A system trailing group is the harness's own shape — the usage-line section, an injection — not the mark's
	// doing: the projection tolerates it, so the mark lands. (This is the bug the guard once caused: every mark
	// was declined while the usage line showed, killing curation exactly when it was needed.)
	const trailingSystem = layoutOf(
		g([1], { roles: "user" }),
		g([2], { roles: "system", protected: "trailing group" }),
	);
	assert.equal(markWouldTripTailGuard(trailingSystem, new Set([1]), []), false);
	// A marked group inside a reword span is replaced by the note, never dropped: no drop, no refusal.
	const spanned = layoutOf(
		g([1, 2]),
		g([3], { roles: "assistant", protected: "trailing group" }),
	);
	assert.equal(
		markWouldTripTailGuard(spanned, new Set([1, 2]), [{ entries: [1, 2], summary: "done", version: 1 }]),
		false,
	);
	// No layout yet: nothing to check against, fail open.
	assert.equal(markWouldTripTailGuard(undefined, new Set([1]), []), false);
});
