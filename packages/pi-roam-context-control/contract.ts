// The context-control tools kind (`e4779.context-control.tools`): whether the session's agents get the context tools
// (`e4779__context_control__tools__prune`, `e4779__context_control__tools__mark`), one switch per tool. The plugin
// seeds one thing in Pi, so every session has the tools unless a place hides it or a nearer one overrides it. Data
// only: every facet imports it. Version 2 added the switch `mark`: things made at version 1 keep their switches (the
// value migrates as it is), and version 1's holders read and are answered the switches they know alone (`server.ts`
// maps them).

import type { IdOf } from "@earendil-works/p4/v1";
import { bool, obj } from "@earendil-works/p4/v1";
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
const ContextToolsKindV1 = contextControlPlugin.thing("tools", toolSwitches(CONTEXT_TOOLS_SWITCHES_V1, "Context control"));

/** One context-control tool switch and the switches off, of the current version. */
const { Tool: ContextToolSwitch, Disabled: ContextToolsOff } = switchSchemas(CONTEXT_TOOLS_SWITCHES);

/**
 * The context-control tools, version 2: the switch `mark` (the marking tool `e4779__context_control__tools__mark`).
 * Things made at version 1 keep their switches (the value migrates as it is); version 1's holders read and are
 * answered the switches they know alone.
 */
export const ContextToolsKind = ContextToolsKindV1.evolve(
	(e) =>
		e
			.state("disabled", ContextToolsOff)
			.method("switchTool", obj({ tool: ContextToolSwitch, on: bool() }), ContextToolsOff),
	{ input: obj({ disabled: ContextToolsOff }) },
);

/** A context-control tools thing's id. */
export type ContextToolsId = IdOf<typeof ContextToolsKind>;
