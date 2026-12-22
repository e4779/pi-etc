// The plugin-on-a-harness suite for whole-group marking: the mark tool's expansion over the published layout, the
// yield the answer reports, the protected groups it ignores, the ids the layout does not know, and the exact unmark.
// It loads the real plugin through pi-roam's test harness, so it needs `@earendil-works/pi-roam` at runtime (see the README's
// development note); on a clean checkout there is nothing to resolve it against, so pi-roam is imported dynamically and
// the suite skips itself when pi-roam is absent. The type-only imports are erased at runtime, so this file loads without
// pi-roam either way.
//
// The model's view of the request comes from a spy plugin installed after the plugin under test (the pattern of
// `projection.harness.test.ts`): its `beforeRequest` hook runs last and records the message list the model would
// receive, so the suite reads what the request after the mark actually carried.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { MARK_TOOL } from "../marks.ts";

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
		name: "test.mark-groups-spy",
		version: "0.0.0",
		title: "Mark-groups spy",
		description:
			"Test-only plugin: records the message list every beforeRequest hook chain hands it, so the mark-groups tests read what the model would receive.",
	},
	undefined,
	"\t",
);

/** The spy plugin's worker facet: records every request's messages (last in the chain, so after every other hook's
 *  replacement) and replaces nothing. */
const SPY_WORKER = `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const spyPlugin = plugin("test.mark-groups-spy");

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: spyPlugin.id("request-log"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (request) => {
						const holder = globalThis as { __markGroupsSpy?: unknown[][] };
						(holder.__markGroupsSpy ??= []).push(request.messages);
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

	/** One recorded request message as the spy saw it: its role and its text (content parts joined). */
	interface Seen {
		readonly role: string;
		readonly text: string;
	}

	/** The spy's recorded requests as `{role, text}`, the last one last. */
	function seen(): Seen[][] {
		const holder = globalThis as {
			__markGroupsSpy?: readonly { readonly role: string; readonly content?: unknown }[][];
		};
		const requests = holder.__markGroupsSpy ?? [];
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

	/** The conversation's entries, newest first. */
	async function entriesOf(h: TestHarness): Promise<readonly { id: number; kind: string }[]> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const { items } = await conversation.entries({ order: "descending" }, 50, undefined, context);
		return items;
	}

	describe("whole-group marking on a test harness", () => {
		let t: TestServer;
		let h: TestHarness;
		let spyRoot: string;
		before(async () => {
			// The "zz-" prefix keeps the folder after "pi-roam-context-control" in the extension order.
			spyRoot = await mkdtemp(join(tmpdir(), "zz-mark-groups-spy-"));
			await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
			await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
		});
		after(async () => {
			await rm(spyRoot, { recursive: true, force: true });
		});
		beforeEach(async () => {
			t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
			h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
			const holder = globalThis as { __markGroupsSpy?: unknown };
			delete holder.__markGroupsSpy;
		});
		afterEach(async () => {
			try {
				await h?.close(context);
			} finally {
				await t?.close(context);
			}
		});

		it("expands one id of a calling pair to the whole group and projects it", async () => {
			// Round 1: a tool call — the pair to mark. Explicit timestamps keep the structural keys unique, so the
			// key map resolves each message to its own entry (the collisions of untimed faux rounds do not happen).
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], {
					stopReason: "toolUse",
					timestamp: 1_000,
				}),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 2_000 }),
			]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const entries = await entriesOf(h);
			const result = entries.find((entry) => entry.kind === "pi.tool-result");
			assert.ok(result !== undefined, `the tool result entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`);

			// Round 2: mark the tool-result half — the layout expands it to the whole calling group, and the answer
			// says what the marks are worth by estimate.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [result.id], discard: true })], {
					stopReason: "toolUse",
					timestamp: 3_000,
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 4_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const answers = h.results().filter((r) => r.tool === MARK_TOOL);
			const marked = answers[answers.length - 1]!;
			assert.ok(!marked.isError, `the mark call succeeded: ${marked.text}`);
			assert.ok(
				marked.text.startsWith("Discard set: 2 entries in 1 groups"),
				`the pair is one group of two entries: ${marked.text}`,
			);
			assert.ok(marked.text.includes("≈"), `the answer carries the estimate: ${marked.text}`);
			assert.ok(marked.text.includes("Expanded"), `the answer names the expansion: ${marked.text}`);
			assert.ok(
				marked.text.includes("context_usage after your next reply"),
				`the loop closes in the answer: ${marked.text}`,
			);

			// The request after the mark: both messages of the pair gone, the visibility line carrying the groups
			// and the weight.
			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.some((text) => text.startsWith("Discard set: 0 entries")),
				`the pair's tool result is projected out; texts: ${JSON.stringify(texts)}`,
			);
			const visibility = last.find((message) => /projected: \d+ groups \(\d+ entries/.test(message.text));
			assert.ok(visibility !== undefined, `the visibility line is there; texts: ${JSON.stringify(texts)}`);
			assert.ok(
				/projected: 1 groups \(2 entries, ≈/.test(visibility.text),
				`one group, two entries, a weight: ${visibility.text}`,
			);
		});

		it("ignores a protected group's id with its reason and changes nothing", async () => {
			// Round 1 builds a closed exchange; round 2 marks the system entry — the layout's system group is
			// protected, so the answer names it ignored and the projection changes nothing.
			h.respond([
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 }),
			]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const entries = await entriesOf(h);
			const system = entries.find((entry) => entry.kind === "pi.system");
			assert.ok(system !== undefined, `a system entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`);

			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [system.id], discard: true })], {
					stopReason: "toolUse",
					timestamp: 2_000,
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 3_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const answers = h.results().filter((r) => r.tool === MARK_TOOL);
			const marked = answers[answers.length - 1]!;
			assert.ok(!marked.isError, `the mark call succeeded: ${marked.text}`);
			assert.ok(
				marked.text.includes("Ignored, protected"),
				`the answer names the ignored protected group: ${marked.text}`,
			);
			assert.ok(
				marked.text.includes("system message"),
				`with the reason: ${marked.text}`,
			);

			// The request after the mark: unchanged — nothing projected, no visibility line.
			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`nothing projected: ${JSON.stringify(texts)}`,
			);
			assert.ok(
				texts.some((text) => text.includes("ok")),
				`the conversation stays whole: ${JSON.stringify(texts)}`,
			);
		});

		it("records an id the layout does not know, reports it unknown, and projects nothing", async () => {
			// A fresh exchange first, then a mark on an id newer than the layout: recorded as it is, reported
			// unknown, fail open — the projection is unchanged.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);

			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [999_999], discard: true })], {
					stopReason: "toolUse",
					timestamp: 2_000,
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 3_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const answers = h.results().filter((r) => r.tool === MARK_TOOL);
			const marked = answers[answers.length - 1]!;
			assert.ok(!marked.isError, `the mark call succeeded: ${marked.text}`);
			assert.ok(
				marked.text.includes("Unknown to the layout: 999999"),
				`the id is reported unknown: ${marked.text}`,
			);

			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`the projection is unchanged: ${JSON.stringify(texts)}`,
			);
			assert.ok(
				!texts.some((text) => /Projection refused/.test(text)),
				`and nothing is refused: ${JSON.stringify(texts)}`,
			);

			// The mark is recorded: the unmark answer carries the set it left.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [999_999], discard: false })], {
					stopReason: "toolUse",
					timestamp: 4_000,
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 5_000 }),
			]);
			const third = await h.ask("lift", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			const unmarked = h.results().filter((r) => r.tool === MARK_TOOL).at(-1)!;
			assert.ok(
				unmarked.text.startsWith("Discard set: []."),
				`the unmark lifted the recorded id: ${unmarked.text}`,
			);
		});

		it("unmarks exactly: the set the call left, and the request comes back whole", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			await h.ask("go", context);
			const entries = await entriesOf(h);
			const assistant = entries.find((entry) => entry.kind === "pi.assistant");
			assert.ok(assistant !== undefined, `an assistant entry exists`);

			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [assistant.id], discard: true })], {
					stopReason: "toolUse",
					timestamp: 2_000,
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 3_000 }),
			]);
			await h.ask("again", context);
			// The mark landed: the next request projects the entry out.
			let last = seen().at(-1)!;
			assert.ok(
				last.some((message) => /projected: \d+ groups \(\d+ entries/.test(message.text)),
				`the mark projected: ${JSON.stringify(last.map((m) => m.text))}`,
			);

			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [assistant.id], discard: false })], {
					stopReason: "toolUse",
					timestamp: 4_000,
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 5_000 }),
			]);
			const third = await h.ask("lift", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			const unmarked = h.results().filter((r) => r.tool === MARK_TOOL).at(-1)!;
			assert.ok(
				unmarked.text.startsWith("Discard set: []."),
				`the unmark answer is the exact set: ${unmarked.text}`,
			);
			// The request after the unmark: whole again — no visibility line.
			last = seen().at(-1)!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`the request comes back whole: ${JSON.stringify(texts)}`,
			);
			assert.ok(
				texts.some((text) => text.endsWith("ok")),
				`the marked text is back: ${JSON.stringify(texts)}`,
			);
		});
	});
} else {
	console.log("skipping the mark-groups harness tests: @earendil-works/pi-roam is not linked");
}