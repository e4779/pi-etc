// The plugin-on-a-harness suite for the inspect tool: it loads the real plugin through pi-roam's test harness, so it needs
// `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is nothing to resolve
// it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is absent. The type-only imports are
// erased at runtime, so this file loads without pi-roam either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { INSPECT_TOOL } from "../tool-names.ts";
import { MARK_TOOL } from "../marks.ts";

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

	/** The inspect tool's answers in the latest request, in order. */
	function inspectAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === INSPECT_TOOL);
	}

	/** The mark tool's answers in the latest request, in order. */
	function markAnswers(h: TestHarness) {
		return h.results().filter((result) => result.tool === MARK_TOOL);
	}

	/** Stale entry ids: marks on ids no entry carries, so the projection never fires on them. */
	const staleHeavy = Array.from({ length: 30 }, (_, i) => 10_000 + i);

	/** The weight a group line states, in tokens (`≈2.5k` → 2500, `≈167` → 167). */
	function weightOf(line: string): number {
		const match = /≈([\d.]+)(k?) /.exec(line);
		assert.ok(match !== null, `the line carries a weight: ${line}`);
		const value = Number(match![1]);
		return match![2] === "k" ? value * 1000 : value;
	}

	describe("the inspect tool on a test harness", () => {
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

		it("gives the tool by default and answers the layout of the request it runs in", async () => {
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(names.includes(INSPECT_TOOL), `the inspect tool is offered; tools: ${names.join(", ")}`);
			// Two tool rounds build an assistant+results group each; the third round's request carries both, and the
			// inspect call in it sees the layout the projection hook published for that very request.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: staleHeavy, discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [9999], discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			assert.deepEqual([...h.errors], [], "no host errors");
			const answers = inspectAnswers(h);
			assert.equal(answers.length, 1, `the inspect tool answered once: ${JSON.stringify(h.results())}`);
			assert.ok(!answers[0]!.isError, `the call succeeded: ${answers[0]!.text}`);
			assert.ok(answers[0]!.text.includes("layout as of entry"), `the as-of line: ${answers[0]!.text}`);
			assert.ok(answers[0]!.text.includes("assistant+results"), `the tool rounds are groups: ${answers[0]!.text}`);
			assert.ok(
				answers[0]!.text.includes("Discard set:"),
				`the discard summary rides the answer: ${answers[0]!.text}`,
			);
			// The heavy group (30 ids in the answer) outweighs the light one (one id): both listed, different weights.
			const lines = answers[0]!.text.split("\n").filter((line) => line.startsWith("#"));
			assert.ok(lines.length >= 2, `the groups are listed: ${answers[0]!.text}`);
			const weights = lines.map(weightOf);
			assert.ok(
				Math.max(...weights) > Math.min(...weights),
				`the groups carry different weights: ${answers[0]!.text}`,
			);
		});

		it("shows a marked group as [marked] on the next inspect", async () => {
			// Round 1 builds a heavy group; round 2 builds a second one so the first is no longer trailing; round 3
			// inspects (the heavy group listed, unprotected). Round 4 marks the heavy group's own entry — from the
			// inspect answer's line — and inspects again: the layout is built before the projection, so the group
			// is listed, marked.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: staleHeavy, discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [9999], discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			let result = await h.ask("go", context);
			assert.equal(result.status, "done", `the first run settled: ${JSON.stringify(result)}`);
			const first = inspectAnswers(h);
			assert.equal(first.length, 1);
			// The first ask's user message: a single-entry group whose resolution is stable across requests (the
			// assistant+result groups' resolved entries shift when faux rounds collide on message timestamps, so a
			// mark parsed from one layout may miss the next). Mark its entry, then inspect again.
			const userLine = /#(\d+) user /.exec(first[0]!.text);
			assert.ok(userLine !== null, `the first inspect lists the user group: ${first[0]!.text}`);
			const markedIds = [Number(userLine![1])];
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: markedIds, discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			result = await h.ask("continue", context);
			assert.equal(result.status, "done", `the second run settled: ${JSON.stringify(result)}`);
			// `results()` accumulates across asks: the second inspect is the last one.
			const all = inspectAnswers(h);
			const second = all[all.length - 1]!;
			const markedLine = second.text
				.split("\n")
				.find((candidate) => candidate.startsWith(`#${markedIds[0]} user `));
			assert.ok(markedLine !== undefined, `the user group is listed: ${second.text}`);
			assert.ok(markedLine!.includes("[marked]"), `the marked group shows its state: ${second.text}`);
			const marks = markAnswers(h);
			assert.ok(!marks[marks.length - 1]!.isError, `the mark call succeeded: ${marks.at(-1)?.text}`);
		});

		it("answers a live from/to range with exactly the groups inside it", async () => {
			// Round 1 builds the groups; round 2 inspects a range around the first ask's user entry — the single-entry
			// group whose resolution is stable across requests (see the [marked] test above) — and the answer lists
			// exactly that one group.
			h.respond([
				fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: staleHeavy, discard: true })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, {})], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			let result = await h.ask("go", context);
			assert.equal(result.status, "done", `the first run settled: ${JSON.stringify(result)}`);
			const first = inspectAnswers(h);
			assert.equal(first.length, 1);
			const userLine = /#(\d+) user /.exec(first[0]!.text);
			assert.ok(userLine !== null, `the first inspect lists the user group: ${first[0]!.text}`);
			const wanted = Number(userLine![1]);
			h.respond([fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, { from: wanted, to: wanted })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			result = await h.ask("range", context);
			assert.equal(result.status, "done", `the second run settled: ${JSON.stringify(result)}`);
			// `results()` accumulates across asks: the range inspect is the last one.
			const all = inspectAnswers(h);
			const ranged = all[all.length - 1]!;
			assert.ok(!ranged.isError, `the range call succeeded: ${ranged.text}`);
			const lines = ranged.text.split("\n").filter((line) => line.startsWith("#"));
			assert.equal(lines.length, 1, `the range lists exactly one group: ${ranged.text}`);
			assert.ok(lines[0]!.startsWith(`#${wanted} `), `the listed group is the one asked for: ${ranged.text}`);
		});

		it("refuses malformed arguments with the tool's message", async () => {
			h.respond([
				fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, { top: 0 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall(INSPECT_TOOL, { from: 3, to: 1 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" }),
			]);
			const result = await h.ask("go", context);
			assert.equal(result.status, "done", `the run settled: ${JSON.stringify(result)}`);
			const answers = inspectAnswers(h);
			assert.equal(answers.length, 2, `both calls answered: ${JSON.stringify(h.results())}`);
			assert.ok(answers[0]!.isError, `top: 0 is refused: ${answers[0]!.text}`);
			assert.ok(
				answers[0]!.text.includes("from") || answers[0]!.text.includes("top"),
				`the refusal carries the protocol: ${answers[0]!.text}`,
			);
			assert.ok(answers[1]!.isError, `from above to is refused: ${answers[1]!.text}`);
			assert.ok(
				answers[1]!.text.includes("`from` must not be above `to`"),
				`the range refusal: ${answers[1]!.text}`,
			);
		});

		it("is not offered when the inspect switch is off", async () => {
			const by = await owner(t, context);
			const thing = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeThing(
					things,
					ContextToolsKind,
					{
						workspace: h.workspace,
						name: "Context control (inspect off)",
						input: { disabled: ["inspect"] },
						by: { kind: "person", person: by.person },
					},
					ctx,
				);
				return made.thing;
			}, context);
			await h.held(thing, () => true, context);
			await (await h.harness(context)).ready(context);
			const names = await toolNames(h);
			assert.ok(!names.includes(INSPECT_TOOL), `the inspect tool is gone; tools: ${names.join(", ")}`);
			assert.ok(names.includes(MARK_TOOL), "the mark tool stays: only the inspect switch is off");
		});
	});
} else {
	console.log("skipping the inspect harness tests: @earendil-works/pi-roam is not linked");
}