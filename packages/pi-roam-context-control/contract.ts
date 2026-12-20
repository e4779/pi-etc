// The context-control tools kind (`e4779.context-control.tools`): whether the session's agents get the context tools
// (`e4779__context_control__tools__prune`, `e4779__context_control__tools__mark`), one switch per tool. The plugin
// seeds one thing in Pi, so every session has the tools unless a place hides it or a nearer one overrides it. Data
// only: every facet imports it. Version 2 added the switch `mark`: things made at version 1 keep their switches (the
// value migrates as it is), and version 1's holders read and are answered the switches they know alone (`server.ts`
// maps them). Version 3 added the meter threshold: the state `meterThreshold` (validated 0..1, default 0.65) and the
// method `setMeterThreshold`; version 1/2 holders keep their switches and are answered the members they know.

import type { IdOf } from "@earendil-works/p4/v1";
import { bool, num, obj, opt } from "@earendil-works/p4/v1";
import { switchSchemas, toolSwitches } from "@earendil-works/p4/v1/harness";
import { contextControlPlugin } from "./plugin.ts";

/** The context-control tools' switches of version 1: the history's base (`ContextToolsKind`). */
export const CONTEXT_TOOLS_SWITCHES_V1 = ["prune"] as const;

/** The context-control tools' switches, in the order Settings shows them: each the last part of its tool's name. */
export const CONTEXT_TOOLS_SWITCHES = ["prune", "mark"] as const;

/**
 * The context-control tools (`e4779.context-control.tools`), version 1: whether the session's agents get the prune
 * tool (`e4779__context_control__tools__prune`), behind one switch.
 */
export const ContextToolsKindV1 = contextControlPlugin.thing("tools", toolSwitches(CONTEXT_TOOLS_SWITCHES_V1, "Context control"));

/** One context-control tool switch and the switches off, of the current version. */
const { Tool: ContextToolSwitch, Disabled: ContextToolsOff } = switchSchemas(CONTEXT_TOOLS_SWITCHES);

/**
 * The context-control tools, version 2: the switch `mark` (the marking tool `e4779__context_control__tools__mark`).
 * Things made at version 1 keep their switches (the value migrates as it is); version 1's holders read and are
 * answered the switches they know alone.
 */
export const ContextToolsKindV2 = ContextToolsKindV1.evolve(
	(e) =>
		e
			.state("disabled", ContextToolsOff)
			.method("switchTool", obj({ tool: ContextToolSwitch, on: bool() }), ContextToolsOff),
	{ input: obj({ disabled: ContextToolsOff }) },
);

/** The meter fill threshold: a fraction of the context window, 0..1. */
export const MeterThreshold = num({ min: 0, max: 1 });

// The threshold's default lives in the p4-free `meter.ts` (the meter's own state starts from it); re-exported here
// so importers of the contract keep finding it beside the schema.
import { DEFAULT_METER_THRESHOLD } from "./meter.ts";

export { DEFAULT_METER_THRESHOLD };

// The on-demand usage tool's name lives in the shared p4-free `tool-names.ts`; re-exported here so importers of the
// contract keep finding it beside it (this module imports p4 at runtime; the name must not force that on them).
export { CONTEXT_USAGE_TOOL } from "./tool-names.ts";

/**
 * The context-control tools, version 3: the meter threshold — the state `meterThreshold` and the method
 * `setMeterThreshold`. A thing made before this version never started the threshold's value and reads the default;
 * version 1/2 holders read and are answered the members they know alone (`server.ts` maps them).
 */
export const ContextToolsKind = ContextToolsKindV2.evolve(
	(e) =>
		e
			.addState("meterThreshold", MeterThreshold)
			.addMethod("setMeterThreshold", obj({ threshold: MeterThreshold }), MeterThreshold)
			.changeTick("read", { gives: ["disabled", "meterThreshold"] })
			.changeTick("edit", { gives: ["read", "switchTool", "setMeterThreshold"] }),
	{
		input: obj({ disabled: ContextToolsOff, meterThreshold: opt(MeterThreshold) }),
		seed: { name: "Context control", input: { disabled: [], meterThreshold: DEFAULT_METER_THRESHOLD } },
	},
);

/** A context-control tools thing's id. */
export type ContextToolsId = IdOf<typeof ContextToolsKind>;
