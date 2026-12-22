// The plugin-on-a-harness suite for the mark tool: it loads the real plugin through pi-roam's test harness, so it needs
// `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is nothing to resolve
// it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is absent. The type-only imports are
// erased at runtime, so this file loads without pi-roam either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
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

if (roam && testing && worker && serverApi && contract) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;

	/** The agent's offered tools, by name, as the model would see them. */
	async function toolNames(h: TestHarness): Promise<string[]> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const agent = await conversation.agent(context);
		return agent.tools.map((tool) => tool.name);
	}

	/** The mark tool's answers in the latest request, in order: the model's own view of the discard set. */
	function markAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === MARK_TOOL);
	}

	describe("the mark tool on a test harness", () => {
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

		it("gives the tool by default: the seeded thing is held with Use", async () => {
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(names.includes(MARK_TOOL), `the mark tool is offered; tools: ${names.join(", ")}`);
		});

		it("marks on the model's call: the answer reports the conversation's snapshot", async () => {
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [7], discard: true })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			// Facet memory is not observable from the harness: the tool's answer is the observation channel, its text
			// and structured output both carrying the conversation's discard set after the call — now with the yield
			// the layout weighs it at (the plan's whole-group mark answer).
			const answers = markAnswers(h);
			assert.equal(answers.length, 1, `the mark tool answered once; results: ${JSON.stringify(h.results())}`);
			assert.ok(!answers[0]!.isError, `the call succeeded: ${answers[0]!.text}`);
			assert.ok(
				answers[0]!.text.startsWith("Discard set: 1 entries"),
				`the snapshot holds one entry: ${answers[0]!.text}`,
			);
		});

		it("unmarks on the model's call: the discard set empties again", async () => {
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [7], discard: true })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [7], discard: false })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			// Two rounds, both answers in the latest request: the first reports the mark landed (with the yield), the
			// second that the unmark removed it — the store held 7 between the calls, or the second would still
			// report it. The unmark answer keeps the plain set shape.
			const answers = markAnswers(h);
			assert.equal(answers.length, 2, `the mark tool answered twice; results: ${JSON.stringify(h.results())}`);
			assert.ok(
				answers[0]!.text.startsWith("Discard set: 1 entries"),
				`the first call marked one entry: ${answers[0]!.text}`,
			);
			assert.ok(answers[1]!.text.startsWith("Discard set: []."), `the second call unmarked it: ${answers[1]!.text}`);
		});

		it("drops the tool when the switch is off", async () => {
			// A nearer thing of the kind, made in the session's workspace with the mark switch off: the nearest held
			// with Use decides, so the agents' tools lose the mark tool from the next request — and keep the prune
			// tool, its switch still on.
			const by = await owner(t, context);
			const thing = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeThing(
					things,
					ContextToolsKind,
					{
						workspace: h.workspace,
						name: "Context control (mark off)",
						input: { disabled: ["mark"] },
						by: { kind: "person", person: by.person },
					},
					ctx,
				);
				return made.thing;
			}, context);
			await h.held(thing, () => true, context);
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(!names.includes(MARK_TOOL), `the mark tool is gone; tools: ${names.join(", ")}`);
			assert.ok(
				names.includes("e4779__context_control__tools__prune"),
				"the prune tool stays: only the mark switch is off",
			);
		});
	});
} else {
	console.log("skipping the mark harness tests: @earendil-works/pi-roam is not linked");
}
