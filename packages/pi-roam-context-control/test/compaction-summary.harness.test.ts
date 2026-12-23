// The plugin-on-a-harness suite for the pi-vcc summary route: a threshold compaction with the engine on answers
// with the vendored compile's deterministic summary (no LLM summarization), marks in place do not keep the route
// from answering, a manual compaction with the engine on and no instructions answers too, and with the engine off
// the route falls through to Durable's own summarizer. It loads the real plugin through pi-roam's test harness, so
// it needs `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is
// nothing to resolve it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is
// absent. The type-only imports are erased at runtime, so this file loads without pi-roam either way.
//
// What is NOT pinned here, and why: the ordering's other side — a threshold compaction with FRESH marks, where the
// guard's decline wins and no summary is placed — is not reachable end-to-end in this harness (the same finding
// `guard.harness.test.ts` documents: the scheduler runs the compaction task before the generation's first tool
// round, so a mark newer than the published reading cannot exist when `beforeCompact` runs). The decline's rule and
// the route's rule are pure and pinned by `compaction-guard.test.ts` and `compaction-summary.test.ts`; these tests
// pin the sides that ARE deterministic here: that the route answers with the compile when the decline lets it
// through, and that the engine-off path is byte-identical to today (the LLM summarizer's text lands).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { SUMMARY_PREFIX, SUMMARY_SUFFIX } from "../compaction-guard.ts";
import type { ContextToolsInput } from "../contract.ts";
import { CURATE_APPLY_TOOL, CURATE_VIEW_TOOL } from "../tool-names.ts";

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
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;

	/** The faux summarizer's text, when the LLM route runs: its presence in a placed summary proves the route fell
	 *  through, its absence (with a pi-vcc fingerprint present) proves the route answered. */
	const FAUX_SUMMARY = "a summary of the conversation";

	/** The vendored compile's fingerprint: every non-empty compile output ends with the recall note. */
	const PI_VCC_FINGERPRINT = "vcc_recall";

	describe("the pi-vcc summary route on a test harness", () => {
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
		async function entriesOf(h: TestHarness): Promise<
			readonly { id: number; kind: string; model?: readonly { role: string; content: unknown }[] }[]
		> {
			const conversation = await (await h.harness(context)).durable.root(context);
			const { items } = await conversation.entries({ order: "descending" }, 60, undefined, context);
			return items;
		}

		/** The placed compaction entry, if one landed. */
		async function compactionEntry(h: TestHarness) {
			const entries = await entriesOf(h);
			return entries.find((entry) => entry.kind === "pi.compaction");
		}

		/** A committed heavy entry: `chars` of text, its own timestamp — weight for the harness's own estimate.
		 *  Returns its entry id. */
		async function commitHeavy(h: TestHarness, chars: number, timestamp: number): Promise<number> {
			const conversation = await (await h.harness(context)).durable.root(context);
			const placed = await conversation.submit(
				{
					type: "write",
					entry: {
						kind: "test.heavy",
						model: [
							fauxAssistantMessage([{ type: "text", text: "x".repeat(chars) }], {
								stopReason: "stop",
								timestamp,
							}),
						],
					},
				},
				context,
			);
			await placed.wait(context);
			const entries = await entriesOf(h);
			const heavy = entries.find((entry) => entry.kind === "test.heavy");
			assert.ok(heavy !== undefined, `the heavy entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`);
			return heavy.id;
		}

		/** A committed usage-bearing entry: the harness's `estimateContext` measures it (the faux window is 128_000,
		 *  the reserve 8_192: blocking above 119_808), putting the next prepare in the threshold-compaction zone. */
		async function commitMeasured(h: TestHarness, input: number, timestamp: number): Promise<void> {
			const conversation = await (await h.harness(context)).durable.root(context);
			const placed = await conversation.submit(
				{
					type: "write",
					entry: {
						kind: "test.measured",
						model: [
							{
								role: "assistant",
								content: [{ type: "text", text: "the measured reply" }],
								api: "faux",
								provider: "faux",
								model: "faux-1",
								stopReason: "stop",
								timestamp,
								usage: {
									input,
									output: 0,
									cacheRead: 0,
									cacheWrite: 0,
									totalTokens: input,
									cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
								},
							},
						],
					},
				},
				context,
			);
			await placed.wait(context);
		}

		/** A nearer thing of the kind made in the session's workspace with `input`, held for the session. */
		async function holdNearer(input: ContextToolsInput, name: string): Promise<void> {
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
		}

		/** The placed summary's text between the markers, asserted wrapped: Durable places any summary — the
		 *  route's or its own — in the wrapped shape, so the markers are the shared contract. */
		function wrappedSummary(entry: { model?: readonly { content: unknown }[] } | undefined): string {
			assert.ok(entry !== undefined, "a pi.compaction entry landed");
			const text = textOf(entry.model?.[0]?.content);
			assert.ok(
				text.startsWith(SUMMARY_PREFIX) && text.endsWith(SUMMARY_SUFFIX),
				`the summary is wrapped as Durable places it: ${text.slice(0, 80)}`,
			);
			return text.slice(SUMMARY_PREFIX.length, text.length - SUMMARY_SUFFIX.length);
		}

		/** The assertions for a summary the route answered: the pi-vcc fingerprint inside the wrap, and the faux
		 *  summarizer's text nowhere in it (the LLM route did not run). */
		function assertPiVccSummary(entry: { model?: readonly { content: unknown }[] } | undefined): void {
			const summary = wrappedSummary(entry);
			assert.ok(
				summary.includes(PI_VCC_FINGERPRINT),
				`the summary is the vendored compile's: ${summary.slice(0, 200)}`,
			);
			assert.ok(!summary.includes(FAUX_SUMMARY), `the LLM summarizer did not run: ${summary.slice(0, 200)}`);
		}

		it("answers a threshold compaction with the compile's summary when the engine is on", async () => {
			// Two closed exchanges, then a heavy entry (the cut keeps it as the recent tail — 200k chars clear the
			// keep-recent bound on their own) and a measured entry over the blocking line. The engine thing is held
			// before the run, so the mirror is on when the prepare's threshold compaction reaches `beforeCompact`.
			// One faux answer is queued: the generation's — if the route had fallen through, the summarization
			// would have eaten it and the placed summary would hold the faux text instead.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			assert.equal((await h.ask("go", context)).status, "done");
			h.respond([fauxAssistantMessage([fauxText("again")], { stopReason: "stop", timestamp: 2_000 })]);
			assert.equal((await h.ask("more", context)).status, "done");
			await commitHeavy(h, 200_000, 3_000);
			await holdNearer({ disabled: [], compactionEngine: "pi-vcc" }, "Context control (engine)");
			await commitMeasured(h, 130_000, 4_000);
			h.respond([fauxAssistantMessage([fauxText("kept")], { stopReason: "stop", timestamp: 5_000 })]);
			const third = await h.ask("three", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			assertPiVccSummary(await compactionEntry(h));
		});

		it("answers with marks in place: the decline runs first, finds nothing new, the route answers", async () => {
			// The plan's Review Focus 5, on the reachable side: the decline decision runs before the route, and a
			// spent mark set (marked in a prior run whose reading already carries them) declines nothing — the
			// summary route answers. (The fresh-marks side — the decline winning — is unreachable end-to-end here,
			// see the header.) Two exchanges, the first heavy entry marked out by a curation apply, a second heavy
			// entry as the kept tail (the cut lands on it, so the marked one is in the compile's transcript), the
			// measured entry over the line.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			assert.equal((await h.ask("go", context)).status, "done");
			const heavy = await commitHeavy(h, 200_000, 2_000);
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse", timestamp: 3_000 }),
				fauxAssistantMessage(
					[
						fauxToolCall(CURATE_APPLY_TOOL, {
							edits: [{ old: `## #${heavy} · assistant · keep`, new: `## #${heavy} · assistant · drop` }],
						}),
					],
					{ stopReason: "toolUse", timestamp: 3_500 },
				),
				fauxAssistantMessage([fauxText("marked")], { stopReason: "stop", timestamp: 4_000 }),
			]);
			assert.equal((await h.ask("again", context)).status, "done");
			const applies = h.results().filter((result) => result.tool === CURATE_APPLY_TOOL);
			assert.ok(!applies[0]!.isError, `the apply succeeded: ${applies[0]!.text}`);
			await commitHeavy(h, 200_000, 5_000);
			await holdNearer({ disabled: [], compactionEngine: "pi-vcc" }, "Context control (engine)");
			await commitMeasured(h, 130_000, 6_000);
			h.respond([fauxAssistantMessage([fauxText("kept")], { stopReason: "stop", timestamp: 7_000 })]);
			const third = await h.ask("three", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			assertPiVccSummary(await compactionEntry(h));
		});

		it("answers a manual compaction with the engine on and no instructions", async () => {
			// No LLM call at all: `compact(undefined)` with the engine on answers the route inside the task's
			// select phase, and nothing is queued for the model.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			assert.equal((await h.ask("go", context)).status, "done");
			h.respond([fauxAssistantMessage([fauxText("again")], { stopReason: "stop", timestamp: 2_000 })]);
			assert.equal((await h.ask("more", context)).status, "done");
			await commitHeavy(h, 200_000, 3_000);
			await holdNearer({ disabled: [], compactionEngine: "pi-vcc" }, "Context control (engine)");
			const conversation = await (await h.harness(context)).durable.root(context);
			await conversation.compact(undefined, context);
			await conversation.waitForIdle(context);
			assert.deepEqual([...h.errors], [], "no host errors");
			assertPiVccSummary(await compactionEntry(h));
		});

		it("falls through to Durable's summarizer when the engine is off: a manual compaction lands the LLM text", async () => {
			// The seeded thing's engine default is "off": the route stands down, the task's summarize phase runs,
			// and the placed summary is the faux model's text — today's behavior, byte-identical.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			assert.equal((await h.ask("go", context)).status, "done");
			await commitHeavy(h, 100_000, 2_000);
			const conversation = await (await h.harness(context)).durable.root(context);
			h.respond([fauxAssistantMessage([fauxText(FAUX_SUMMARY)], { stopReason: "stop", timestamp: 3_000 })]);
			await conversation.compact(undefined, context);
			await conversation.waitForIdle(context);
			assert.deepEqual([...h.errors], [], "no host errors");
			const summary = wrappedSummary(await compactionEntry(h));
			assert.ok(
				summary.includes(FAUX_SUMMARY),
				`the LLM summarizer's text landed: ${summary.slice(0, 200)}`,
			);
			assert.ok(!summary.includes(PI_VCC_FINGERPRINT), `the route did not answer: ${summary.slice(0, 200)}`);
		});
	});
} else {
	console.log("skipping the compaction summary harness tests: @earendil-works/pi-roam is not linked");
}