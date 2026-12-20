// The plugin-on-a-harness suite for the compaction contribution: it loads the real plugin through p4's test harness, so
// it needs `@earendil-works/p4` at runtime (see the README's development note); on a clean checkout there is nothing to
// resolve it against, so p4 is imported dynamically and the suite skips itself when p4 is absent. The type-only imports
// are erased at runtime, so this file loads without p4 either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/p4/v1/testing";
import { DURABLE_RESERVE_TOKENS, KEEP_RECENT_TOKENS, BACKGROUND_TOKENS, modelKey } from "../compaction.ts";
import type { ContextToolsInput } from "../contract.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let p4: typeof import("@earendil-works/p4/v1") | null = null;
let testing: typeof import("@earendil-works/p4/v1/testing") | null = null;
let worker: typeof import("@earendil-works/p4/v1/worker") | null = null;
let serverApi: typeof import("@earendil-works/p4/v1/server") | null = null;
let harnessApi: typeof import("@earendil-works/p4/v1/worker/harness") | null = null;
let contract: typeof import("../contract.ts") | null = null;
try {
	p4 = await import("@earendil-works/p4/v1");
	testing = await import("@earendil-works/p4/v1/testing");
	worker = await import("@earendil-works/p4/v1/worker");
	serverApi = await import("@earendil-works/p4/v1/server");
	harnessApi = await import("@earendil-works/p4/v1/worker/harness");
	contract = await import("../contract.ts");
} catch {
	p4 = testing = worker = serverApi = harnessApi = contract = null;
}

if (p4 && testing && worker && serverApi && harnessApi && contract) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = p4;
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;
	const { HarnessSettings, SessionSettings } = harnessApi;
	/** Durable's run settings the plugins give, as the harness composes them. */
	type RunSettings = { readonly compaction?: Record<string, unknown> };

	describe("the compaction contribution on a test harness", () => {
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

		/** The session's model choice, once the harness is ready: the override key is built from it, never hardcoded. */
		async function sessionModel(): Promise<{ readonly provider: string; readonly model: string }> {
			await (await h.harness(context)).ready(context);
			const session = (await h.host.registry(SessionSettings, context)).value;
			const model = session !== undefined && session !== null && session.known ? session.model : null;
			assert.ok(model !== null, `the session has a model choice: ${JSON.stringify(session)}`);
			return { provider: model.provider, model: model.model };
		}

		/** The composed run settings, polled until the plugin's contribution has settled (its object activates once
		 *  the holding first publishes, and its followed source attaches a frame later). */
		async function settings(): Promise<RunSettings> {
			await (await h.harness(context)).ready(context);
			const registry = await h.host.registry(HarnessSettings, context);
			let last: RunSettings | undefined;
			for (let i = 0; i < 100; i++) {
				last = registry.value as RunSettings;
				if (last.compaction !== undefined) return last;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			assert.fail(`the compaction contribution never settled: ${JSON.stringify(last)}`);
		}

		/** A nearer thing of the kind made in the session's workspace with `input`, held for the session; its id. */
		async function holdNearer(
			input: ContextToolsInput,
			name: string,
		): Promise<string> {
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
			return thing;
		}

		it("contributes the full compaction settings by default", async () => {
			// No nearer thing: the seeded thing's defaults apply. The model's window is not reachable from the
			// worker's contribution (SessionModels needs a harness context to hold), so the reserve is Durable's
			// 16384 fallback — never a guess — and the other fields are Durable's defaults verbatim.
			const { compaction } = await settings();
			assert.deepEqual(compaction, {
				enabled: true,
				reserveTokens: DURABLE_RESERVE_TOKENS,
				keepRecentTokens: KEEP_RECENT_TOKENS,
				backgroundTokens: BACKGROUND_TOKENS,
			});
		});

		it("keeps Durable's other fields verbatim, with no overrides key by default", async () => {
			const { compaction } = await settings();
			assert.equal(compaction?.enabled, true);
			assert.equal(compaction?.keepRecentTokens, KEEP_RECENT_TOKENS);
			assert.equal(compaction?.backgroundTokens, BACKGROUND_TOKENS);
			assert.ok(!("modelOverrides" in (compaction ?? {})), "an empty overrides map is omitted, not {}");
		});

		it("gives an overridden model its absolute, verbatim", async () => {
			const choice = await sessionModel();
			const key = modelKey(choice.provider, choice.model);
			await holdNearer({ disabled: [], compactionReserveOverrides: { [key]: 65_536 } }, "Context control (override)");
			const { compaction } = await settings();
			assert.equal(compaction?.reserveTokens, 65_536, "the override wins over the scaled reserve verbatim");
			assert.deepEqual(compaction?.modelOverrides, { [key]: { reserveTokens: 65_536 } });
		});

		it("re-contributes when the holding changes under it", async () => {
			const choice = await sessionModel();
			const key = modelKey(choice.provider, choice.model);
			// The default is what the harness reads while only the seeded thing is held; the holding republishes when
			// a nearer thing arrives, the contribution follows, and the new nearest thing's override is what it reads.
			assert.equal((await settings()).compaction?.reserveTokens, DURABLE_RESERVE_TOKENS);
			await holdNearer(
				{ disabled: [], compactionReserveOverrides: { [key]: 65_536 } },
				"Context control (override)",
			);
			assert.equal((await settings()).compaction?.reserveTokens, 65_536);
		});

		it("survives a worker reload", async () => {
			const before = await settings();
			await h.reload(context);
			const after = await settings();
			assert.deepEqual(after.compaction, before.compaction, "the contribution is re-made, not lost");
			assert.deepEqual(
				[...h.errors].filter((error) => JSON.stringify(error).includes("settings")),
				[],
				"no registry-conflict report over the reload",
			);
		});
	});
} else {
	console.log("skipping the compaction harness tests: @earendil-works/p4 is not linked");
}
