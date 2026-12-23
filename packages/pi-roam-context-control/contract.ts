// The context-control tools kind (`e4779.context-control.tools`): whether the session's agents get the context tools
// (`e4779__context_control__tools__prune`, `e4779__context_control__tools__mark`), one switch per tool. The plugin
// seeds one thing in Pi, so every session has the tools unless a place hides it or a nearer one overrides it. Data
// only: every facet imports it. Version 2 added the switch `mark`: things made at version 1 keep their switches (the
// value migrates as it is), and version 1's holders read and are answered the switches they know alone (`server.ts`
// maps them). Version 3 added the meter threshold: the state `meterThreshold` (validated 0..1, default 0.65) and the
// method `setMeterThreshold`; version 1/2 holders keep their switches and are answered the members they know. Version
// 4 added the compaction fields: the states `compactionKeepFraction` (validated 0..0.5, default 0.05) and
// `compactionReserveOverrides` (a string-keyed record of absolute token counts), and the method `setCompaction`;
// things made before it read the defaults (`server.ts` serves them). Version 5 added the switch `inspect`: things
// made before it keep their switches (their lists simply never held it), and version-4 holders read and are answered
// the switches they know alone (`server.ts` maps them). Version 6 added the switch `reword`: things made before it
// keep their switches (their lists simply never held it), and version-5 holders read and are answered the switches
// they know alone (`server.ts` maps them). Version 7 replaced the switch list — `prune` and `curate` alone, the
// `mark`, `inspect` and `reword` tools retired by this version — and added the compaction engine: the state
// `compactionEngine` (`"off"` until written) and the method `setCompactionEngine`; version-6 holders read and are
// answered the switches they know alone (`server.ts` maps them); the stored switches value keeps every name any
// served version knows, so a version-4 value migrates as it is and an older holder still flips its own switches.

import type { IdOf, InputOf } from "@earendil-works/pi-roam/v1";
import { bool, int, lit, map, num, obj, opt, union } from "@earendil-works/pi-roam/v1";
import { switchSchemas, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
// The defaults and bounds live in the pi-roam-free modules and are imported here for the schemas below; the threshold's
// is re-exported (comment there), the compaction's importers take from `compaction.ts` itself.
import { DEFAULT_KEEP_FRACTION, KEEP_FRACTION_MAX } from "./compaction.ts";
import { DEFAULT_METER_THRESHOLD } from "./meter.ts";
import { contextControlPlugin } from "./plugin.ts";

/** The context-control tools' switches of version 1: the history's base (`ContextToolsKind`). */
export const CONTEXT_TOOLS_SWITCHES_V1 = ["prune"] as const;

/** The context-control tools' switches of version 4: `prune` and `mark`, the list version-2–4 things were made with. */
export const CONTEXT_TOOLS_SWITCHES_V4 = ["prune", "mark"] as const;

/** The context-control tools' switches of version 5: `prune`, `mark` and `inspect`, the list version-5 things were made with. */
export const CONTEXT_TOOLS_SWITCHES_V5 = ["prune", "mark", "inspect"] as const;

/** The context-control tools' switches of version 6: the three above plus `reword`, the list version-6 things were made with. */
export const CONTEXT_TOOLS_SWITCHES_V6 = ["prune", "mark", "inspect", "reword"] as const;

/** The context-control tools' switches of version 7: `prune` and `curate` — the list replaces the old one, the mark,
 * inspect and reword tools retired by this version. */
export const CONTEXT_TOOLS_SWITCHES_V7 = ["prune", "curate"] as const;

/** The context-control tools' switches, in the order Settings shows them: each the last part of its tool's name. */
export const CONTEXT_TOOLS_SWITCHES = CONTEXT_TOOLS_SWITCHES_V7;

/**
 * The context-control tools (`e4779.context-control.tools`), version 1: whether the session's agents get the prune
 * tool (`e4779__context_control__tools__prune`), behind one switch.
 */
export const ContextToolsKindV1 = contextControlPlugin.thing("tools", toolSwitches(CONTEXT_TOOLS_SWITCHES_V1, "Context control"));

/** One context-control tool switch and the switches off, of versions 2–4 (`prune` and `mark`). */
const { Tool: ContextToolSwitchV4, Disabled: ContextToolsOffV4 } = switchSchemas(CONTEXT_TOOLS_SWITCHES_V4);

/**
 * The context-control tools, version 2: the switch `mark` (the marking tool `e4779__context_control__tools__mark`).
 * Things made at version 1 keep their switches (the value migrates as it is); version 1's holders read and are
 * answered the switches they know alone.
 */
export const ContextToolsKindV2 = ContextToolsKindV1.evolve(
	(e) =>
		e
			.state("disabled", ContextToolsOffV4)
			.method("switchTool", obj({ tool: ContextToolSwitchV4, on: bool() }), ContextToolsOffV4),
	{ input: obj({ disabled: ContextToolsOffV4 }) },
);

/** The meter fill threshold: a fraction of the context window, 0..1. */
export const MeterThreshold = num({ min: 0, max: 1 });

// The threshold's default lives in the pi-roam-free `meter.ts` (the meter's own state starts from it); re-exported here
// so importers of the contract keep finding it beside the schema.
export { DEFAULT_METER_THRESHOLD };

// The on-demand usage tool's name lives in the shared pi-roam-free `tool-names.ts`; re-exported here so importers of the
// contract keep finding it beside it (this module imports pi-roam at runtime; the name must not force that on them).
export { CONTEXT_USAGE_TOOL } from "./tool-names.ts";

/**
 * The context-control tools, version 3: the meter threshold — the state `meterThreshold` and the method
 * `setMeterThreshold`. A thing made before this version never started the threshold's value and reads the default;
 * version 1/2 holders read and are answered the members they know alone (`server.ts` maps them).
 */
export const ContextToolsKindV3 = ContextToolsKindV2.evolve(
	(e) =>
		e
			.addState("meterThreshold", MeterThreshold)
			.addMethod("setMeterThreshold", obj({ threshold: MeterThreshold }), MeterThreshold)
			.changeTick("read", { gives: ["disabled", "meterThreshold"] })
			.changeTick("edit", { gives: ["read", "switchTool", "setMeterThreshold"] }),
	{
		input: obj({ disabled: ContextToolsOffV4, meterThreshold: opt(MeterThreshold) }),
		seed: { name: "Context control", input: { disabled: [], meterThreshold: DEFAULT_METER_THRESHOLD } },
	},
);

/** The compaction keep fraction: the fraction of the context window the reserve takes, 0..0.5. */
export const COMPACTION_KEEP_FRACTION = num({ min: 0, max: KEEP_FRACTION_MAX, default: DEFAULT_KEEP_FRACTION });

/**
 * The compaction reserve overrides: a string-keyed record of absolute token counts, keyed by the exact
 * `"provider/modelId"` pair Durable reads its `modelOverrides` by; an override wins over the scaled reserve verbatim.
 */
export const CompactionReserveOverrides = map(int({ min: 0 }));

/** The overrides as an optional object field (`opt` marks it): absent means "leave what is stored". */
export const COMPACTION_RESERVE_OVERRIDES = opt(CompactionReserveOverrides);

/** The overrides a thing reads until one is written: no overrides at all. */
export const DEFAULT_COMPACTION_OVERRIDES: Readonly<Record<string, number>> = {};

/** The compaction fields' object, the `setCompaction` method's result: both fields as they landed. */
const CompactionState = obj({ fraction: COMPACTION_KEEP_FRACTION, overrides: CompactionReserveOverrides });

/**
 * The context-control tools, version 4: the compaction fields — the states `compactionKeepFraction` and
 * `compactionReserveOverrides` and the method `setCompaction` (either field alone, or both in one call). A thing made
 * before this version never started the fields' values and reads the default fraction and no overrides;
 * version 1/2/3 holders read and are answered the members they know alone (`server.ts` maps them).
 */
export const ContextToolsKindV4 = ContextToolsKindV3.evolve(
	(e) =>
		e
			.addState("compactionKeepFraction", COMPACTION_KEEP_FRACTION)
			.addState("compactionReserveOverrides", CompactionReserveOverrides)
			.addMethod(
				"setCompaction",
				obj({ fraction: opt(COMPACTION_KEEP_FRACTION), overrides: COMPACTION_RESERVE_OVERRIDES }),
				CompactionState,
			)
			.changeTick("read", { gives: ["disabled", "meterThreshold", "compactionKeepFraction", "compactionReserveOverrides"] })
			.changeTick("edit", { gives: ["read", "switchTool", "setMeterThreshold", "setCompaction"] }),
	{
		input: obj({
			disabled: ContextToolsOffV4,
			meterThreshold: opt(MeterThreshold),
			compactionKeepFraction: opt(COMPACTION_KEEP_FRACTION),
			compactionReserveOverrides: COMPACTION_RESERVE_OVERRIDES,
		}),
		seed: {
			name: "Context control",
			input: {
				disabled: [],
				meterThreshold: DEFAULT_METER_THRESHOLD,
				compactionKeepFraction: DEFAULT_KEEP_FRACTION,
				compactionReserveOverrides: {},
			},
		},
	},
);

/** One context-control tool switch and the switches off, of version 5 (`prune`, `mark` and `inspect`). */
const { Tool: ContextToolSwitchV5, Disabled: ContextToolsOffV5 } = switchSchemas(CONTEXT_TOOLS_SWITCHES_V5);

/**
 * The context-control tools, version 5: the switch `inspect` (the inspect tool `e4779__context_control__tools__inspect`,
 * the conversation as the provider sees it). Things made before it keep their switches — a version-4 holder's list
 * simply never held `inspect` — and read and are answered the switches they know alone (`server.ts` maps them).
 */
export const ContextToolsKindV5 = ContextToolsKindV4.evolve(
	(e) =>
		e
			.state("disabled", ContextToolsOffV5)
			.method("switchTool", obj({ tool: ContextToolSwitchV5, on: bool() }), ContextToolsOffV5),
	{
		input: obj({
			disabled: ContextToolsOffV5,
			meterThreshold: opt(MeterThreshold),
			compactionKeepFraction: opt(COMPACTION_KEEP_FRACTION),
			compactionReserveOverrides: COMPACTION_RESERVE_OVERRIDES,
		}),
	},
);

/** One context-control tool switch and the switches off, of version 6 (`prune`, `mark`, `inspect` and `reword`). */
const { Tool: ContextToolSwitchV6, Disabled: ContextToolsOffV6 } = switchSchemas(CONTEXT_TOOLS_SWITCHES_V6);

/**
 * The context-control tools, version 6: the switch `reword` (the reword tool `e4779__context_control__tools__reword`,
 * a contiguous span of whole groups replaced by one note the model writes). Things made before it keep their switches
 * — a version-5 holder's list simply never held `reword` — and read and are answered the switches they know alone
 * (`server.ts` maps them).
 */
export const ContextToolsKindV6 = ContextToolsKindV5.evolve(
	(e) =>
		e
			.state("disabled", ContextToolsOffV6)
			.method("switchTool", obj({ tool: ContextToolSwitchV6, on: bool() }), ContextToolsOffV6),
	{
		input: obj({
			disabled: ContextToolsOffV6,
			meterThreshold: opt(MeterThreshold),
			compactionKeepFraction: opt(COMPACTION_KEEP_FRACTION),
			compactionReserveOverrides: COMPACTION_RESERVE_OVERRIDES,
		}),
	},
);

/**
 * The compaction engine: `"off"` keeps Durable's own summarizer on the compaction route (today's behavior);
 * `"pi-vcc"` answers the route with the vendored core's deterministic summary instead.
 */
export const CompactionEngine = union([lit("off"), lit("pi-vcc")]);

/** The engine a thing reads until one is written: Durable's own route. */
export const DEFAULT_COMPACTION_ENGINE = "off" as const;

/** One context-control tool switch and the switches off, of the current version (version 7: `prune` and `curate`). */
const { Tool: ContextToolSwitchV7, Disabled: ContextToolsOffV7 } = switchSchemas(CONTEXT_TOOLS_SWITCHES_V7);

/**
 * The context-control tools, version 7: the switch list narrows to `prune` and `curate` (the mark, inspect and
 * reword tools are retired by this version — a version-6 holder's list simply never held `curate`, and it reads
 * and is answered the switches it knows alone, `server.ts` maps them), and the compaction engine: the state
 * `compactionEngine` and the method `setCompactionEngine`. A thing made before this version never started the
 * engine's value and reads the default (`"off"`).
 */
export const ContextToolsKindV7 = ContextToolsKindV6.evolve(
	(e) =>
		e
			.state("disabled", ContextToolsOffV7)
			.method("switchTool", obj({ tool: ContextToolSwitchV7, on: bool() }), ContextToolsOffV7)
			.addState("compactionEngine", CompactionEngine)
			.addMethod("setCompactionEngine", obj({ engine: CompactionEngine }), CompactionEngine)
			.changeTick("read", {
				gives: ["disabled", "meterThreshold", "compactionKeepFraction", "compactionReserveOverrides", "compactionEngine"],
			})
			.changeTick("edit", {
				gives: ["read", "switchTool", "setMeterThreshold", "setCompaction", "setCompactionEngine"],
			}),
	{
		input: obj({
			disabled: ContextToolsOffV7,
			meterThreshold: opt(MeterThreshold),
			compactionKeepFraction: opt(COMPACTION_KEEP_FRACTION),
			compactionReserveOverrides: COMPACTION_RESERVE_OVERRIDES,
			compactionEngine: opt(CompactionEngine),
		}),
		seed: { name: "Context control", input: { disabled: [], compactionEngine: DEFAULT_COMPACTION_ENGINE } },
	},
);

export const ContextToolsKind = ContextToolsKindV7;

/** A context-control tools thing's make input, of the kind's current version. */
export type ContextToolsInput = InputOf<typeof ContextToolsKind>;

/** A context-control tools thing's id. */
export type ContextToolsId = IdOf<typeof ContextToolsKind>;
