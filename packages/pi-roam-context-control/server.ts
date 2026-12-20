// The plugin on the server: the context-control tools kind's switches, a value per thing (`switchesValue`), served
// with the harness's building blocks — a flip one switch in its value's transaction (two flips at once both hold),
// a made thing's switches its input's, retired with its thing by the base. The kind's version 2 added the switch
// `mark`: the value is stored at version 2, a value of version 1 read as it is (its switches are version 2's too),
// and a holder of version 1 reads and is answered the switches it knows alone.

import { defineFacet } from "@earendil-works/p4/v1";
import { switchesValue } from "@earendil-works/p4/v1/harness";
import { serveToolSwitches } from "@earendil-works/p4/v1/server/harness";
import { CONTEXT_TOOLS_SWITCHES, CONTEXT_TOOLS_SWITCHES_V1, ContextToolsKind } from "./contract.ts";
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

export default defineFacet((host) => {
	serveToolSwitches(host, ContextToolsKind, CONTEXT_TOOLS_SWITCHES, ContextSwitches, {
		1: CONTEXT_TOOLS_SWITCHES_V1,
	});
});
