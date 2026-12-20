import { type Context, defineFacet, forbidden, type NativeWatchable, until, withTicks } from "@earendil-works/p4/v1";
import { MANAGE } from "@earendil-works/p4/v1/harness";
import { defineExtension, GenerationTask, hook } from "@earendil-works/p4/v1/worker";
import {
	againWhen,
	HarnessPlugins,
	type HarnessTool,
	type HeldThing,
	managedPart,
	switchesTools,
	thingHarness,
} from "@earendil-works/p4/v1/worker/harness";
import { PRUNE_SWITCHES, PruneToolsKind } from "./contract.ts";
import { meterBeforeRequest } from "./meter.ts";
import { contextControlPlugin } from "./plugin.ts";
import { PRUNE_TOOL } from "./prune.ts";
import { pruneTool } from "./prune-tool.ts";

/** The switches of a held thing's reference read with Use: `disabled`, as the kind gives it (TypeScript can't follow
 *  it through the generic kind, as the harness's own `switchedTools` reads it). */
type Use = { readonly disabled: NativeWatchable<readonly string[]> };

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: contextControlPlugin.id("meter"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: meterBeforeRequest,
				}),
			],
		}),
	]);
	// The kind's own tools (make, config, switch) for the agents at Admin, where its thing is in effect.
	switchesTools(self, PruneToolsKind, {
		description:
			"Context control tools: the model's own context meter, and a prune it calls at a task boundary to cut its " +
			"context with a handoff note.",
		names: PRUNE_SWITCHES,
		seed: "Context control",
	});
	// The prune tool itself: given through the nearest thing of the kind held with Use, only while its switch is on.
	// A switch is followed, not only the grant: the part is given again when the switched-off set changes, so the next
	// request lacks a switched-off tool, and a call is checked again (its thing still the nearest, Use held, its switch
	// on now), so a call the model emitted before the harness dropped the tool is refused.
	let nearestNow: string | undefined;
	const inEffect = (thing: string) => thing === nearestNow;
	thingHarness(self, PruneToolsKind, (things) => {
		const nearest = things.at(-1);
		nearestNow = nearest?.thing;
		const use = nearest === undefined ? undefined : (withTicks(nearest.ref, "use") as Use | undefined);
		if (nearest === undefined || use === undefined) return {};
		const off = use.disabled.value;
		const tools: readonly HarnessTool[] = off.includes("prune") ? [] : [pruneTool()];
		return {
			tools: tools.map((tool) => guarded(tool, nearest, inEffect)),
			...managedPart(off),
			// The switches off as one string in the kind's order, compared with `===`: an exception to the repo's
			// no-serialized-compare rule (a rare flip; simple), as the context tools' part does.
			again: againWhen([use.disabled], (now) =>
				[...PRUNE_SWITCHES, MANAGE].filter((name) => now.includes(name)).join(","),
			),
		};
	});
});

/**
 * `tool` offered to the model, refusing a call once `held` is no longer the thing in effect (`inEffect`), its reference
 * no longer gives the agents Use, or the prune switch is off. The shape follows the context tools' part
 * (`plugins/context/worker.ts`): the reference's state decides first, and any state but live is refused, on purpose.
 */
function guarded(
	tool: HarnessTool,
	held: HeldThing<typeof PruneToolsKind>,
	inEffect: (thing: string) => boolean,
): HarnessTool {
	return {
		...tool,
		execute: async (args, api, context) => {
			// Loading (a link down a moment, a reload) says nothing about access: the call waits until it settles.
			if (held.ref.state.value.kind === "loading") await settled(held.ref.state, context);
			if (!inEffect(held.thing))
				throw forbidden(`context-control: ${PRUNE_TOOL} comes from a thing no longer in effect`);
			const use = held.ref.state.value.kind === "live" ? (withTicks(held.ref, "use") as Use | undefined) : undefined;
			if (use === undefined) throw forbidden(`context-control: ${PRUNE_TOOL} is no longer given here`);
			if (use.disabled.value.includes("prune"))
				throw forbidden(`context-control: ${PRUNE_TOOL} is switched off here`);
			return tool.execute(args, api, context);
		},
	} as HarnessTool;
}

/**
 * Waits until `state` leaves `loading` (its reference ending ends the wait too); rejects only with `context`'s abort
 * reason.
 */
async function settled(state: HeldThing<typeof PruneToolsKind>["ref"]["state"], context: Context): Promise<void> {
	try {
		await until(state, (now) => now.kind !== "loading", context);
	} catch {
		context.abortSignal?.throwIfAborted();
	}
}
