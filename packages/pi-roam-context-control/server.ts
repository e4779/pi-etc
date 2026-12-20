// The plugin on the server: the context-control tools kind's switches and meter threshold, a value per thing each
// (`switchesValue`, the harness's building blocks; a plain value for the threshold), served with one hand-written
// `thingServer`: a flip one switch in its value's transaction (two flips at once both hold), the threshold derived
// from its own value, and a made thing's fields its input's, retired with its thing by the base. The kind's version 2
// added the switch `mark`: the value is stored at version 2, a value of version 1 read as it is (its switches are
// version 2's too), and a holder of version 1 reads and is answered the switches it knows alone. Version 3 added the
// threshold: a thing made before it never started the threshold's value and reads its empty (the default); version
// 1/2 holders read and are answered the members they know alone.

import { type Ctx, defineFacet, type P4Principal, type ThingId } from "@earendil-works/p4/v1";
import { MANAGE, switchesValue } from "@earendil-works/p4/v1/harness";
import { type ThingImplementArgs, type ThingImplementation, thingServer } from "@earendil-works/p4/v1/server";
import {
	CONTEXT_TOOLS_SWITCHES,
	CONTEXT_TOOLS_SWITCHES_V1,
	ContextToolsKind,
	DEFAULT_METER_THRESHOLD,
	MeterThreshold,
} from "./contract.ts";
import { contextControlPlugin } from "./plugin.ts";

/** The kind's switches, a value per thing (`switchesValue`: every switch on until written), version 2 knowing `mark`. */
const ContextSwitches = contextControlPlugin.thingValue(
	ContextToolsKind,
	"switches",
	switchesValue(CONTEXT_TOOLS_SWITCHES, {
		version: 2,
		// Version 1's switches (prune alone) are all switches of version 2: its value, a list of them, is version 2's
		// as it is.
		migrate: (old) => old as string[],
	}),
);

/** The kind's meter thresholds, a value per thing: the fill threshold, the default until written. */
const Thresholds = contextControlPlugin.thingValue(ContextToolsKind, "thresholds", {
	version: 1,
	schema: MeterThreshold,
	empty: DEFAULT_METER_THRESHOLD,
});

/** The switches this version knows, in the order they are read and answered, `manage` last. */
const known = [...CONTEXT_TOOLS_SWITCHES, MANAGE];

/** The switches in `known`' order, each once (a name the kind no longer knows left out). */
const inOrder = (names: readonly string[]): string[] => known.filter((name) => names.includes(name));

export default defineFacet((host) => {
	const implementation = {
		values: [ContextSwitches, Thresholds],
		accepts: {
			1: {
				state: {
					disabled: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V1.includes(name as never)),
				},
				methods: {
					switchTool: {
						args: <A>(old: A) => old,
						result: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V1.includes(name as never)),
					},
				},
			},
		},
		implement: ({ thing, self }: ThingImplementArgs<typeof ContextToolsKind["contract"]>) => {
			const switches = ContextSwitches.at(self, thing as never);
			const thresholds = Thresholds.at(self, thing as never);
			return {
				disabled: () => self.derive([switches.value], ([off]) => inOrder(off)),
				switchTool: async ({ tool, on }: { tool: string; on: boolean }, ctx: Ctx<P4Principal>) => {
					// The switches as this flip wrote them, the others as the value held them then.
					let written: string[] = [];
					await switches.update((off) => {
						written = inOrder(on ? off.filter((name) => name !== tool) : [...off, tool]);
						return written;
					}, ctx);
					return written;
				},
				meterThreshold: () => thresholds.value,
				setMeterThreshold: async ({ threshold }: { threshold: number }, ctx: Ctx<P4Principal>) => {
					let written = threshold;
					await thresholds.update(() => {
						written = threshold;
						return threshold;
					}, ctx);
					return written;
				},
			};
		},
		making: async ({ thing, input }: { thing: ThingId; input: { disabled: readonly string[]; meterThreshold?: number } }, ctx: Ctx<P4Principal>) => {
			await ContextSwitches.start(thing as never, inOrder(input.disabled), ctx);
			await Thresholds.start(thing as never, input.meterThreshold ?? DEFAULT_METER_THRESHOLD, ctx);
		},
	};
	// `ContextToolsKind`'s members are the kind's own; its things' ids are the values' (the values are the kind's own).
	thingServer(host, ContextToolsKind, implementation as unknown as ThingImplementation<typeof ContextToolsKind["contract"], { disabled: readonly string[]; meterThreshold?: number }, undefined>);
});