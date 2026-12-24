// The door's settings kind (`e4779.memory-door.settings`): the topics-injection switch — one boolean,
// seeded in Pi (the Pi-wide default, on), flipped by its Edit tick. The worker's topics-pull hook is
// given only while the held thing says injection is on; the continuity section and the kb tools are
// not gated by it (the switch is the topics pull's). Data only: every facet imports it.

import { type InputOf, admin, bool, editor, method, obj, viewer } from "@earendil-works/pi-roam/v1";
import { memoryDoorPlugin } from "./plugin.ts";
import { messages } from "./messages.ts";

/** The door's settings: whether the topics pull injects (`inject`), one boolean per thing. */
export const DoorSettingsKind = memoryDoorPlugin.thing("settings", {
	version: 1,
	// Override here: people at Editor make one nearer, agents only at Admin (it changes what agents get).
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: { inject: bool() },
	methods: {
		/** Sets the injection switch; answers it as it landed. */
		setInject: method(obj({ inject: bool() }), bool()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["inject"], atLeast: viewer },
		use: { label: messages.message("tickUse"), for: "agents", gives: ["read"], atLeast: viewer },
		// An editing tick gives the reading one (target §3).
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "setInject"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({ inject: bool() }),
	seed: { name: "Memory door", input: { inject: true } },
});

/** A door settings thing's make input, of the kind's current version. */
export type DoorSettingsInput = InputOf<typeof DoorSettingsKind>;