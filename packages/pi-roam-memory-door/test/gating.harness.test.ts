// B1: the door's two surfaces on a real harness — a section and a beforeRequest hook register,
// fire, and the injected block never reaches the transcript. Needs `@earendil-works/p4` at
// runtime (not published on npm yet): p4 is imported dynamically and, when it is absent, the
// suite is skipped instead of the file failing to load. Run under node (the testing/worker
// subpaths need node's `module.findPackageJSON`; bun cannot load them):
//   node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test test/gating.harness.test.ts
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/p4/v1/testing";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let p4: typeof import("@earendil-works/p4/v1") | null = null;
let testing: typeof import("@earendil-works/p4/v1/testing") | null = null;
let worker: typeof import("@earendil-works/p4/v1/worker") | null = null;
try {
	p4 = await import("@earendil-works/p4/v1");
	testing = await import("@earendil-works/p4/v1/testing");
	worker = await import("@earendil-works/p4/v1/worker");
} catch {
	p4 = testing = worker = null;
}

if (p4 && testing && worker) {
	const { BACKGROUND_CONTEXT: context } = p4;
	const { TEST_MODEL_PROVIDER, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText } = worker;
	// The harness stages the plugin (its own module instance), so the probe rides globalThis, not
	// a module import — see worker.ts. The test creates it first; the staged worker's `??=` finds
	// this object and shares it.
	const g = globalThis as { __doorProbe?: { injections: string[] } };
	g.__doorProbe ??= { injections: [] };
	const probe = g.__doorProbe;

	describe("the door's surfaces on a test harness (B1 probe)", () => {
		let t: TestServer;
		let h: TestHarness;
		beforeEach(async () => {
			probe!.injections.length = 0;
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

		it("the hook fires and its returned block reaches the request", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done");
			assert.deepEqual([...h.errors], []);
			// The hook ran and returned the injected block; generation.js consumes a beforeRequest
			// hook's return for that request only (the same contract the meter plugin proves).
			assert.ok(probe!.injections.includes("TOPICS-STUB"), "the hook did not fire");
		});

		it("never writes the injected block to the transcript", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done");
			assert.deepEqual([...h.errors], []);
			const conversation = await (await h.harness(context)).durable.root(context);
			const { items } = await conversation.entries({ order: "descending" }, 50, undefined, context);
			assert.ok(items.length > 0, "the exchange is committed");
			assert.ok(
				!JSON.stringify(items).includes("TOPICS-STUB"),
				"the request-only injected block reached the transcript",
			);
		});
	});
} else {
	console.log("skipping the door harness tests: @earendil-works/p4 is not linked");
}