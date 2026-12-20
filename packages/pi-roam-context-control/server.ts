// The plugin on the server: the context-control tools kind's switches, a value per thing (`switchesValue`), served
// with the harness's building blocks — a flip one switch in its value's transaction (two flips at once both hold),
// a made thing's switches its input's, retired with its thing by the base.

import { defineFacet } from "@earendil-works/p4/v1";
import { switchesValue } from "@earendil-works/p4/v1/harness";
import { serveToolSwitches } from "@earendil-works/p4/v1/server/harness";
import { PRUNE_SWITCHES, PruneToolsKind } from "./contract.ts";
import { contextControlPlugin } from "./plugin.ts";

/** The kind's switches, a value per thing (`switchesValue`: every switch on until written). */
const PruneSwitches = contextControlPlugin.thingValue(PruneToolsKind, "switches", switchesValue(PRUNE_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, PruneToolsKind, PRUNE_SWITCHES, PruneSwitches);
});
