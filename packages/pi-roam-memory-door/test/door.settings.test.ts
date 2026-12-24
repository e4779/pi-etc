// The door's settings kind on a kind server: a made thing's injection starts from its input, the
// method writes and re-reads it, and an invalid value is refused by the schema (never stored). This
// suite loads the real plugin through `kindServer`, so it needs `@earendil-works/pi-roam` at runtime
// (not published on npm yet): pi-roam is imported dynamically and, when it is absent, the suite is
// skipped instead of the file failing to load. The seed's default (injection on) is proven by the
// harness suite, where the seeded thing is held and the pull hook fires with it.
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
	const { memoryDoorPlugin } = plugin;
	const { DoorSettingsKind } = contract;

	describe("the door's settings kind", () => {
		let s: KindServer<typeof DoorSettingsKind>;
		let ann: Awaited<ReturnType<KindServer<typeof DoorSettingsKind>["person"]>>;
		let where: WorkspaceId;
		let n = 0;
		beforeEach(async () => {
			s = await kindServer(
				{ name: memoryDoorPlugin.name, root: ROOT, server: server.default },
				DoorSettingsKind,
				context,
			);
			where = await s.workspace(`case-${++n}` as SessionId);
			ann = await s.person("Ann", where);
		});
		afterEach(() => s.close());

		it("starts a made thing's injection from its input", async () => {
			const thing = await s.thingIn(where, "door off", { inject: false });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await until(ref.inject!, (value) => value === false, within("the made thing's injection", ctx));
			});
		});

		it("setInject writes and re-reads", async () => {
			const thing = await s.thingIn(where, "door", { inject: true });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await ref.setInject!({ inject: false }, ctx);
				await until(ref.inject!, (value) => value === false, within("the switched-off injection", ctx));
				await ref.setInject!({ inject: true }, ctx);
				await until(ref.inject!, (value) => value === true, within("the switched-on injection", ctx));
			});
		});

		it("refuses an invalid inject (schema-checked, not stored)", async () => {
			const thing = await s.thingIn(where, "door", { inject: true });
			await s.holding(ann, where, thing, async (ref, ctx) => {
				await refused(ref.setInject!({ inject: "yes" as never }, ctx), "invalid");
				await until(ref.inject!, (value) => value === true, within("the untouched injection", ctx));
			});
		});
	});
} else {
	console.log("skipping the door settings tests: @earendil-works/pi-roam is not linked");
}