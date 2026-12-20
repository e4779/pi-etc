// The plugin-on-a-harness suite for the guidance sections: it loads the real plugin through p4's test harness, so it
// needs `@earendil-works/p4` at runtime (see the README's development note); on a clean checkout there is nothing to
// resolve it against, so p4 is imported dynamically and the suite skips itself when p4 is absent. The type-only
// imports are erased at runtime, so this file loads without p4 either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ThingId } from "@earendil-works/p4/v1";
import type { TestHarness, TestServer } from "@earendil-works/p4/v1/testing";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let p4: typeof import("@earendil-works/p4/v1") | null = null;
let testing: typeof import("@earendil-works/p4/v1/testing") | null = null;
let worker: typeof import("@earendil-works/p4/v1/worker") | null = null;
let serverApi: typeof import("@earendil-works/p4/v1/server") | null = null;
let contract: typeof import("../contract.ts") | null = null;
try {
	p4 = await import("@earendil-works/p4/v1");
	testing = await import("@earendil-works/p4/v1/testing");
	worker = await import("@earendil-works/p4/v1/worker");
	serverApi = await import("@earendil-works/p4/v1/server");
	contract = await import("../contract.ts");
} catch {
	p4 = testing = worker = serverApi = contract = null;
}

if (p4 && testing && worker && serverApi && contract) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = p4;
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText } = worker;
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;

	/** The transcript's committed entries as one JSON string: the sections land in it as `pi.system` entries. */
	async function transcriptText(h: TestHarness): Promise<string> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const { items } = await conversation.entries({ order: "descending" }, 100, undefined, context);
		assert.ok(items.length > 0, "the exchange is committed");
		return JSON.stringify(items);
	}

	const ok = () => fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" });

	/**
	 * Makes a thing of the kind in the session's workspace with `input` and waits until the worker holds it (as
	 * `mark.harness.test.ts` does): the nearest held thing decides, so its threshold and switches are what the
	 * sections and tools read.
	 */
	async function makeHeldThing(
		t: TestServer,
		h: TestHarness,
		name: string,
		input: { disabled: ("prune" | "mark" | "manage")[]; meterThreshold?: number },
	): Promise<ThingId> {
		const by = await owner(t, context);
		const thing = await t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const made = await makeThing(
				things,
				ContextToolsKind,
				{
					workspace: h.workspace,
					name,
					input,
					by: { kind: "person", person: by.person },
				},
				ctx,
			);
			return made.thing;
		}, context);
		await h.held(thing, () => true, context);
		await (await h.harness(context)).ready(context);
		return thing;
	}

	/**
	 * Calls `setMeterThreshold` on the thing from the server root: the session agent's hold is granted the use and
	 * read ticks, not the edit tick, so the method is not on its reference — the call goes the way `kindServer`'
	 * own `holding` does, server code holding the thing's reference by params.
	 */
	async function setThreshold(t: TestServer, h: TestHarness, thing: ThingId, threshold: number): Promise<void> {
		await t.host.root(async (ctx) => {
			const ref = await ctx.get(ContextToolsKind.contract, { workspace: h.workspace, thing });
			const set = ref.setMeterThreshold;
			assert.ok(set !== undefined, `the server-held reference gives setMeterThreshold`);
			await set({ threshold }, ctx);
		}, context);
	}

	describe("the guidance sections on a test harness", () => {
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

		it("teaches the plugin in the system prompt", async () => {
			h.respond([ok()]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], []);
			const text = await transcriptText(h);
			assert.ok(text.includes("Context control (this plugin)"), `the pedagogy section is there`);
			assert.ok(text.includes("mark"), `the mark paragraph is there`);
			assert.ok(text.includes("prune"), `the prune paragraph is there`);
			// `context_usage` is Task 4's tool: until it is offered, the switch-adapted pedagogy does not name it.
		});

		it("drops the mark paragraph when the mark switch is off", async () => {
			// A nearer thing of the kind, made in the session's workspace with the mark switch off (as
			// `mark.harness.test.ts` does): the pedagogy adapts to the tools actually offered.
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
			h.respond([ok()]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const text = await transcriptText(h);
			assert.ok(text.includes("Context control (this plugin)"), `the pedagogy section is there`);
			assert.ok(!text.includes("projects marked entries"), `the mark paragraph is gone`);
			assert.ok(
				text.includes("hands the run to a fresh context"),
				`the prune paragraph stays while its switch is on`,
			);
		});

		it("shows no usage line below the threshold", async () => {
			h.respond([ok()]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const text = await transcriptText(h);
			assert.ok(text.includes("context-control"), `the pedagogy section is there`);
			assert.ok(!text.includes("context-control-usage"), `no usage section below the threshold`);
		});

		it("shows the usage section above the threshold", async () => {
			// The faux provider stamps each reply with the request's real computed usage (about 1.5% of the 128k
			// test window), not a factory-stampable number — so the test drives the other axis: a thing with a low
			// threshold (0.2%) the real reading crosses. The three-ask sequence is the plan's pinned expectation
			// for the prepare-phase lag (sections render before the request hooks publish: the section shows the
			// previous request's published reading; the transcript holds every ask's system entry, so the sequence
			// covers either lag).
			await makeHeldThing(t, h, "Context control (low threshold)", { disabled: [], meterThreshold: 0.002 });
			h.respond([ok(), ok(), ok()]);
			await h.ask("one", context);
			await h.ask("two", context);
			await h.ask("three", context);
			const text = await transcriptText(h);
			assert.ok(
				text.includes("[context-control] usage at"),
				`the advisory is in the transcript; pedagogy present: ${text.includes("Context control")}`,
			);
			assert.ok(
				text.includes("context-control-usage"),
				`the usage section's own key is in the transcript`,
			);
		});

		it("takes a threshold change into effect: setMeterThreshold re-gives the part (againWhen)", async () => {
			// The carry-forward pin: a threshold change must take effect — a behaviour pin of the use-part's
			// reactivity via againWhen, not an assumption. A thing of its own with a high threshold (the nearest
			// held thing decides); the real reading (about 1.5%) stays put while the threshold moves, so what the
			// sections show is the threshold's doing alone.
			const thing = await makeHeldThing(t, h, "Context control (threshold test)", {
				disabled: [],
				meterThreshold: 0.99,
			});
			h.respond([ok(), ok(), ok(), ok(), ok(), ok()]);
			await h.ask("one", context);
			await h.ask("two", context);
			// The reading is below the set 99%: no usage section, whatever the prepare-phase lag.
			assert.ok(
				!(await h.sections()).has("context-control-usage"),
				`no advisory below the set threshold; sections: ${[...(await h.sections()).keys()].join(", ")}`,
			);

			// The threshold drops to 0.2%: the part re-gives (againWhen follows meterThreshold), the state's
			// threshold moves, and the next requests' sections show the advisory the reading satisfies. Two asks
			// cover the prepare-phase lag (the section shows the previous request's published reading).
			await setThreshold(t, h, thing, 0.002);
			await h.ask("three", context);
			await h.ask("four", context);
			const shown = (await h.sections()).get("context-control-usage");
			assert.ok(
				shown !== undefined && shown.includes("usage at"),
				`the advisory appears after the threshold drops; section: ${shown}`,
			);

			// And back above the reading (99%): the advisory disappears from the latest request's sections.
			await setThreshold(t, h, thing, 0.99);
			await h.ask("five", context);
			await h.ask("six", context);
			assert.ok(
				!(await h.sections()).has("context-control-usage"),
				`the advisory disappears after the threshold rises; sections: ${[...(await h.sections()).keys()].join(", ")}`,
			);
		});
	});
} else {
	console.log("skipping the guidance harness tests: @earendil-works/p4 is not linked");
}