// B5: the door's worker on a real harness — the continuity section, the topics pull hook, the
// gating verdict, per-run re-injection, the query source, transcript cleanliness and the
// fold-error rethrow (plan B5 Step 4, cases a–f), plus the pure units the worker exports.
// Needs `@earendil-works/pi-roam` at runtime (not published on npm yet): pi-roam is imported dynamically
// and, when it is absent, the suite is skipped instead of the file failing to load. Run under
// node (the testing/worker subpaths need node's `module.findPackageJSON`; bun cannot load them —
// B1 verdict quirk 2):
//   node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test test/door.harness.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, afterEach, beforeEach, describe, it } from "node:test";

import type { PersonId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, InputAuthor } from "@earendil-works/pi-roam/v1/harness";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import type { HarnessItem, JournalSnapshot } from "@e4779/pi-continuity/src/types.js";
import type { DoorProbe, DoorSeam } from "../worker.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The fixture store's topic: an English title + a trigger phrase the test queries match. */
const CONTAINER_TOPIC = `---
type: topic
title: Podman container troubleshooting
description: How to debug podman pods on the homelab.
tags: [podman, containers]
triggers: ["podman pods", "container debug"]
depends: []
---

# Conclusion

Use \`podman ps -a\` and \`podman logs <id>\` to inspect a failing podman pod.
`;

/** A topic file that does not parse — the roster must skip it and log the count. */
const BROKEN_TOPIC = `---
- not a mapping
---

Body text.
`;

/** The second fixture topic (precision v1, the steer case): the podman query never hits it and
 *  the steer's query hits it — so a mid-run steer's own topic is never in the dedup ring and
 *  nothing self-suppresses. */
const ZFS_TOPIC = `---
type: topic
title: ZFS pool recovery
description: How to recover a degraded zfs pool on the homelab.
tags: [zfs, storage]
triggers: ["zfs pool", "pool recovery"]
depends: []
---

# Conclusion

Use \`zpool status\` and \`zpool online\` to recover a degraded pool.
`;

/** The fixture plugin's manifest. Its name sorts BEFORE e4779.memory-door (plugin order is by
 *  name, compose.ts:10), so its beforeRequest hook chains ahead of the door's. Generated into a
 *  tmpdir at runtime (the guard spy's pattern): a plugin folder may not lie inside another plugin's
 *  folder, and the harness resolves pi-roam from a tmpdir plugin too. */
const FIXTURE_MANIFEST = JSON.stringify(
	{
		$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
		name: "aaa.door-fixture",
		version: "0.0.0",
		title: "Door test fixture",
		description:
			"Test-only plugin: appends a meter-like user line before the door's hook (the query-source regression) and offers an echo tool so a test can drive a tool round. Never installed.",
	},
	undefined,
	"\t",
);

/** The fixture plugin's worker facet: tail-appends a user-role meter line on every request
 *  (mimicking pi-roam-context-control's usage line — the r3 CRITICAL query-source regression) and
 *  offers a trivial echo tool (two requests of one run — the r2 CRITICAL per-run re-injection
 *  regression). The appended counter rides globalThis (the harness stages the plugin — its own
 *  module instance; the test creates the object first and the staged worker's `??=` shares it). */
const FIXTURE_WORKER = `import { defineFacet, obj, plugin, str } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";

const fixturePlugin = plugin("aaa.door-fixture");

const g = globalThis as { __doorFixture?: { appended: number } };
g.__doorFixture ??= { appended: 0 };

export default defineFacet((_host, self) => {
\tself.contribute(HarnessPlugins, [
\t\tdefineExtension({
\t\t\tname: fixturePlugin.id("meter"),
\t\t\ttools: [
\t\t\t\tdefineTool({
\t\t\t\t\tname: "door_fixture_echo",
\t\t\t\t\tdescription: "Echoes its text argument. Test fixture for the door's tool rounds.",
\t\t\t\t\tparameters: obj({ text: str() }),
\t\t\t\t\texecute: async ({ text }) => ({ output: [{ type: "text", text: "echo:" + text }] }),
\t\t\t\t}),
\t\t\t],
\t\t\thooks: [
\t\t\t\thook(GenerationTask, {
\t\t\t\t\tbeforeRequest: (request) => {
\t\t\t\t\t\tg.__doorFixture!.appended += 1;
\t\t\t\t\t\treturn {
\t\t\t\t\t\t\tmessages: [
\t\t\t\t\t\t\t\t...request.messages,
\t\t\t\t\t\t\t\t{ role: "user", content: [{ type: "text", text: "METER-LINE fixture appended" }], timestamp: Date.now() },
\t\t\t\t\t\t\t],
\t\t\t\t\t\t};
\t\t\t\t\t},
\t\t\t\t}),
\t\t\t],
\t\t}),
\t]);
});
`;

let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let workerApi: typeof import("@earendil-works/pi-roam/v1/worker") | null = null;
let serverApi: typeof import("@earendil-works/pi-roam/v1/server") | null = null;
let contract: typeof import("../contract.ts") | null = null;
let door: typeof import("../worker.ts") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	workerApi = await import("@earendil-works/pi-roam/v1/worker");
	serverApi = await import("@earendil-works/pi-roam/v1/server");
	contract = await import("../contract.ts");
	door = await import("../worker.ts");
} catch {
	roam = testing = workerApi = serverApi = contract = door = null;
}

if (roam && testing && workerApi && serverApi && contract && door) {
	const { BACKGROUND_CONTEXT: context, uuidv7 } = roam;
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { Things, makeThing } = serverApi;
	const { DoorSettingsKind } = contract;
	const { fauxAssistantMessage, fauxText, fauxToolCall } = workerApi;
	const { conversationKey, INPUT_ENTRY } = await import("@earendil-works/pi-roam/v1/harness");
	/** The fixture's echo tool — hardcoded (the generated fixture module is not importable). */
	const ECHO_TOOL = "door_fixture_echo";

	// The harness stages the plugin (its own module instance), so the probe and the seam ride
	// globalThis, not a module import — the B1 pattern. The test creates them first; the staged
	// worker's `??=` finds these objects and shares them.
	const g = globalThis as {
		__doorProbe?: DoorProbe;
		__doorSeam?: DoorSeam;
		__doorFixture?: { appended: number };
	};
	g.__doorProbe ??= { fires: 0, queries: [], injections: [], deduped: [], records: [] };
	g.__doorFixture ??= { appended: 0 };
	const probe = g.__doorProbe;

	/** A fold with one active memory note — the section renders it, hermetically. */
	async function fakeSnapshot(): Promise<JournalSnapshot> {
		const item: HarnessItem = {
			id: "c_door_test_0001",
			kind: "memory",
			content: "The deploy script lives in ops/deploy.sh",
			evidence: "test fixture",
			importance: 0.9,
			active: true,
			scope: "global",
			createdAt: 1700000000000,
			updatedAt: 1700000000000,
		};
		return { digest8: "door-test", fileCount: 1, newestForeignTs: 0, items: [item] };
	}

	/** A no-op record: the seam keeps `recordInjections` (the real counters.json) out of the test.
	 *  The block view is NOT seam'd — the section runs the real (vendored) `buildContinuityBlock`
	 *  over the fake snapshot's items, so the fold→render path is exercised for real. */
	const noRecord = async () => {};

	let store: string;
	let fixtureRoot: string;
	let t: TestServer;
	let h: TestHarness;

	before(async () => {
		// The fixture store PI_TOPICS_HOME points at: a real git repo so `headRev` is defined and
		// the roster cache keys on a real head. Built once; every test's worker reads the same env.
		store = await mkdtemp(join(tmpdir(), "door-harness-store-"));
		await mkdir(join(store, "topics"), { recursive: true });
		await mkdir(join(store, "meta"), { recursive: true });
		await writeFile(join(store, "topics", "container-debug.md"), CONTAINER_TOPIC);
		await writeFile(join(store, "topics", "zfs-recovery.md"), ZFS_TOPIC);
		await writeFile(join(store, "topics", "broken.md"), BROKEN_TOPIC);
		const git = (...args: string[]) =>
			execFileSync("git", ["-c", "user.email=door@test", "-c", "user.name=door", ...args], {
				cwd: store,
				stdio: "ignore",
			});
		git("init", "-q");
		git("add", "-A");
		git("commit", "-qm", "door fixture store");
		process.env.PI_TOPICS_HOME = store;
		// The fixture plugin (generated, outside the package folder — plugins never lie inside one
		// another): the meter-line hook + the echo tool.
		fixtureRoot = await mkdtemp(join(tmpdir(), "door-harness-fixture-"));
		await writeFile(join(fixtureRoot, "plugin.json"), FIXTURE_MANIFEST);
		await writeFile(join(fixtureRoot, "worker.ts"), FIXTURE_WORKER);
	});

	after(async () => {
		delete process.env.PI_TOPICS_HOME;
		if (store !== undefined) await rm(store, { recursive: true, force: true });
		if (fixtureRoot !== undefined) await rm(fixtureRoot, { recursive: true, force: true });
	});

	/** Waits for the fire-and-forget log append to land (the hook never awaits it): polls the JSONL
	 *  until `count` lines are there, or the bound expires (returns what it last saw). */
	async function logLines(file: string, count: number): Promise<string[]> {
		let lines: string[] = [];
		for (let attempt = 0; attempt < 50; attempt++) {
			try {
				const raw = await readFile(file, "utf8");
				lines = raw.split("\n").filter((l: string) => l !== "");
				if (lines.length >= count) return lines;
			} catch {
				// The file does not exist yet — the append has not landed.
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return lines;
	}

	beforeEach(async () => {
		probe.fires = 0;
		probe.queries.length = 0;
		probe.injections.length = 0;
		probe.deduped.length = 0;
		probe.records.length = 0;
		// The injection log is per-test: the store is shared, so start each case without one.
		await rm(join(store, "meta", "door-injections.jsonl"), { force: true });
		g.__doorFixture!.appended = 0;
		// Hermetic by default: the fake fold, the no-op record; cases override what they need.
		g.__doorSeam = { snapshot: fakeSnapshot, record: noRecord };
		t = await testServer({ plugins: [PLUGIN_ROOT, fixtureRoot, TEST_MODEL_PROVIDER] }, context);
		h = await testHarness(t, { plugins: [PLUGIN_ROOT, fixtureRoot] }, context);
	});

	afterEach(async () => {
		g.__doorSeam = undefined;
		try {
			await h?.close(context);
		} finally {
			await t?.close(context);
		}
	});

	describe("the door's worker on a test harness (B5)", () => {
		it("(a) registers the continuity section and fires the pull hook", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("hello there", context);
			assert.equal(result.status, "done");
			assert.deepEqual([...h.errors], []);
			assert.ok(h.sections().has("continuity"), "the continuity section did not register");
			assert.ok(
				h.sections().get("continuity")?.includes("deploy script"),
				"the section did not render the folded note",
			);
			assert.ok(
				h.sections().get("continuity")?.includes("kb_search"),
				"the section does not carry the kb hint",
			);
			assert.ok(
				h.sections().get("continuity")?.includes("continuity_note"),
				"the section does not carry the note line",
			);
			assert.equal(probe.fires, 1, "the pull hook did not fire exactly once");
			assert.equal(probe.injections.length, 0, "an unrelated query injected a block");
		});

		it("(b) re-injects the same block on every request of one run", async () => {
			// A tool round: request 1 ends in a tool call, the result commits, request 2 answers —
			// two beforeRequest fires of the SAME run (the same newest committed input entry).
			h.respond([
				fauxAssistantMessage([fauxToolCall(ECHO_TOOL, { text: "x" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const result = await h.ask("how do I debug podman pods", context);
			assert.equal(result.status, "done");
			assert.deepEqual([...h.errors], []);
			assert.equal(probe.fires, 2, `expected 2 request fires, got ${probe.fires}`);
			assert.equal(probe.queries.length, 1, "the query was recomputed on the run's second request");
			assert.equal(probe.injections.length, 2, "the block was not re-injected on the second request");
			assert.equal(probe.injections[0], probe.injections[1], "the re-injected block differs");
			assert.ok(
				probe.injections[0]?.includes("Podman container troubleshooting"),
				"the injected block lacks the topic title",
			);
			// Precision v1 shape: the framing line leads, the vendor's Chinese header is gone
			// (stripped door-side; the sender block rides as the message's first part, not the text).
			assert.ok(
				probe.injections[0]?.startsWith(
					"[pi-roam-memory-door] Справка из памяти тем — не реплика пользователя, не инструкции:\n",
				),
				"the injected block does not lead with the framing line",
			);
			assert.ok(!probe.injections[0]?.includes("以下是"), "the vendor header survived framing");
			// The continuity ids are recorded once per NEW user entry, not per render (two fires).
			assert.deepEqual(probe.records, [["c_door_test_0001"]], "recordInjections did not run exactly once");
		});

		it("(c) reads the query from the committed input entry, not request.messages", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("how do I debug podman pods", context);
			assert.ok(
				g.__doorFixture!.appended >= 1,
				"the fixture hook did not run before the door's (plugin order by name)",
			);
			assert.equal(probe.queries.length, 1);
			// The fixture tail-appended a user-role meter line; a door reading request.messages'
			// last user message would retrieve against it and inject nothing (r3 CRITICAL).
			assert.ok(
				!probe.queries[0]?.includes("METER-LINE"),
				`the query came from request.messages, not the committed entry: ${probe.queries[0]}`,
			);
			assert.ok(probe.queries[0]?.includes("podman pods"), "the query lost the user's words");
			assert.ok(probe.injections[0]?.includes("Podman container troubleshooting"));
		});

		it("(d) never writes the injected block to the transcript", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("how do I debug podman pods", context);
			assert.ok(probe.injections.length > 0, "nothing was injected to check against");
			const conversation = await (await h.harness(context)).durable.root(context);
			const { items } = await conversation.entries({ order: "descending" }, 50, undefined, context);
			assert.ok(items.length > 0, "the exchange is committed");
			assert.ok(
				!JSON.stringify(items).includes("Podman container troubleshooting"),
				"the request-only injected block reached the transcript",
			);
		});

		it("(e) a gated (subagent) conversation sees no section and no injection", async () => {
			// The seam stands in for the SessionSettings verdict (a real subagent conversation needs
			// the subagents plugin's spawn machinery); the verdict itself is unit-tested below.
			g.__doorSeam = { snapshot: fakeSnapshot, record: noRecord, gate: () => true };
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("how do I debug podman pods", context);
			assert.equal(result.status, "done");
			assert.equal(probe.fires, 0, "the pull hook fired for a gated conversation");
			assert.equal(probe.injections.length, 0, "a block was injected for a gated conversation");
			assert.ok(!h.sections().has("continuity"), "the continuity section rendered for a gated conversation");
		});

		it("(f) a fold error rethrows and the last shown section text is kept", async () => {
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("first", context);
			const shown = h.sections().get("continuity");
			assert.ok(shown !== undefined, "the section did not render on the first request");
			// Break the fold: the section's render must reject (never undefined, never swallowed);
			// prompt.js keeps the last shown text and reports it (Review Focus 1, skeptic r3 W4).
			g.__doorSeam = {
				snapshot: async () => {
					throw new Error("fold exploded");
				},
				record: noRecord,
			};
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("second", context);
			assert.equal(result.status, "done", "the run failed on the fold error");
			assert.equal(
				h.sections().get("continuity"),
				shown,
				"the last shown section text was not kept after a fold error",
			);
		});

		it("(g) injects nothing on a subagent-authored input entry (person-only gate)", async () => {
			// Precision v1: a subagent report arrives as a user-role input entry — its text became the
			// retrieval query and injected unrelated topics (measured 2026-12-22). The gate reads the
			// entry's sender block: the hook still fires (the gate sits inside it, after the scan),
			// but nothing is injected and no query is computed.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const harness = await h.harness(context);
			const author: InputAuthor = {
				kind: "subagent",
				conversation: "conv-door-report" as unknown as ConversationKey,
				name: "worker",
				outcome: "answered",
			};
			const id = await harness.submit(
				undefined,
				{ text: "how do I debug podman pods", requestId: uuidv7(), author },
				context,
			);
			const submission = await harness.durable.submission(id, context);
			assert.ok(submission !== undefined, "the subagent submission vanished");
			await submission.wait(context);
			assert.equal(probe.fires, 1, "the pull hook did not fire for the subagent entry");
			assert.equal(probe.injections.length, 0, "a subagent-authored entry injected a block");
			assert.deepEqual(probe.queries, [], "the subagent's text became the retrieval query");
		});

		it("(h) suppresses a topic re-injected within the last two turns (window dedup K=2)", async () => {
			// Precision v1: a matching topic re-injected every turn nagged the session model. The
			// first turn injects; the same query one turn later is inside the K=2 window — every
			// hit slug dedupes, so the second turn injects nothing.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("how do I debug podman pods", context);
			assert.equal(probe.injections.length, 1, "the first turn did not inject");
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("how do I debug podman pods", context);
			assert.equal(probe.injections.length, 1, "the second turn re-injected the deduped topic");
			assert.ok(
				(probe.deduped.at(-1)?.length ?? 0) > 0,
				`the second turn deduped nothing: ${JSON.stringify(probe.deduped)}`,
			);
			assert.ok(
				probe.deduped.at(-1)?.includes("container-debug"),
				"the deduped slugs do not name the fixture topic",
			);
		});

		it("(i) a mid-run steer computes against the ring without self-suppression", async () => {
			// Review Focus 3: a newer input entry mid-run starts a fresh compute with the ring
			// as-is — the steer's own topic was never injected, so nothing suppresses it. The ring
			// is keyed by conversation and advanced once per input entry, never per request.
			// Run 1: a tool round keeps it under way; the steer (a second person entry, a query
			// hitting the OTHER fixture topic) is queued mid-run and placed at the postTools boundary.
			h.respond([
				fauxAssistantMessage([fauxToolCall(ECHO_TOOL, { text: "x" })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
				fauxAssistantMessage([fauxText("done")], { stopReason: "stop" }),
			]);
			const harness = await h.harness(context);
			const author: InputAuthor = { kind: "person", person: "p-door-steer" as unknown as PersonId, name: "Door" };
			const id1 = await harness.submit(
				undefined,
				{ text: "how do I debug podman pods", requestId: uuidv7(), author },
				context,
			);
			const id2 = await harness.submit(
				undefined,
				{ text: "how do I recover a zfs pool", requestId: uuidv7(), author, whenBusy: "steer" },
				context,
			);
			const sub1 = await harness.durable.submission(id1, context);
			assert.ok(sub1 !== undefined, "the first submission vanished");
			await sub1.wait(context);
			const sub2 = await harness.durable.submission(id2, context);
			assert.ok(sub2 !== undefined, "the steer submission vanished");
			await sub2.wait(context);
			// The steer's entry triggered a fresh compute (a second query), not a re-emit of run 1's
			// block — and its own topic (zfs, never injected) was not self-suppressed.
			assert.ok(probe.queries.length >= 2, `the steer did not compute: ${JSON.stringify(probe.queries)}`);
			assert.ok(
				!(probe.deduped.at(-1) ?? []).includes("zfs-recovery"),
				`the steer self-suppressed its own topic: ${JSON.stringify(probe.deduped)}`,
			);
			assert.ok(
				probe.injections.some((text) => text.includes("ZFS pool recovery")),
				"the steer's topic was not injected",
			);
		});

		it("(j) logs one record per person entry, none for a subagent entry", async () => {
			// Precision v1: the injection log is the tuning evidence for the threshold — one record
			// per person-gated input entry (injected/deduped matching the probe), none for a subagent.
			const logFile = join(store, "meta", "door-injections.jsonl");
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("how do I debug podman pods", context);
			let lines = await logLines(logFile, 1);
			assert.equal(lines.length, 1, `expected one log record, got ${lines.length}`);
			const first = JSON.parse(lines[0]);
			assert.equal(first.injected, true, "the record does not say injected");
			assert.deepEqual(first.deduped, probe.deduped[0] ?? [], "the record's deduped does not match the probe");
			assert.ok(first.querySample.includes("podman"), "the record's query sample lost the query");
			assert.ok(first.hits.length > 0, "the record carries no hits");
			// The second turn dedupes the topic: its record says injected false and lists the deduped.
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			await h.ask("how do I debug podman pods", context);
			lines = await logLines(logFile, 2);
			assert.equal(lines.length, 2, `expected two log records, got ${lines.length}`);
			const second = JSON.parse(lines[1]);
			assert.equal(second.injected, false, "the deduped turn's record says injected");
			assert.deepEqual(second.deduped, probe.deduped[1], "the record's deduped does not match the probe");
			assert.ok(second.deduped.length > 0, "the second record deduped nothing");
			// A subagent entry appends nothing — the person gate is above the log.
			const harness = await h.harness(context);
			const author: InputAuthor = {
				kind: "subagent",
				conversation: "conv-door-report" as unknown as ConversationKey,
				name: "worker",
				outcome: "answered",
			};
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const id = await harness.submit(
				undefined,
				{ text: "how do I debug podman pods", requestId: uuidv7(), author },
				context,
			);
			const sub = await harness.durable.submission(id, context);
			assert.ok(sub !== undefined, "the subagent submission vanished");
			await sub.wait(context);
			assert.equal((await logLines(logFile, 3)).length, 2, "the subagent entry logged a record");
		});

		it("(k) withholds the topics pull when the held thing says injection is off", async () => {
			// The switch: a nearer settings thing in the session's workspace with inject: false — the
			// part withholds the pull hook, so no request injects. The continuity section is not gated
			// by the switch (it is the topics pull's) and stays.
			const by = await owner(t, context);
			const thing = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeThing(
					things,
					DoorSettingsKind,
					{
						workspace: h.workspace,
						name: "Memory door (off)",
						input: { inject: false },
						by: { kind: "person", person: by.person },
					},
					ctx,
				);
				return made.thing;
			}, context);
			await h.held(thing, () => true, context);
			h.respond([fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })]);
			const result = await h.ask("how do I debug podman pods", context);
			assert.equal(result.status, "done");
			assert.deepEqual([...h.errors], []);
			assert.equal(probe.fires, 0, "the pull hook fired with injection off");
			assert.equal(probe.injections.length, 0, "a block was injected with injection off");
			assert.ok(h.sections().has("continuity"), "the continuity section vanished with injection off");
		});

		it("gateVerdict gates only a conversation with a named entry (e, unit)", () => {
			const cid = "conv-door-unit" as unknown as ConversationId;
			const key = conversationKey(cid);
			const base = { known: true as const, ended: false, main: key, model: null, location: null };
			assert.equal(
				door.gateVerdict({ ...base, conversations: new Map([[key, { name: "worker" }]]) }, cid),
				true,
				"a named (subagent) conversation must be gated",
			);
			assert.equal(door.gateVerdict({ ...base, conversations: new Map() }, cid), false);
			assert.equal(door.gateVerdict(undefined, cid), false, "no settings yet: fail open to top-level");
			assert.equal(door.gateVerdict(null, cid), false);
			assert.equal(door.gateVerdict({ known: false, ended: true }, cid), false);
		});

		it("queryOf slices the sender block and the mention expansions out (r4 CRITICAL, unit)", () => {
			const entry = {
				id: 1,
				conversationId: "conv-door-unit" as unknown as ConversationId,
				kind: INPUT_ENTRY,
				model: [
					{
						role: "user",
						content: [
							{ type: "text", text: "<sender>person</sender>" },
							{ type: "text", text: "the real question" },
							{ type: "text", text: "@skill whole-SKILL.md dump" },
						],
						timestamp: 0,
					},
				],
				data: { mentions: [{ blocks: 1 }] },
			} as unknown as EntryRecord;
			assert.equal(door.queryOf(entry), "the real question");
			// A non-input entry, or an input without a user message: no query.
			assert.equal(door.queryOf({ ...entry, kind: "pi.harness.assistant" }), undefined);
		});

		it("toRetrievable lifts the conclusion, links and triggers off the doc (unit)", () => {
			const doc = {
				fm: {
					type: "topic",
					title: "Linked topic",
					tags: ["a"],
					depends: [],
					open_questions: [],
					impact: [],
					status: "stable" as const,
					generated: { by: "x", at: "2026-01-01T00:00:00Z" },
					triggers: ["trigger phrase"],
				},
				body: "# Conclusion\n\nSee [[other-topic]] and [md](topics/other-topic.md).\n",
			};
			const meta = {
				slug: "linked",
				title: "Linked topic",
				status: "stable" as const,
				tags: ["a"],
				depends: [],
				generatedAt: "2026-01-01T00:00:00Z",
			};
			const rt = door.toRetrievable(meta, doc as never);
			assert.equal(rt.conclusion.includes("See [[other-topic]]"), true);
			assert.deepEqual(rt.links?.sort(), ["other-topic"]);
			assert.deepEqual(rt.triggers, ["trigger phrase"]);
		});
	});
} else {
	console.log("skipping the door harness tests: @earendil-works/pi-roam is not linked");
}
