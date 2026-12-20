import { type Context, defineFacet, forbidden, type NativeWatchable, until, withTicks } from "@earendil-works/p4/v1";
import { MANAGE, switchOf } from "@earendil-works/p4/v1/harness";
import { arr, bool, checkValue, int, obj, type Static } from "@earendil-works/p4/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/p4/v1/worker";
import {
	againWhen,
	defineTool,
	HarnessPlugins,
	type HarnessTool,
	type HeldThing,
	managedPart,
	switchesTools,
	thingHarness,
} from "@earendil-works/p4/v1/worker/harness";
import { CONTEXT_TOOLS_SWITCHES, ContextToolsKind } from "./contract.ts";
import { createMarksStore, formatMarked, MARK_DESCRIPTION, MARK_TOOL, type MarksStore } from "./marks.ts";
import { meterBeforeRequest } from "./meter.ts";
import { contextControlPlugin } from "./plugin.ts";
import { pruneTool } from "./prune-tool.ts";

/** The switches of a held thing's reference read with Use: `disabled`, as the kind gives it (TypeScript can't follow
 *  it through the generic kind, as the harness's own `switchedTools` reads it). */
type Use = { readonly disabled: NativeWatchable<readonly string[]> };

/** The mark tool's parameters: the entry ids to mark or unmark, and which way. */
const MarkArgs = obj({
	entries: arr(int()),
	discard: bool(),
});

/** The mark tool's structured output: the conversation's discard set after the call, ids sorted. */
const Marked = obj({ marked: arr(int()) });

export default defineFacet((_host, self) => {
	// The conversation marks, one store for the worker's life: the mark tool writes it here, and the request
	// projection that reads it lives in this same facet's closure — worker-facet memory by design, no persistence
	// (a restart loses the marks and everything is visible again).
	const marks = createMarksStore();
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
	switchesTools(self, ContextToolsKind, {
		description:
			"Context control tools: the model's own context meter, a prune it calls at a task boundary to cut its " +
			"context with a handoff note, and a mark it uses to curate which entries leave its requests.",
		names: CONTEXT_TOOLS_SWITCHES,
		seed: "Context control",
	});
	// The tools themselves: given through the nearest thing of the kind held with Use, each while its switch is on.
	// A switch is followed, not only the grant: the part is given again when the switched-off set changes, so the next
	// request lacks a switched-off tool, and a call is checked again (its thing still the nearest, Use held, its switch
	// on now), so a call the model emitted before the harness dropped the tool is refused.
	let nearestNow: string | undefined;
	const inEffect = (thing: string) => thing === nearestNow;
	thingHarness(self, ContextToolsKind, (things) => {
		const nearest = things.at(-1);
		nearestNow = nearest?.thing;
		const use = nearest === undefined ? undefined : (withTicks(nearest.ref, "use") as Use | undefined);
		if (nearest === undefined || use === undefined) return {};
		const off = use.disabled.value;
		const tools: readonly HarnessTool[] = [
			...(off.includes("prune") ? [] : [pruneTool()]),
			...(off.includes("mark") ? [] : [markTool(marks)]),
		];
		return {
			tools: tools.map((tool) => guarded(tool, nearest, inEffect)),
			...managedPart(off),
			// The switches off as one string in the kind's order, compared with `===`: an exception to the repo's
			// no-serialized-compare rule (a rare flip; simple), as the context tools' part does.
			again: againWhen([use.disabled], (now) =>
				[...CONTEXT_TOOLS_SWITCHES, MANAGE].filter((name) => now.includes(name)).join(","),
			),
		};
	});
});

/**
 * `mark`: the model's own curation of what its requests see — entries marked discard leave them from the next request
 * on (the projection itself is a later task), nothing is ever deleted. The answer carries the conversation's discard
 * set after the call, its text and its structured output both: facet memory is not observable from outside the
 * worker, so the answer is the observation channel, and the model benefits from seeing what it marked. Like `prune`,
 * direct and `callers: ["model"]`: marking is the model's own decision, not a script's.
 */
function markTool(store: MarksStore) {
	return defineTool({
		name: MARK_TOOL,
		direct: true,
		callers: ["model"],
		description: MARK_DESCRIPTION,
		parameters: MarkArgs,
		structuredOutputSchema: Marked,
		// Check before Durable's coercion: a scalar such as null must not become the whole argument list.
		prepareArguments(args) {
			if (checkValue(MarkArgs, args) !== undefined)
				throw new Error("Pass { entries } (entry ids) and { discard } (true: mark, false: unmark).");
			return args as Static<typeof MarkArgs>;
		},
		// Marking is idempotent: an interrupted call may rerun on recovery and land the same marks.
		replay: "safe",
		execute: async ({ entries, discard }, api) => {
			if (discard) store.mark(api.conversationId, entries);
			else store.unmark(api.conversationId, entries);
			const marked = [...store.snapshot(api.conversationId)].sort((a, b) => a - b);
			return {
				output: [{ type: "text", text: formatMarked(marked) }],
				structuredOutput: { marked },
			};
		},
	});
}

/**
 * `tool` offered to the model, refusing a call once `held` is no longer the thing in effect (`inEffect`), its reference
 * no longer gives the agents Use, or the tool's own switch is off (`switchOf`: the last part of its name). The shape
 * follows the context tools' part (`plugins/context/worker.ts`) and the harness's own `switchedTools`: the reference's
 * state decides first, and any state but live is refused, on purpose.
 */
function guarded(
	tool: HarnessTool,
	held: HeldThing<typeof ContextToolsKind>,
	inEffect: (thing: string) => boolean,
): HarnessTool {
	return {
		...tool,
		execute: async (args, api, context) => {
			// Loading (a link down a moment, a reload) says nothing about access: the call waits until it settles.
			if (held.ref.state.value.kind === "loading") await settled(held.ref.state, context);
			if (!inEffect(held.thing))
				throw forbidden(`context-control: ${tool.name} comes from a thing no longer in effect`);
			const use = held.ref.state.value.kind === "live" ? (withTicks(held.ref, "use") as Use | undefined) : undefined;
			if (use === undefined) throw forbidden(`context-control: ${tool.name} is no longer given here`);
			if (use.disabled.value.includes(switchOf(tool.name)))
				throw forbidden(`context-control: ${tool.name} is switched off here`);
			return tool.execute(args, api, context);
		},
	} as HarnessTool;
}

/**
 * Waits until `state` leaves `loading` (its reference ending ends the wait too); rejects only with `context`'s abort
 * reason.
 */
async function settled(state: HeldThing<typeof ContextToolsKind>["ref"]["state"], context: Context): Promise<void> {
	try {
		await until(state, (now) => now.kind !== "loading", context);
	} catch {
		context.abortSignal?.throwIfAborted();
	}
}
