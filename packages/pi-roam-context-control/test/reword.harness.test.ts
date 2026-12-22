// The plugin-on-a-harness suite for the reword tool: the note standing in for a reworded span in the next request,
// the gap refusal that changes nothing, the revert, a mark inside a reworded span (moot: the yield and the visibility
// line do not count it), and the switch dropping the tool. It loads the real plugin
// through pi-roam's test harness, so it needs `@earendil-works/pi-roam` at runtime (see the README's development note); on a
// clean checkout there is nothing to resolve it against, so pi-roam is imported dynamically and the suite skips itself
// when pi-roam is absent. The type-only imports are erased at runtime, so this file loads without pi-roam either way.
//
// The model's view of the request comes from a spy plugin installed after the plugin under test (the pattern of
// `mark-groups.harness.test.ts`): its `beforeRequest` hook runs last and records the message list the model would
// receive, so the suite reads what the request after the reword actually carried.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { MARK_TOOL, REWORD_TOOL } from "../tool-names.ts";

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
		name: "test.reword-spy",
		version: "0.0.0",
		title: "Reword spy",
		description:
			"Test-only plugin: records the message list every beforeRequest hook chain hands it, so the reword tests read what the model would receive.",
	},
	undefined,
	"\t",
);

/** The spy plugin's worker facet: records every request's messages (last in the chain, so after every other hook's
 *  replacement) and replaces nothing. */
const SPY_WORKER = `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const spyPlugin = plugin("test.reword-spy");

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: spyPlugin.id("request-log"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (request) => {
						const holder = globalThis as { __rewordSpy?: unknown[][] };
						(holder.__rewordSpy ??= []).push(request.messages);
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
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;

	/** One recorded request message as the spy saw it: its role and its text (content parts joined). */
	interface Seen {
		readonly role: string;
		readonly text: string;
	}

	/** The spy's recorded requests as `{role, text}`, the last one last. */
	function seen(): Seen[][] {
		const holder = globalThis as {
			__rewordSpy?: readonly { readonly role: string; readonly content?: unknown }[][];
		};
		const requests = holder.__rewordSpy ?? [];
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

	/** The agent's offered tools, by name, as the model would see them. */
	async function toolNames(h: TestHarness): Promise<string[]> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const agent = await conversation.agent(context);
		return agent.tools.map((tool) => tool.name);
	}

	describe("the reword tool on a test harness", () => {
		let t: TestServer;
		let h: TestHarness;
		let spyRoot: string;
		before(async () => {
			// The "zz-" prefix keeps the folder after "pi-roam-context-control" in the extension order.
			spyRoot = await mkdtemp(join(tmpdir(), "zz-reword-spy-"));
			await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
			await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
		});
		after(async () => {
			await rm(spyRoot, { recursive: true, force: true });
		});
		beforeEach(async () => {
			t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
			h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
			delete (globalThis as { __rewordSpy?: unknown }).__rewordSpy;
		});
		afterEach(async () => {
			try {
				await h?.close(context);
			} finally {
				await t?.close(context);
			}
		});

		/** Round 1: a closed exchange — a harmless mark call and its result, a text reply. */
		async function closedExchange() {
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse", timestamp: 1_000 }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 2_000 }),
			]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const entries = await entriesOf(h);
			const result = entries.find((entry) => entry.kind === "pi.tool-result");
			assert.ok(result !== undefined, `the tool result entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`);
			return result.id;
		}

		it("gives the tool by default: the seeded thing is held with Use", async () => {
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(names.includes(REWORD_TOOL), `the reword tool is offered; tools: ${names.join(", ")}`);
		});

		it("rewords a closed exchange: the next request carries the note instead of the span", async () => {
			const resultId = await closedExchange();
			h.respond([
				fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], summary: "Round 1: a no-op mark, answered." })], { stopReason: "toolUse", timestamp: 3_000 }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 4_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = h.results().filter((r) => r.tool === REWORD_TOOL);
			const reworded = answers[answers.length - 1]!;
			assert.ok(!reworded.isError, `the reword call succeeded: ${reworded.text}`);
			assert.ok(/^Reworded: #\d+–#\d+, 2 entries in 1 group \(≈/.test(reworded.text), reworded.text);
			assert.ok(reworded.text.includes("call context_usage after your next reply"), reworded.text);
			// The request after the reword: the pair is gone, the note stands in its place, the line says reworded.
			const last = seen().at(-1)!;
			const texts = last.map((m) => m.text);
			assert.ok(!texts.some((text) => text.startsWith("Discard set: 0 entries")), `the pair left the request; texts: ${JSON.stringify(texts)}`);
			const note = texts.find((text) => text.startsWith("[context-control] reworded: 2 entries"));
			assert.ok(note !== undefined && note.endsWith("Round 1: a no-op mark, answered."), `the note carries the summary: ${texts.join(" | ")}`);
			const line = last.find((m) => /reworded: 1 span \(/.test(m.text));
			assert.ok(line !== undefined, `the visibility line says reworded; texts: ${JSON.stringify(texts)}`);
		});

		it("refuses a span with a gap, naming it, and changes nothing", async () => {
			// Two closed exchanges with a text reply between: selecting the first and the last group leaves the
			// reply's group in between — a gap.
			await closedExchange();
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse", timestamp: 3_000 }),
				fauxAssistantMessage([fauxText("ok again")], { stopReason: "stop", timestamp: 4_000 }),
			]);
			const second = await h.ask("more", context);
			assert.equal(second.status, "done");
			const entries = await entriesOf(h);
			const results = entries.filter((entry) => entry.kind === "pi.tool-result");
			assert.equal(results.length, 2, `two tool results; kinds: ${entries.map((e) => e.kind).join(", ")}`);
			h.respond([
				fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [results[0]!.id, results[1]!.id], summary: "both" })], { stopReason: "toolUse", timestamp: 5_000 }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 6_000 }),
			]);
			const third = await h.ask("even more", context);
			assert.equal(third.status, "done");
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = h.results().filter((r) => r.tool === REWORD_TOOL);
			const refusal = answers[answers.length - 1]!;
			assert.ok(!refusal.isError, `a refusal is a normal answer, not an error: ${refusal.text}`);
			assert.ok(refusal.text.startsWith("Reword refused: #"), refusal.text);
			assert.ok(refusal.text.includes("lies inside the span and is not in it"), refusal.text);
			const last = seen().at(-1)!;
			assert.ok(last.some((m) => m.text.startsWith("Discard set: 0 entries")), "nothing changed: the pairs are still in the request");
		});

		it("reverts: the groups return to the view", async () => {
			const resultId = await closedExchange();
			h.respond([
				fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], summary: "gone for now" })], { stopReason: "toolUse", timestamp: 3_000 }),
				fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], revert: true })], { stopReason: "toolUse", timestamp: 4_000 }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 5_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done");
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = h.results().filter((r) => r.tool === REWORD_TOOL);
			assert.equal(answers.length, 2);
			assert.ok(answers[1]!.text.startsWith("Reverted: #"), answers[1]!.text);
			const last = seen().at(-1)!;
			assert.ok(last.some((m) => m.text.startsWith("Discard set: 0 entries")), "the pair is back in the request");
			assert.ok(!last.some((m) => m.text.startsWith("[context-control] reworded:")), "no note is left");
		});

		it("a mark inside a reworded span is moot: the yield and the line do not count it", async () => {
			const resultId = await closedExchange();
			h.respond([
				fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], summary: "settled" })], { stopReason: "toolUse", timestamp: 3_000 }),
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [resultId], discard: true })], { stopReason: "toolUse", timestamp: 4_000 }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 5_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			// The mark answer: the group is inside the reworded span — its weight is the note's, not a fresh drop.
			const marks = h.results().filter((r) => r.tool === MARK_TOOL);
			const answer = marks[marks.length - 1]!;
			assert.ok(!answer.isError, `the mark call succeeded: ${answer.text}`);
			assert.ok(answer.text.includes("in 0 groups"), `the yield counts no group: ${answer.text}`);
			// The next request: the note replaces the span; the visibility line carries no drops clause.
			const last = seen().at(-1)!;
			const texts = last.map((m) => m.text);
			assert.ok(!texts.some((text) => text.startsWith("[context-control] projected:")), `no drops clause: ${JSON.stringify(texts)}`);
			const line = last.find((m) => /reworded: 1 span \(/.test(m.text));
			assert.ok(line !== undefined, `the visibility line says reworded: ${JSON.stringify(texts)}`);
		});

		it("drops the tool when the switch is off", async () => {
			const by = await owner(t, context);
			const thing = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeThing(things, ContextToolsKind, { workspace: h.workspace, name: "Context control (reword off)", input: { disabled: ["reword"] }, by: { kind: "person", person: by.person } }, ctx);
				return made.thing;
			}, context);
			await h.held(thing, () => true, context);
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(!names.includes(REWORD_TOOL), `the reword tool is gone; tools: ${names.join(", ")}`);
			assert.ok(names.includes(MARK_TOOL), "the mark tool stays: only the reword switch is off");
		});
	});
} else {
	console.log("skipping the reword harness tests: @earendil-works/pi-roam is not linked");
}
