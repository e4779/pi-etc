// Unit tests of the layout: the group view over a message list with entry ids, estimated weights, previews and
// protection reasons, the discard yield and the tail guard over it. P4-free at runtime (type-only imports), as
// `projection.test.ts`'s are. (The inspect and mark answers were pinned here while their tools lived; kind version 7
// retired the tools, and the curation document renders the layout now.)
import assert from "node:assert/strict";
import { it } from "node:test";
import type { AssistantMessage, Message, SystemMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-roam/v1/worker";
import { buildKeyMap } from "../projection.ts";
import type { MeterReading } from "../meter.ts";
import {
	buildLayout,
	discardYield,
	markWouldTripTailGuard,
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

/** A group view fixture: entries, a weight, unprotected unless told. */
function g(entries: number[], extra: Partial<GroupView> = {}): GroupView {
	return { entries, roles: entries.length > 1 ? "assistant+results" : "assistant", estTokens: 100 * entries.length, preview: "", ...extra };
}

/** A layout of the given groups. */
function layoutOf(...groups: GroupView[]): Layout {
	return { asOf: groups.at(-1)?.entries.at(-1), groups, measured: undefined };
}

it("does not count a marked group inside a reword span in the yield", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]));
	const rewords = [{ entries: [2, 3], summary: "done", version: 1 }];
	// The group [2,3] is wholly marked but inside the span: the projection replaces it by the note, never drops it,
	// so the discard yield does not count it — the guard's rule, the weight is the reword's.
	const withSpan = discardYield(layout, new Set([2, 3]), rewords);
	assert.deepEqual(withSpan, { groups: 0, estTokens: 0 });
	// Without the reword the same marks count: the skip is the reword's, not the marks'.
	const plain = discardYield(layout, new Set([2, 3]), []);
	assert.deepEqual(plain, { groups: 1, estTokens: 200 });
	// A half-marked group is not a yielded group, and a protected one never is.
	const half = discardYield(layoutOf(g([2, 3])), new Set([2]), []);
	assert.deepEqual(half, { groups: 0, estTokens: 0 });
	const protectedGroup = discardYield(layoutOf(g([2], { protected: "last user message" })), new Set([2]), []);
	assert.deepEqual(protectedGroup, { groups: 0, estTokens: 0 });
	// No layout yet: fail open, nothing yielded.
	assert.deepEqual(discardYield(undefined, new Set([2]), []), { groups: 0, estTokens: 0 });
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
