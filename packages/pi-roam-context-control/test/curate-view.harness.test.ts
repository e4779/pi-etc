// The plugin-on-a-harness suite for the curate_view tool — the curation document's door. It loads the real plugin
// through pi-roam's test harness, so it needs `@earendil-works/pi-roam` at runtime (see the README's development
// note); on a clean checkout there is nothing to resolve it against, so pi-roam is imported dynamically and the
// suite skips itself when pi-roam is absent. The type-only imports are erased at runtime, so this file loads without
// pi-roam either way. Run with node, not bun (bun's node:module lacks findPackageJSON): see the README's command.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { CURATION_DOC_NAME_PREFIX, renderCurateDoc, reservedCurationName } from "../curate-doc.ts";
import { CURATE_VIEW_TOOL } from "../tool-names.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let worker: typeof import("@earendil-works/pi-roam/v1/worker") | null = null;
let curateTool: typeof import("../curate-tool.ts") | null = null;
let marksStore: typeof import("../marks.ts") | null = null;
let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	worker = await import("@earendil-works/pi-roam/v1/worker");
	curateTool = await import("../curate-tool.ts");
	marksStore = await import("../marks.ts");
} catch {
	roam = testing = worker = curateTool = marksStore = null;
}

if (roam && testing && worker && curateTool && marksStore) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;

	/** The curate_view tool's answers in the latest request, in order. */
	function viewAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === CURATE_VIEW_TOOL);
	}

	/** A user message long enough that the canonical preview (80 characters, cut with an ellipsis) cannot carry
	 *  its tail: the expand test asserts the tail only the full body shows. */
	const LONG_TEXT = `first line of the long user message\n${"padding words ".repeat(12)}ZZTAILZZ last line`;
	const TAIL = "ZZTAILZZ last line";

	describe("the curate_view tool on a test harness", () => {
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

		it("names the document with the reserved prefix and the conversation id", () => {
			assert.equal(CURATION_DOC_NAME_PREFIX, "Context control — curation view");
			assert.equal(reservedCurationName(42), "Context control — curation view 42");
			assert.equal(reservedCurationName("conv-1"), "Context control — curation view conv-1");
		});

		it("answers a cold conversation the fail-open text, not an error", async () => {
			// No layout yet (no request ran through the projection hook): the tool answers the fail-open text and
			// makes no document — and it never reaches the document, so the call context is never touched.
			const tool = curateTool.curateViewTool({
				layouts: new Map(),
				marks: marksStore.createMarksStore(),
				documents: new Map(),
				revisions: new Map(),
				retained: new Map(),
				here: undefined as never,
			});
			const answer = (await tool.execute(
				{},
				{ conversationId: 4242 } as never,
				new Proxy(
					{},
					{
						get() {
							throw new Error("the cold path must not touch the context");
						},
					},
				) as never,
			)) as { readonly output?: readonly { readonly text?: string }[]; readonly structuredOutput?: { readonly document?: unknown } };
			const text = answer.output?.[0]?.text ?? "";
			assert.match(text, /no layout yet/, `the fail-open text: ${text}`);
			assert.equal(answer.structuredOutput?.document, null, "no document was made");
		});

		it("answers the document's text after a request ran through the projection hook", async () => {
			await (await h.harness(context)).ready(context);
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = viewAnswers(h);
			assert.equal(answers.length, 1, `the view answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!answers[0]!.isError, `the call succeeded: ${answers[0]!.text}`);
			// The authoritative progress line rides above the cut: the model's own count double-counts.
			assert.match(answers[0]!.text, /^\[curation\] reworded \d+\/\d+ blocks · (first unreworded assistant block #\d+(?:–#\d+)?|no unreworded assistant blocks)$/m, `the progress line: ${answers[0]!.text}`);
			// The canonical render: one block per group — the anchor header, the advisory preview and weight lines.
			assert.match(answers[0]!.text, /^## #\d+(?:–#\d+)? · (?:user|assistant\+results|assistant|system|tool-results) · \w+/m, `the group headers: ${answers[0]!.text}`);
			assert.match(answers[0]!.text, /^> ≈/m, `the weight lines: ${answers[0]!.text}`);
			// The user group of the ask is among them.
			assert.match(answers[0]!.text, /· user · /, `the user group is listed: ${answers[0]!.text}`);
		});

		it("heals the document on the next view: the layout grew between the rounds, the second view answers the fresh canonical", async () => {
			await (await h.harness(context)).ready(context);
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const answers = viewAnswers(h);
			assert.equal(answers.length, 2, `both views answered: ${JSON.stringify(h.results())}`);
			assert.ok(!answers[0]!.isError, `the first view succeeded: ${answers[0]!.text}`);
			assert.ok(!answers[1]!.isError, `the second view succeeded: ${answers[1]!.text}`);
			// The second view found the document (the facet's map) and healed it: the layout grew between the two
			// rounds (the first view's own tool call and result), the document still equalled the revision (no model
			// or person edit in flight), so the canonical was regenerated from the current layout and applied —
			// the answered text is the fresh canonical, not the view-time snapshot.
			assert.notEqual(answers[0]!.text, answers[1]!.text, `the second view answers the healed canonical: ${answers[1]!.text}`);
			assert.match(
				answers[1]!.text,
				/· assistant\+results · /,
				`the grown layout's group is in the healed document: ${answers[1]!.text}`,
			);
			// The earlier blocks survive the heal: the ask's user group is still there, with its header.
			assert.match(answers[0]!.text, /· user · /, `the first view carried the user group: ${answers[0]!.text}`);
			assert.match(answers[1]!.text, /· user · /, `the healed document carries it too: ${answers[1]!.text}`);
		});

		it("the next view heals a stale document: a fresh request's layout lands and the stale protected status is gone", async () => {
			await (await h.harness(context)).ready(context);
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const first = await h.ask("first question", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
			const firsts = viewAnswers(h);
			assert.equal(firsts.length, 1, `the first view answered: ${JSON.stringify(h.results())}`);
			assert.ok(!firsts[0]!.isError, `the first view succeeded: ${firsts[0]!.text}`);
			// The first ask's trailing user group renders protected — the trailing group is the projection's
			// own rule, and protection is positional: it moves with every request.
			const stale = /^## #(\d+) · user · protected$/m.exec(firsts[0]!.text);
			assert.ok(stale !== null, `the trailing user group renders protected: ${firsts[0]!.text}`);
			// A fresh request advances the layout: the old trailing group is no longer trailing (the new ask's
			// user message is), so the canonical would render it keep — but the document still says protected.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const second = await h.ask("second question", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			const answers = viewAnswers(h);
			assert.equal(answers.length, 2, `both views answered: ${JSON.stringify(h.results())}`);
			const healed = answers[1]!;
			assert.ok(!healed.isError, `the healed view succeeded: ${healed.text}`);
			// The stale protected status is gone: the old trailing group renders keep in the healed canonical…
			// (header lines only — a later block's preview quotes the old document's text verbatim).
			assert.ok(
				!new RegExp(`^## #${stale![1]} · user · protected$`, "m").test(healed.text),
				`the stale protected status is gone: ${healed.text}`,
			);
			assert.ok(
				new RegExp(`^## #${stale![1]} · user · keep$`, "m").test(healed.text),
				`the old trailing group renders keep now: ${healed.text}`,
			);
			// …and the fresh trailing user group carries the protected token.
			assert.match(
				healed.text,
				/^## #\d+ · user · protected$/m,
				`the fresh trailing user group is protected: ${healed.text}`,
			);
		});

		it("expands the named block's body from the retained messages", async () => {
			await (await h.harness(context)).ready(context);
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			let result = await h.ask(LONG_TEXT, context);
			assert.equal(result.status, "done", `the first run settled: ${JSON.stringify(result)}`);
			const first = viewAnswers(h);
			assert.equal(first.length, 1);
			assert.ok(!first[0]!.isError, `the first view succeeded: ${first[0]!.text}`);
			// The canonical preview cuts at 80 characters with an ellipsis: the tail is not in the answer yet.
			assert.ok(!first[0]!.text.includes(TAIL), `the preview cuts the long message: ${first[0]!.text}`);
			assert.match(first[0]!.text, /…/, `the preview carries the ellipsis: ${first[0]!.text}`);
			// The user group's own entry id, from the answer's header line.
			const userLine = /^## #(\d+)(?:–#\d+)? · user · /m.exec(first[0]!.text);
			assert.ok(userLine !== null, `the user group is listed: ${first[0]!.text}`);
			const entry = Number(userLine![1]);
			// The second view expands that block: the answer carries the full retained text, tail and all.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, { expand: { from: entry, to: entry } })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			result = await h.ask("expand now", context);
			assert.equal(result.status, "done", `the second run settled: ${JSON.stringify(result)}`);
			const all = viewAnswers(h);
			const second = all[all.length - 1]!;
			assert.ok(!second.isError, `the expand view succeeded: ${second.text}`);
			assert.ok(second.text.includes(TAIL), `the expanded body carries the full text: ${second.text}`);
			// The expanded body keeps the block's header and weight line: the document still parses.
			assert.match(second.text, new RegExp(`^## #${entry}(?:–#\\d+)? · user · `, "m"), `the header stays: ${second.text}`);
			assert.match(second.text, /^> ≈/m, `the weight line stays: ${second.text}`);
		});
	});

	// The cached path's failure classification, without a harness: the reopen is injected, and the read path runs on
	// a reference of the test's own — so no live context is needed, and the guarded one proves none was touched.
	describe("the curate_view cached path's failure classification", () => {
		/** A layout the cached path never reads: enough for the type, unused at runtime on these paths. */
		const layout = { asOf: 1, groups: [], measured: {} } as never;

		function guardedCtx() {
			return new Proxy(
				{},
				{
					get() {
						throw new Error("the guarded context must not be touched");
					},
				},
			) as never;
		}

		it("names the document read tool for the past-the-cut read", () => {
			const tool = curateTool.curateViewTool({
				layouts: new Map(),
				marks: marksStore.createMarksStore(),
				documents: new Map(),
				revisions: new Map(),
				retained: new Map(),
				here: undefined as never,
			});
			const description = (tool as { readonly description?: string }).description ?? "";
			assert.match(description, /pi__markdown_documents__document__read/, `the description names the read tool: ${description}`);
			assert.match(description, /answers only those blocks/, `the description promises the expanded answer: ${description}`);
		});

		it("expands a block past the 8k cut: the answer is the named block alone", async () => {
			const conversationId = 4242 as never;
			// 80 groups of ~150 chars: the document runs past the answer's 8k cut, so the last block
			// would be hidden behind the head if the answer carried the whole document.
			const groups = Array.from({ length: 80 }, (_, i) => ({
				entries: [i + 1],
				roles: "user" as const,
				estTokens: 100,
				preview: i === 79 ? "first line of the long user message padding words padding words padding words …" : `filler group ${i} ${"padding ".repeat(12)}`,
			}));
			const layout = { asOf: 80, groups, measured: {} } as never;
			const messages = groups.map((group, i) =>
				i === 79 ? { role: "user", content: LONG_TEXT } : { role: "user", content: `filler message ${group.entries[0]} ${"words ".repeat(6)}` },
			) as never;
			const initial = renderCurateDoc(layout as never, new Set(), []);
			assert.ok(initial.length > 8000, `the fixture document runs past the cut: ${initial.length}`);
			let text = initial;
			const ref = {
				readText: async () => ({ markdown: text }),
				edit: async ({ edits }: { edits: readonly { old: string; new: string }[] }) => {
					for (const edit of edits) {
						assert.equal(text.split(edit.old).length - 1, 1, "each expand edit occurs exactly once");
						text = text.replace(edit.old, edit.new);
					}
					return {};
				},
				writeText: async ({ markdown }: { markdown: string }) => {
					text = markdown;
					return {};
				},
			};
			const deps = {
				layouts: new Map([[conversationId, layout]]),
				marks: marksStore.createMarksStore(),
				documents: new Map([[conversationId, { id: 77 as never, ref: ref as never }]]),
				revisions: new Map([[conversationId, initial]]),
				retained: new Map([[conversationId, messages]]),
				here: undefined as never,
				reopen: async () => ref as never,
			};
			const answer = await curateTool.viewOf(guardedCtx(), conversationId, layout, deps, { from: 80, to: 80 });
			assert.ok(answer.text.includes(TAIL), `the expanded block carries the tail: ${answer.text}`);
			assert.ok(!answer.text.includes("## #1 ·"), `the answer starts at the named block, not the head: ${answer.text.slice(0, 80)}`);
			assert.ok(answer.text.startsWith("## #80 ·"), `the slice is the named block alone: ${answer.text.slice(0, 80)}`);
			assert.ok(text.includes(TAIL), "the expansion persisted into the document");
		});

		it("errors the tool on a transient read failure, never full-writing over the document", async () => {
			const conversationId = 4242 as never;
			const transient = new Error("transient read failure");
			let writes = 0;
			const ref = {
				readText: async () => {
					throw transient;
				},
				edit: async () => {
					throw new Error("the edit must not run");
				},
				writeText: async () => {
					writes += 1;
					throw new Error("the full write must not run");
				},
			};
			const documents = new Map([[conversationId, { id: 77 as never, ref: ref as never }]]);
			const deps = {
				layouts: new Map([[conversationId, layout]]),
				marks: marksStore.createMarksStore(),
				documents,
				revisions: new Map(),
				retained: new Map(),
				here: undefined as never,
				reopen: async () => ref as never,
			};
			await assert.rejects(
				() => curateTool.viewOf(guardedCtx(), conversationId, layout, deps, undefined),
				/transient read failure/,
				"the transient failure propagates as the tool's error, not a miss",
			);
			assert.equal(writes, 0, "no full write ran over the document");
			assert.ok(documents.has(conversationId), "the cached entry survives the failure");
		});

		it("falls through to locate-or-make only on the missing-id signal", async () => {
			const conversationId = 4242 as never;
			const documents = new Map([[conversationId, { id: 77 as never, ref: {} as never }]]);
			const deps = {
				layouts: new Map([[conversationId, layout]]),
				marks: marksStore.createMarksStore(),
				documents,
				revisions: new Map(),
				retained: new Map(),
				here: undefined as never,
				reopen: async () => undefined,
			};
			// The miss drops the stale entry and falls through to locate-or-make: the name lookup fails open
			// (findByName swallows any failure, the guarded context's included), so the next step is the make —
			// with no session objects here, its own failure is the proof the fall-through ran, and it ran past
			// the cached entry, never over it.
			await assert.rejects(
				() => curateTool.viewOf(guardedCtx(), conversationId, layout, deps, undefined),
				/makes|make/,
				"the miss falls through to locate-or-make and its make runs",
			);
			assert.ok(!documents.has(conversationId), "the stale entry was dropped");
		});
	});
} else {
	console.log("skipping the curate_view harness tests: @earendil-works/pi-roam is not linked");
}
