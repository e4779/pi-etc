// The plugin-on-a-harness suite for the prune tool: it loads the real plugin through pi-roam's test harness, so it needs
// `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is nothing to resolve
// it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is absent. The type-only imports are
// erased at runtime, so this file loads without pi-roam either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { PRUNE_TOOL } from "../prune.ts";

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

	describe("the prune tool on a test harness", () => {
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
			assert.ok(names.includes(PRUNE_TOOL), `the prune tool is offered; tools: ${names.join(", ")}`);
		});

		it("prunes on the model's call: the reset lands and the run continues with the note", async () => {
			const note = "Decided: X because Y. Open: blocker Z. Next: W. Avoid: V.";
			h.respond([
				fauxAssistantMessage([fauxToolCall(PRUNE_TOOL, { note })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("resumed")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const conversation = await (await h.harness(context)).durable.root(context);
			const { items } = await conversation.entries({ order: "descending" }, 100, undefined, context);
			const at = items.findIndex((entry) => entry.kind === "pi.reset");
			assert.ok(at >= 0, `a pi.reset entry was written; kinds: ${items.map((e) => e.kind).join(", ")}`);
			const first = (items[at]!.model ?? [])[0] as { role?: string; content?: unknown } | undefined;
			assert.equal(first?.role, "user");
			assert.equal(typeof first?.content, "string");
			assert.ok((first?.content as string).startsWith(note), "the note leads the reset's first message");
			// The resume protocol rides the note: the post-cut self is asked the three control questions.
			assert.ok((first?.content as string).includes("Q1 (big picture)"), "the protocol follows the note");
			assert.ok((first?.content as string).includes("Q3 (exhaustive?)"), "all three questions ride the note");
			// Newest first: an assistant entry newer than the reset means the run continued in the fresh context.
			assert.ok(
				items.slice(0, at).some((entry) => entry.kind === "pi.assistant"),
				`the run continued after the reset; kinds newer: ${items
					.slice(0, at)
					.map((e) => e.kind)
					.join(", ")}`,
			);
		});

		it("drops the tool when the switch is off", async () => {
			// A nearer thing of the kind, made in the session's workspace with the prune switch off: the nearest held
			// with Use decides, so the agents' tools lose the prune tool from the next request.
			const by = await owner(t, context);
			const thing = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeThing(
					things,
					ContextToolsKind,
					{
						workspace: h.workspace,
						name: "Context control (prune off)",
						input: { disabled: ["prune"] },
						by: { kind: "person", person: by.person },
					},
					ctx,
				);
				return made.thing;
			}, context);
			await h.held(thing, () => true, context);
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(!names.includes(PRUNE_TOOL), `the prune tool is gone; tools: ${names.join(", ")}`);
		});
	});
} else {
	console.log("skipping the prune harness tests: @earendil-works/pi-roam is not linked");
}
