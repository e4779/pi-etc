// The context-control tools kind (`e4779.context-control.tools`): whether the session's agents get the prune tool
// (`e4779__context_control__tools__prune`), behind one switch. The plugin seeds one thing in Pi, so every session has
// the tool unless a place hides it or a nearer one overrides it. Data only: every facet imports it.

import type { IdOf } from "@earendil-works/p4/v1";
import { toolSwitches } from "@earendil-works/p4/v1/harness";
import { contextControlPlugin } from "./plugin.ts";

/** The prune tool's switches, in the order Settings shows them. */
export const PRUNE_SWITCHES = ["prune"] as const;

/** The context-control tools: one switch per tool; Use gives the agents those switched on. */
export const PruneToolsKind = contextControlPlugin.thing("tools", toolSwitches(PRUNE_SWITCHES, "Context control"));

/** A context-control tools thing's id. */
export type PruneToolsId = IdOf<typeof PruneToolsKind>;
