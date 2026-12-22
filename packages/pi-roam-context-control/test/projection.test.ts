// Unit tests of the pure projection function: whole-group drops inside a run, the spec's hard guards (head marker,
// reset note, system messages, the last user message, the trailing group, tool-set signals), stale keys ignored, and
// malformed ranges refused whole. Pure data, no pi-roam at runtime — type-only imports, as `marks.test.ts`'s are.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { AssistantMessage, Message, ToolResultMessage, UserMessage } from "@earendil-works/pi-roam/v1/worker";
import { estimateMessageTokens } from "../estimate.ts";
import { buildKeyMap, projectMessages } from "../projection.ts";

/** A user message fixture. */
function user(timestamp: number, text = "user"): UserMessage {
	return { role: "user", content: text, timestamp };
}

/** A tool-result fixture, paired with a call id. */
function result(timestamp: number, toolCallId: string): ToolResultMessage {
	return { role: "toolResult", toolCallId, toolName: "t", content: [], isError: false, timestamp };
}

/** The zero usage every assistant fixture carries. */
const NO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** The common shape of an assistant fixture. */
function assistantBase(
	timestamp: number,
): Pick<AssistantMessage, "api" | "provider" | "model" | "usage" | "stopReason" | "timestamp"> {
	return { api: "openai-completions", provider: "test", model: "m", usage: NO_USAGE, stopReason: "stop", timestamp };
}

/** A text-only assistant fixture. */
function assistantText(timestamp: number, text = "assistant"): AssistantMessage {
	return { role: "assistant", content: [{ type: "text", text }], ...assistantBase(timestamp) };
}

/** An assistant fixture calling the given call ids. */
function assistantCalls(timestamp: number, ids: readonly string[]): AssistantMessage {
	return {
		role: "assistant",
		content: ids.map((id) => ({ type: "toolCall", id, name: "t", arguments: {} })),
		...assistantBase(timestamp),
	};
}

it("builds one structural key per message, role:timestamp to entry id", () => {
	const a1 = assistantCalls(2, ["c1"]);
	const r1 = result(3, "c1");
	const u = user(1);
	const keyMap = buildKeyMap([
		{ id: 7, kind: "user", model: [u] },
		{ id: 8, kind: "assistant", model: [a1, r1] },
	]);
	assert.equal(keyMap.get("user:1"), 7);
	assert.equal(keyMap.get("assistant:2"), 8);
	assert.equal(keyMap.get("toolResult:3"), 8);
});

// A seven-message run for the guard tests: U, A1(c1), r1, A2, U2 (last user), A3(c2), r3 (trailing group).
function runFixtures() {
	const u = user(1);
	const a1 = assistantCalls(2, ["c1"]);
	const r1 = result(3, "c1");
	const a2 = assistantText(4);
	const u2 = user(5);
	const a3 = assistantCalls(6, ["c2"]);
	const r3 = result(7, "c2");
	const messages: readonly Message[] = [u, a1, r1, a2, u2, a3, r3];
	const entries = [
		{ id: 11, kind: "user", model: [u] },
		{ id: 12, kind: "assistant", model: [a1, r1] },
		{ id: 13, kind: "assistant", model: [a2] },
		{ id: 14, kind: "user", model: [u2] },
		{ id: 15, kind: "assistant", model: [a3, r3] },
	];
	return { u, a1, r1, a2, u2, a3, r3, messages, entries, keyMap: buildKeyMap(entries) };
}

it("drops a marked whole group inside a run, keeping the trailing group and the last user message", () => {
	// The run's fat: entry 12 carries the assistant-with-calls plus its tool result — one group. The trailing group
	// (A3 + r3) and the last user message (U2) stay, per the spec's boundary guards.
	const u = user(1);
	const a1 = assistantCalls(2, ["c1"]);
	const r1 = result(3, "c1");
	const a2 = assistantText(4);
	const u2 = user(5);
	const a3 = assistantCalls(6, ["c2"]);
	const r3 = result(7, "c2");
	const entries = [
		{ id: 11, kind: "user", model: [u] },
		{ id: 12, kind: "assistant", model: [a1, r1] },
		{ id: 13, kind: "assistant", model: [a2] },
		{ id: 14, kind: "user", model: [u2] },
		{ id: 15, kind: "assistant", model: [a3, r3] },
	];
	const messages: readonly Message[] = [u, a1, r1, a2, u2, a3, r3];
	const out = projectMessages({ messages }, buildKeyMap(entries), new Set([12]));
	assert.equal(out.refused, undefined);
	assert.equal(out.projected, 2, "the group's two messages left");
	assert.deepEqual(out.messages, [u, a2, u2, a3, r3], "exactly A1 and r1 dropped, the rest kept in order");
});

it("with no marks, the request comes back untouched", () => {
	const { messages, keyMap } = runFixtures();
	const out = projectMessages({ messages }, keyMap, new Set());
	assert.equal(out.projected, 0);
	assert.equal(out.refused, undefined);
	assert.equal(out.messages, messages, "the very same list");
});

it("the head marker entry survives a mark on it", () => {
	// The previous summary (kind `pi.compaction`) is the context's head: never projected.
	const summary = user(0, "previous summary");
	const { messages, entries } = runFixtures();
	const head = { id: 99, kind: "pi.compaction", model: [summary] };
	const out = projectMessages(
		{ messages: [summary, ...messages] },
		buildKeyMap([head, ...entries]),
		new Set([99]),
		new Map([[99, "pi.compaction"]]),
	);
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
	assert.ok(out.messages.includes(summary));
});

it("the reset note survives a mark on it", () => {
	// The handoff/reset note (kind `pi.reset`) is the first message of the current context: never projected.
	const note = user(0, "handoff note");
	const { messages, entries } = runFixtures();
	const head = { id: 98, kind: "pi.reset", model: [note] };
	const out = projectMessages(
		{ messages: [note, ...messages] },
		buildKeyMap([head, ...entries]),
		new Set([98]),
		new Map([[98, "pi.reset"]]),
	);
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
	assert.ok(out.messages.includes(note));
});

it("every system message survives a mark on it", () => {
	// More than one system message can sit in the list; dropping one would show a stale section or tool set.
	const sys: Message = { role: "system", content: "extra instructions", timestamp: 0 };
	const { messages, entries } = runFixtures();
	const head = { id: 97, kind: "system", model: [sys] };
	const out = projectMessages({ messages: [sys, ...messages] }, buildKeyMap([head, ...entries]), new Set([97]));
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
	assert.ok(out.messages.includes(sys));
});

it("the last user message survives a mark on it", () => {
	const { messages, keyMap } = runFixtures();
	const out = projectMessages({ messages }, keyMap, new Set([14]));
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
});

it("the trailing group survives a mark on it", () => {
	// The current turn's group (A3 + r3) is the list's tail: never projected, inside a run or not.
	const { messages, keyMap } = runFixtures();
	const out = projectMessages({ messages }, keyMap, new Set([15]));
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
});

it("an assistant message carrying toolsAdded survives a mark on it", () => {
	// Tool-set signals are never projected, whatever role carries them.
	const flagged = { ...assistantText(2), toolsAdded: [] } as AssistantMessage;
	const { messages } = runFixtures();
	const entries = [{ id: 20, kind: "assistant", model: [flagged] }];
	// The flagged message takes a1's place (same timestamp would collide the structural keys).
	const list: readonly Message[] = [messages[0], flagged, ...messages.slice(2)];
	const out = projectMessages({ messages: list }, buildKeyMap(entries), new Set([20]));
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
	assert.ok(out.messages.includes(flagged));
});

it("an assistant message carrying toolsRemoved survives a mark on it", () => {
	const flagged = { ...assistantText(2), toolsRemoved: [] } as AssistantMessage;
	const { messages } = runFixtures();
	const entries = [{ id: 21, kind: "assistant", model: [flagged] }];
	const list: readonly Message[] = [messages[0], flagged, ...messages.slice(2)];
	const out = projectMessages({ messages: list }, buildKeyMap(entries), new Set([21]));
	assert.equal(out.refused, undefined, "a mark on a guard is ignored, never fatal");
	assert.equal(out.projected, 0);
	assert.ok(out.messages.includes(flagged));
});

it("a stale key is ignored, not fatal", () => {
	// Edits replaced the messages or the entry fell out of the log: the mark resolves to nothing.
	const { messages, keyMap } = runFixtures();
	const out = projectMessages({ messages }, keyMap, new Set([12, 999]));
	assert.equal(out.refused, undefined);
	assert.equal(out.projected, 2, "the live mark still projects");
});

it("a mark that cuts mid-group is refused whole, messages unchanged", () => {
	// The assistant and its tool result sit in separate entries; marking only the assistant's would cut the pair.
	const { u, a1, r1, a2, u2, a3, r3 } = runFixtures();
	const messages: readonly Message[] = [u, a1, r1, a2, u2, a3, r3];
	const entries = [
		{ id: 31, kind: "user", model: [u] },
		{ id: 32, kind: "assistant", model: [a1] },
		{ id: 33, kind: "toolResult", model: [r1] },
		{ id: 34, kind: "assistant", model: [a2] },
		{ id: 35, kind: "user", model: [u2] },
		{ id: 36, kind: "assistant", model: [a3, r3] },
	];
	const out = projectMessages({ messages }, buildKeyMap(entries), new Set([32]));
	assert.notEqual(out.refused, undefined, "the refusal carries a model-visible diagnostic");
	assert.equal(out.projected, 0);
	assert.equal(out.messages, messages, "never partially applied");
});

it("a projection that would end on an assistant message is refused whole", () => {
	// Two text-only assistants in a row (a retry's shape): dropping the first leaves the list ending in an assistant.
	const u = user(1);
	const a1 = assistantText(2);
	const a2 = assistantText(3);
	const messages: readonly Message[] = [u, a1, a2];
	const entries = [
		{ id: 41, kind: "user", model: [u] },
		{ id: 42, kind: "assistant", model: [a1] },
		{ id: 43, kind: "assistant", model: [a2] },
	];
	const out = projectMessages({ messages }, buildKeyMap(entries), new Set([42]));
	assert.notEqual(out.refused, undefined);
	assert.equal(out.projected, 0);
	assert.equal(out.messages, messages, "never partially applied");
});

it("a system tail — the usage-line section — does not refuse a mark on old groups", () => {
	// The bug this pins: the usage-line section commits as a system message at the tail; a mark on an old group
	// was refused because the emitted list ended on it. The tail is the harness's own shape, not the mark's
	// doing: the projection tolerates it and the mark lands.
	const u = user(1);
	const a1 = assistantText(2);
	const sys: Message = {
		role: "system",
		content: "",
		sections: { "context-control-usage": "[context-control] usage at 75.0% ..." },
		timestamp: 3,
	};
	const messages: readonly Message[] = [u, a1, sys];
	const entries = [
		{ id: 51, kind: "user", model: [u] },
		{ id: 52, kind: "assistant", model: [a1] },
		{ id: 53, kind: "system", model: [sys] },
	];
	const out = projectMessages({ messages }, buildKeyMap(entries), new Set([52]));
	assert.equal(out.refused, undefined, "the system tail is tolerated; the mark lands");
	assert.equal(out.projected, 1);
	assert.ok(!out.messages.includes(a1), "the marked group is dropped");
	assert.ok(out.messages.includes(sys), "the system tail stays");
});

/** A five-entry conversation: user, two calling pairs, a text reply, user — the span fixture of the reword tests. */
function spanFixture() {
	const u1 = user(1);
	const a2 = assistantCalls(2, ["c1"]);
	const r2 = result(3, "c1");
	const a3 = assistantCalls(4, ["c2"]);
	const r3 = result(5, "c2");
	const a4 = assistantText(6);
	const u5 = user(7);
	const entries = [
		{ id: 1, kind: "user", model: [u1] },
		{ id: 2, kind: "assistant", model: [a2, r2] },
		{ id: 3, kind: "assistant", model: [a3, r3] },
		{ id: 4, kind: "assistant", model: [a4] },
		{ id: 5, kind: "user", model: [u5] },
	];
	return { messages: [u1, a2, r2, a3, r3, a4, u5], keyMap: buildKeyMap(entries), parts: { a2, r2, a3, r3 } };
}

it("a reword replaces its span with the note at the span's first position and counts what it replaced", () => {
	const { messages, keyMap, parts } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set(), undefined, [{ entries: [2, 3], summary: "done", version: 1 }]);
	assert.equal(out.refused, undefined);
	assert.equal(out.messages.length, 4, "user, note, text reply, user");
	assert.equal(out.messages[0], messages[0]);
	assert.equal(out.messages[1]!.role, "user");
	assert.ok(String((out.messages[1]!.content as { text: string }[])[0]!.text).startsWith("[context-control] reworded: 2 entries (#2–#3)"));
	assert.equal(out.messages[2], messages[5]);
	assert.equal(out.messages[3], messages[6]);
	assert.equal(out.projected, 0, "nothing was marked: no drop");
	const spanEst = [parts.a2, parts.r2, parts.a3, parts.r3].reduce((sum, m) => sum + estimateMessageTokens(m), 0);
	assert.deepEqual(out.reworded, { spans: 1, entries: 4, spanEstTokens: spanEst, noteEstTokens: estimateMessageTokens(out.messages[1]!) });
});

it("a mark inside a span is moot: the note replaces the group, and the drop is not counted twice", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set([2]), undefined, [{ entries: [2, 3], summary: "done", version: 1 }]);
	assert.equal(out.messages.length, 4);
	assert.equal(out.projected, 0, "the marked pair is replaced, not dropped");
	assert.equal(out.reworded?.entries, 4);
});

it("a stale reword, resolving no entry, is skipped: the groups stay", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set(), undefined, [{ entries: [99], summary: "gone", version: 1 }]);
	assert.equal(out.messages, messages);
	assert.equal(out.reworded, undefined);
});

it("a reword whose span holds a protected message is skipped", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set(), undefined, [{ entries: [5], summary: "the last user", version: 1 }]);
	assert.equal(out.messages, messages);
	assert.equal(out.reworded, undefined);
});

it("a group that resolves no entry rides with the span", () => {
	const { messages, keyMap, parts } = spanFixture();
	// A result with no entry of its own, after the first pair: the partition absorbs it into that pair's
	// group, and the span 2..3 replaces it with the rest.
	const stray = result(9, "c9");
	const withStray = [messages[0]!, messages[1]!, messages[2]!, stray, messages[3]!, messages[4]!, messages[5]!, messages[6]!];
	const out = projectMessages({ messages: withStray }, keyMap, new Set(), undefined, [{ entries: [2, 3], summary: "done", version: 1 }]);
	assert.equal(out.messages.length, 4, "the stray result is replaced with the span");
	assert.equal(out.messages[1]!.role, "user");
	assert.ok(!out.messages.includes(stray));
	assert.equal(out.reworded?.entries, 5);
	void parts;
});

it("two rewords on adjacent spans make two notes, each at its span's first position", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages(
		{ messages },
		keyMap,
		new Set(),
		undefined,
		[
			{ entries: [2], summary: "first", version: 1 },
			{ entries: [3], summary: "second", version: 2 },
		],
	);
	assert.equal(out.messages.length, 5, "user, note, note, text reply, user");
	assert.equal(out.messages[1]!.role, "user");
	assert.equal(out.messages[2]!.role, "user");
	assert.ok(String((out.messages[2]!.content as { text: string }[])[0]!.text).includes("second"));
	assert.equal(out.reworded?.spans, 2);
	assert.equal(out.reworded?.entries, 4);
});

it("a refusal projects nothing, rewords included", () => {
	const { messages, keyMap, parts } = spanFixture();
	// Entry 9 holds the first pair's result alone: marking it cuts the group.
	const cutMap = new Map(keyMap);
	cutMap.set(`toolResult:3`, 9);
	const out = projectMessages({ messages }, cutMap, new Set([9]), undefined, [{ entries: [3], summary: "done", version: 1 }]);
	assert.ok(out.refused !== undefined, "the cutting mark refuses");
	assert.equal(out.messages, messages);
	assert.equal(out.reworded, undefined);
	void parts;
});
