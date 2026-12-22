// Unit tests of the estimation rule: the same weights Durable's own estimator gives the same messages, re-stated as
// a pure function of the plugin's own (the rule lives in `estimate.ts`, a copy of `pi-ai/dist/utils/estimate.js`'s).
// P4-free at runtime, as `projection.test.ts`'s are — the one case that pins the copy against the installed runtime
// imports `@earendil-works/pi-ai` dynamically and skips itself when it is not linked, like the harness suites.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { AssistantMessage, Message, SystemMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-roam/v1/worker";
import { estimateMessageTokens } from "../estimate.ts";

/** A text assistant fixture, zero usage as the projection fixtures carry. */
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

it("estimates text at 3.5 characters per token", () => {
	const exactly = assistantText(1, "a".repeat(70));
	assert.equal(estimateMessageTokens(exactly), 20, "70 / 3.5 = 20");
	const over = assistantText(2, "a".repeat(71));
	assert.equal(estimateMessageTokens(over), 21, "71 / 3.5 rounds up");
});

it("counts thinking and tool-call arguments", () => {
	const thinking = {
		type: "thinking" as const,
		thinking: "t".repeat(35),
	};
	const message: AssistantMessage = {
		...assistantText(1, ""),
		content: [
			thinking,
			{ type: "toolCall", id: "c1", name: "abcd", arguments: {} },
		] as AssistantMessage["content"],
	};
	// 35 (thinking) + 4 (the call's name) + 2 (`JSON.stringify({})` is "{}") = 41 chars; ceil(41 / 3.5) = 12.
	assert.equal(estimateMessageTokens(message), Math.ceil(41 / 3.5));
	assert.equal(estimateMessageTokens(message), 12);
});

it("counts an image part as 4800 characters", () => {
	const image: UserMessage = {
		role: "user",
		content: [{ type: "image", mimeType: "image/png", data: "" }],
		timestamp: 1,
	};
	assert.equal(estimateMessageTokens(image), Math.ceil(4800 / 3.5));
	assert.equal(estimateMessageTokens(image), 1372);
	// A text part adds its own length on top of the image's fixed weight.
	const withText: UserMessage = {
		role: "user",
		content: [{ type: "text", text: "a".repeat(35) }, { type: "image", mimeType: "image/png", data: "" }],
		timestamp: 2,
	};
	assert.equal(estimateMessageTokens(withText), Math.ceil((35 + 4800) / 3.5));
});

it("counts tool results by their text", () => {
	const result: ToolResultMessage = {
		role: "toolResult",
		toolCallId: "c1",
		toolName: "t",
		content: [{ type: "text", text: "r".repeat(140) }],
		isError: false,
		timestamp: 1,
	};
	assert.equal(estimateMessageTokens(result), 40, "140 / 3.5 = 40");
});

it("counts a system message's text and tool sets", () => {
	const message: SystemMessage = {
		role: "system",
		content: "s".repeat(70),
		toolsAdded: [{ name: "ab", description: "", parameters: {} }],
		timestamp: 1,
	};
	// The text: ceil(70 / 3.5) = 20. The tool set: `JSON.stringify([{name, description, parameters}])` is
	// `[{"name":"ab","description":"","parameters":{}}]` — 48 chars — ceil(48 / 3.5) = 14. Total 34.
	assert.equal(JSON.stringify(message.toolsAdded).length, 48, "the fixture's JSON length is what the test states");
	assert.equal(estimateMessageTokens(message), 20 + 14);
	assert.equal(estimateMessageTokens(message), 34);
});

// The copy check: the installed runtime's own `estimateMessageTokens` (pi-ai re-exported through pi-roam), pinned against
// this package's copy on three fixtures. Imported dynamically so the file loads without the runtime linked, and the
// case skips with a printed reason when it is not.
let runtime: { estimateMessageTokens: (message: Message) => number } | null = null;
try {
	runtime = (await import("@earendil-works/pi-ai/utils/estimate")) as unknown as typeof runtime;
} catch {
	runtime = null;
	console.log("skipping the copy check: @earendil-works/pi-ai is not linked");
}

it("is the rule pi-ai's estimateMessageTokens states", { skip: runtime === null }, () => {
	const fixtures: Message[] = [
		assistantText(1, "a".repeat(70)),
		{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "" }], timestamp: 2 },
		{
			role: "toolResult",
			toolCallId: "c1",
			toolName: "t",
			content: [{ type: "text", text: "r".repeat(140) }],
			isError: false,
			timestamp: 3,
		},
	];
	for (const [at, fixture] of fixtures.entries()) {
		assert.equal(estimateMessageTokens(fixture), runtime!.estimateMessageTokens(fixture), `fixture ${at}`);
	}
});