// The plugin-on-a-harness suite: it loads the real plugin through pi-roam's test harness, so it needs
// `@earendil-works/pi-roam` at runtime. pi-roam is not published on npm yet (see the README's development
// note), so on a clean checkout there is nothing to resolve it against: pi-roam is imported dynamically
// and, when it is absent, the suite is skipped instead of the file failing to load. The type-only
// imports are erased at runtime, so this file loads without pi-roam either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let worker: typeof import("@earendil-works/pi-roam/v1/worker") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	worker = await import("@earendil-works/pi-roam/v1/worker");
} catch {
	roam = testing = worker = null;
}

if (roam && testing && worker) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText } = worker;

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

		it("never writes the meter line to the transcript", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done");
			assert.deepEqual([...h.errors], []);
			// The root conversation is the one `ask` submits to (the session's main, as `results()` reads it); its entries
			// are the committed transcript, so a meter line here would mean the hook wrote instead of tail-appending.
			const conversation = await (await h.harness(context)).durable.root(context);
			const { items } = await conversation.entries({ order: "descending" }, 50, undefined, context);
			assert.ok(items.length > 0, "the exchange is committed");
			assert.ok(!JSON.stringify(items).includes("[context]"), "the request-only meter line reached the transcript");
		});
	});
} else {
	console.log("skipping the plugin harness tests: @earendil-works/pi-roam is not linked");
}
