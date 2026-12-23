// The projection hook on a test harness: it loads the real plugin through pi-roam's test harness, so it needs
// `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is nothing to
// resolve it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is absent. The type-only
// imports are erased at runtime, so this file loads without pi-roam either way.
//
// The model's view of the request comes from a spy plugin installed after the plugin under test: its `beforeRequest`
// hook runs last in the chain and records the message list the model would receive. Plugins never lie inside one
// another, so the spy cannot live in the package's own folder: its two files are materialized into a temporary
// directory per test process, and the recording travels on `globalThis` (the facet scripts run in this context).
//
// The spy's position in the extension order decides what it sees: facets evaluate in folder-name order, and the
// spy's folder must sort after the package's own ("pi-roam-context-control") — the "zz-" prefix below pins that,
// so the spy's hook runs after this plugin's meter extension and its recording carries the meter line (and, once
// the projection hook exists, the visibility line before it).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { MARK_TOOL } from "../marks.ts";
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

/** The spy plugin's manifest: a name of its own, no kind, nothing served — the worker facet alone is enough. */
const SPY_MANIFEST = JSON.stringify(
	{
		$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
		name: "test.projection-spy",
		version: "0.0.0",
		title: "Projection spy",
		description:
			"Test-only plugin: records the message list every beforeRequest hook chain hands it, so the projection tests read what the model would receive.",
	},
	undefined,
	"\t",
);

/** The spy plugin's worker facet: records every request's messages (last in the chain, so after every other hook's
 *  replacement) and replaces nothing. */
const SPY_WORKER = `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const spyPlugin = plugin("test.projection-spy");

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: spyPlugin.id("request-log"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (request) => {
						const holder = globalThis as { __projectionSpy?: unknown[][] };
						(holder.__projectionSpy ??= []).push(request.messages);
						return undefined;
					},
				}),
			],
		}),
	]);
});
`;

if (roam && testing && worker && serverApi && contract) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = worker;
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;

	/** One recorded request message as the spy saw it: its role and its text (content parts joined). */
	interface Seen {
		readonly role: string;
		readonly text: string;
	}

	/** The spy's recorded requests as `{role, text}`, the last one last. */
	function seen(): Seen[][] {
		const holder = globalThis as {
			__projectionSpy?: readonly { readonly role: string; readonly content?: unknown }[][];
		};
		const requests = holder.__projectionSpy ?? [];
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

	/** The conversation's entries, newest first. */
	async function entriesOf(h: TestHarness): Promise<readonly { id: number; kind: string }[]> {
		const conversation = await (await h.harness(context)).durable.root(context);
		const { items } = await conversation.entries({ order: "descending" }, 50, undefined, context);
		return items;
	}

	describe("the projection hook on a test harness", () => {
		let t: TestServer;
		let h: TestHarness;
		let spyRoot: string;
		before(async () => {
			// The "zz-" prefix keeps the folder after "pi-roam-context-control" in the extension order (see above).
			spyRoot = await mkdtemp(join(tmpdir(), "zz-projection-spy-"));
			await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
			await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
		});
		after(async () => {
			await rm(spyRoot, { recursive: true, force: true });
		});
		beforeEach(async () => {
			t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
			h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
			const holder = globalThis as { __projectionSpy?: unknown };
			delete holder.__projectionSpy;
		});
		afterEach(async () => {
			try {
				await h?.close(context);
			} finally {
				await t?.close(context);
			}
		});

		it("projects a marked entry out of the live request: drops, visibility line, nothing usage-related after it", async () => {
			// Round 1: one closed exchange — a user message and an assistant text entry, the fat to project.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const first = await h.ask("hi", context);
			assert.equal(first.status, "done", `the run settled: ${JSON.stringify(first)}`);
			const entries = await entriesOf(h);
			const assistant = entries.find((entry) => entry.kind === "pi.assistant");
			assert.ok(
				assistant !== undefined,
				`an assistant entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`,
			);

			// Round 2: the model marks that entry, then asks again — the request after the mark must lack it.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [assistant.id], discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const second = await h.ask("again", context);
			assert.equal(second.status, "done", `the run settled: ${JSON.stringify(second)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const requests = seen();
			assert.ok(requests.length > 0, "the spy saw requests");
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.includes("ok"),
				`the marked assistant entry is projected out; texts: ${JSON.stringify(texts)}`,
			);

			// The visibility line: tail-appended, counted from fact, matching the plan's pinned shape — groups, the
			// entries projected, and the weight by estimate.
			const visibility = last.find((message) => /projected: \d+ groups \(\d+ entries/.test(message.text));
			assert.ok(visibility !== undefined, `the visibility line is there; texts: ${JSON.stringify(texts)}`);
			assert.ok(
				/projected: \d+ groups \(1 entries/.test(visibility.text),
				`the count comes from the messages actually projected; line: ${visibility.text}`,
			);

			// Nothing usage-related follows: the meter hook runs after the projection handler, but the always-on line
			// is gone — below the threshold the usage advisory appends nothing (silence by design). The faux provider
			// does stamp usage, but computed from the request's length (a couple of percent of its 128k window, far
			// below the 0.65 threshold), so the advisory stays silent here either way.
			assert.ok(
				!texts.some((text) => text.includes("[context]") || text.includes("usage at")),
				`no usage line below the threshold; texts: ${JSON.stringify(texts)}`,
			);
			assert.equal(
				last[last.length - 1],
				visibility,
				`the visibility line is the tail; texts: ${JSON.stringify(texts)}`,
			);
		});

		it("with no marks the request carries no visibility line and equals the unprojected list", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
			h.respond([fauxAssistantMessage([fauxText("done")], { stopReason: "stop" })]);
			const result = await h.ask("again", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`no visibility line without marks; texts: ${JSON.stringify(texts)}`,
			);
			// The unprojected list: the whole conversation stays in the request — every earlier message present,
			// nothing dropped, and no usage line at the tail: the always-on meter line is gone, and below the
			// threshold the gated advisory appends nothing. The request that answers this very run cannot carry the
			// answer itself, so the known conversation texts are checked, not a count.
			for (const wanted of ["hi", "ok", "again"]) {
				assert.ok(
					texts.some((text) => text.endsWith(wanted)),
					`the conversation stays whole; wanted "${wanted}"; texts: ${JSON.stringify(texts)}`,
				);
			}
			assert.ok(
				!texts.some((text) => text.includes("[context]") || text.includes("usage at")),
				`no usage line below the threshold; texts: ${JSON.stringify(texts)}`,
			);
		});

		it("clears the marks when the conversation resets: the handoff starts the new context clean", async () => {
			// Round 1: a closed exchange to mark.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
			const entries = await entriesOf(h);
			const assistant = entries.find((entry) => entry.kind === "pi.assistant");
			assert.ok(assistant !== undefined, `an assistant entry exists`);

			// Round 2: the mark lands; the request after it projects the entry out.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [assistant.id], discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			await h.ask("again", context);

			// Round 3: a prune (the handoff) resets the conversation; the next mark call is the probe — its answer
			// reports the discard set, and a clean start reads "Discard set: [].".
			const note = "Decided: X because Y. Open: blocker Z. Next: W. Avoid: V.";
			h.respond([
				fauxAssistantMessage([fauxToolCall(PRUNE_TOOL, { note })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: false })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("three", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			// The reset landed, and the probe's answer carries the cleared set.
			const conversation = await (await h.harness(context)).durable.root(context);
			const { items } = await conversation.entries({ order: "descending" }, 100, undefined, context);
			assert.ok(
				items.some((entry) => entry.kind === "pi.reset"),
				`a pi.reset entry was written`,
			);
			const probe = h.results().find((result) => result.tool === MARK_TOOL);
			assert.ok(probe !== undefined, `the probe answered; results: ${JSON.stringify(h.results())}`);
			assert.ok(!probe.isError, `the probe succeeded: ${probe.text}`);
			assert.ok(
				probe.text.startsWith("Discard set: []."),
				`the reset cleared the marks; probe answer: ${probe.text}`,
			);
		});

		it("ignores a mark on the head marker entry: the kind guards ride the same scan as the key map", async () => {
			// Round 1: a closed exchange.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);

			// Round 2: a prune writes the pi.reset entry — the new context's head marker.
			const note = "Decided: X because Y. Open: blocker Z. Next: W. Avoid: V.";
			h.respond([
				fauxAssistantMessage([fauxToolCall(PRUNE_TOOL, { note })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			await h.ask("again", context);
			const entries = await entriesOf(h);
			const reset = entries.find((entry) => entry.kind === "pi.reset");
			assert.ok(reset !== undefined, `the reset entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`);

			// Round 3: mark the head marker itself — the kind guard (pi.reset) must ignore the mark, never fatal.
			// Without the entryKinds the hook passes from the same scan, the reset note would project out (it is
			// neither the last user message nor the trailing group in this request), and a visibility line would appear.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [reset.id], discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("three", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			assert.ok(
				texts.some((text) => text.startsWith(note)),
				`the reset note stays in the request; texts: ${JSON.stringify(texts)}`,
			);
			assert.ok(
				!texts.some((text) => /projected: \d+ groups \(\d+ entries/.test(text)),
				`the mark on the head marker is ignored, nothing projected; texts: ${JSON.stringify(texts)}`,
			);
		});

		it("projects a calling group whole when both its entry ids are marked", async () => {
			// Round 1: a tool call — the assistant's calling message and its tool result are separate entries.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			await h.ask("one", context);
			const entries = await entriesOf(h);
			const result = entries.find((entry) => entry.kind === "pi.tool-result");
			assert.ok(
				result !== undefined,
				`the tool result entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`,
			);
			// The calling group is the round's assistant entries plus the tool result. The mark carries every
			// assistant entry of the round beside the tool result as collision insurance: the calling message and a
			// later assistant message can share the role+timestamp the structural key is built from (the faux
			// provider answers within one millisecond), and the key map resolves both messages to one entry —
			// whichever assistant entry the key resolves to, it is marked, and the group drops whole.
			const ids = [...entries.filter((entry) => entry.kind === "pi.assistant"), result].map((entry) => entry.id);

			// Round 2: mark the group's ids, then ask again.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: ids, discard: true })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const asked = await h.ask("two", context);
			assert.equal(asked.status, "done", `the run settled: ${JSON.stringify(asked)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			// The first round's tool result (the empty probe's answer) is gone; the second round's stays.
			assert.ok(
				!texts.some((text) => text.startsWith("Discard set: 0 entries")),
				`the calling group is projected out; texts: ${JSON.stringify(texts)}`,
			);
			const visibility = last.find((message) => /projected: \d+ groups \(\d+ entries/.test(message.text));
			assert.ok(visibility !== undefined, `the visibility line is there; texts: ${JSON.stringify(texts)}`);
			const count = /projected: \d+ groups \((\d+) entries/.exec(visibility.text)?.[1];
			assert.ok(
				count !== undefined && Number(count) >= 2,
				`the group's messages counted (at least the calling pair); line: ${visibility.text}`,
			);
		});

		it("expands a half mark to the whole calling group: the pair leaves together, no refusal", async () => {
			// The whole-group refusal in `projectMessages` is now the defensive guard it became: the mark tool
			// expands every id through the layout, so a half mark never reaches the projection as a mid-group cut
			// (the refusal itself stays pinned by the unit suite, `projection.test.ts`). This test pins the tool's
			// side: marking one half expands to the group, and the next request projects the pair whole.
			// Round 1: a tool call — the pair to half-mark.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			await h.ask("one", context);
			const entries = await entriesOf(h);
			// Mark only the tool-result half of the calling group. The tool result's entry is the robust half to
			// mark: its message's structural key is unique to it (a toolResult role), while the calling message's
			// key can collide with a later assistant message's and resolve elsewhere — the expansion marks the whole
			// group whichever way the calling message resolves.
			const result = entries.find((entry) => entry.kind === "pi.tool-result");
			assert.ok(
				result !== undefined,
				`the tool result entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`,
			);

			// Round 2: mark only the tool-result half — it expands to the calling group.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [result.id], discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const asked = await h.ask("two", context);
			assert.equal(asked.status, "done", `the run settled: ${JSON.stringify(asked)}`);
			assert.deepEqual([...h.errors], [], "no host errors");

			// The mark answer names the expansion: the one id became the group's ids.
			const answers = h.results().filter((r) => r.tool === MARK_TOOL);
			const marked = answers[answers.length - 1]!;
			assert.ok(!marked.isError, `the mark call succeeded: ${marked.text}`);
			assert.ok(
				marked.text.includes("Expanded"),
				`the answer names the expansion: ${marked.text}`,
			);

			const requests = seen();
			const last = requests[requests.length - 1]!;
			const texts = last.map((message) => message.text);
			const refusal = last.find((message) => /Projection refused/.test(message.text));
			assert.ok(refusal === undefined, `no mid-group cut reached the projection; texts: ${JSON.stringify(texts)}`);
			const visibility = last.find((message) => /projected: \d+ groups \(\d+ entries/.test(message.text));
			assert.ok(visibility !== undefined, `the pair left with a visibility line; texts: ${JSON.stringify(texts)}`);
			// The first round's tool result (the empty probe's answer) is gone — the pair projected whole.
			assert.ok(
				!texts.some((text) => text.startsWith("Discard set: 0 entries")),
				`the calling group is projected out; texts: ${JSON.stringify(texts)}`,
			);
		});

		it("answers the entries: [] probe with the current discard set, marking nothing", async () => {
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("one", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = h.results().filter((result) => result.tool === MARK_TOOL);
			assert.equal(answers.length, 1, `the probe answered once; results: ${JSON.stringify(h.results())}`);
			assert.ok(!answers[0]!.isError, `the probe succeeded: ${answers[0]!.text}`);
			assert.ok(
				answers[0]!.text.startsWith("Discard set: 0 entries"),
				`the empty list marks nothing, the answer reports the set: ${answers[0]!.text}`,
			);
		});

		it("refuses malformed arguments and lands no mark", async () => {
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: "nope", discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: false })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("one", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const answers = h.results().filter((result) => result.tool === MARK_TOOL);
			assert.ok(answers.length >= 1, `the calls answered; results: ${JSON.stringify(h.results())}`);
			assert.ok(answers[0]!.isError, `the malformed call is refused: ${answers[0]!.text}`);
			// The probe after the refusal reports the set: still empty — the malformed call landed nothing.
			const probe = answers.find((answer) => answer !== answers[0]);
			if (probe !== undefined) {
				assert.ok(probe.text.startsWith("Discard set: []."), `no mark landed; probe answer: ${probe.text}`);
			}
		});

		it("refuses the call once the prune switch is off after the grant", async () => {
			// The seeded thing grants the tool; a nearer thing with the prune switch off takes over, and the model's
			// habitual call — emitted for a tool it was granted a moment ago — is refused, never run. Version 7 retired
			// the mark switch, so the surviving switch carries this case (the mechanism is the same).
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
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
			h.respond([
				fauxAssistantMessage([fauxToolCall(PRUNE_TOOL, { note: "handoff" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("again", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const answers = h.results().filter((result) => result.tool === PRUNE_TOOL);
			assert.ok(answers.length >= 1, `the call answered; results: ${JSON.stringify(h.results())}`);
			assert.ok(answers[0]!.isError, `the switched-off tool's call is refused: ${answers[0]!.text}`);
		});

		it("refuses a call from a thing no longer in effect", async () => {
			// A nearer thing takes over while the run is under way: the call the model emitted for the older thing's
			// tool is checked again at call time and refused (however the drop lands — guard or availability).
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("hi", context);
			const by = await owner(t, context);
			const thing = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeThing(
					things,
					ContextToolsKind,
					{
						workspace: h.workspace,
						name: "Context control (stale)",
						input: { disabled: ["prune"] },
						by: { kind: "person", person: by.person },
					},
					ctx,
				);
				return made.thing;
			}, context);
			// The call is pre-programmed; the nearer, prune-off thing is held while the run starts, so the call
			// arrives after the older grant is stale (version 7 retired the mark switch, so the surviving switch
			// carries this case).
			h.respond([
				fauxAssistantMessage([fauxToolCall(PRUNE_TOOL, { note: "handoff" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const asking = h.ask("again", context);
			await h.held(thing, () => true, context);
			const result = await asking;
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const answers = h.results().filter((result) => result.tool === PRUNE_TOOL);
			assert.ok(answers.length >= 1, `the call answered; results: ${JSON.stringify(h.results())}`);
			assert.ok(answers[0]!.isError, `the stale thing's call is refused: ${answers[0]!.text}`);
		});
	});

} else {
	console.log("skipping the projection harness tests: @earendil-works/pi-roam is not linked");
}
