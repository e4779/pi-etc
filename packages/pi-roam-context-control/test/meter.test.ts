import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/p4/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/p4/v1/worker";
import { formatMeter, meterBeforeRequest } from "../meter.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

it("formats a reading as the context line", () => {
	assert.equal(
		formatMeter({ tokens: 41200, contextWindow: 128000 }),
		"[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.",
	);
});

it("says usage is unknown when there is no reading", () => {
	assert.equal(
		formatMeter(undefined),
		"[context] usage unknown (just compacted or no reply yet).",
	);
});

it("keeps tokens below 1000 exact", () => {
	assert.equal(
		formatMeter({ tokens: 812, contextWindow: 32768 }),
		"[context] 812 / 32.8k tokens (2.5%) · from the last reply; newest tool results may not be counted.",
	);
});

// --- meterBeforeRequest: the reading and the tail ---

type MeterHook = Parameters<typeof meterBeforeRequest>;

function assistantEntry(
	id: number,
	usage: { input: number; cacheRead: number; cacheWrite: number },
) {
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

function fakeApi(items: readonly unknown[], window: number | undefined) {
	return {
		entries: async () => ({ items }),
		models: { getModel: () => (window === undefined ? undefined : { contextWindow: window }) },
		agent: async () => ({ model: { provider: "p", modelId: "m" } }),
	} as unknown as MeterHook[1];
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
	const api = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 1000, cacheWrite: 200 })], 128000);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(result.messages.length, 2);
	assert.equal(
		lastText(result.messages),
		"[context] 42.4k / 128.0k tokens (33.1%) · from the last reply; newest tool results may not be counted.",
	);
});

it("says usage is unknown when no entry carries usage", async () => {
	const api = fakeApi([{ id: 1, conversationId: "c", kind: "pi.input" }], 128000);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

it("says usage is unknown when a compaction is newer than the last reply", async () => {
	const api = fakeApi(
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
	const api = fakeApi([assistantEntry(1, { input: 41200, cacheRead: 0, cacheWrite: 0 })], undefined);
	const result = await meterBeforeRequest({ messages: baseMessages }, api, ctx);
	assert.equal(lastText(result.messages), "[context] usage unknown (just compacted or no reply yet).");
});

describe("the plugin on a test harness", () => {
	let t: TestServer;
	let h: TestHarness;
	beforeEach(async () => {
		t = await testServer({ plugins: [PLUGIN_ROOT, TEST_MODEL_PROVIDER] }, context);
		h = await testHarness(t, { plugins: [PLUGIN_ROOT] }, context);
	});
	afterEach(async () => {
		try {
			await h?.close(context);
		} finally {
			await t?.close(context);
		}
	});

	it("loads the facet without errors and settles a request", async () => {
		h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
		const result = await h.ask("hi", context);
		assert.equal(result.status, "done");
		assert.deepEqual([...h.errors], []);
	});
});