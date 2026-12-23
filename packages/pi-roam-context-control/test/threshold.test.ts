// The threshold field on the tools kind, on a kind server: a thing that never wrote one reads the default, the method
// writes and re-reads, invalid values are refused by the schema, and the switches keep working beside it. This suite
// loads the real plugin through `kindServer`, so it needs `@earendil-works/pi-roam` at runtime (see the README's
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
	const { ContextToolsKind, ContextToolsKindV4, ContextToolsKindV5, ContextToolsKindV6, DEFAULT_METER_THRESHOLD } = contract;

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
				await ref.switchTool!({ tool: "curate", on: false }, ctx);
				await until(
					ref.disabled!,
					(off) => off.includes("curate"),
					within("the flipped switch", ctx),
				);
				await until(
					ref.meterThreshold!,
					(value) => value === DEFAULT_METER_THRESHOLD,
					within("the untouched threshold", ctx),
				);
			});
		});

		it("a v7 thing defaults the curate switch on and can switch it off", async () => {
			// Version 7's switch list is `prune` and `curate` alone: the curate switch defaults on, flips off, and
			// the read tick gives it; the retired names are not among the switches at all.
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await until(
					ref.disabled!,
					(off) => off.length === 0,
					within("the defaults-off list", ctx),
				);
				await ref.switchTool!({ tool: "curate", on: false }, ctx);
				await until(
					ref.disabled!,
					(off) => off.includes("curate"),
					within("the flipped curate switch", ctx),
				);
				// The read tick gives it: the holder's Use read answers the switched-off set.
				await until(
					ref.disabled!,
					(off) => off.includes("curate") && !off.includes("prune"),
					within("the read tick's switches", ctx),
				);
			});
		});

		it("a v4 holder reads and is answered the switches it knows", async () => {
			// A thing made at version 4 (its contract knows `prune` and `mark` alone), read through the same server:
			// its disabled list carries the switches it knows, and the switch method answers them — `inspect` is not
			// among them, and a call naming it is refused by the version-4 contract's own schema.
			const s4 = await kindServer(
				{ name: contextControlPlugin.name, root: ROOT, server: server.default },
				ContextToolsKindV4,
				context,
			);
			try {
				// The version-4 server is its own instance: its own place and person, not the suite's.
				const where4 = await s4.workspace(`case-v4-${++n}` as SessionId);
				const ann4 = await s4.person("Ann", where4);
				const thing = await s4.thingIn(where4, "ctx-v4", { disabled: [] });
				await s4.holding(ann4, where4, thing, async (ref, ctx) => {
					await until(
						ref.disabled!,
						(off) => off.length === 0,
						within("the v4 holder's defaults", ctx),
					);
					await ref.switchTool!({ tool: "mark", on: false }, ctx);
					await until(
						ref.disabled!,
						(off) => off.includes("mark") && !(off as readonly string[]).includes("inspect"),
						within("the v4 holder's flipped switch", ctx),
					);
					await refused(
						ref.switchTool!({ tool: "inspect" as never, on: false }, ctx),
						"invalid",
					);
				});
			} finally {
				s4.close();
			}
		});

		it("a thing made before v5 reads no inspect in its disabled list", async () => {
			// The default seed's shape: a made thing with no switches off reads an empty list — which never carries
			// `inspect`, the switch a version-4 thing could not have written — and the default threshold.
			const thing = await s.thingIn(where, "ctx-old", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await until(
					ref.disabled!,
					(off) => off.length === 0 && !(off as readonly string[]).includes("inspect"),
					within("the pre-v5 disabled list", ctx),
				);
				await until(
					ref.meterThreshold!,
					(value) => value === DEFAULT_METER_THRESHOLD,
					within("the default threshold", ctx),
				);
			});
		});

		it("a v5 holder reads and is answered the switches it knows", async () => {
			// A thing made at version 5 (its contract knows `prune`, `mark` and `inspect`), read through a server of
			// that version, as the v4 case above: `reword` is not among its switches, and a call naming it is refused by
			// the version-5 contract's own schema.
			const s5 = await kindServer(
				{ name: contextControlPlugin.name, root: ROOT, server: server.default },
				ContextToolsKindV5,
				context,
			);
			try {
				const where5 = await s5.workspace(`case-v5-${++n}` as SessionId);
				const ann5 = await s5.person("Ann", where5);
				const thing = await s5.thingIn(where5, "ctx-v5", { disabled: [] });
				await s5.holding(ann5, where5, thing, async (ref, ctx) => {
					await until(ref.disabled!, (off) => off.length === 0, within("the v5 holder's defaults", ctx));
					await ref.switchTool!({ tool: "inspect", on: false }, ctx);
					await until(
						ref.disabled!,
						(off) => off.includes("inspect") && !(off as readonly string[]).includes("reword"),
						within("the v5 holder's flipped switch", ctx),
					);
					await refused(ref.switchTool!({ tool: "reword" as never, on: false }, ctx), "invalid");
				});
			} finally {
				s5.close();
			}
		});

		it("a v6-shaped input reads the compaction engine default off", async () => {
			// A make input of the version-6 shape (no compactionEngine): accepted, and the engine reads its default.
			const thing = await s.thingIn(where, "ctx-v6-shaped", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await until(
					ref.compactionEngine!,
					(engine) => engine === "off",
					within("the default compaction engine", ctx),
				);
			});
		});

		it("sets and re-reads the compaction engine", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [], compactionEngine: "off" });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.setCompactionEngine!({ engine: "pi-vcc" }, ctx);
				await until(
					ref.compactionEngine!,
					(engine) => engine === "pi-vcc",
					within("the set compaction engine", ctx),
				);
				// The method answers the engine as it landed.
				await ref.setCompactionEngine!({ engine: "off" }, ctx);
				await until(
					ref.compactionEngine!,
					(engine) => engine === "off",
					within("the reset compaction engine", ctx),
				);
			});
		});

		it("refuses an unknown compaction engine (schema-checked, not stored)", async () => {
			const thing = await s.thingIn(where, "ctx", { disabled: [] });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await refused(ref.setCompactionEngine!({ engine: "llama.cpp" as never }, ctx), "invalid");
				await refused(ref.setCompactionEngine!({ engine: "on" as never }, ctx), "invalid");
				await until(
					ref.compactionEngine!,
					(engine) => engine === "off",
					within("the untouched compaction engine", ctx),
				);
			});
		});

		it("a v6 holder reads and is answered the switches it knows", async () => {
			// A thing made at version 6 (its contract knows `prune`, `mark`, `inspect` and `reword`, and no
			// compaction engine), read through a server of that version: version 7 narrowed the list to `prune`
			// and `curate`, so the v6 holder is answered the members it knows — `curate` filtered out of its reads
			// and answers, and a call naming it is refused by the version-6 contract's own schema.
			const s6 = await kindServer(
				{ name: contextControlPlugin.name, root: ROOT, server: server.default },
				ContextToolsKindV6,
				context,
			);
			try {
				const where6 = await s6.workspace(`case-v6-${++n}` as SessionId);
				const ann6 = await s6.person("Ann", where6);
				const thing = await s6.thingIn(where6, "ctx-v6", { disabled: [] });
				await s6.holding(ann6, where6, thing, async (ref, ctx) => {
					await until(ref.disabled!, (off) => off.length === 0, within("the v6 holder's defaults", ctx));
					await ref.switchTool!({ tool: "inspect", on: false }, ctx);
					await until(
						ref.disabled!,
						(off) => off.includes("inspect") && !(off as readonly string[]).includes("curate"),
						within("the v6 holder's flipped switch", ctx),
					);
					await refused(ref.switchTool!({ tool: "curate" as never, on: false }, ctx), "invalid");
				});
			} finally {
				s6.close();
			}
		});
	});
} else {
	console.log("threshold.test.ts: skipped — @earendil-works/pi-roam is not linked");
}