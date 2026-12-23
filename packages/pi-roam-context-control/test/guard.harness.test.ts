// The plugin-on-a-harness suite for the compaction guard: the never-decline wiring (a manual compaction proceeds
// with marks in place) and the guard's conservatism (a threshold compaction proceeds when the marks are not new
// against the reading — the marks a prior run's requests already projected are not "new marks"). It loads the real
// plugin through pi-roam's test harness, so it needs `@earendil-works/pi-roam` at runtime (see the README's development
// note); on a clean checkout there is nothing to resolve it against, so pi-roam is imported dynamically and the suite
// skips itself when pi-roam is absent. The type-only imports are erased at runtime, so this file loads without pi-roam either
// way.
//
// The arithmetic and the once-per-version rule are pinned by the unit suite (`compaction-guard.test.ts`), and
// the decline and visibility lines' wording by the pi-roam-free unit suite (`visibility.test.ts`); the layout suite
// pins none of them. The decline itself — `beforeCompact` running after a mark newer
// than the published reading — is NOT reachable end-to-end here, and this suite says so instead of faking one:
// with the spec's stamping (the `afterResponse` reading carries the version its request projected with), the
// reading after any run that marked always carries a stamp at or above the marks' — the only window where a mark
// is newer than the reading is mid-run, where a background compaction's `beforeCompact` races the curation
// commit's execution. The harness's scheduler consistently runs the compaction task before the generation's first tool
// round (probed 4/4), and the blocking path runs `beforeCompact` before any request hook, before a mark of the run
// can exist; a background compaction's summarization additionally races the generation's requests on the shared
// faux provider. The decline is therefore pinned at the unit level, and these tests pin the sides that ARE
// deterministic here: that the guard does not decline over-deeply (the compaction proceeds when the marks are
// spent) and that it never declines what a person asked for. Both scenarios also assert the decline line never
// reaches the model: a spy plugin installed after the plugin under test records the message list every request
// actually carries (the pattern of `projection.harness.test.ts`), and no recorded message holds the decline line.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { CURATE_APPLY_TOOL, CURATE_VIEW_TOOL } from "../tool-names.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The spy plugin's manifest: a name of its own, no kind, nothing served — the worker facet alone is enough. */
const SPY_MANIFEST = JSON.stringify(
	{
		$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
		name: "test.guard-spy",
		version: "0.0.0",
		title: "Guard spy",
		description:
			"Test-only plugin: records the message list every beforeRequest hook chain hands it, so the guard tests read what the model would receive.",
	},
	undefined,
	"\t",
);

/** The spy plugin's worker facet: records every request's messages (last in the chain, so after every other hook's
 *  replacement) and replaces nothing. The "zz-" folder prefix keeps it after "pi-roam-context-control" in the
 *  extension order, so a request-only line (decline, visibility, meter) lands before it records. */
const SPY_WORKER = `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const spyPlugin = plugin("test.guard-spy");

export default defineFacet((_host, self) => {
\tself.contribute(HarnessPlugins, [
\t\tdefineExtension({
\t\t\tname: spyPlugin.id("request-log"),
\t\t\thooks: [
\t\t\t\thook(GenerationTask, {
\t\t\t\t\tbeforeRequest: async (request) => {
\t\t\t\t\t\tconst holder = globalThis as { __guardSpy?: unknown[][] };
\t\t\t\t\t\t(holder.__guardSpy ??= []).push(request.messages);
\t\t\t\t\t\treturn undefined;
\t\t\t\t\t},
\t\t\t\t}),
\t\t\t],
\t\t}),
\t]);
});
`;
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
	const { TEST_MODEL_PROVIDER, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;

	/** The decline line's pinned opening — asserted absent: these choreographies never decline. */
	const DECLINE_OPEN = "[context-control] a threshold compaction was declined:";

	/** One recorded request message as the spy saw it: its role and its text (content parts joined). */
	interface Seen {
		readonly role: string;
		readonly text: string;
	}

	/** The spy's recorded requests as `{role, text}`, the last one last. */
	function seen(): Seen[][] {
		const holder = globalThis as {
			__guardSpy?: readonly { readonly role: string; readonly content?: unknown }[][];
		};
		const requests = holder.__guardSpy ?? [];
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

	/** The assertion the DECLINE_OPEN comment promises: no message of any recorded request holds the decline line. */
	function assertNoDeclineLine(): void {
		const requests = seen();
		assert.ok(requests.length > 0, "the spy saw requests");
		const carriers = requests
			.flat()
			.filter((message) => message.text.includes(DECLINE_OPEN))
			.map((message) => `${message.role}: ${message.text}`);
		assert.deepEqual(carriers, [], `no recorded request carries the decline line; carriers: ${carriers.join(" | ")}`);
	}

	/** The conversation's entries, newest first. */
	async function entriesOf(h: TestHarness): Promise<readonly { id: number; kind: string }[]> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const { items } = await conversation.entries({ order: "descending" }, 60, undefined, context);
		return items;
	}

	/** A committed heavy assistant entry: `chars` of text, its own timestamp — weight for the harness's own estimate
	 *  without touching the measured usage line. Returns its entry id.
	 *
	 *  The message carries an all-zero `usage`: the harness's `estimateContext` calls `calculateContextTokens` on
	 *  every assistant message it scans, so a committed assistant entry without a `usage` field would fault the
	 *  prepare; zero keeps it unmeasured (the estimate counts its text) and the meter rejects the reading
	 *  (`tokens <= 0`). Production replies always carry usage — this is a test-commit shape only. */
	async function commitHeavy(h: TestHarness, chars: number, timestamp: number): Promise<number> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const placed = await conversation.submit(
			{
				type: "write",
				entry: {
					kind: "test.heavy",
					model: [
						// `fauxAssistantMessage` carries the full assistant shape with the default all-zero usage —
						// the estimate predicate skips it (`tokens <= 0`), so the entry stays unmeasured.
						fauxAssistantMessage([{ type: "text", text: "x".repeat(chars) }], { stopReason: "stop", timestamp }),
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

	describe("the compaction guard on a test harness", () => {
		let t: TestServer;
		let h: TestHarness;
		let spyRoot: string;
		before(async () => {
			// The "zz-" prefix keeps the folder after "pi-roam-context-control" in the extension order (see above).
			spyRoot = await mkdtemp(join(tmpdir(), "zz-guard-spy-"));
			await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
			await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
		});
		after(async () => {
			await rm(spyRoot, { recursive: true, force: true });
		});
		beforeEach(async () => {
			t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
			h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
			const holder = globalThis as { __guardSpy?: unknown };
			delete holder.__guardSpy;
		});
		afterEach(async () => {
			try {
				await h?.close(context);
			} finally {
				await t?.close(context);
			}
		});

		it("proceeds with a threshold compaction when the marks are spent: the reading already carries them", async () => {
			// The marks of a prior run are not new against its reading: the run's final answer published the
			// version its last request projected with — the version that applied the marks — so a later threshold
			// compaction finds nothing new to weigh and proceeds. The choreography: a closed exchange; a heavy
			// entry committed after it (the cut needs compactable entries before it, so heavy is never the oldest);
			// run 2 marks the heavy entry (its reading then carries the mark's version); a committed usage-bearing
			// entry puts run 3's prepare in the blocking zone (the faux window is 128_000, the reserve 8_192:
			// blocking above 119_808); the blocking compaction runs while the generation waits, the guard declines
			// nothing, the summary places.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const heavy = await commitHeavy(h, 200_000, 2_000);

			// Run 2: the prepare sees the first reading plus the heavy entry — below the background zone, no
			// compaction — and the model curates the heavy entry out: the view, then one keep→drop edit over its
			// block (the view and the apply ride one request, the document is the view-time snapshot).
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
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			const applies = h.results().filter((result) => result.tool === CURATE_APPLY_TOOL);
			assert.ok(!applies[0]!.isError, `the apply succeeded: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, new RegExp(`marked #${heavy}\\b`), `the commit is named: ${applies[0]!.text}`);
			assert.ok(
				applies[0]!.text.includes("Discard set: 1 entry in 1 group"),
				`the heavy entry is one group: ${applies[0]!.text}`,
			);
			assert.ok(
				!(await entriesOf(h)).some((entry) => entry.kind === "pi.compaction"),
				`no compaction yet; kinds: ${(await entriesOf(h)).map((e) => e.kind).join(", ")}`,
			);

			// The estimate raiser: a committed reply carrying the usage — the harness's own `estimateContext`
			// measures it (130k, above the blocking threshold) without any reading being faked. The marked heavy
			// entry is projected out of run 3's requests, so the measured reply stays small: the estimate is high
			// because of the committed usage, not because of unprojected marks.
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
								timestamp: 5_000,
								usage: {
									input: 130_000,
									output: 0,
									cacheRead: 0,
									cacheWrite: 0,
									totalTokens: 130_000,
									cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
								},
							},
						],
					},
				},
				context,
			);
			await placed.wait(context);

			// Two answers: the blocking compaction's summarization shifts the first, the generation's request the
			// second — both draw from the one faux queue, in order.
			h.respond([
				fauxAssistantMessage([fauxText("a summary of the conversation")], {
					stopReason: "stop",
					timestamp: 6_000,
				}),
				fauxAssistantMessage([fauxText("kept")], { stopReason: "stop", timestamp: 7_000 }),
			]);
			const third = await h.ask("three", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const entries = await entriesOf(h);
			assert.ok(
				entries.some((entry) => entry.kind === "pi.compaction"),
				`the spent marks declined nothing: the compaction proceeded; kinds: ${entries.map((e) => e.kind).join(", ")}`,
			);
			assertNoDeclineLine();
		});

		it("never declines a manual compaction: it proceeds with marks in place", async () => {
			// A closed exchange, a heavy entry committed after it, a run that marks it and a published reading,
			// then a manual compaction through the conversation API: the guard's reason rule holds — `manual` (a
			// person asked) never declines, the compaction proceeds and a `pi.compaction` entry lands. (`overflow`
			// is not triggerable in the harness — the faux provider never refuses a request — and is pinned by the
			// unit suite instead.)
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 1_000 })]);
			const first = await h.ask("go", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const heavy = await commitHeavy(h, 100_000, 2_000);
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
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 4_000 }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			const applies = h.results().filter((result) => result.tool === CURATE_APPLY_TOOL);
			assert.ok(!applies[0]!.isError, `the apply succeeded: ${applies[0]!.text}`);

			const conversation = await (await h.harness(context)).durable.root(context);
			// A text-only script for the summarization request, whichever path it takes.
			h.respond([
				fauxAssistantMessage([fauxText("a summary of the conversation")], {
					stopReason: "stop",
					timestamp: 5_000,
				}),
			]);
			await conversation.compact("a test compaction", context);
			await conversation.waitForIdle(context);
			const entries = await entriesOf(h);
			assert.ok(
				entries.some((entry) => entry.kind === "pi.compaction"),
				`the manual compaction proceeded; kinds: ${entries.map((e) => e.kind).join(", ")}`,
			);
			assertNoDeclineLine();
		});
	});
} else {
	console.log("skipping the guard harness tests: @earendil-works/pi-roam is not linked");
}