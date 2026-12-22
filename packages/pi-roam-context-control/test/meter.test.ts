// Unit tests only: the hook is exercised through a fake api, so nothing here needs `@earendil-works/pi-roam`
// at runtime and the suite runs on a clean checkout. The plugin-on-a-harness suite, which does need pi-roam,
// lives in `meter.harness.test.ts` and skips itself when pi-roam is not linked.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { formatUsageAnswer } from "../guidance.ts";
import {
	buildWarningNote,
	computeWarnAt,
	createUsageState,
	latestReading,
	meterBeforeRequest,
	publishReplyReading,
} from "../meter.ts";

// --- the fake api and the request fixtures ---

type MeterHook = ReturnType<typeof meterBeforeRequest>;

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
		conversationId: "c",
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
	} as unknown as Parameters<MeterHook>[1];
	return { api, calls };
}

const ctx = {} as Parameters<MeterHook>[2];
const baseMessages = [
	{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 },
] as Parameters<MeterHook>[0]["messages"];

function lastText(messages: Parameters<MeterHook>[0]["messages"]): string {
	const last = messages[messages.length - 1] as { content: { type: string; text: string }[] };
	return last.content[0].text;
}

// --- the published reading: the hook writes it into the usage state on every request ---

it("publishes the reading and appends nothing usage-related below the threshold", async () => {
	// A 20% reading, the compaction warning not in play: silence by design — the request goes on unchanged, and the
	// reading is still published (the sections and the usage tool read it).
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 25600, cacheRead: 0, cacheWrite: 0 })], 128000);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.deepEqual(result.messages, baseMessages, "nothing appended below the threshold");
	assert.deepEqual(
		usage.readings.get("c"),
		{ tokens: 25600, contextWindow: 128000, output: 0, totalTokens: 25600, stamp: 0 },
		"the reading is published",
	);
});

it("appends the advisory at/above the threshold", async () => {
	// Exactly at the threshold (the boundary is inclusive): one appended user message carrying the percent — numbers
	// only; the instructions live in the pedagogy section. Compaction is off so the red-zone warning stays out of
	// the way. Offered as a worker that holds a thing of the kind would mirror it.
	const usage = createUsageState();
	usage.offered = true;
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 83200, cacheRead: 0, cacheWrite: 0 })], 128000, {
		enabled: false,
	});
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, baseMessages.length + 1, "one message appended");
	const text = lastText(result.messages);
	assert.ok(text.includes("65.0%"), `the advisory carries the percent: ${text}`);
	assert.ok(
		!text.includes("Not a deadline") && !text.includes("context_usage"),
		`the advisory is numbers only, no instructions: ${text}`,
	);
	assert.ok(!text.includes("from the last reply"), `the old always-on format is gone: ${text}`);
	assert.ok(!text.includes("[context]"), `the advisory is transcript-safe: ${text}`);
});

it("still appends the red-zone warning when it fires below the threshold", async () => {
	// 60000/128000: below the usage threshold (0.65) but past the warning zone (55808) — the warning rides alone.
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 60000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		reserveTokens: 16384,
	});
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, baseMessages.length + 1, "the warning alone appends one message");
	const text = lastText(result.messages);
	assert.ok(text.includes("⚠ [context-control]"), `the warning rides: ${text}`);
	assert.ok(text.includes("e4779__context_control__tools__prune"), `the warning names the tool: ${text}`);
	assert.ok(!text.includes("usage at"), `no usage advisory below the threshold: ${text}`);
});

it("appends nothing below the threshold when offered", async () => {
	// The tail threshold gate with tools offered: 20000/128000 is below 0.65, so silence by design even though a
	// worker holding a thing would append; the reading still publishes for the sections and the tool.
	const usage = createUsageState();
	usage.offered = true;
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 20000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		enabled: false,
	});
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, baseMessages.length, "nothing appends below the threshold");
	assert.equal(usage.readings.size, 1, "the reading publishes anyway");
});

it("appends nothing usage-related while nothing is offered, however low the threshold", async () => {
	// The stale-threshold pin: a threshold mirrored while a thing was held stays in the state after the thing is
	// released, and the meter must not append the advisory it would satisfy — the usage section suppresses while
	// no thing is held, and the two renderings stay in step. 90000/128000 is above even the 0.002 threshold.
	const usage = createUsageState();
	usage.threshold = 0.002;
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 90000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		enabled: false,
	});
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, baseMessages.length, "nothing appends while unoffered");
});

it("appends the advisory and the warning when both fire, the advisory first", async () => {
	// 90000/128000: above the usage threshold and in the red zone — both append, line first.
	const usage = createUsageState();
	usage.offered = true;
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 90000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		reserveTokens: 16384,
	});
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, baseMessages.length + 2, "both append");
	assert.ok(lastText(result.messages).includes("⚠"), "the warning is last");
	const advisory = result.messages[result.messages.length - 2] as {
		content: { type: string; text: string }[];
	};
	assert.ok(advisory.content[0].text.includes("% full"), `the advisory leads: ${advisory.content[0].text}`);
});

it("suppresses the warning when the conversation disables compaction", async () => {
	// 60000/128000 would warn, but compaction is off: nothing appends (the reading is below the usage threshold).
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 60000, cacheRead: 0, cacheWrite: 0 })], 128000, {
		enabled: false,
	});
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.deepEqual(result.messages, baseMessages, "no warning without compaction");
});

// --- the reading itself: the newest-usage scan and its restart rule ---

it("publishes no reading when no entry carries usage", async () => {
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([{ id: 1, conversationId: "c", kind: "pi.input" }], 128000);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
	assert.deepEqual(result.messages, baseMessages);
});

it("publishes no reading when a compaction is newer than the last reply", async () => {
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi(
		[
			{ id: 2, conversationId: "c", kind: "pi.compaction" },
			assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
		],
		128000,
	);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
	assert.deepEqual(result.messages, baseMessages);
});

it("publishes no reading when the model window is unknown", async () => {
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], undefined);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
	assert.deepEqual(result.messages, baseMessages);
});

it("publishes no reading when the newest reply carries zero usage", async () => {
	// A degenerate all-zero usage — as the faux provider stamps by default — is unknown, never a confident zero.
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 0, cacheRead: 0, cacheWrite: 0 })], 128000);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
	assert.deepEqual(result.messages, baseMessages);
});

it("publishes no reading when the model window is not positive", async () => {
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], 0);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
	assert.deepEqual(result.messages, baseMessages);
});

it("publishes no reading when a handoff reset is newer than the last reply", async () => {
	// `pi.reset` starts a context afresh, as a compaction does: the reply's usage is the replaced context's.
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi(
		[
			{ id: 2, conversationId: "c", kind: "pi.reset" },
			assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
		],
		128000,
	);
	const result = await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
	assert.deepEqual(result.messages, baseMessages);
});

it("keeps the reading when the reset is older than the last reply", async () => {
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi(
		[
			assistantEntry(3, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
			{ id: 2, conversationId: "c", kind: "pi.reset" },
		],
		128000,
	);
	await hook({ messages: baseMessages }, api, ctx);
	assert.deepEqual(usage.readings.get("c"), {
		tokens: 41200,
		contextWindow: 128000,
		output: 0,
		totalTokens: 41200,
		stamp: 0,
	});
});

it("scans the history newest first, a bounded page at a time", async () => {
	// An ascending scan would read the oldest entries: the "newest" reply and the restart rule would both invert.
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api, calls } = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], 128000);
	await hook({ messages: baseMessages }, api, ctx);
	assert.equal(calls.length, 1, "one page holds the reading");
	const [{ query, limit }] = calls;
	assert.deepEqual(query, { order: "descending" });
	assert.ok(limit > 0, "the scan asks for a page, not the whole history");
});

it("pages back past a tool-heavy stretch to the newest reply", async () => {
	// More entries newer than the only usage-bearing reply than one page holds: a single short scan would stop before
	// it and degrade a fresh reading to unknown.
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api, calls } = fakeApi(
		[...filler(70, 200), assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })],
		128000,
	);
	await hook({ messages: baseMessages }, api, ctx);
	assert.deepEqual(usage.readings.get("c"), {
		tokens: 41200,
		contextWindow: 128000,
		output: 0,
		totalTokens: 41200,
		stamp: 0,
	});
	assert.ok(calls.length > 1, "the scan kept paging until it found the reply");
});

it("publishes no reading when the restart is on an earlier page than the reply", async () => {
	// The restart sits at the 21st entry of the first page, the reply on the second: a scan that compares positions
	// inside one page would read the replaced context's usage as the current one's.
	const usage = createUsageState();
	const hook = meterBeforeRequest(usage);
	const { api } = fakeApi(
		[
			...filler(20, 300),
			{ id: 279, conversationId: "c", kind: "pi.compaction" },
			...filler(14, 278),
			assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 }),
		],
		128000,
	);
	await hook({ messages: baseMessages }, api, ctx);
	assert.equal(usage.readings.get("c"), undefined);
});

// --- the reply reading: what `afterResponse` publishes, and the stamp it carries ---

/** A reply fixture with the given usage, as the faux provider's messages carry it. */
function replyWith(usage: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number }) {
	return { role: "assistant", usage } as unknown as AssistantMessage;
}

it("publishes a reply reading and clears the restart flag", () => {
	const usage = createUsageState();
	usage.restarted.add("c");
	publishReplyReading(
		usage,
		"c",
		replyWith({ input: 100, output: 50, cacheRead: 200, cacheWrite: 10, totalTokens: 360 }),
		7,
		1000,
	);
	assert.deepEqual(usage.readings.get("c"), {
		tokens: 310,
		contextWindow: 1000,
		output: 50,
		totalTokens: 360,
		stamp: 7,
	});
	assert.equal(usage.restarted.has("c"), false, "a defined reading clears the flag");
});

it("ignores a reply without usage and leaves the restart flag", () => {
	const usage = createUsageState();
	usage.restarted.add("c");
	publishReplyReading(usage, "c", { role: "assistant" } as unknown as AssistantMessage, 1, 1000);
	publishReplyReading(
		usage,
		"c",
		replyWith({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }),
		1,
		1000,
	);
	assert.equal(usage.readings.get("c"), undefined, "nothing published");
	assert.equal(usage.restarted.has("c"), true, "an undefined publication does not clear the flag");
});

it("keeps the window from the last reading when the reply carries none of its own", () => {
	const usage = createUsageState();
	usage.readings.set("c", { tokens: 100, contextWindow: 2000, output: 0, totalTokens: 100, stamp: 0 });
	publishReplyReading(
		usage,
		"c",
		replyWith({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 }),
		2,
	);
	assert.deepEqual(usage.readings.get("c"), {
		tokens: 10,
		contextWindow: 2000,
		output: 5,
		totalTokens: 15,
		stamp: 2,
	});
});

it("carries the reply's output and total, and the stamp it is given", async () => {
	const { api } = fakeApi(
		[
			{
				id: 1,
				conversationId: "c",
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [],
						usage: {
							input: 100,
							output: 50,
							cacheRead: 200,
							cacheWrite: 10,
							totalTokens: 360,
						},
						timestamp: 1,
					},
				],
			},
		],
		1000,
	);
	const reading = await latestReading(api, ctx, 4);
	assert.deepEqual(reading, {
		tokens: 310,
		contextWindow: 1000,
		output: 50,
		totalTokens: 360,
		stamp: 4,
	});
	// No stamp given: the reading carries 0, the version a conversation nobody marked starts at.
	assert.equal((await latestReading(api, ctx))?.stamp, 0);
});

it("answers usage unknown with the restart wording while the flag is set", () => {
	const restarted = formatUsageAnswer({
		tokens: undefined,
		contextWindow: undefined,
		threshold: 0.65,
		projectedOut: 0,
		lineShown: false,
		restarted: true,
	});
	assert.equal(
		restarted,
		"usage unknown (the context restarted since the last reading); 0 projected out; usage line not shown (threshold 65%).",
	);
	const plain = formatUsageAnswer({
		tokens: undefined,
		contextWindow: undefined,
		threshold: 0.65,
		projectedOut: 0,
		lineShown: false,
		restarted: false,
	});
	assert.ok(plain.includes("no reading yet"), `today's wording stays for no restart: ${plain}`);
});

// --- the red zone: computeWarnAt and buildWarningNote, untouched by the threshold work ---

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
	assert.equal(buildWarningNote({ tokens: 41200, contextWindow: 128000, output: 0, totalTokens: 41200, stamp: 0 }, resolved), null);
	assert.equal(
		buildWarningNote({ tokens: 60000, contextWindow: 128000, output: 0, totalTokens: 60000, stamp: 0 }, { enabled: false, reserveTokens: 16384 }),
		null,
	);
	assert.equal(buildWarningNote(undefined, resolved), null);
	assert.equal(buildWarningNote({ tokens: 60000, contextWindow: 128000, output: 0, totalTokens: 60000, stamp: 0 }, null), null);
});

it("warns in the zone, naming the prune tool and the threshold", () => {
	// 128k window, 16k reserve: threshold 111616, warning from 55808.
	const note = buildWarningNote({ tokens: 60000, contextWindow: 128000, output: 0, totalTokens: 60000, stamp: 0 }, { enabled: true, reserveTokens: 16384 });
	assert.equal(
		note,
		"⚠ [context-control] ~51.6k tokens left before forced compaction (threshold 111.6k). " +
			"On a natural boundary call e4779__context_control__tools__prune with a handoff.",
	);
});

it("gets louder past the threshold", () => {
	const note = buildWarningNote({ tokens: 120000, contextWindow: 128000, output: 0, totalTokens: 120000, stamp: 0 }, { enabled: true, reserveTokens: 16384 });
	assert.equal(
		note,
		"⚠ [context-control] past the forced-compaction threshold (111.6k tokens): compaction may run imminently. " +
			"Call e4779__context_control__tools__prune now if you have anything worth keeping.",
	);
});
