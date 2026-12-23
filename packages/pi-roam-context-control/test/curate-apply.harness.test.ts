// The plugin-on-a-harness suite for the curate_apply tool — the curation document's commit gate. It loads the real
// plugin through pi-roam's test harness, so it needs `@earendil-works/pi-roam` at runtime (see the README's
// development note); on a clean checkout there is nothing to resolve it against, so pi-roam is imported dynamically
// and the suite skips itself when pi-roam is absent. The type-only imports are erased at runtime, so this file loads
// without pi-roam either way. Run with node, not bun (bun's node:module lacks findPackageJSON).
//
// The model's view of the request comes from a spy plugin installed after the plugin under test (the projection
// suite's own pattern): its `beforeRequest` hook runs last in the chain and records the message list the model would
// receive — the visibility line and the reword note are what the projection commits are observed through.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import type { GroupView, Layout } from "../layout.ts";
import type { MeterReading } from "../meter.ts";
import { renderCurateDoc } from "../curate-doc.ts";
import { CURATE_APPLY_TOOL, CONTEXT_USAGE_TOOL, CURATE_VIEW_TOOL } from "../tool-names.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let worker: typeof import("@earendil-works/pi-roam/v1/worker") | null = null;
let curateTool: typeof import("../curate-tool.ts") | null = null;
let marksStore: typeof import("../marks.ts") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	worker = await import("@earendil-works/pi-roam/v1/worker");
	curateTool = await import("../curate-tool.ts");
	marksStore = await import("../marks.ts");
} catch {
	roam = testing = worker = curateTool = marksStore = null;
}

/** The spy plugin's manifest: a name of its own, no kind, nothing served — the worker facet alone is enough. */
const SPY_MANIFEST = JSON.stringify(
	{
		$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
		name: "test.curation-spy",
		version: "0.0.0",
		title: "Curation spy",
		description: "Test-only plugin: records the message list every beforeRequest hook chain hands it.",
	},
	undefined,
	"\t",
);

/** The spy plugin's worker facet: records every request's messages (last in the chain) and replaces nothing. */
const SPY_WORKER = `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const spyPlugin = plugin("test.curation-spy");

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: spyPlugin.id("request-log"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (request) => {
						const holder = globalThis as { __curationSpy?: unknown[][] };
						(holder.__curationSpy ??= []).push(request.messages);
						return undefined;
					},
				}),
			],
		}),
	]);
});
`;

if (roam && testing && worker && curateTool && marksStore) {
	// Bound as a const: the module-level `let` narrows no further inside the closures below.
	const ms = marksStore;
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;

	/** The curate_apply tool's answers in the latest request, in order. */
	function applyAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === CURATE_APPLY_TOOL);
	}

	/** The curate_view tool's answers in the latest request, in order. */
	function viewAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === CURATE_VIEW_TOOL);
	}

	/** One recorded request message as the spy saw it: its role and its text (content parts joined). */
	interface Seen {
		readonly role: string;
		readonly text: string;
	}

	/** The spy's recorded requests as `{role, text}`, the last one last. */
	function seen(): Seen[][] {
		const holder = globalThis as {
			__curationSpy?: readonly { readonly role: string; readonly content?: unknown }[][];
		};
		const requests = holder.__curationSpy ?? [];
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

	describe("the curate_apply tool on a test harness", () => {
		let t: TestServer;
		let h: TestHarness;
		let spyRoot: string;
		before(async () => {
			// The "zz-" prefix keeps the folder after "pi-roam-context-control" in the extension order (see above).
			spyRoot = await mkdtemp(join(tmpdir(), "zz-curation-spy-"));
			await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
			await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
		});
		after(async () => {
			await rm(spyRoot, { recursive: true, force: true });
		});
		beforeEach(async () => {
			t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
			h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
			const holder = globalThis as { __curationSpy?: unknown };
			delete holder.__curationSpy;
		});
		afterEach(async () => {
			try {
				await h?.close(context);
			} finally {
				await t?.close(context);
			}
		});

		// The view and the apply ride ONE request: the document is the view-time snapshot, and protection is
		// positional — a document that outlives its request meets a moved trailing group and the parse refuses it
		// until the next view (the spec's snapshot rule). The first user message resolves to entry 7 in this
		// harness's fixed preamble; the view's answer is asserted to carry the header, so a drifted environment
		// fails the test loudly rather than silently.
		const FIRST_USER = 7;

		it("applies one keep→drop edit: the answer names the group, the next request projects it, usage counts it", async () => {
			await (await h.harness(context)).ready(context);
			// Round 1: one closed exchange — a user message and an assistant text entry, the fat to drop.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const first = await h.ask("hi", context);
			assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);

			// Round 2: the view, then the apply with one edit — the first user group's status keep→drop.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage(
					[
						fauxToolCall(CURATE_APPLY_TOOL, {
							edits: [{ old: `## #${FIRST_USER} · user · keep`, new: `## #${FIRST_USER} · user · drop` }],
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const second = await h.ask("curate now", context);
			assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const views = viewAnswers(h);
			assert.equal(views.length, 1, `the view answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!views[0]!.isError, `the view succeeded: ${views[0]!.text}`);
			assert.ok(
				views[0]!.text.includes(`## #${FIRST_USER} · user · keep`),
				`the first user group renders as keep at #${FIRST_USER}: ${views[0]!.text}`,
			);
			const applies = applyAnswers(h);
			assert.equal(applies.length, 1, `the apply answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!applies[0]!.isError, `the apply succeeded: ${applies[0]!.text}`);
			// The answer names the group and the estimated yield.
			assert.match(applies[0]!.text, new RegExp(`marked #${FIRST_USER}\\b`), `the answer names the group: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /Discard set: 1 entry in 1 group/, `the yield is there: ${applies[0]!.text}`);

			// Round 3: the request after the commit — the projection drops the group, the visibility line shows it,
			// and context_usage counts it projected out.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CONTEXT_USAGE_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const third = await h.ask("measure", context);
			assert.equal(third.status, "done", `the third run settled: ${JSON.stringify(third)}`);
			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.some((text) => text.endsWith("hi")),
				`the dropped group is out of the request: ${JSON.stringify(texts)}`,
			);
			const visibility = last.find((message) => /projected: \d+ groups \(\d+ entries/.test(message.text));
			assert.ok(visibility !== undefined, `the visibility line is there: ${JSON.stringify(texts)}`);
			assert.match(visibility.text, /projected: 1 groups \(1 entries/, `the count is the group's: ${visibility.text}`);
			const usages = h.results().filter((result) => result.tool === CONTEXT_USAGE_TOOL);
			assert.equal(usages.length, 1, `the usage tool answered once: ${JSON.stringify(h.results())}`);
			assert.match(usages[0]!.text, /1 projected out/, `the projected count moved: ${usages[0]!.text}`);
		});

		it("refuses an edit whose old does not occur exactly once: nothing applied, the stale tail named", async () => {
			await (await h.harness(context)).ready(context);
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage(
					[
						fauxToolCall(CURATE_APPLY_TOOL, {
							edits: [{ old: "## #99999 · user · keep", new: "## #99999 · user · drop" }],
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const result = await h.ask("curate now", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const applies = applyAnswers(h);
			assert.equal(applies.length, 1, `the apply answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!applies[0]!.isError, `a refusal is a normal answer: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /refused/, `the refusal is there: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /must occur exactly once/, `the reason is there: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /does not match the applied state/, `the stale tail is there: ${applies[0]!.text}`);
			// Nothing applied: the next request projects nothing — no visibility line, the conversation intact.
			h.respond([fauxAssistantMessage([fauxText("done")], { stopReason: "stop" })]);
			await h.ask("again", context);
			const last = seen().at(-1)!;
			const texts = last.map((message) => message.text);
			assert.ok(
				texts.some((text) => text.endsWith("hi")),
				`the conversation is intact: ${JSON.stringify(texts)}`,
			);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`nothing was projected: ${JSON.stringify(texts)}`,
			);
		});

		it("refuses a plan violating a guard (a reword span with a gap): the reason is named, stores untouched", async () => {
			await (await h.harness(context)).ready(context);
			// Two closed exchanges: #7 user hi, #11 assistant ok, #13 user more, #15 assistant ok2 — the gap at #11.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
			h.respond([fauxAssistantMessage([fauxText("ok2")], { stopReason: "stop" })]);
			await h.ask("more", context);
			// The view and the gap plan ride one request: #7 and #13 turn reword with a fence under #13, and #11's
			// header is deleted — the run spans the gap at #11, which validation refuses.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage(
					[
						fauxToolCall(CURATE_APPLY_TOOL, {
							edits: [
								{ old: "## #7 · user · keep", new: "## #7 · user · reword" },
								{ old: "## #11 · assistant · keep", new: "" },
								{
									old: "## #13 · user · keep",
									new: "## #13 · user · reword\n~~~note\nThe conclusion.\n~~~",
								},
							],
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const result = await h.ask("curate the gap", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const views = viewAnswers(h);
			assert.equal(views.length, 1);
			assert.ok(!views[0]!.isError, `the view succeeded: ${views[0]!.text}`);
			for (const header of ["## #7 · user · keep", "## #11 · assistant · keep", "## #13 · user · keep"]) {
				assert.ok(views[0]!.text.includes(header), `the header is there (${header}): ${views[0]!.text}`);
			}
			const applies = applyAnswers(h);
			assert.equal(applies.length, 1, `the apply answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!applies[0]!.isError, `a refusal is a normal answer: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /lies inside the span and is not in it/, `the gap reason is named: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /does not match the applied state/, `the stale tail is there: ${applies[0]!.text}`);
			// The stores were untouched: the next request projects nothing.
			h.respond([fauxAssistantMessage([fauxText("done")], { stopReason: "stop" })]);
			await h.ask("again", context);
			const texts = seen().at(-1)!.map((message) => message.text);
			assert.ok(
				texts.some((text) => text.endsWith("hi")),
				`the conversation is intact: ${JSON.stringify(texts)}`,
			);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`nothing was projected: ${JSON.stringify(texts)}`,
			);
		});

		it("compiles an extract run from the retained messages: the run lands as a reword with the produced note", async () => {
			await (await h.harness(context)).ready(context);
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
			// The view and the extract edit ride one request: the first user group's status keep→extract — the
			// engine compiles its note from the retained messages.
			h.respond([
				fauxAssistantMessage([fauxToolCall(CURATE_VIEW_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage(
					[
						fauxToolCall(CURATE_APPLY_TOOL, {
							edits: [{ old: `## #${FIRST_USER} · user · keep`, new: `## #${FIRST_USER} · user · extract` }],
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const result = await h.ask("extract it", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const views = viewAnswers(h);
			assert.equal(views.length, 1);
			assert.ok(
				views[0]!.text.includes(`## #${FIRST_USER} · user · keep`),
				`the first user group renders as keep at #${FIRST_USER}: ${views[0]!.text}`,
			);
			const applies = applyAnswers(h);
			assert.equal(applies.length, 1, `the apply answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!applies[0]!.isError, `the apply succeeded: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, new RegExp(`extracted #${FIRST_USER}\\b`), `the answer names the run: ${applies[0]!.text}`);
			assert.match(applies[0]!.text, /compiled note/, `the compiled note is named: ${applies[0]!.text}`);
			// The commit: the next request replaces the span by the reword note — the visibility line shows it.
			h.respond([fauxAssistantMessage([fauxText("done")], { stopReason: "stop" })]);
			await h.ask("again", context);
			const texts = seen().at(-1)!.map((message) => message.text);
			const visibility = texts.find((text) => /reworded: 1 span/.test(text));
			assert.ok(visibility !== undefined, `the reworded span is projected: ${JSON.stringify(texts)}`);
			assert.ok(
				texts.some((text) => text.includes("[context-control] reworded: 1 entry")),
				`the note stands in the request: ${JSON.stringify(texts)}`,
			);
		});
	});

	// The refusal paths that need a controlled document or engine, without a harness: applyOf runs on injected
	// references and maps, so no live context is needed. The layout fixtures are plain literals, as the differ's
	// unit tests' are.
	describe("the curate_apply refusals on injected references", () => {
		/** The measured reading of the fixtures: never undefined here, so the layout is well-formed. */
		const measured: MeterReading = { tokens: 140_000, contextWindow: 200_000, output: 0, totalTokens: 140_000, stamp: 0 };

		function g(entries: number[], roles: GroupView["roles"], estTokens: number, preview: string): GroupView {
			return { entries, roles, estTokens, preview };
		}

		/** The three-group fixture: #1 user, #2 assistant+results, #3 user. */
		function threeGroups(): Layout {
			return {
				asOf: 3,
				groups: [g([1], "user", 216, "first question"), g([2], "assistant+results", 44_000, "the plan and the bash runs"), g([3], "user", 20, "thanks")],
				measured,
			};
		}

		/** A fake document reference over mutable text: the document kind's own edit contract (each `old` occurring
		 *  exactly once, applied in order), plus the seams the refusal pins need — an `afterEdit` hook that mutates
		 *  the text the way a concurrent person edit would. */
		function fakeDoc(
			initial: string,
			afterEdit?: (call: number, mutate: (f: (text: string) => string) => void) => void,
		) {
			let text = initial;
			let calls = 0;
			return {
				readText: async () => ({ markdown: text }),
				edit: async ({ edits }: { edits: readonly { old: string; new: string }[] }) => {
					calls += 1;
					for (const { old, new: next } of edits) {
						const first = text.indexOf(old);
						const last = text.lastIndexOf(old);
						if (first < 0 || first !== last) throw new Error(`edit refused: the old text does not occur exactly once`);
						text = text.slice(0, first) + next + text.slice(first + old.length);
					}
					afterEdit?.(calls, (f) => {
						text = f(text);
					});
				},
				writeText: async ({ markdown }: { markdown: string }) => {
					text = markdown;
				},
				get text() {
					return text;
				},
			};
		}

		/** The direct deps: the maps the apply rides, the fake document's reference injected through `reopen`. */
		function direct(opts: {
			layout: Layout;
			docText: string;
			revision?: string;
			retained?: readonly { readonly role: string; readonly content: readonly { readonly type: "text"; readonly text: string }[]; readonly timestamp: number }[];
			afterEdit?: (call: number, mutate: (f: (text: string) => string) => void) => void;
			compileNote?: (messages: readonly never[]) => string;
		}) {
			const conversationId = 4242 as never;
			const doc = fakeDoc(opts.docText, opts.afterEdit);
			const marks = ms.createMarksStore();
			const deps = {
				layouts: new Map([[conversationId, opts.layout]]),
				marks,
				documents: new Map([[conversationId, { id: 77 as never, ref: doc as never }]]),
				revisions: new Map([[conversationId, opts.revision ?? opts.docText]]),
				retained: new Map(opts.retained === undefined ? [] : [[conversationId, opts.retained as never]]),
				here: undefined as never,
				reopen: async () => doc as never,
				compileNote: opts.compileNote as never,
			};
			const guardedCtx = new Proxy(
				{},
				{
					get() {
						throw new Error("the cached path must not touch the context");
					},
				},
			) as never;
			return { conversationId, marks, deps, doc, guardedCtx };
		}

		const message = (text: string, timestamp: number) => ({
			role: "user" as const,
			content: [{ type: "text" as const, text }],
			timestamp,
		});

		it("refuses an extract run whose messages are outside the retained list, by name", async () => {
			const layout = threeGroups();
			const setup = direct({ layout, docText: renderCurateDoc(layout, new Set(), []) });
			const answer = await curateTool.applyOf(
				setup.guardedCtx,
				setup.conversationId,
				layout,
				setup.deps as never,
				[{ old: "## #2 · assistant+results · keep", new: "## #2 · assistant+results · extract" }],
			);
			assert.match(answer.text, /extract refused: #2/, `the run is named: ${answer.text}`);
			assert.match(answer.text, /retained/, `the retained list is the reason: ${answer.text}`);
			assert.match(answer.text, /does not match the applied state/, `the stale tail is there: ${answer.text}`);
			assert.equal(setup.marks.version(setup.conversationId), 0, "the stores were untouched");
			assert.deepEqual([...setup.marks.rewords(setup.conversationId)], [], "no reword landed");
		});

		it("refuses a retained list that does not cover the span, by name", async () => {
			const layout = threeGroups();
			// The retained list is there but empty (the messages were replaced by a shorter request's): the span's
			// partitions do not exist.
			const setup = direct({ layout, docText: renderCurateDoc(layout, new Set(), []), retained: [] });
			const answer = await curateTool.applyOf(
				setup.guardedCtx,
				setup.conversationId,
				layout,
				setup.deps as never,
				[{ old: "## #2 · assistant+results · keep", new: "## #2 · assistant+results · extract" }],
			);
			assert.match(answer.text, /extract refused: #2/, `the run is named: ${answer.text}`);
			assert.match(answer.text, /not in the retained list/, `the reason is there: ${answer.text}`);
			assert.equal(setup.marks.version(setup.conversationId), 0, "the stores were untouched");
		});

		it("refuses an extract run whose compile output is empty or whitespace, by name, the run unchanged", async () => {
			const layout = threeGroups();
			// The retained list covers the span (one message per group); the injected compiler answers whitespace.
			const setup = direct({
				layout,
				docText: renderCurateDoc(layout, new Set(), []),
				retained: [message("first question", 1), message("the plan and the bash runs", 2), message("thanks", 3)],
				compileNote: () => "   \n  ",
			});
			const answer = await curateTool.applyOf(
				setup.guardedCtx,
				setup.conversationId,
				layout,
				setup.deps as never,
				[{ old: "## #2 · assistant+results · keep", new: "## #2 · assistant+results · extract" }],
			);
			assert.match(answer.text, /extract refused: #2/, `the run is named: ${answer.text}`);
			assert.match(answer.text, /empty note/, `the reason is there: ${answer.text}`);
			assert.equal(setup.marks.version(setup.conversationId), 0, "the stores were untouched");
			assert.deepEqual([...setup.marks.rewords(setup.conversationId)], [], "no reword landed");
			// The run is unchanged: the document still shows the extract status the model wrote (no regeneration ran).
			assert.match(setup.doc.text, /## #2 · assistant\+results · extract/, `the run stands as the model left it: ${setup.doc.text}`);
		});

		it("refuses a concurrent edit under the regeneration wave: the re-read mismatches, stores untouched", async () => {
			const layout = threeGroups();
			const canonical = renderCurateDoc(layout, new Set(), []);
			// The document carries a touched block (the weight line edited away), and the person types into the
			// document while the regeneration wave runs — the re-read no longer matches the canonical text.
			const touched = canonical.replace("> ≈44.0k", "> ≈44.0k (edited)");
			assert.notEqual(touched, canonical, "the fixture touches a block");
			const setup = direct({
				layout,
				docText: touched,
				afterEdit: (_call, mutate) => {
					// The concurrent person edit: a stray line appended while the wave's edits are landing.
					mutate((text) => `${text}person typed a line\n`);
				},
			});
			const answer = await curateTool.applyOf(setup.guardedCtx, setup.conversationId, layout, setup.deps as never, undefined);
			assert.match(answer.text, /concurrent edit/, `the mismatch is named: ${answer.text}`);
			assert.match(answer.text, /does not match the applied state/, `the stale tail is there: ${answer.text}`);
			assert.equal(setup.marks.version(setup.conversationId), 0, "the stores were untouched");
			assert.deepEqual([...setup.marks.rewords(setup.conversationId)], [], "no reword landed");
		});

		// The snapshot rule on injected references: the live harness's view and apply share ONE request (the
		// protection rule is positional — a document or revision rendered in one request meets a moved trailing
		// group in the next, and the parse refuses it), so the revision-aware branches of `withPresence` are pinned
		// here, where the layout, the document and the revision are all fixtures. A group the revision carried and
		// the document now lacks stays absent — the differ's deleted pass marks it. A group the revision never
		// carried (the layout grew after the view) synthesizes with the store's status and is left alone.

		it("marks a whole deleted block: the revision carried it, the document lacks it, the differ's deleted pass marks it", async () => {
			const layout = threeGroups();
			// The document carries the first group's whole block; the edits wave deletes it (header and body).
			const setup = direct({ layout, docText: renderCurateDoc(layout, new Set(), []) });
			const blockText = "## #1 · user · keep\n> first question\n> ≈216\n";
			const answer = await curateTool.applyOf(
				setup.guardedCtx,
				setup.conversationId,
				layout,
				setup.deps as never,
				[{ old: blockText, new: "" }],
			);
			assert.match(answer.text, /marked #1\b/, `the deleted group is marked: ${answer.text}`);
			assert.match(answer.text, /Discard set: 1 entry in 1 group/, `the yield is there: ${answer.text}`);
			// The plan committed: the store holds the group's entry, and the regenerated document shows it dropped
			// (the projection then keeps it out of the next request — the keep→drop test pins that half).
			assert.deepEqual([...setup.marks.snapshot(setup.conversationId)], [1], "the store holds exactly the group");
			assert.match(setup.doc.text, /## #1 · user · drop/, `the document shows the drop: ${setup.doc.text}`);
		});

		it("does not mark a group the revision never carried: the layout grew after the view, the group synthesizes and stays", async () => {
			// The view-time layout is the three-group fixture; the apply's layout grew — #4 appeared after the view.
			const viewLayout = threeGroups();
			const layout: Layout = {
				asOf: 4,
				groups: [...viewLayout.groups, g([4], "user", 20, "thanks again")],
				measured,
			};
			const setup = direct({ layout, docText: renderCurateDoc(viewLayout, new Set(), []) });
			const answer = await curateTool.applyOf(setup.guardedCtx, setup.conversationId, layout, setup.deps as never, undefined);
			// The post-view group is absent from the document and from the revision: it synthesizes with the
			// store's own status (keep) and the diff leaves it alone — nothing changed, nothing marked.
			assert.match(answer.text, /nothing changed/, `the post-view group is not marked: ${answer.text}`);
			assert.equal(setup.marks.version(setup.conversationId), 0, "the stores were untouched");
			// The document heals to the grown layout: the post-view group rides in as a keep block.
			assert.match(setup.doc.text, /## #4 · user · keep/, `the post-view group is in the healed document: ${setup.doc.text}`);
		});

		it("refuses a regeneration wave above the 100-edit cap with the named recovery path", async () => {
			// A 101-group layout, every block's body edited away from the canonical form: the wave needs 101 edits.
			const groups: GroupView[] = [];
			for (let at = 1; at <= 101; at++) groups.push(g([at], "user", 100, `question ${at}`));
			const layout: Layout = { asOf: 101, groups, measured };
			const canonical = renderCurateDoc(layout, new Set(), []);
			const touched = canonical.replaceAll("> ≈100", "> ≈ZZZ");
			assert.equal(touched.split("\n").filter((line) => line === "> ≈ZZZ").length, 101, "every block is touched");
			const setup = direct({ layout, docText: touched, revision: canonical });
			const answer = await curateTool.applyOf(setup.guardedCtx, setup.conversationId, layout, setup.deps as never, undefined);
			assert.match(answer.text, /101 edits/, `the count is named: ${answer.text}`);
			assert.match(answer.text, /cap of 100/, `the cap is named: ${answer.text}`);
			assert.match(answer.text, /curate_view/, `the recovery path is named: ${answer.text}`);
			assert.match(answer.text, /does not match the applied state/, `the stale tail is there: ${answer.text}`);
			assert.equal(setup.marks.version(setup.conversationId), 0, "the stores were untouched");
		});
	});
} else {
	console.log("skipping the curate_apply harness tests: @earendil-works/pi-roam is not linked");
}