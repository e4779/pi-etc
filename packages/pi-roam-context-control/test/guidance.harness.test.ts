// The plugin-on-a-harness suite for the guidance sections: it loads the real plugin through pi-roam's test harness, so it
// needs `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is nothing to
// resolve it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is absent. The type-only
// imports are erased at runtime, so this file loads without pi-roam either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
// The tool names as pure string data (the same pi-roam-free home `guidance.test.ts` reads): the suite's own names for
// the offered tools, so a drift from the installed names fails these tests.
import { CONTEXT_USAGE_TOOL, CURATE_APPLY_TOOL, CURATE_VIEW_TOOL, PRUNE_TOOL } from "../tool-names.ts";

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

	/** The transcript's committed entries as one JSON string: the sections land in it as `pi.system` entries. */
	async function transcriptText(h: TestHarness): Promise<string> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const { items } = await conversation.entries({ order: "descending" }, 100, undefined, context);
		assert.ok(items.length > 0, "the exchange is committed");
		return JSON.stringify(items);
	}

	const ok = () => fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" });

	/** The agent's offered tools, by name, as the model would see them (as `mark.harness.test.ts` reads them). */
	async function toolNames(h: TestHarness): Promise<string[]> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const agent = await conversation.agent(context);
		return agent.tools.map((tool) => tool.name);
	}

	/** The usage tool's answers in the latest request, in order. */
	function usageAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === CONTEXT_USAGE_TOOL);
	}

	/**
	 * Makes a thing of the kind in the session's workspace with `input` and waits until the worker holds it (as
	 * `mark.harness.test.ts` does): the nearest held thing decides, so its threshold and switches are what the
	 * sections and tools read.
	 */
	async function makeHeldThing(
		t: TestServer,
		h: TestHarness,
		name: string,
		input: { disabled: ("prune" | "curate" | "manage")[]; meterThreshold?: number },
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
			assert.ok(text.includes("curate_view"), `the curation paragraph is there`);
			assert.ok(text.includes("prune"), `the prune paragraph is there`);
			// The usage bullet rides with the tool: `context_usage` is offered by default, so the pedagogy names it.
			assert.ok(
				text.includes("call `context_usage`"),
				`the usage bullet is there while the tool is offered`,
			);
		});

		it("offers context_usage, the curate tools and prune below the threshold", async () => {
			// The seeded thing is held with Use and usage is zero (nothing read yet): all the tools are offered —
			// the threshold gates the usage line's rendering, never the tools' availability.
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(names.includes(CONTEXT_USAGE_TOOL), `the usage tool is offered; tools: ${names.join(", ")}`);
			assert.ok(names.includes(CURATE_VIEW_TOOL), `curate_view is offered; tools: ${names.join(", ")}`);
			assert.ok(names.includes(CURATE_APPLY_TOOL), `curate_apply is offered; tools: ${names.join(", ")}`);
			assert.ok(names.includes(PRUNE_TOOL), `the prune tool is offered; tools: ${names.join(", ")}`);
		});

		it("answers context_usage with the numbers", async () => {
			h.respond([
				fauxAssistantMessage([fauxToolCall(CONTEXT_USAGE_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = usageAnswers(h);
			assert.equal(answers.length, 1, `the usage tool answered once; results: ${JSON.stringify(h.results())}`);
			assert.ok(!answers[0]!.isError, `the call succeeded: ${answers[0]!.text}`);
			// The plan's structured-output facts (threshold 0.65, lineShown false, projectedOut 0, tokens null) are
			// asserted through the text: pi-roam drops a model-issued call's structuredOutput before the model sees it
			// ("the model never sees structured output"), so the harness has no other observation channel — and the
			// text carries the same numbers. Schema conformance of the structured output is the typecheck's job.
			// No reading yet: the first ask's request hook published `undefined` (nothing committed to read), and the
			// `afterResponse` handler publishes only final answers, not the tool-call reply that produced this very
			// call — so the answer says usage is unknown, with the threshold and the line's state beside it.
			assert.ok(answers[0]!.text.includes("usage unknown"), `no reading yet: ${answers[0]!.text}`);
			// Word-boundary regex: "0 projected out" is a substring of "10 projected out" (and any bigger count),
			// so `includes` would pass on a wrong count.
			assert.ok(
				/\b0 projected out\b/.test(answers[0]!.text),
				`nothing projected: ${answers[0]!.text}`,
			);
			assert.ok(
				answers[0]!.text.includes("usage line not shown"),
				`the line is not shown below the threshold: ${answers[0]!.text}`,
			);
			assert.ok(answers[0]!.text.includes("threshold 65%"), `the threshold is named: ${answers[0]!.text}`);
		});

		it("drops the prune paragraph when the prune switch is off", async () => {
			// A nearer thing of the kind, made in the session's workspace with the prune switch off: the pedagogy
			// adapts to the tools actually offered (version 7 kept the `prune` switch; the retired switches no longer
			// gate, so this is the switch the pedagogy still follows).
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
			h.respond([ok()]);
			const result = await h.ask("hi", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const text = await transcriptText(h);
			assert.ok(text.includes("Context control (this plugin)"), `the pedagogy section is there`);
			assert.ok(!text.includes("hands the run to a fresh context"), `the prune paragraph is gone`);
			assert.ok(
				text.includes("open the curation view"),
				`the curation paragraph stays while the curate tools are offered`,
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
				text.includes("[context-control]") && text.includes("% full"),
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
				shown !== undefined && shown.includes("% full"),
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
	console.log("skipping the guidance harness tests: @earendil-works/pi-roam is not linked");
}
