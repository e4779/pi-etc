// The plugin on the server: the door's settings kind's `inject` value, a value per thing
// (`memoryDoorPlugin.thingValue`), served with `thingServer`: the seed starts it from its input, the
// method writes it in the value's transaction. The kind's members are the kind's own; its things' ids
// are the value's (the value is the kind's own).

import { bool, defineFacet, type Ctx, type PiRoamPrincipal, type ThingId } from "@earendil-works/pi-roam/v1";
import { type ThingImplementArgs, type ThingImplementation, thingServer } from "@earendil-works/pi-roam/v1/server";
import { DoorSettingsKind, type DoorSettingsInput } from "./contract.ts";
import { memoryDoorPlugin } from "./plugin.ts";

/** The kind's inject values, a value per thing: injection on until written. */
const Injects = memoryDoorPlugin.thingValue(DoorSettingsKind, "inject", {
	version: 1,
	schema: bool(),
	empty: true,
});

export default defineFacet((host) => {
	const implementation = {
		values: [Injects],
		implement: ({ thing, self }: ThingImplementArgs<typeof DoorSettingsKind["contract"]>) => {
			// The kind's own id is the value's (the value is the kind's own); TypeScript can't follow it
			// through the generic kind, as the context-control's server does.
			const inject = Injects.at(self, thing as never);
			return {
				inject: () => inject.value,
				setInject: async ({ inject: on }: { inject: boolean }, ctx: Ctx<PiRoamPrincipal>) => {
					await inject.update(() => on, ctx);
					return on;
				},
			};
		},
		making: async ({ thing, input }: { thing: ThingId; input: DoorSettingsInput }, ctx: Ctx<PiRoamPrincipal>) => {
			await Injects.start(thing as never, input.inject, ctx);
		},
	};
	// `DoorSettingsKind`'s members are the kind's own; its things' ids are the value's (the value is the kind's own).
	thingServer(
		host,
		DoorSettingsKind,
		implementation as unknown as ThingImplementation<
			typeof DoorSettingsKind["contract"],
			DoorSettingsInput,
			undefined
		>,
	);
});