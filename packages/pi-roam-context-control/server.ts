// The plugin on the server: the context-control tools kind's switches, meter threshold and compaction fields, a value
// per thing each (`switchesValue`, the harness's building blocks; a plain value for the threshold and the fields),
// served with one hand-written `thingServer`: a flip one switch in its value's transaction (two flips at once both
// hold), the threshold and the fields derived from their own values, and a made thing's fields its input's, retired
// with its thing by the base. The kind's version 2 added the switch `mark`: the value is stored at version 2, a value
// of version 1 read as it is (its switches are version 2's too), and a holder of version 1 reads and is answered the
// switches it knows alone. Version 3 added the threshold: a thing made before it never started the threshold's value
// and reads its empty (the default); version 1/2 holders read and are answered the members they know alone. Version 4
// added the compaction fields: a thing made before them never started their values and reads the default fraction and
// no overrides. Version 5 added the switch `inspect`: a version-4 holder's list simply never held it, and it reads
// and is answered the switches it knows alone. Version 6 added the switch `reword`: the value is stored at version 4,
// version 3's value read as it is — a version-5 holder's list simply never held `reword` — and a holder of version 5
// reads and is answered the switches it knows alone. Version 7 replaced the switch list (`prune` and `curate` alone,
// the rest retired): the value is stored at version 5 over every name any served version knows, so a version-4 value
// migrates as it is and an older holder still flips the switches it knows, while a holder of version 6 reads and is
// answered the switches it knows alone (`curate` filtered out). Version 7 added the compaction engine too: a thing
// made before it never started the engine's value and reads `"off"`.

import { type Ctx, defineFacet, type PiRoamPrincipal, type ThingId } from "@earendil-works/pi-roam/v1";
import { MANAGE, switchSchemas } from "@earendil-works/pi-roam/v1/harness";
import { type ThingImplementArgs, type ThingImplementation, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	CompactionEngine,
	CompactionReserveOverrides,
	COMPACTION_KEEP_FRACTION,
	CONTEXT_TOOLS_SWITCHES,
	CONTEXT_TOOLS_SWITCHES_V1,
	CONTEXT_TOOLS_SWITCHES_V4,
	CONTEXT_TOOLS_SWITCHES_V5,
	CONTEXT_TOOLS_SWITCHES_V6,
	ContextToolsKind,
	type ContextToolsInput,
	DEFAULT_COMPACTION_ENGINE,
	DEFAULT_COMPACTION_OVERRIDES,
	DEFAULT_METER_THRESHOLD,
	MeterThreshold,
} from "./contract.ts";
import { DEFAULT_KEEP_FRACTION } from "./compaction.ts";
import { contextControlPlugin } from "./plugin.ts";

/**
 * Every switch name any version this server serves knows, in the order answers read them: version 7's list
 * (`prune`, `curate`) first, then the names version 7 retired (`mark`, `inspect`, `reword`) — the stored value keeps
 * them so an older holder's list migrates as it is and an older holder still flips the switches it knows.
 */
const ALL_SWITCHES = [
	...CONTEXT_TOOLS_SWITCHES,
	...CONTEXT_TOOLS_SWITCHES_V6.filter((name) => !CONTEXT_TOOLS_SWITCHES.includes(name as never)),
] as readonly [string, ...string[]];

/** The kind's switches, a value per thing (every switch on until written), version 5 over every served name. */
const ContextSwitches = contextControlPlugin.thingValue(ContextToolsKind, "switches", {
	version: 5,
	// The switches are in the schema, so the new name (`curate`) and the retired names all in it are a new version of
	// the value — a version-4 value, a list of names, is version 5's as it is: every name it could hold is still one
	// this server knows, so the migrate carries it over untouched.
	schema: switchSchemas(ALL_SWITCHES).Disabled,
	empty: [],
	migrate: (old) => old as string[],
});

/** The kind's meter thresholds, a value per thing: the fill threshold, the default until written. */
const Thresholds = contextControlPlugin.thingValue(ContextToolsKind, "thresholds", {
	version: 1,
	schema: MeterThreshold,
	empty: DEFAULT_METER_THRESHOLD,
});

/** The kind's compaction keep fractions, a value per thing: the default fraction until written. */
const KeepFractions = contextControlPlugin.thingValue(ContextToolsKind, "keep-fractions", {
	version: 1,
	schema: COMPACTION_KEEP_FRACTION,
	empty: DEFAULT_KEEP_FRACTION,
});

/** The kind's compaction reserve overrides, a value per thing: no overrides until written. */
const ReserveOverrides = contextControlPlugin.thingValue(ContextToolsKind, "reserve-overrides", {
	version: 1,
	schema: CompactionReserveOverrides,
	empty: DEFAULT_COMPACTION_OVERRIDES,
});

/** The kind's compaction engines, a value per thing: Durable's own route (`"off"`) until written. */
const Engines = contextControlPlugin.thingValue(ContextToolsKind, "compaction-engines", {
	version: 1,
	schema: CompactionEngine,
	empty: DEFAULT_COMPACTION_ENGINE,
});

/** The switches any served version knows, in the order they are read and answered, `manage` last. */
const known = [...ALL_SWITCHES, MANAGE];

/** The switches in `known`' order, each once (a name no served version knows left out). */
const inOrder = (names: readonly string[]): string[] => known.filter((name) => names.includes(name));

export default defineFacet((host) => {
	const implementation = {
		values: [ContextSwitches, Thresholds, KeepFractions, ReserveOverrides, Engines],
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
			4: {
				// A version-4 holder knows `prune` and `mark` alone: its reads and answers carry the switches it knows,
			// `inspect` filtered out (its list could never have held it — the filter keeps the answer well-formed).
				state: {
					disabled: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V4.includes(name as never)),
				},
				methods: {
					switchTool: {
						args: <A>(old: A) => old,
						result: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V4.includes(name as never)),
					},
				},
			},
			5: {
				// A version-5 holder knows `prune`, `mark` and `inspect` alone: its reads and answers carry the switches
				// it knows, `reword` filtered out (its list could never have held it — the filter keeps the answer
				// well-formed).
				state: {
					disabled: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V5.includes(name as never)),
				},
				methods: {
					switchTool: {
						args: <A>(old: A) => old,
						result: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V5.includes(name as never)),
					},
				},
			},
			6: {
				// A version-6 holder knows `prune`, `mark`, `inspect` and `reword` — the switches version 7 retired —
				// and never saw `curate`: its reads and answers carry the switches it knows, `curate` filtered out (its
				// list could never have held it — the filter keeps the answer well-formed).
				state: {
					disabled: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V6.includes(name as never)),
				},
				methods: {
					switchTool: {
						args: <A>(old: A) => old,
						result: (off: readonly string[]) => off.filter((name) => CONTEXT_TOOLS_SWITCHES_V6.includes(name as never)),
					},
				},
			},
		},
		implement: ({ thing, self }: ThingImplementArgs<typeof ContextToolsKind["contract"]>) => {
			const switches = ContextSwitches.at(self, thing as never);
			const thresholds = Thresholds.at(self, thing as never);
			const keepFractions = KeepFractions.at(self, thing as never);
			const reserveOverrides = ReserveOverrides.at(self, thing as never);
			const engines = Engines.at(self, thing as never);
			return {
				disabled: () => self.derive([switches.value], ([off]) => inOrder(off)),
				switchTool: async ({ tool, on }: { tool: string; on: boolean }, ctx: Ctx<PiRoamPrincipal>) => {
					// The switches as this flip wrote them, the others as the value held them then.
					let written: string[] = [];
					await switches.update((off) => {
						written = inOrder(on ? off.filter((name) => name !== tool) : [...off, tool]);
						return written;
					}, ctx);
					return written;
				},
				meterThreshold: () => thresholds.value,
				setMeterThreshold: async ({ threshold }: { threshold: number }, ctx: Ctx<PiRoamPrincipal>) => {
					let written = threshold;
					await thresholds.update(() => {
						written = threshold;
						return threshold;
					}, ctx);
					return written;
				},
				compactionKeepFraction: () => keepFractions.value,
				compactionReserveOverrides: () => reserveOverrides.value,
				setCompaction: async (
					{ fraction, overrides }: { fraction?: number; overrides?: Record<string, number> },
					ctx: Ctx<PiRoamPrincipal>,
				) => {
					// Either field alone, or both in one call: each written field lands in its own value's transaction;
					// a field the call leaves out keeps what is stored, and the result answers both as they stand.
					if (fraction !== undefined) {
						await keepFractions.update(() => fraction, ctx);
					}
					if (overrides !== undefined) {
						await reserveOverrides.update(() => ({ ...overrides }), ctx);
					}
					return { fraction: keepFractions.value, overrides: reserveOverrides.value };
				},
				compactionEngine: () => engines.value,
				setCompactionEngine: async ({ engine }: { engine: "off" | "pi-vcc" }, ctx: Ctx<PiRoamPrincipal>) => {
					let written = engine;
					await engines.update(() => {
						written = engine;
						return engine;
					}, ctx);
					return written;
				},
			};
		},
		making: async ({ thing, input }: { thing: ThingId; input: ContextToolsInput }, ctx: Ctx<PiRoamPrincipal>) => {
			await ContextSwitches.start(thing as never, inOrder(input.disabled), ctx);
			await Thresholds.start(thing as never, input.meterThreshold ?? DEFAULT_METER_THRESHOLD, ctx);
			await KeepFractions.start(thing as never, input.compactionKeepFraction ?? DEFAULT_KEEP_FRACTION, ctx);
			await ReserveOverrides.start(
				thing as never,
				input.compactionReserveOverrides === undefined ? { ...DEFAULT_COMPACTION_OVERRIDES } : { ...input.compactionReserveOverrides },
				ctx,
			);
			await Engines.start(thing as never, input.compactionEngine ?? DEFAULT_COMPACTION_ENGINE, ctx);
		},
	};
	// `ContextToolsKind`'s members are the kind's own; its things' ids are the values' (the values are the kind's own).
	thingServer(host, ContextToolsKind, implementation as unknown as ThingImplementation<typeof ContextToolsKind["contract"], ContextToolsInput, undefined>);
});
