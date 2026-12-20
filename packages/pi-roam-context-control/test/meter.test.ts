// Unit tests only: the hook is exercised through a fake api, so nothing here needs `@earendil-works/p4`
// at runtime and the suite runs on a clean checkout. The plugin-on-a-harness suite, which does need p4,
// lives in `meter.harness.test.ts` and skips itself when p4 is not linked.
import assert from "node:assert/strict";
import { it } from "node:test";
import { buildWarningNote, computeWarnAt, formatMeter, meterBeforeRequest } from "../meter.ts";

it("formats a reading as the context line", () => {
	assert.equal(
		formatMeter({ tokens: 41200, contextWindow: 128000 }),
		"[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.",
	);
});

it("says usage is unknown when there is no reading", () => {
	assert.equal(formatMeter(undefined), "[context] usage unknown (just compacted or no reply yet).");
});

it("keeps tokens below 1000 exact", () => {
	assert.equal(
		formatMeter({ tokens: 812, contextWindow: 32768 }),
		"[context] 812 / 32.8k tokens (2.5%) · from the last reply; newest tool results may not be counted.",
	);
});

// --- meterBeforeRequest: the reading and the tail ---

type MeterHook = Parameters<typeof meterBeforeRequest>;

function assistantEntry(id: number, usage: { input: number; cacheRead: number; cacheWrite: number }) {
	return {
		id,
		conversationId: "c",
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [],
				usage: {
					input: usage.input,
					output: 0,
					cacheRead: usage.cacheRead,
					cacheWrite: usage.cacheWrite,
					totalTokens: usage.input + usage.cacheRead + usage.cacheWrite,
				},
				timestamp: id,
			},
		],
	};
}

/** Entries carrying no usage, as tool results do in a tool-heavy session; newest first, ids counting down. */
function filler(count: number, fromId: number) {
	return Array.from({ length: count }, (_, i) => ({
		id: fromId - i,
		conversationId: "c",
		kind: "pi.toolResult",
	}));
}

/** One `api.entries()` call as the hook made it: what the scan asked for, and where it continued from. */
type EntriesCall = { query: unknown; limit: number; cursor: unknown };

/**
 * A `HookApi` stand-in over `items`, newest first, as a descending durable scan returns them. It honours `limit` and
 * `cursor` (the cursor is the index the next page starts at) so a paging regression shows up, and records every call.
 */
function fakeApi(
	items: readonly unknown[],
	window: number | undefined,
	compaction?: { enabled?: boolean; reserveTokens?: number },
) {
	const calls: EntriesCall[] = [];
	const api = {
		entries: async (query: unknown, limit: number, cursor: number | undefined) => {
			calls.push({ query, limit, cursor });
			const start = cursor ?? 0;
			const page = items.slice(start, start + limit);
			const end = start + page.length;
			return { items: page, ...(end < items.length ? { next: end } : {}) };
		},
		models: { getModel: () => (window === undefined ? undefined : { contextWindow: window }) },
		agent: async () => ({
			model: { provider: "p", modelId: "m" },
			...(compaction === undefined ? {} : { compaction }),
		}),
	} as unknown as MeterHook[1];
	return { api, calls };
}

const ctx = {} as MeterHook[2];
const baseMessages = [
	{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 },
] as MeterHook[0]["messages"];

function lastText(messages: MeterHook[0]["messages"]): string {
	const last = messages[messages.length - 1] as { content: { type: string; text: string }[] };
	return last.content[0].text;
}

it("appends the meter line as the last message when usage is known", async () => {
	const { api } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 1000, cacheWrite: 200 })], 128000);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, 2);
	assert.equal(
		lastText(result.messages),
		"[context] 42.4k / 128.0k tokens (33.1%) · from the last reply; newest tool results may not be counted.",
	);
});

it("says usage is unknown when no entry carries usage", async () => {
	const { api } = fakeApi([{ id: 1, conversationId: "c", kind: "pi.input" }], 128000);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("says usage is unknown when a compaction is newer than the last reply", async () => {
	const { api } = fakeApi(
		[
			{ id: 2, conversationId: "c", kind: "pi.compaction" },
			assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
		],
		128000,
	);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("says usage is unknown when the model window is unknown", async () => {
	const { api } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], undefined);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("says usage is unknown when the newest reply carries zero usage", async () => {
	// A degenerate all-zero usage — as the faux provider stamps by default — must not render the forbidden
	// "0 / N (0.0%)": the reading is unknown, never a confident zero.
	const { api } = fakeApi([assistantEntry(1, { input: 0, cacheRead: 0, cacheWrite: 0 })], 128000);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("says usage is unknown when the model window is not positive", async () => {
	const { api } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], 0);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("says usage is unknown when a handoff reset is newer than the last reply", async () => {
	// `pi.reset` starts a context afresh, as a compaction does: the reply's usage is the replaced context's.
	const { api } = fakeApi(
		[
			{ id: 2, conversationId: "c", kind: "pi.reset" },
			assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
		],
		128000,
	);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("keeps the reading when the reset is older than the last reply", async () => {
	const { api } = fakeApi(
		[
			assistantEntry(3, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
			{ id: 2, conversationId: "c", kind: "pi.reset" },
		],
		128000,
	);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(
		lastText(result.messages),
		"[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.",
	);
});

it("scans the history newest first, a bounded page at a time", async () => {
	// An ascending scan would read the oldest entries: the "newest" reply and the restart rule would both invert.
	const { api, calls } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], 128000);
	await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(calls.length, 1, "one page holds the reading");
	const [{ query, limit }] = calls;
	assert.deepEqual(query, { order: "descending" });
	assert.ok(limit > 0, "the scan asks for a page, not the whole history");
});

it("pages back past a tool-heavy stretch to the newest reply", async () => {
	// More entries newer than the only usage-bearing reply than one page holds: a single short scan would stop before
	// it and degrade a fresh reading to unknown.
	const { api, calls } = fakeApi(
		[...filler(70, 200), assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })],
		128000,
	);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(
		lastText(result.messages),
		"[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.",
	);
	assert.ok(calls.length > 1, "the scan kept paging until it found the reply");
});

it("says usage is unknown when the restart is on an earlier page than the reply", async () => {
	// The restart sits at the 21st entry of the first page, the reply on the second: a scan that compares positions
	// inside one page would read the replaced context's usage as the current one's.
	const { api } = fakeApi(
		[
			...filler(20, 300),
			{ id: 279, conversationId: "c", kind: "pi.compaction" },
			...filler(14, 278),
			assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
		],
		128000,
	);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

// --- the red zone: computeWarnAt, buildWarningNote, and the warning under the meter line ---

it("computes the warning start, clamping the margin to half the free space on small windows", () => {
	// 128k window, 16k reserve: free 111616, the margin clamps to half of it (55808 < 65536).
	assert.equal(computeWarnAt(128000, 16384), 55808);
	// A big window keeps the full 64k margin.
	assert.equal(computeWarnAt(327680, 16384), 327680 - 16384 - 65536);
	// An unreachable threshold (free <= 0) warns nowhere.
	assert.equal(computeWarnAt(16384, 16384), null);
	assert.equal(computeWarnAt(8192, 16384), null);
});

it("warns nothing below the zone, when compaction is off, or without a reading", () => {
	const resolved = { enabled: true, reserveTokens: 16384 };
	assert.equal(buildWarningNote({ tokens: 41200, contextWindow: 128000 }, resolved), null);
	assert.equal(
		buildWarningNote({ tokens: 60000, contextWindow: 128000 }, { enabled: false, reserveTokens: 16384 }),
		null,
	);
	assert.equal(buildWarningNote(undefined, resolved), null);
	assert.equal(buildWarningNote({ tokens: 60000, contextWindow: 128000 }, null), null);
});

it("warns in the zone, naming the prune tool and the threshold", () => {
	// 128k window, 16k reserve: threshold 111616, warning from 55808.
	const note = buildWarningNote({ tokens: 60000, contextWindow: 128000 }, { enabled: true, reserveTokens: 16384 });
	assert.equal(
		note,
		"⚠ [context-control] ~51.6k tokens left before forced compaction (threshold 111.6k). " +
			"On a natural boundary call e4779__context_control__tools__prune with a handoff.",
	);
});

it("gets louder past the threshold", () => {
	const note = buildWarningNote({ tokens: 120000, contextWindow: 128000 }, { enabled: true, reserveTokens: 16384 });
	assert.equal(
		note,
		"⚠ [context-control] past the forced-compaction threshold (111.6k tokens): compaction may run imminently. " +
			"Call e4779__context_control__tools__prune now if you have anything worth keeping.",
	);
});

it("appends the warning under the meter line in the red zone", async () => {
	const { api } = fakeApi([assistantEntry(1, { input: 60000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		reserveTokens: 16384,
	});
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	const text = lastText(result.messages);
	assert.ok(text.startsWith("[context] 60.0k / 128.0k tokens (46.9%)"), `the meter line leads: ${text}`);
	assert.ok(text.includes("\n⚠ [context-control] ~51.6k tokens left"), `the warning follows: ${text}`);
	assert.ok(text.includes("e4779__context_control__tools__prune"), `the warning names the tool: ${text}`);
});

it("keeps the line alone outside the red zone", async () => {
	const { api } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], 128000);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(
		lastText(result.messages),
		"[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.",
	);
});

it("suppresses the warning when the conversation disables compaction", async () => {
	const { api } = fakeApi([assistantEntry(1, { input: 60000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		enabled: false,
	});
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.ok(!lastText(result.messages).includes("⚠"), `no warning without compaction: ${lastText(result.messages)}`);
});
