// Unit tests of the pure summary route: `decideSummaryRoute`'s rule and `foldPreviousSummary`'s port of the fork's
// previous-summary probe, both pinned against the exact shapes the worker's handler feeds them. Pi-roam-free at
// runtime, as `compaction-guard.test.ts`'s are (the `Message` type import is erased).
import assert from "node:assert/strict";
import { it } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import {
	decideSummaryRoute,
	foldPreviousSummary,
	probesAsPiVccSummary,
	SUMMARY_PREFIX,
	SUMMARY_SUFFIX,
	SUMMARY_ROUTE_MIN_MESSAGES,
	SUMMARY_ROUTE_MIN_OUTPUT_CHARS,
} from "../compaction-guard.ts";

/** The route input with every condition held: the engine on, a routable reason, no instructions, enough messages,
 *  a real compiled output — each test breaks exactly one condition. */
const base = {
	engine: "pi-vcc" as const,
	reason: "threshold",
	instructions: undefined,
	messageCount: 4,
	outputLength: SUMMARY_ROUTE_MIN_OUTPUT_CHARS + 1,
};

it("answers only with the engine on", () => {
	assert.equal(decideSummaryRoute({ ...base, engine: "off" }), false);
	assert.equal(decideSummaryRoute(base), true);
});

it("answers threshold and manual, never overflow", () => {
	assert.equal(decideSummaryRoute({ ...base, reason: "manual" }), true);
	assert.equal(decideSummaryRoute({ ...base, reason: "overflow" }), false);
	assert.equal(decideSummaryRoute({ ...base, reason: "something-else" }), false);
});

it("stands down on instructions, but not on unset or empty ones", () => {
	assert.equal(decideSummaryRoute({ ...base, instructions: "focus on the database work" }), false);
	assert.equal(decideSummaryRoute({ ...base, instructions: undefined }), true);
	assert.equal(decideSummaryRoute({ ...base, instructions: "" }), true);
	assert.equal(decideSummaryRoute({ ...base, instructions: "   \n " }), true);
});

it("needs at least the minimum message count", () => {
	assert.equal(SUMMARY_ROUTE_MIN_MESSAGES, 3);
	assert.equal(decideSummaryRoute({ ...base, messageCount: SUMMARY_ROUTE_MIN_MESSAGES }), true);
	assert.equal(decideSummaryRoute({ ...base, messageCount: SUMMARY_ROUTE_MIN_MESSAGES - 1 }), false);
	assert.equal(decideSummaryRoute({ ...base, messageCount: 0 }), false);
});

it("rejects an output at or below the trivial bound", () => {
	assert.equal(decideSummaryRoute({ ...base, outputLength: SUMMARY_ROUTE_MIN_OUTPUT_CHARS }), false);
	assert.equal(decideSummaryRoute({ ...base, outputLength: 0 }), false);
	assert.equal(decideSummaryRoute({ ...base, outputLength: SUMMARY_ROUTE_MIN_OUTPUT_CHARS + 1 }), true);
});

// --- foldPreviousSummary -------------------------------------------------------------

const user = (content: string, ts = 1): Message => ({
	role: "user",
	content: [{ type: "text", text: content }],
	timestamp: ts,
});

const assistant = (text: string, ts = 1): Message => ({
	role: "assistant",
	content: [{ type: "text", text }],
	api: "faux",
	provider: "faux" as never,
	model: "faux-1",
	stopReason: "stop",
	timestamp: ts,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

/** The message Durable's compaction entry writes: the summary wrapped in the prefix and suffix, one text part. */
const wrapped = (summary: string, ts = 1): Message => user(`${SUMMARY_PREFIX}${summary}${SUMMARY_SUFFIX}`, ts);

/** A summary in the vendored pi-vcc format: section headers, the blank-line separator, and the recall note. */
const PI_VCC_SUMMARY =
	"[Files And Changes]\n- edited src/app.ts\n\n---\n\n" +
	"[User Messages]\n- fix the parser\n\n---\n\n" +
	"Use `vcc_recall` to search for prior work, decisions, and context from before this summary. " +
	"Do not redo work already completed.";

it("extracts the wrapped pi-vcc head message and strips it from the transcript", () => {
	const second = user("the first live message", 2);
	const out = foldPreviousSummary([wrapped(PI_VCC_SUMMARY, 1), second]);
	assert.equal(out.previousSummary, PI_VCC_SUMMARY);
	assert.deepEqual(out.messages, [second]);
});

it("does not fold a wrapped foreign summary: the LLM-prose head passes through, previousSummary undefined", () => {
	// The built-in LLM summarizer's shape — prose, no vendored marker — a fresh install's first compaction head.
	const prose = "The conversation covered a refactor of the parser and a decision to keep the old API.\n\nNext steps: write tests.";
	const second = user("the first live message", 2);
	const head = wrapped(prose, 1);
	const out = foldPreviousSummary([head, second]);
	assert.equal(out.previousSummary, undefined, `a foreign summary is not folded: ${out.previousSummary}`);
	assert.deepEqual(out.messages, [head, second], `the head stays in the transcript`);
});

it("probes the head as pi-vcc on any one stable marker", () => {
	// A [Title Case] section header at the start.
	assert.equal(probesAsPiVccSummary("[Commits]\n- a1b2c3 the fix"), true);
	// The recall note, wrapped across lines the way wrapLongLines leaves it.
	assert.equal(
		probesAsPiVccSummary("some prose\n\nUse `vcc_recall` to search for prior work, decisions, and context\nfrom before this summary. Do not redo work already completed."),
		true,
	);
	// The blank-line separator joining sections.
	assert.equal(probesAsPiVccSummary("[User Messages]\n- one\n\n---\n\n[Commits]\n- two"), true);
	// The full vendored shape.
	assert.equal(probesAsPiVccSummary(PI_VCC_SUMMARY), true);
	// Foreign prose — none of the markers.
	assert.equal(probesAsPiVccSummary("The conversation covered a refactor of the parser.\n\nNext steps: tests."), false);
	// A header that is not Title Case is not the vendored shape's.
	assert.equal(probesAsPiVccSummary("[note to self]\n- lowercase"), false);
	// Empty and near-empty.
	assert.equal(probesAsPiVccSummary(""), false);
});

it("passes an empty list through", () => {
	const out = foldPreviousSummary([]);
	assert.equal(out.previousSummary, undefined);
	assert.deepEqual(out.messages, []);
});

it("passes a list whose head is not a wrapped user message through", () => {
	const plain = user("hello", 1);
	const head = assistant("hi", 1);
	for (const messages of [
		[plain],
		[head, plain],
		// String content, two parts, a non-text first part, and an unwrapped wrap — all pass through.
		[{ role: "user", content: `${SUMMARY_PREFIX}x${SUMMARY_SUFFIX}`, timestamp: 1 } as Message],
		[{ role: "user", content: [{ type: "text", text: SUMMARY_PREFIX }, { type: "text", text: "x" }], timestamp: 1 } as Message],
		[{ role: "user", content: [{ type: "text", text: "prefix only, no suffix" }], timestamp: 1 } as Message],
	]) {
		const out = foldPreviousSummary(messages);
		assert.equal(out.previousSummary, undefined, `no fold for ${JSON.stringify(messages[0])}`);
		assert.deepEqual(out.messages, messages);
	}
});

it("does not fold an empty summary: the wrapped message stays, nothing is passed", () => {
	const second = user("the first live message", 2);
	const out = foldPreviousSummary([wrapped("   ", 1), second]);
	assert.equal(out.previousSummary, undefined);
	assert.deepEqual(out.messages, [wrapped("   ", 1), second]);
});

it("folds only the head: a wrapped message deeper in the list is transcript, not previous summary", () => {
	const out = foldPreviousSummary([user("hello", 1), wrapped("deeper", 2)]);
	assert.equal(out.previousSummary, undefined);
	assert.equal(out.messages.length, 2);
});