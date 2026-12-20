// The threshold field on the tools kind, on a kind server: a thing that never wrote one reads the default, the method
// writes and re-reads, invalid values are refused by the schema, and the switches keep working beside it. This suite
// loads the real plugin through `kindServer`, so it needs `@earendil-works/p4` at runtime (see the README's
// development note); on a clean checkout p4 is imported dynamically and the suite skips itself when p4 is absent.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { SessionId, WorkspaceId } from "@earendil-works/p4/v1";
import type { KindServer } from "@earendil-works/p4/v1/testing";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let p4: typeof import("@earendil-works/p4/v1") | null = null;
let testing: typeof import("@earendil-works/p4/v1/testing") | null = null;
let plugin: typeof import("../plugin.ts") | null = null;
let contract: typeof import("../contract.ts") | null = null;
let server: typeof import("../server.ts") | null = null;
try {
	p4 = await import("@earendil-works/p4/v1");
	testing = await import("@earendil-works/p4/v1/testing");
	plugin = await import("../plugin.ts");
	contract = await import("../contract.ts");
	server = await import("../server.ts");
} catch {
	p4 = testing = plugin = contract = server = null;
}

if (p4 && testing && plugin && contract && server) {
	// Bound as consts so the suite body keeps the names the tests were written with.
	const { BACKGROUND_CONTEXT: context, until } = p4;
	const { kindServer, refused, within } = testing;
	const { contextControlPlugin } = plugin;
	const { ContextToolsKind, DEFAULT_METER_THRESHOLD } = contract;

	describe("the threshold field on the tools kind", () => {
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

		it("reads the default threshold for a thing that never wrote one", async () => {
			// A v2-shaped input, no meterThreshold: the thing predates the field's value being started.
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await until(
					ref.meterThreshold!,
					(value) => value === DEFAULT_METER_THRESHOLD,
					within("the threshold of a thing that never wrote one", ctx),
				);
			});
		});

		it("sets and re-reads the threshold", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [], meterThreshold: DEFAULT_METER_THRESHOLD });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.setMeterThreshold!({ threshold: 0.8 }, ctx);
				await until(
					ref.meterThreshold!,
					(value) => value === 0.8,
					within("the set threshold", ctx),
				);
			});
		});

		it("refuses a threshold outside (schema-checked, not stored)", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [], meterThreshold: DEFAULT_METER_THRESHOLD });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await refused(ref.setMeterThreshold!({ threshold: 1.5 }, ctx), "invalid");
				await refused(ref.setMeterThreshold!({ threshold: -0.1 }, ctx), "invalid");
				await refused(ref.setMeterThreshold!({ threshold: "x" as never }, ctx), "invalid");
				await until(
					ref.meterThreshold!,
					(value) => value === DEFAULT_METER_THRESHOLD,
					within("the untouched threshold", ctx),
				);
			});
		});

		it("keeps the switches working beside it", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [], meterThreshold: DEFAULT_METER_THRESHOLD });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.switchTool!({ tool: "mark", on: false }, ctx);
				await until(
					ref.disabled!,
					(off) => off.includes("mark"),
					within("the flipped switch", ctx),
				);
				await until(
					ref.meterThreshold!,
					(value) => value === DEFAULT_METER_THRESHOLD,
					within("the untouched threshold", ctx),
				);
			});
		});
	});
} else {
	console.log("threshold.test.ts: skipped — @earendil-works/p4 is not linked");
}