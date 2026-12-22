// The plugin-on-a-harness suite for the restart line: when a compaction (or handoff) wrote a new head marker since
// the last request, the next request carries the restart line tail-appended, the meter's reading is unknown, the
// usage tool answers the restart wording, and after the next reply the tool answers numbers and the line is gone.
// It loads the real plugin through pi-roam's test harness, so it needs `@earendil-works/pi-roam` at runtime (see the README's
// development note); on a clean checkout there is nothing to resolve it against, so pi-roam is imported dynamically and
// the suite skips itself when pi-roam is absent. The type-only imports are erased at runtime, so this file loads without
// pi-roam either way.
//
// The restart is a committed `pi.compaction` entry with a head, placed between asks through the harness's
// conversation API — the same shape a real compaction places. The model's view of the request comes from a spy
// plugin installed after the plugin under test (the pattern of `projection.harness.test.ts`).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { CONTEXT_USAGE_TOOL } from "../tool-names.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let worker: typeof import("@earendil-works/pi-roam/v1/worker") | null = null;
let serverApi: typeof import("@earendil-works/pi-roam/v1/server") | null = null;
let contract: typeof import("../contract.ts") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	worker = await import("@earendil-works/pi-roam/v1/worker");
	serverApi = await import("@earendil-works/pi-roam/v1/server");
	contract = await import("../contract.ts");
} catch {
	roam = testing = worker = serverApi = contract = null;
}

/** The spy plugin's manifest: a name of its own, no kind, nothing served — the worker facet alone is enough. */
const SPY_MANIFEST = JSON.stringify(
	{
		$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
		name: "test.restart-spy",
		version: "0.0.0",
		title: "Restart spy",
		description:
			"Test-only plugin: records the message list every beforeRequest hook chain hands it, so the restart tests read what the model would receive.",
	},
	undefined,
	"\t",
);

/** The spy plugin's worker facet: records every request's messages (last in the chain, so after every other hook's
 *  replacement) and replaces nothing. */
const SPY_WORKER = `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const spyPlugin = plugin("test.restart-spy");

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: spyPlugin.id("request-log"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (request) => {
						const holder = globalThis as { __restartSpy?: unknown[][] };
						(holder.__restartSpy ??= []).push(request.messages);
						return undefined;
					},
				}),
			],
		}),
	]);
});
`;

if (roam && testing && worker && serverApi && contract) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;

	/** The restart line's pinned opening, the spec's exact wording. */
	const RESTART_OPEN = "[context-control] the context restarted (a compaction or a handoff)";

	/** One recorded request message as the spy saw it: its role and its text (content parts joined). */
	interface Seen {
		readonly role: string;
		readonly text: string;
	}

	/** The spy's recorded requests as `{role, text}`, the last one last. */
	function seen(): Seen[][] {
		const holder = globalThis as {
			__restartSpy?: readonly { readonly role: string; readonly content?: unknown }[][];
		};
		const requests = holder.__restartSpy ?? [];
		return requests.map((messages) =>
			messages.map((message) => ({ role: message.role, text: textOf(message.content) })),
		);
	}

	/** A message's content as text: string content as-is, part lists joined (text parts only). */
	function textOf(content: unknown): string {
		if (typeof content === "string") return content;
		if (Array.isArray(content))
			return content
				.map((part) => (typeof part === "string" ? part : ((part as { text?: string }).text ?? "")))
				.join("");
		return "";
	}

	/** The requests carrying the restart line, as texts. */
	function restartRequests(): string[][] {
		return seen()
			.filter((messages) => messages.some((message) => message.text.startsWith(RESTART_OPEN)))
			.map((messages) => messages.map((message) => message.text));
	}

	describe("the restart line on a test harness", () => {
		let t: TestServer;
		let h: TestHarness;
		let spyRoot: string;
		before(async () => {
			// The "zz-" prefix keeps the folder after "pi-roam-context-control" in the extension order.
			spyRoot = await mkdtemp(join(tmpdir(), "zz-restart-spy-"));
			await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
			await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
		});
		after(async () => {
			await rm(spyRoot, { recursive: true, force: true });
		});
		beforeEach(async () => {
			t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
			h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
			const holder = globalThis as { __restartSpy?: unknown };
			delete holder.__restartSpy;
		});
		afterEach(async () => {
			try {
				await h?.close(context);
			} finally {
				await t?.close(context);
			}
		});

		it("withdraws the reading, tells the model, and answers the restart wording until a reply lands", async () => {
			// A closed exchange first: the reading exists, then a compaction replaces the context.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const conversation = await (await h.harness(context)).durable.root(context);
			// The restart: a `pi.compaction` entry with a head — the shape a real compaction places — committed
			// between asks through the conversation API.
			const placed = await conversation.submit(
				{
					type: "write",
					entry: {
						kind: "pi.compaction",
						head: "self",
						model: [
							// `fauxAssistantMessage` carries the full assistant shape with the default all-zero
							// usage: the harness's `estimateContext` calls `calculateContextTokens` on every assistant
							// message it scans, so an entry without a `usage` field would fault the prepare; zero keeps
							// it unmeasured.
							fauxAssistantMessage(
								[{ type: "text", text: "The conversation so far was compacted." }],
								{ stopReason: "stop", timestamp: 2_000 },
							),
						],
					},
				},
				context,
			);
			await placed.wait(context);

			// The next request: the restart line rides it, tail-appended; the usage tool (called in the first round,
			// before any reply of the new context) answers the restart wording — the `afterResponse` handler
			// publishes only final answers, so the reading stays unknown until one lands.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CONTEXT_USAGE_TOOL, {})], { stopReason: "toolUse", timestamp: 3_000 }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 4_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const restarts = restartRequests();
			assert.ok(restarts.length >= 1, `the restart line rode the request after the compaction`);
			const texts = restarts[0]!;
			const line = texts.find((text) => text.startsWith(RESTART_OPEN));
			assert.ok(line !== undefined, `the line is there: ${JSON.stringify(texts)}`);
			assert.ok(
				line!.includes("that number is stale, ignore it. Marks are cleared."),
				`the spec's wording: ${line}`,
			);
			assert.ok(
				texts[texts.length - 1]!.startsWith(RESTART_OPEN) ||
					texts[texts.length - 2]?.startsWith(RESTART_OPEN),
				`the line rides the tail (the meter appends after the projection hook): ${JSON.stringify(texts)}`,
			);
			const usage = h.results().filter((result) => result.tool === CONTEXT_USAGE_TOOL);
			assert.ok(!usage[0]!.isError, `the usage call succeeded: ${usage[0]!.text}`);
			assert.ok(
				usage[0]!.text.includes("usage unknown (the context restarted since the last reading)"),
				`the restart wording: ${usage[0]!.text}`,
			);

			// After the next reply the flag is cleared: the usage tool answers numbers, and the restart line is
			// gone from later requests.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CONTEXT_USAGE_TOOL, {})], { stopReason: "toolUse", timestamp: 5_000 }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 6_000 }),
			]);
			const third = await h.ask("three", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			const later = h.results().filter((result) => result.tool === CONTEXT_USAGE_TOOL).at(-1)!;
			assert.ok(
				/usage \d+ \/ 128000 tokens/.test(later.text),
				`the tool answers the reply's numbers: ${later.text}`,
			);
			assert.equal(
				restartRequests().length,
				restarts.length,
				`no further request carries the restart line; requests: ${JSON.stringify(seen().at(-1)?.map((m) => m.text))}`,
			);
		});
	});
} else {
	console.log("skipping the restart harness tests: @earendil-works/pi-roam is not linked");
}