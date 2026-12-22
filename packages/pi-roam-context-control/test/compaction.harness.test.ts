// The plugin-on-a-harness suite for the compaction contribution: it loads the real plugin through pi-roam's test harness, so
// it needs `@earendil-works/pi-roam` at runtime (see the README's development note); on a clean checkout there is nothing to
// resolve it against, so pi-roam is imported dynamically and the suite skips itself when pi-roam is absent. The type-only imports
// are erased at runtime, so this file loads without pi-roam either way.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { BACKGROUND_TOKENS, KEEP_RECENT_TOKENS, modelKey } from "../compaction.ts";
import type { ContextToolsInput } from "../contract.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let worker: typeof import("@earendil-works/pi-roam/v1/worker") | null = null;
let serverApi: typeof import("@earendil-works/pi-roam/v1/server") | null = null;
let harnessApi: typeof import("@earendil-works/pi-roam/v1/worker/harness") | null = null;
let contract: typeof import("../contract.ts") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	worker = await import("@earendil-works/pi-roam/v1/worker");
	serverApi = await import("@earendil-works/pi-roam/v1/server");
	harnessApi = await import("@earendil-works/pi-roam/v1/worker/harness");
	contract = await import("../contract.ts");
} catch {
	roam = testing = worker = serverApi = harnessApi = contract = null;
}

if (roam && testing && worker && serverApi && harnessApi && contract) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context } = roam;
	const { TEST_MODEL_PROVIDER, owner, testHarness, testServer } = testing;
	const { Things, makeThing } = serverApi;
	const { ContextToolsKind } = contract;
	const { HarnessSettings, SessionSettings } = harnessApi;
	/** The composed run settings, as the harness composes them. */
	type RunSettings = { readonly compaction?: Record<string, unknown> };
	/** The faux model's window: the reserve is scaled to it, so the tests pin the scaled numbers, never a guess. */
	const WINDOW = 128_000;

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

		/** The composed run settings once `done` holds: the contribution settles in frames (its object activates once
		 *  the holding first publishes, its followed source attaches a frame later, and the window arrives through
		 *  the part's effect), so each test waits for the value it pinned rather than reading once. */
		async function settingsUntil(done: (settings: RunSettings) => boolean): Promise<RunSettings> {
			await (await h.harness(context)).ready(context);
			const registry = await h.host.registry(HarnessSettings, context);
			let last: RunSettings | undefined;
			for (let i = 0; i < 150; i++) {
				last = registry.value as RunSettings;
				if (done(last)) return last;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			assert.fail(`the contribution never reached the pinned value: ${JSON.stringify(last)}`);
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

		it("contributes the full compaction settings for the session's model", async () => {
			// No nearer thing: the seeded thing's defaults apply. The faux model's window is 128_000, so the default
			// fraction gives 6_400, clamped up to 8_192 — the window-scaled reserve, Durable's other fields verbatim.
			const { compaction } = await settingsUntil((s) => s.compaction?.reserveTokens === 8_192);
			assert.deepEqual(compaction, {
				enabled: true,
				reserveTokens: 8_192,
				keepRecentTokens: KEEP_RECENT_TOKENS,
				backgroundTokens: BACKGROUND_TOKENS,
			});
		});

		it("keeps Durable's other fields verbatim, with no overrides key by default", async () => {
			const { compaction } = await settingsUntil((s) => s.compaction?.reserveTokens === 8_192);
			assert.equal(compaction?.enabled, true);
			assert.equal(compaction?.keepRecentTokens, KEEP_RECENT_TOKENS);
			assert.equal(compaction?.backgroundTokens, BACKGROUND_TOKENS);
			assert.ok(!("modelOverrides" in (compaction ?? {})), "an empty overrides map is omitted, not {}");
		});

		it("gives an overridden model its absolute, verbatim", async () => {
			const choice = await sessionModel();
			const key = modelKey(choice.provider, choice.model);
			await holdNearer(
				{ disabled: [], compactionReserveOverrides: { [key]: 65_536 } },
				"Context control (override)",
			);
			const { compaction } = await settingsUntil((s) => s.compaction?.reserveTokens === 65_536);
			assert.deepEqual(compaction?.modelOverrides, { [key]: { reserveTokens: 65_536 } });
		});

		it("re-contributes when the fraction changes", async () => {
			// A nearer thing with fraction 0.25: 128_000 * 0.25 = 32_000, inside the clamp — the holding republishes,
			// the contribution follows, and the window-scaled reserve is what the harness reads.
			await holdNearer({ disabled: [], compactionKeepFraction: 0.25 }, "Context control (fraction)");
			const { compaction } = await settingsUntil((s) => s.compaction?.reserveTokens === 32_000);
			assert.equal(compaction?.reserveTokens, 32_000);
		});

		it("survives a worker reload", async () => {
			const before = await settingsUntil((s) => s.compaction?.reserveTokens === 8_192);
			await h.reload(context);
			const after = await settingsUntil((s) => s.compaction?.reserveTokens === 8_192);
			assert.deepEqual(after.compaction, before.compaction, "the contribution is re-made, not lost");
			assert.deepEqual(
				[...h.errors].filter((error) => JSON.stringify(error).includes("settings")),
				[],
				"no registry-conflict report over the reload",
			);
		});
	});
} else {
	console.log("skipping the compaction harness tests: @earendil-works/pi-roam is not linked");
}
