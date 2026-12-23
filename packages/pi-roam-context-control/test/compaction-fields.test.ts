// The two compaction fields on the tools kind, on a kind server: a thing made before this version reads the default
// fraction and an empty overrides map, `setCompaction` writes either field (or both in one call) and re-reads, values
// outside the schema are refused by the schema and never stored, and the switches keep working beside the fields.
// This suite loads the real plugin through `kindServer`, so it needs `@earendil-works/pi-roam` at runtime (see the README's
// development note); on a clean checkout pi-roam is imported dynamically and the suite skips itself when pi-roam is absent.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { KindServer } from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let roam: typeof import("@earendil-works/pi-roam/v1") | null = null;
let testing: typeof import("@earendil-works/pi-roam/v1/testing") | null = null;
let plugin: typeof import("../plugin.ts") | null = null;
let contract: typeof import("../contract.ts") | null = null;
let server: typeof import("../server.ts") | null = null;
try {
	roam = await import("@earendil-works/pi-roam/v1");
	testing = await import("@earendil-works/pi-roam/v1/testing");
	plugin = await import("../plugin.ts");
	contract = await import("../contract.ts");
	server = await import("../server.ts");
} catch {
	roam = testing = plugin = contract = server = null;
}

if (roam && testing && plugin && contract && server) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context, until } = roam;
	const { kindServer, refused, within } = testing;
	const { contextControlPlugin } = plugin;
	const { ContextToolsKind, DEFAULT_COMPACTION_OVERRIDES } = contract;
	const { DEFAULT_KEEP_FRACTION } = await import("../compaction.ts");

	describe("the compaction fields on the tools kind", () => {
		let s: KindServer<typeof ContextToolsKind>;
		let ann: Awaited<ReturnType<KindServer<typeof ContextToolsKind>["person"]>>;
		let where: WorkspaceId;
		let n = 0;
		beforeEach(async () => {
			s = await kindServer(
				{ name: contextControlPlugin.name, root: ROOT, server: server.default },
				ContextToolsKind,
				context,
			);
			// The kind seeds its one thing in Pi, so a case's own thing lives in a place of its own below Pi.
			where = await s.workspace(`case-${++n}` as SessionId);
			ann = await s.person("Ann", where);
		});
		afterEach(() => s.close());

		it("reads the defaults for a thing made before this version", async () => {
			// A v3-shaped input, no compaction fields: the thing predates the fields' values being started.
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await until(
					ref.compactionKeepFraction!,
					(value) => value === DEFAULT_KEEP_FRACTION,
					within("the fraction of a thing made before this version", ctx),
				);
				await until(
					ref.compactionReserveOverrides!,
					(overrides) => { assert.deepStrictEqual(overrides, DEFAULT_COMPACTION_OVERRIDES); return true; },
					within("the overrides of a thing made before this version", ctx),
				);
			});
		});

		it("sets and re-reads the fraction", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.setCompaction!({ fraction: 0.2 }, ctx);
				await until(
					ref.compactionKeepFraction!,
					(value) => value === 0.2,
					within("the set fraction", ctx),
				);
			});
		});

		it("sets and re-reads the overrides map", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.setCompaction!({ overrides: { "p/m": 65_536 } }, ctx);
				await until(
					ref.compactionReserveOverrides!,
					(overrides) => { assert.deepStrictEqual(overrides, { "p/m": 65_536 }); return true; },
					within("the set overrides", ctx),
				);
			});
		});

		it("sets both in one call", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.setCompaction!({ fraction: 0.1, overrides: { "p/m": 8_192 } }, ctx);
				await until(
					ref.compactionKeepFraction!,
					(value) => value === 0.1,
					within("the set fraction of one call", ctx),
				);
				await until(
					ref.compactionReserveOverrides!,
					(overrides) => { assert.deepStrictEqual(overrides, { "p/m": 8_192 }); return true; },
					within("the set overrides of one call", ctx),
				);
			});
		});

		it("refuses a fraction outside 0..0.5 (schema-checked, not stored)", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await refused(ref.setCompaction!({ fraction: 0.6 }, ctx), "invalid");
				await refused(ref.setCompaction!({ fraction: -0.1 }, ctx), "invalid");
				await refused(ref.setCompaction!({ fraction: "x" as never }, ctx), "invalid");
				await until(
					ref.compactionKeepFraction!,
					(value) => value === DEFAULT_KEEP_FRACTION,
					within("the untouched fraction", ctx),
				);
			});
		});

		it("refuses a malformed overrides map (schema-checked, not stored)", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await refused(ref.setCompaction!({ overrides: { "p/m": 1.5 } as never }, ctx), "invalid");
				await refused(ref.setCompaction!({ overrides: { "p/m": -1 } }, ctx), "invalid");
				await refused(ref.setCompaction!({ overrides: { "p/m": "big" } as never }, ctx), "invalid");
				// A numeric key is not a case to refuse: JavaScript stores `{ 1: 5 }` as `{ "1": 5 }` (the key is a
				// string by the time any schema sees it), which is a valid map. What a non-object map looks like on the
				// wire is an array, and that is refused.
				await refused(ref.setCompaction!({ overrides: [1, 2] as never }, ctx), "invalid");
				await until(
					ref.compactionReserveOverrides!,
					(overrides) => { assert.deepStrictEqual(overrides, DEFAULT_COMPACTION_OVERRIDES); return true; },
					within("the untouched overrides", ctx),
				);
			});
		});

		it("keeps the switches working beside it", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.switchTool!({ tool: "curate", on: false }, ctx);
				await until(
					ref.disabled!,
					(off) => off.includes("curate"),
					within("the flipped switch", ctx),
				);
				await until(
					ref.compactionKeepFraction!,
					(value) => value === DEFAULT_KEEP_FRACTION,
					within("the untouched fraction", ctx),
				);
				await until(
					ref.compactionReserveOverrides!,
					(overrides) => { assert.deepStrictEqual(overrides, DEFAULT_COMPACTION_OVERRIDES); return true; },
					within("the untouched overrides", ctx),
				);
			});
		});
	});
} else {
	console.log("compaction-fields.test.ts: skipped — @earendil-works/pi-roam is not linked");
}
