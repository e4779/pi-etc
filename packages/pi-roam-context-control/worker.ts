import {
	arr,
	bool,
	type Context,
	checkValue,
	contribute,
	defineFacet,
	forbidden,
	int,
	type NativeWatchable,
	obj,
	num,
	opt,
	str,
	union,
	nul,
	type Static,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MANAGE, switchOf } from "@earendil-works/pi-roam/v1/harness";
import { type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import type { ConversationId, Cursor, EntryId, HookApi, Message } from "@earendil-works/pi-roam/v1/worker";
import { chord, CompactionTask, defineExtension, GenerationTask, hold, hook, section } from "@earendil-works/pi-roam/v1/worker";
import {
	againAll,
	againWhen,
	defineTool,
	type HarnessEffects,
	HarnessPlugins,
	HarnessSettings,
	type HarnessTool,
	type HeldThing,
	HeldThings,
	managedPart,
	type SessionObjects,
	SessionSettings,
	switchesTools,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { compactionSettings, DEFAULT_KEEP_FRACTION } from "./compaction.ts";
import { decideDecline } from "./compaction-guard.ts";
import { estimateMessageTokens } from "./estimate.ts";
import {
	CONTEXT_TOOLS_SWITCHES,
	CONTEXT_USAGE_TOOL,
	ContextToolsKind,
	DEFAULT_COMPACTION_OVERRIDES,
} from "./contract.ts";
import { formatUsageAnswer, pedagogyText, usageLine } from "./guidance.ts";
import {
	buildLayout,
	discardYield,
	type Expansion,
	expandToGroups,
	formatInspect,
	formatMark,
	type Layout,
	markWouldTripTailGuard,
} from "./layout.ts";
import { createMarksStore, formatUnmarked, MARK_DESCRIPTION, MARK_TOOL, type MarksStore } from "./marks.ts";
import {
	createUsageState,
	DEFAULT_METER_THRESHOLD,
	meterBeforeRequest,
	type MeterReading,
	publishReplyReading,
	type UsageState,
} from "./meter.ts";
import { contextControlPlugin } from "./plugin.ts";
import { buildKeyMap, projectMessages } from "./projection.ts";
import { curateApplyTool, curateViewTool, type CurationDocument } from "./curate-tool.ts";
import {
	REWORD_DESCRIPTION,
	formatRevert,
	formatReword,
	rewordedEntries,
	resolveRewordSpan,
	rewordArgsError,
	spanLabel,
} from "./reword.ts";
import { CURATE_APPLY_TOOL, CURATE_VIEW_TOOL, INSPECT_TOOL, REWORD_TOOL } from "./tool-names.ts";
import { PRUNE_TOOL } from "./prune.ts";
import { pruneTool } from "./prune-tool.ts";
import { buildDeclineLine, buildRestartLine, buildRewordNote, buildVisibilityLine } from "./visibility.ts";

/** The switches of a held thing's reference read with Use: `disabled`, as the kind gives it (TypeScript can't follow
 *  it through the generic kind, as the harness's own `switchedTools` reads it). `meterThreshold` comes with version
 *  3: a version-1/2 holder's tick may not give it, and the worker falls back to the default. */
type Use = {
	readonly disabled: NativeWatchable<readonly string[]>;
	readonly meterThreshold?: NativeWatchable<number>;
};

/** The compaction fields of a held thing's Use tick: version 4 gives them, and a version-1/2/3 holder's tick may
 *  not — the worker falls back to the default fraction and no overrides, as the kind's defaults say. */
type CompactionUse = {
	readonly compactionKeepFraction?: NativeWatchable<number>;
	readonly compactionReserveOverrides?: NativeWatchable<Readonly<Record<string, number>>>;
};

/** The model choice the window is fetched for: the provider and model ids `SessionModels.definition` is keyed by. */
type ModelChoiceLike = { readonly provider: string; readonly model: string };

/** The mark tool's parameters: the entry ids to mark or unmark, and which way. */
const MarkArgs = obj({
	entries: arr(int()),
	discard: bool(),
});

/** The mark tool's structured output: the conversation's discard set after the call, ids sorted, with the yield the
 *  layout weighs it at (the same numbers the text answer carries). */
const Marked = obj({ marked: arr(int()), groups: int(), estTokens: int() });

/** The reword tool's parameters: the span by entry ids (`entries`) or by a range (`from`/`to`), the summary the model
 *  writes for it, and the revert flag — all optional, the shape check in `prepareArguments` what makes a call whole. */
const RewordArgs = obj({
	entries: opt(arr(int())),
	from: opt(int({ min: 1 })),
	to: opt(int({ min: 1 })),
	summary: opt(str()),
	revert: opt(bool()),
});

/** The reword tool's structured output: the conversation's reword records after the call — the same records the
 *  store holds, so the model's own view of the rewords matches the projection's. */
const Rewords = obj({ rewords: arr(obj({ entries: arr(int()), summary: str() })) });

export default defineFacet((host, self) => {
	// The window's door: the contribute object below declares the writable the model's context window is published
	// into, and the writable the session's model choice is published into for the effect to fetch against; the
	// thingHarness part's effect — the only place a harness context exists, and the only one `hold` accepts — fetches
	// the window and sets it. Both are set when the contribute object activates (the worker's start, before any part's
	// effect, which runs once the holding publishes) and read at effect time, so a reload's new object republishes
	// through the new writables.
	let publishWindow: ((contextWindow: number | undefined) => void) | undefined;
	let modelSource: NativeWatchable<ModelChoiceLike | null> | undefined;
	// The compaction door: the session's FULL `CompactionSettings` contributed to `HarnessSettings.compaction` —
	// the object fields are one field each, never merged, so the whole object or nothing. A registry is read from an
	// object's `self`, so the contribution comes from a host-lifetime object of its own (the docs plugin's pattern):
	// one `contribute(HarnessSettings, …)` in the package, its value a watchable the registry follows, so a change
	// recomposes instead of a second contribution.
	contribute(host, contextControlPlugin.id("compaction"), (part) => {
		const held = part.registry(HeldThings);
		const session = part.registry(SessionSettings);
		// The session model's window, published by the part's effect: `undefined` until it is known — the hold not
		// there, still loading, or the model not offered — which is Durable's 16384 fallback, never a guess.
		const window = part.writable<number | undefined>(undefined);
		publishWindow = (contextWindow) => window.set(contextWindow);
		// The session's model choice, published for the effect: the effect has no `self` to read the registry with, and
		// the agent thing's model state is not where the session's choice lives (it stays null until a conversation is
		// configured). The same choice `compactionSettings` keys the overrides by, so the window is fetched for the
		// model the settings name.
		const model = part.writable<ModelChoiceLike | null>(null);
		modelSource = model;
		part.follow(session, async (settings) => {
			const choice = settings !== undefined && settings !== null && settings.known ? settings.model : null;
			const now = model.value;
			if (now?.provider !== choice?.provider || now?.model !== choice?.model) model.set(choice);
			return { value: choice, detach: () => {} };
		});
		// The nearest thing's compaction fields, followed through the thing's own state: `setCompaction` writes the
		// thing's state alone — the holding republishes on list and grant changes, not on a state write — so the
		// fields' watchables are watched here and each change pushed into the followed source below. The two fields
		// arrive as two transactions; each one recomposes on its own, and no moment assumes both together.
		const fields = part.follow(held, async (holding, observer, context) => {
			const nearest = holding?.things.get(ContextToolsKind.name)?.at(-1);
			const use = nearest === undefined ? undefined : (withTicks(nearest.ref, "use") as (Use & CompactionUse) | undefined);
			const fraction = use?.compactionKeepFraction;
			const overrides = use?.compactionReserveOverrides;
			if (fraction === undefined && overrides === undefined) {
				// Nothing held, or a thing predating version 4: the defaults, and nothing of the thing to follow.
				return {
					value: { fraction: DEFAULT_KEEP_FRACTION, overrides: DEFAULT_COMPACTION_OVERRIDES },
					detach: () => {},
				};
			}
			const read = () => ({
				fraction: fraction?.value ?? DEFAULT_KEEP_FRACTION,
				overrides: overrides?.value ?? DEFAULT_COMPACTION_OVERRIDES,
			});
			const watches: { stop(): Promise<unknown> }[] = [];
			for (const field of [fraction, overrides]) {
				if (field === undefined) continue;
				const watch = await field.watch(context);
				watch.start(async (call, ctx) => {
					if (call.kind === "failed") return observer.advance({ kind: "failed", error: call.error }, ctx);
					const value = read();
					return observer.advance({ kind: "value", value, ops: [["r", value]], retired: false }, ctx);
				});
				watches.push(watch);
			}
			return { value: read(), detach: () => void watches.forEach((watch) => watch.stop()) };
		});
		// The contributed value: the model the session chose, its window (from the effect, `undefined` until known —
		// Durable's 16384 fallback, never a guess) and the nearest thing's fields, recomposed into the full settings
		// whenever any changes.
		const settings = part.derive([fields, session, window], ([fields, session, window]) => {
			const model = session !== undefined && session !== null && session.known ? session.model : null;
			return {
				compaction: compactionSettings({
					provider: model?.provider,
					modelId: model?.model,
					contextWindow: window,
					fraction: fields.fraction,
					overrides: fields.overrides,
				}),
			};
		});
		// The sole contributor of `compaction`: a second site would be dropped by the harness's one-owner rule.
		part.contribute(HarnessSettings, settings);
	});
	// The conversation marks and rewords, one store for the worker's life: the mark and reword tools write them here,
	// and the request projection that reads them lives in this same facet's closure — worker-facet memory by design,
	// no persistence (a restart loses the marks and rewords and everything is visible again).
	const marks = createMarksStore();
	// The versions a threshold compaction was declined for, and the decline weights awaiting their one visibility
	// line: the guard writes both on a decline, the projection hook reports the pending one once and clears it. A
	// decline is granted once per state of the marks, so the version guards the second.
	const declined = new Map<ConversationId, number>();
	const declinePending = new Map<ConversationId, number>();
	// The entries scans the projection hook works from, one per conversation: tail-cached, and reset when the
	// conversation's view head changes (a reset or handoff — see `projectionBeforeRequest`).
	const scans = new Map<ConversationId, Scan>();
	// The published layouts, one per conversation: what the provider saw in the conversation's latest request, built
	// by the projection hook before it projects and read by the inspect tool — tools cannot read entries, so the
	// layout rides the facet's memory beside the scans.
	const layouts = new Map<ConversationId, Layout>();
	// The curation documents and what rides beside them, one per conversation: the document thing the model curates
	// (its id and a write-ticked reference), the last text the facet wrote or expanded it to (what the next apply
	// diffs against), and the retained pre-projection messages of the latest request (what the expand's full bodies
	// are rendered from). All three go with the conversation's marks on a head change — the projection hook's clear
	// path — so a new context starts with a fresh document, and the curate_view tool reads them through its deps.
	const documents = new Map<ConversationId, CurationDocument>();
	const revisions = new Map<ConversationId, string>();
	const retained = new Map<ConversationId, readonly Message[]>();
	// The published usage: both `beforeRequest` handlers write it, the sections and the usage tool read it. The
	// threshold mirrors the held thing's `meterThreshold`, and `offered` whether the held thing offers the usage
	// tools — both written on every give of the Use part below.
	const usage = createUsageState();
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: contextControlPlugin.id("meter"),
			sections: [
				// The pedagogy: stable per the tools actually offered (an off switch is never mentioned), so it stays
				// cacheable while the numbers move in the second section.
				section("context-control", (input) => pedagogyText(input.agent.tools.map((tool) => tool.name))),
				// The gated usage line: rendered only while one of the context tools is offered, and silent below the
				// threshold. Sections render in the prepare phase, before the request hooks publish: the reading this
				// shows is the previous request's — "from the last reply" semantics, accepted.
				section("context-control-usage", (input) => {
					const offered = input.agent.tools.some((tool) =>
						[MARK_TOOL, PRUNE_TOOL, CURATE_VIEW_TOOL, CURATE_APPLY_TOOL, CONTEXT_USAGE_TOOL].includes(tool.name),
					);
					if (!offered) return undefined;
					return usageLine(usage.readings.get(input.conversationId), usage.threshold);
				}),
			],
			hooks: [
				// The projection handler runs before the meter handler: the meter reads the projected list, and both
				// lines coexist in one request.
				hook(GenerationTask, {
					beforeRequest: projectionBeforeRequest(marks, scans, layouts, usage, declined, declinePending, {
						retained,
						documents,
						revisions,
					}),
				}),
				hook(GenerationTask, {
					beforeRequest: meterBeforeRequest(usage),
				}),
				// The reply reading `afterResponse` publishes: the tools cannot read entries, so a `context_usage`
				// call in the round after a reply must read that reply, and the guard compares stamps, not hook order.
				// The stamp is the request slot's — the version this request projected with — so marks made after the
				// request went out are "new" against the reading. Only the FINAL answer publishes: a mid-round
				// tool-call reply would publish before its own round's tools run (the usage tool would read the
				// request's in-flight measurement), and after a restart the restart wording — "no reading yet" —
				// would never be observable. The final answer is the reply the loop closes on.
				hook(GenerationTask, {
					afterResponse: async (message, api, context) => {
						if (message.stopReason === "toolUse") return;
						publishReplyReading(
							usage,
							api.conversationId,
							message,
							usage.stamps.get(api.conversationId)?.request ?? 0,
							await modelWindow(api, context),
						);
					},
				}),
				// The compaction guard: declines a threshold compaction once when the marks made since the measured
				// reply would bring the context a whole background zone below the background threshold, so the
				// projection gets the next request to prove itself. `manual` (a person asked) and `overflow` (the
				// provider already refused) never decline — `decideDecline` holds that rule.
				hook(CompactionTask, {
					beforeCompact: compactionGuard(marks, layouts, usage, declined, declinePending),
				}),
			],
		}),
	]);
	// The kind's own tools (make, config, switch) for the agents at Admin, where its thing is in effect.
	switchesTools(self, ContextToolsKind, {
		description:
			"Context control tools: prune — cut your context at a task boundary with a handoff note; mark — curate " +
			"which entries leave your requests; reword — replace a settled span with one note you write; inspect — " +
			"see your conversation as the provider sees it; context_usage — exact usage numbers. A system-prompt " +
			"section teaches the plugin; a usage line appears at/above the threshold.",
		names: CONTEXT_TOOLS_SWITCHES,
		seed: "Context control",
	});
	// The tools themselves: given through the nearest thing of the kind held with Use, each while its switch is on.
	// A switch is followed, not only the grant: the part is given again when the switched-off set changes, so the next
	// request lacks a switched-off tool, and a call is checked again (its thing still the nearest, Use held, its switch
	// on now), so a call the model emitted before the harness dropped the tool is refused.
	let nearestNow: string | undefined;
	const inEffect = (thing: string) => thing === nearestNow;
	thingHarness(self, ContextToolsKind, (things, objects) => {
		// The window's effect rides every give (nothing held or held): the contribution's window is the session's
		// model's, whatever the kind gives, and it ends when the give ends.
		const effect = windowEffect(
			(contextWindow) => publishWindow?.(contextWindow),
			() => modelSource,
			objects,
		);
		const nearest = things.at(-1);
		nearestNow = nearest?.thing;
		const use = nearest === undefined ? undefined : (withTicks(nearest.ref, "use") as Use | undefined);
		if (nearest === undefined || use === undefined) {
			// Nothing held: nothing offered. The state's threshold keeps its last mirrored value, so the meter's tail
			// advisory gates on this flag too — a stale low threshold must not append while the usage section
			// suppresses (the section checks the offered tools itself).
			usage.offered = false;
			return { effect };
		}
		// The sections and the tool read the threshold from the state: mirror the held thing's value here, falling
		// back to the default for a holder whose tick does not give it (a version-1/2 thing).
		usage.threshold = use.meterThreshold?.value ?? DEFAULT_METER_THRESHOLD;
		// Offered while the thing is held: no switch gates `context_usage`, so some tool of the three is always
		// offered — the flag rides the same give as the threshold and moves with it.
		usage.offered = true;
		const off = use.disabled.value;
		// Each tool beside the switch that gates it: `switchOf` (the name's last `__` part) for the kind's namespaced
		// tools, the explicit name for `curate_view` — the version-7 switch is `curate`, not the tool's whole name.
		const tools: readonly (readonly [HarnessTool, string | undefined])[] = [
			...(off.includes("prune") ? [] : [[pruneTool(), undefined] as const]),
			...(off.includes("mark") ? [] : [[markTool(marks, layouts), undefined] as const]),
			...(off.includes("inspect") ? [] : [[inspectTool({ layouts, marks }), undefined] as const]),
			...(off.includes("reword") ? [] : [[rewordTool(marks, layouts), undefined] as const]),
			...(off.includes("curate")
				? []
				: [
						[curateViewTool({ layouts, marks, documents, revisions, retained, here: objects.here }), "curate"] as const,
						[curateApplyTool({ layouts, marks, documents, revisions, retained, here: objects.here }), "curate"] as const,
					]),
			// No switch gates the usage tool and no threshold gates its offering: it rides the kind while Use is held,
			// offered below the threshold like mark and prune. The threshold gates the usage line, never the tools.
			[usageTool(usage), undefined] as const,
		];
		// The switches off as one string in the kind's order, compared with `===`: an exception to the repo's
		// no-serialized-compare rule (a rare flip; simple), as the context tools' part does. The threshold is
		// followed too: a change re-gives the part, so the state's threshold moves with the thing's value and takes
		// effect from the next request's sections.
		const agains = [
			againWhen([use.disabled], (now) =>
				[...CONTEXT_TOOLS_SWITCHES, MANAGE].filter((name) => now.includes(name)).join(","),
			),
		];
		if (use.meterThreshold !== undefined) agains.push(againWhen([use.meterThreshold], (threshold) => threshold));
		return {
			tools: tools.map(([tool, switchName]) => guarded(tool, nearest, inEffect, switchName)),
			...managedPart(off),
			again: againAll(...agains),
			effect,
		};
	});
});

/**
 * The window's effect (`thingHarness`' `effect`): holds `SessionModels` for the session's workspace — the effect's
 * context is a harness context carrying the worker host, the only one `hold` accepts (the contribute object's Chord
 * contexts are not) — and publishes the session model's `contextWindow` into the contribution's writable. `undefined`
 * while the hold is not there, still loading, or the model is not offered: Durable's fallback, never a guess. The
 * model choice and the hold's completeness both move the window; each change re-fetches, and the watches end with
 * the give. The model choice is the contribute object's bridged writable (the effect has no `self` to read the
 * session registry with), read when the effect runs, so a reload's new effect fetches against the new one.
 */
function windowEffect(
	publish: (contextWindow: number | undefined) => void,
	model: () => NativeWatchable<ModelChoiceLike | null> | undefined,
	objects: SessionObjects,
): (h: HarnessEffects, context: Context) => Promise<void> {
	return async (_h, context) => {
		const source = model();
		const models = hold(SessionModels, { workspace: objects.here.info.value.workspace, agents: "own" }, context);
		const republish = async (): Promise<void> => {
			try {
				const now = source?.value ?? null;
				if (now === null) {
					publish(undefined);
					return;
				}
				// The worker tick gives `definition`; the optional call is the type's view of a remote member's tick,
				// and an absent one is the fallback, not an error. The ids are the session's branded ones.
				const definition = await chord(
					async (ctx) =>
						models.definition?.({ provider: now.provider as ProviderId, model: now.model as ModelId }, ctx),
					context,
				);
				const contextWindow = (definition as { readonly contextWindow?: number } | undefined)?.contextWindow;
				publish(contextWindow !== undefined && contextWindow > 0 ? contextWindow : undefined);
			} catch {
				// Not listed, not offered, or the hold failed: the fallback, never a guess. `republish` itself never
				// rejects, so neither the fire-and-forget call below nor the watch callbacks can leave an unhandled
				// rejection (which on Node would crash the worker).
				publish(undefined);
			}
		};
		void republish();
		try {
			for (const watched of source === undefined ? [models.complete] : [source, models.complete]) {
				const watch = await watched.watch(context);
				watch.start(async () => {
					await republish();
				});
			}
		} catch {
			// The give ended meanwhile (a reload, a withdrawn holding): the watches are over with it.
		}
	};
}

/**
 * `mark`: the model's own curation of what its requests see — `discard: true` marks whole groups (any entry id of a
 * group expands to the group's ids through the published layout; ids the layout does not know are recorded as they
 * are and reported unknown), `discard: false` unmarks exactly as given. The answer carries the discard set after the
 * call with what it is worth by estimate — the loop closes: `context_usage` after the next reply gives the real
 * numbers. Facet memory is not observable from outside the worker, so the answer is the observation channel, its
 * text and its structured output both. Direct and two-surfaced: `callers: ["model", "tools"]` — the model curates
 * at the door, a script curates in code (2026-12-22). Unlike `prune`, whose nested control Durable drops, marking
 * works from a nested call.
 */
function markTool(store: MarksStore, layouts: Map<ConversationId, Layout>) {
	return defineTool({
		name: MARK_TOOL,
		direct: true,
		callers: ["model", "tools"],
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
			const layout = layouts.get(api.conversationId);
			let expansion: { known: number[]; unknown: number[]; protected: { entry: number; reason: string }[]; groups: readonly Expansion[] } = {
				known: [],
				unknown: [],
				protected: [],
				groups: [],
			};
			if (discard) {
				// Whole-group marking over the published layout; ids the layout does not resolve (newer than `asOf`
				// or stale) are recorded as they are and reported unknown to the layout — fail open.
				if (layout === undefined) expansion.unknown = [...entries];
				else expansion = expandToGroups(layout, entries);
				const toMark = new Set<number>([...entries, ...expansion.known, ...expansion.unknown]);
				// A protected group is recorded too (the projection ignores it, never fatal) and reported with its
				// reason: the whole group, so a later unmark can lift it exactly.
				for (const hit of expansion.protected) {
					const group = layout?.groups.find((candidate) => candidate.entries.includes(hit.entry));
					if (group !== undefined) for (const entry of group.entries) toMark.add(entry);
				}
				// The tail guard, at the call: this mark would leave the request ending on an assistant or system
				// message, which the projection refuses whole — so refuse now, instead of promising a drop that never
				// lands and repeating the refusal on every request while the marks stay active. A normal answer, not an
				// error: nothing is marked, the records unchanged.
				const rewords = store.rewords(api.conversationId);
				if (markWouldTripTailGuard(layout, toMark, rewords)) {
					const current = [...store.snapshot(api.conversationId)].sort((a, b) => a - b);
					const yielded = discardYield(layout, new Set(current), rewords);
					return {
						output: [
							{
								type: "text",
								text:
									"Mark declined: this mark would leave the request ending on an assistant " +
									"message, which the projection refuses whole. Mark whole groups only, never the current " +
									"turn's. Nothing was marked.",
							},
						],
						structuredOutput: { marked: current, groups: yielded.groups, estTokens: yielded.estTokens },
					};
				}
				store.mark(api.conversationId, [...toMark]);
			} else {
				store.unmark(api.conversationId, entries);
			}
			const marked = [...store.snapshot(api.conversationId)].sort((a, b) => a - b);
			// The yield: the wholly-marked, unprotected groups the projection would actually drop — a group inside a
			// reword's span is replaced by the note, its weight is the reword's (the guard's rule). One rule with the
			// call-time tail check, so what the answer promises is what the projection does.
			const { groups: markedGroups, estTokens: markedEstTokens } = discardYield(
				layout,
				new Set(marked),
				store.rewords(api.conversationId),
			);
			const text = discard
				? formatMark(marked, markedGroups, markedEstTokens, expansion)
				: formatUnmarked(marked);
			return {
				output: [{ type: "text", text }],
				structuredOutput: { marked, groups: markedGroups, estTokens: markedEstTokens },
			};
		},
	});
}

/**
 * `reword`: the model's own line under a settled stretch — one contiguous span of whole groups, addressed by entry ids
 * or by a range, replaced by the one note the model writes for it. The answer carries the span, both weights by
 * estimate and the loop-closing line; a call-time refusal is a normal answer, not an error, and changes nothing.
 * Like `mark`, direct and two-surfaced: `callers: ["model", "tools"]` — the model's line under a settled stretch,
 * or a script's.
 */
function rewordTool(store: MarksStore, layouts: Map<ConversationId, Layout>) {
	return defineTool({
		name: REWORD_TOOL,
		direct: true,
		callers: ["model", "tools"],
		description: REWORD_DESCRIPTION,
		parameters: RewordArgs,
		structuredOutputSchema: Rewords,
		// Check before Durable's coercion: the shape errors are the throws; everything else is a normal answer.
		prepareArguments(args) {
			const error = rewordArgsError(args as Parameters<typeof rewordArgsError>[0]);
			if (error !== undefined) throw new Error(error);
			return args as Static<typeof RewordArgs>;
		},
		// A reword is idempotent: an interrupted call may rerun on recovery and land the same span.
		replay: "safe",
		execute: async (args, api) => {
			const before = store.rewords(api.conversationId);
			const entries = args.entries ?? [];
			const records = (list: readonly { readonly entries: readonly number[]; readonly summary: string }[]) =>
				list.map((r) => ({ entries: [...r.entries], summary: r.summary }));
			if (args.revert === true) {
				const reverted = before
					.filter((r) => r.entries.some((e) => entries.includes(e)))
					.map((r) => spanLabel(r.entries));
				store.unreword(api.conversationId, entries);
				const text = formatRevert(reverted, store.rewords(api.conversationId), entries);
				return {
					output: [{ type: "text", text }],
					structuredOutput: { rewords: records(store.rewords(api.conversationId)) },
				};
			}
			const layout = layouts.get(api.conversationId);
			if (layout === undefined) {
				// Fail open: no request has run through the projection hook yet (a cold conversation); say so.
				return {
					output: [
						{
							type: "text",
							text: "Reword refused: no layout yet — the first request through the projection hook has not run.",
						},
					],
					structuredOutput: { rewords: records(before) },
				};
			}
			const resolved = resolveRewordSpan(layout, before, args);
			if (!resolved.ok) {
				// A call-time refusal is a normal answer, not an error: the text is the refusal, the records unchanged.
				return {
					output: [{ type: "text", text: resolved.refused }],
					structuredOutput: { rewords: records(before) },
				};
			}
			const summary = (args.summary ?? "").trim();
			store.reword(api.conversationId, resolved.entries, summary);
			const spanEstTokens = resolved.groups.reduce((sum, group) => sum + group.estTokens, 0);
			const noteEstTokens = estimateMessageTokens(
				buildRewordNote(resolved.entries.length, resolved.entries[0]!, resolved.entries.at(-1)!, summary),
			);
			const expanded = resolved.groups
				.filter((group) => group.entries.length > 1)
				.map((group) => ({
					requested: group.entries.find((e) => entries.includes(e)) ?? group.entries[0]!,
					entries: group.entries,
				}));
			const text = formatReword({
				entries: resolved.entries,
				groups: resolved.groups.length,
				spanEstTokens,
				noteEstTokens,
				expanded,
				unknown: resolved.unknown,
			});
			return {
				output: [{ type: "text", text }],
				structuredOutput: { rewords: records(store.rewords(api.conversationId)) },
			};
		},
	});
}

/** The inspect tool's parameters: a range of entry ids (`from`/`to`) or the number of heaviest groups (`top`), all optional. */
const InspectArgs = obj({
	from: opt(int({ min: 1 })),
	to: opt(int({ min: 1 })),
	top: opt(int({ min: 1, max: 50 })),
});

/** One group of the inspect answer's structured output: the same numbers the text line carries. */
const InspectGroupOut = obj({
	entries: arr(int()),
	roles: str(),
	estTokens: int(),
	preview: str(),
	toolNames: union([arr(str()), nul()]),
	marked: bool(),
	reworded: bool(),
	protected: union([str(), nul()]),
});

/** The inspect tool's structured output: the layout as it was, the measured reading, the listed groups, the discard weight. */
const InspectOut = obj({
	asOf: union([int(), nul()]),
	measured: union([obj({ tokens: int(), contextWindow: int() }), nul()]),
	groups: arr(InspectGroupOut),
	discardEstTokens: int(),
});

/**
 * `inspect`: the conversation as the provider sees it — message groups with an estimated weight, a preview, the
 * tools called, the mark state and the protection reason. No arguments: the ten heaviest; a range (`from`/`to`,
 * entry ids): those groups; `top`: more of the heaviest (at most 50). The answer and the structured output carry
 * the same numbers, as the other tools' do. Behind the kind's `inspect` switch, direct and two-surfaced:
 * `callers: ["model", "tools"]` — the model reads its own context, and a script reads it too: a script curating
 * needs to see.
 */
function inspectTool({ layouts, marks }: { layouts: Map<ConversationId, Layout>; marks: MarksStore }) {
	return defineTool({
		name: INSPECT_TOOL,
		direct: true,
		callers: ["model", "tools"],
		description:
			"Inspect your conversation as the provider sees it, group by group: entry ids, estimated weight, a " +
			"preview of the first text, the tools it called, marked or protected. No arguments for the ten " +
			"heaviest; `from`/`to` (entry ids) for a range; `top` (at most 50) for more. Weights are estimates; " +
			"the answer names the entry the layout is as of and the last reply's measured usage.",
		parameters: InspectArgs,
		structuredOutputSchema: InspectOut,
		// Check before Durable's coercion: a scalar such as null must not become the whole argument object.
		prepareArguments(args) {
			if (checkValue(InspectArgs, args) !== undefined)
				throw new Error(
					"Pass { from?, to?, top? }: entry ids for a range, or how many of the heaviest groups (at most 50).",
				);
			const typed = args as Static<typeof InspectArgs>;
			if (typed.from !== undefined && typed.to !== undefined && typed.from > typed.to)
				throw new Error("`from` must not be above `to`.");
			return typed;
		},
		// Reading published state, no write: an interrupted call may rerun on recovery and answer the same layout.
		replay: "safe",
		execute: async (args, api) => {
			const layout = layouts.get(api.conversationId);
			if (layout === undefined) {
				// Fail open: no request has run through the projection hook yet (a cold conversation); say so
				// rather than answer a layout that does not exist.
				return {
					output: [
						{
							type: "text",
							text: "no layout yet: the conversation has not had a request through the context hook; ask again after your next reply.",
						},
					],
					structuredOutput: { asOf: null, measured: null, groups: [], discardEstTokens: 0 },
				};
			}
			const marked = marks.snapshot(api.conversationId);
			const { text, groups, discardEstTokens, reworded: rewordedSet } = formatInspect(
				layout,
				marked,
				args,
				marks.rewords(api.conversationId),
			);
			return {
				output: [{ type: "text", text }],
				structuredOutput: {
					asOf: layout.asOf ?? null,
					measured:
						layout.measured === undefined
							? null
							: { tokens: layout.measured.tokens, contextWindow: layout.measured.contextWindow },
					groups: groups.map((group) => ({
						entries: group.entries,
						roles: group.roles,
						estTokens: group.estTokens,
						preview: group.preview,
						toolNames: group.toolNames === undefined ? null : [...group.toolNames],
						marked: group.entries.length > 0 && group.entries.every((entry) => marked.has(entry)),
						reworded: rewordedSet.has(group.entries[0] ?? -1),
						protected: group.protected ?? null,
					})),
					discardEstTokens,
				},
			};
		},
	});
}

/** The usage tool's parameters: none — it answers from the published state, there is nothing to ask about. */
const UsageArgs = obj({});

/** The usage tool's structured output: the numbers behind the usage line, exact rather than `fmt` shorthand. */
const UsageNumbers = obj({
	tokens: union([int(), nul()]),
	contextWindow: union([int(), nul()]),
	// The fraction is measured tokens over the window: above 1 when the context outgrew the window — the very state
	// compaction exists for — and the text answer already tells such a percent unclamped, so the schema widens with
	// it rather than refusing the readout where it matters (min stays: tokens are never negative).
	fraction: union([num({ min: 0 }), nul()]),
	projectedOut: int(),
	threshold: num(),
	lineShown: bool(),
});

/**
 * `context_usage`: the on-demand readout of the same numbers the gated usage line renders, from the usage state both
 * `beforeRequest` handlers publish — tokens in view (from the last reply, the newest committed reading), the window,
 * the fraction, the projected-out count, the configured threshold, and whether the usage line is shown for this
 * reading. No arguments, no switch, never gated on the threshold: like `mark`, direct and two-surfaced
 * (`callers: ["model", "tools"]`), and the door to the numbers while the line stays silent — for the model and
 * for a script alike.
 */
function usageTool(usage: UsageState) {
	return defineTool({
		name: CONTEXT_USAGE_TOOL,
		direct: true,
		callers: ["model", "tools"],
		description:
			"Exact context-usage numbers on demand: tokens in view (last reply), window size, percent full, " +
			"projected-out count, threshold, whether the usage line shows. No arguments.",
		parameters: UsageArgs,
		structuredOutputSchema: UsageNumbers,
		// Check before Durable's coercion: a scalar such as null must not become the whole argument list.
		prepareArguments(args) {
			if (checkValue(UsageArgs, args) !== undefined)
				throw new Error("The usage tool takes no arguments; call it with an empty object.");
			return args as Static<typeof UsageArgs>;
		},
		// Reading published state, no write: an interrupted call may rerun on recovery and answer the same numbers.
		replay: "safe",
		execute: async (_args, api) => {
			const reading = usage.readings.get(api.conversationId);
			const projectedOut = usage.projected.get(api.conversationId) ?? 0;
			const fraction = reading === undefined ? undefined : reading.tokens / reading.contextWindow;
			const lineShown = fraction !== undefined && fraction >= usage.threshold;
			return {
				output: [
					{
						type: "text",
						text: formatUsageAnswer({
							tokens: reading?.tokens,
							contextWindow: reading?.contextWindow,
							threshold: usage.threshold,
							projectedOut,
							lineShown,
							restarted: usage.restarted.has(api.conversationId),
						}),
					},
				],
				structuredOutput: {
					tokens: reading?.tokens ?? null,
					contextWindow: reading?.contextWindow ?? null,
					fraction: fraction ?? null,
					projectedOut,
					threshold: usage.threshold,
					lineShown,
				},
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
	switchName: string | undefined = undefined,
): HarnessTool {
	// The switch the tool rides: the explicit name when the part gives one (`curate_view` behind `curate`), else the
	// name's last `__` part (`switchOf`).
	const gate = switchName ?? switchOf(tool.name);
	return {
		...tool,
		execute: async (args, api, context) => {
			// Loading (a link down a moment, a reload) says nothing about access: the call waits until it settles.
			if (held.ref.state.value.kind === "loading") await settled(held.ref.state, context);
			if (!inEffect(held.thing))
				throw forbidden(`context-control: ${tool.name} comes from a thing no longer in effect`);
			const use = held.ref.state.value.kind === "live" ? (withTicks(held.ref, "use") as Use | undefined) : undefined;
			if (use === undefined) throw forbidden(`context-control: ${tool.name} is no longer given here`);
			if (use.disabled.value.includes(gate))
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

/** Entries read per page of a scan. */
const SCAN_PAGE = 64;

/** Pages a scan reads at most, so a huge history cannot slow every request down: the scan stops at 1024 entries. */
const SCAN_PAGES = 16;

/**
 * One conversation's cached entries scan: the structural key map and the entry kinds the projection reads, the
 * current head marker's id (a change of it means a reset or handoff — the conversation's marks go with it), and the
 * newest entry id scanned so far (the tail scan's floor: only newer entries are read next time).
 */
interface Scan {
	readonly keyMap: Map<string, number>;
	readonly entryKinds: Map<number, string>;
	headId: number | undefined;
	newestId: number | undefined;
}

/**
 * Folds one entry into a scan: its messages' structural keys, its kind, and (in a tail scan) the head and the tail.
 * On a colliding key (two messages sharing a role and timestamp) the newer entry wins, whichever scan path absorbed
 * it: the whole-log scan walks descending and the tail scan ascending, so a plain overwrite would resolve the same
 * collision differently by path — the id comparison makes the precedence (newest entry, fail-open spirit of the
 * projection) order-independent.
 */
function absorb(
	scan: Scan,
	entry: { readonly id: number; readonly kind: string; readonly model?: readonly Message[] },
): void {
	for (const [key, id] of buildKeyMap([entry])) {
		const seenId = scan.keyMap.get(key);
		if (seenId === undefined || id > seenId) scan.keyMap.set(key, id);
	}
	scan.entryKinds.set(entry.id, entry.kind);
}

/**
 * The whole log, newest first: the first page's newest entry is the tail, and the newest entry carrying a head is the
 * current head marker (heads only move forward; older markers are stale). Pages back until the log ends or the page
 * bound hits; a bound that stops short only ages marks to stale (fail open — the projection ignores them).
 */
async function scanAll(api: HookApi, context: Context, scan: Scan): Promise<void> {
	let cursor: Cursor | undefined;
	for (let page = 0; page < SCAN_PAGES; page++) {
		const { items, next } = await api.entries({ order: "descending" }, SCAN_PAGE, cursor, context);
		for (const entry of items) {
			absorb(scan, entry);
			if (scan.headId === undefined && entry.head !== undefined) scan.headId = entry.id;
			if (scan.newestId === undefined) scan.newestId = entry.id;
		}
		if (next === undefined || items.length === 0) break;
		cursor = next;
	}
}

/**
 * Only the entries newer than the scan's tail, oldest first: the log is append-only, so the tail scan reads from
 * `newestId + 1` up. A newer head marker moves `headId` (the newest one wins); the tail moves with the last entry.
 */
async function scanTail(api: HookApi, context: Context, scan: Scan): Promise<void> {
	if (scan.newestId === undefined) return scanAll(api, context, scan);
	let cursor: Cursor | undefined;
	const query = { order: "ascending" as const, minEntryId: (scan.newestId + 1) as EntryId };
	for (let page = 0; page < SCAN_PAGES; page++) {
		const { items, next } = await api.entries(query, SCAN_PAGE, cursor, context);
		for (const entry of items) {
			absorb(scan, entry);
			if (entry.head !== undefined) scan.headId = entry.id;
			scan.newestId = entry.id;
		}
		if (next === undefined || items.length === 0) break;
		cursor = next;
	}
}

/** A request-only user message carrying `text` — the shape the meter line rides on: tail-appended, never committed. */
function note(text: string): Message {
	return { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
}

/** The conversation's model's context window, or undefined: the window the reply reading publishes against. */
async function modelWindow(api: HookApi, context: Context): Promise<number | undefined> {
	try {
		const ref = (await api.agent(context)).model;
		if (!ref) return undefined;
		return api.models.getModel(ref.provider, ref.modelId)?.contextWindow;
	} catch {
		return undefined;
	}
}

/** Durable's own fallbacks, for a conversation whose agent carries no compaction fields of its own (the spec's
 *  guard rule: read `(await api.agent(context)).compaction`, fall back to these). */
const GUARD_DEFAULT_RESERVE_TOKENS = 16_384;
const GUARD_DEFAULT_BACKGROUND_TOKENS = 32_768;

/**
 * The compaction guard's `beforeCompact` handler: declines a threshold compaction once when the marks made since the
 * measured reply would bring the context a whole background zone below the background threshold (`decideDecline`
 * holds the rule), records the version it declined for, and parks the weight for the next request's one decline line.
 * It reads only state the `afterResponse` publication settled — the reading's stamp is the version the measured
 * request projected with — so whether the compaction's hook or the request's hooks run first changes nothing it
 * decides (the plan's Review Focus 2).
 */
function compactionGuard(
	marks: MarksStore,
	layouts: Map<ConversationId, Layout>,
	usage: UsageState,
	declined: Map<ConversationId, number>,
	declinePending: Map<ConversationId, number>,
) {
	return async (compaction: { readonly reason: string }, api: HookApi, context: Context) => {
		const conversationId = api.conversationId;
		const layout = layouts.get(conversationId);
		// No layout (no request through the projection hook yet): nothing to weigh the marks against.
		if (layout === undefined) return undefined;
		const resolved = (await api.agent(context)).compaction;
		const decision = decideDecline({
			reason: compaction.reason as "manual" | "threshold" | "overflow",
			reading: usage.readings.get(conversationId),
			layout,
			marked: marks.snapshot(conversationId),
			rewords: marks.rewords(conversationId),
			stamps: marks.stamps(conversationId),
			currentVersion: marks.version(conversationId),
			declinedVersion: declined.get(conversationId),
			contextWindow: usage.readings.get(conversationId)?.contextWindow ?? 0,
			reserveTokens: resolved?.reserveTokens ?? GUARD_DEFAULT_RESERVE_TOKENS,
			backgroundTokens: resolved?.backgroundTokens ?? GUARD_DEFAULT_BACKGROUND_TOKENS,
		});
		if (!decision.decline) return undefined;
		declined.set(conversationId, marks.version(conversationId));
		declinePending.set(conversationId, decision.estTokens);
		return { kind: "decline" as const };
	};
}

/**
 * The layout of one request: the message list the provider gets, through the conversation's key map and entry kinds,
 * with the reading the last request published as the measured line. Built by the projection hook before it projects
 * — the unprojected list is "what the model sees now" — and published to the facet's `layouts` map; the inspect tool
 * reads the published layout (tools cannot read entries, and a `beforeRequest` publication is one request old by the
 * time the model calls the tool in the next round — the published layout is that request's own).
 */
function layoutOf(
	messages: readonly Message[],
	keyMap: ReadonlyMap<string, number>,
	entryKinds: ReadonlyMap<number, string>,
	measured: MeterReading,
): Layout {
	return buildLayout(messages, keyMap, entryKinds, measured);
}

/**
 * The projection `beforeRequest` handler: publishes the request's layout, shifts the stamp slots, resolves the
 * conversation's marks and rewords out of the request's messages and hands on the projected list with the restart,
 * decline and visibility lines tail-appended — or the unchanged list with a refusal diagnostic when the marks cut a
 * group (whole refusal, never partial). A reword's span is replaced by the note the model wrote for it. The key map and the entry kinds come from one cached scan of `api.entries()` (the tail
 * cache reads only what is newer than the last request); the same scan watches the head marker, and when it changed
 * since the last request — a reset, a handoff or a compaction started a new context — the conversation's marks are
 * cleared, its stale reading withdrawn and the restart flag set, so the new context starts clean and the model is
 * told. Stale marks (entries whose messages edits replaced, entries that fell out of the log) resolve to nothing:
 * fail open, everything stays visible.
 *
 * The diagnostics ride the message list: `beforeRequest`'s api carries no `diagnostic()` (that is the tool api's),
 * and the list is the only channel the model sees from a hook — the texts go out as tail-appended user messages, and
 * a refusal projects nothing. The curation rides beside it: the pre-projection `request.messages` are retained per
 * conversation (what the curate_view tool's expand renders full bodies from), and on a head change the document
 * reference, its revision and the retained messages all go with the marks.
 */
function projectionBeforeRequest(
	marks: MarksStore,
	scans: Map<ConversationId, Scan>,
	layouts: Map<ConversationId, Layout>,
	usage: UsageState,
	declined: Map<ConversationId, number>,
	declinePending: Map<ConversationId, number>,
	curation: {
		readonly retained: Map<ConversationId, readonly Message[]>;
		readonly documents: Map<ConversationId, CurationDocument>;
		readonly revisions: Map<ConversationId, string>;
	},
): (
	request: { readonly messages: readonly Message[] },
	api: HookApi,
	context: Context,
) => Promise<{ readonly messages: readonly Message[] } | undefined> {
	return async (request, api, context) => {
		const conversationId = api.conversationId;
		const seen = scans.get(conversationId);
		// The previous head marker's id, captured before the scan runs: the scan mutates the cached object in
		// place (the same reference `seen` holds), so the comparison has to read the old value out first.
		const seenHead = seen?.headId;
		const scan = seen ?? {
			keyMap: new Map<string, number>(),
			entryKinds: new Map<number, string>(),
			headId: undefined,
			newestId: undefined,
		};
		if (seen === undefined) await scanAll(api, context, scan);
		else await scanTail(api, context, scan);
		scans.set(conversationId, scan);
		// The view head changed since the last request: a reset, a handoff or a compaction wrote a new head marker.
		// The new context starts clean — the old conversation's marks go with the context they curated — the stale
		// reading is withdrawn, the restart flag set until a reply publishes a defined one, and the restart line
		// rides the request; the guard's state for the old context goes with it.
		let restart = false;
		if (seen !== undefined && seenHead !== scan.headId) {
			marks.clear(conversationId);
			usage.readings.delete(conversationId);
			usage.restarted.add(conversationId);
			declined.delete(conversationId);
			declinePending.delete(conversationId);
			// The curation rides the context it curated: the document reference, its revision and the retained
			// messages all go — the next view makes a fresh document over the new context's layout.
			curation.documents.delete(conversationId);
			curation.revisions.delete(conversationId);
			curation.retained.delete(conversationId);
			restart = true;
		}
		// The stamp slots shift before the projection: `request` is the version this request is about to project
		// with (what `afterResponse` publishes its reading under), `reply` the version the previous request applied
		// (what `beforeRequest`'s publication of the previous reply carries — the guard compares stamps, not order).
		const prevStamps = usage.stamps.get(conversationId);
		usage.stamps.set(conversationId, {
			request: marks.version(conversationId),
			reply: prevStamps?.request ?? 0,
		});
		// The layout of the request the provider is about to get, built before any drop and published for the
		// inspect tool and the mark tool's expansion: the unprojected list is "what the model sees now", and the
		// reading it rides is the one the last request published.
		layouts.set(
			conversationId,
			layoutOf(request.messages, scan.keyMap, scan.entryKinds, usage.readings.get(conversationId)),
		);
		// The retained messages: the pre-projection list of this very request, kept per conversation for the
		// curate_view tool's expand — the full bodies it renders are the messages the layout was built from, and
		// the two always travel together (both set here, both cleared on a head change above).
		curation.retained.set(conversationId, request.messages);
		const marked = marks.snapshot(conversationId);
		const rewords = marks.rewords(conversationId);
		const result = projectMessages(request, scan.keyMap, marked, scan.entryKinds, rewords);
		// The projected-out count, published for the usage state's readers (the usage tool): zero on a refusal,
		// where nothing is projected. The reworded spans' messages left the request beside the marks' drops, so they
		// count together. The projection itself is unchanged.
		usage.projected.set(
			conversationId,
			result.refused !== undefined ? 0 : result.projected + (result.reworded?.entries ?? 0),
		);
		// The lines this request carries, in order: the restart (what happened to the window), the decline (what the
		// guard decided for it — reported once, cleared here), then the visibility line (what this request projects).
		const lines: string[] = [];
		if (restart) lines.push(buildRestartLine());
		const pendingDecline = declinePending.get(conversationId);
		if (pendingDecline !== undefined) {
			declinePending.delete(conversationId);
			lines.push(buildDeclineLine(pendingDecline));
		}
		if (result.refused !== undefined) {
			// The list stays unprojected; the model sees why, through the only channel a hook has.
			lines.push(result.refused);
			return { messages: [...request.messages, ...lines.map(note)] };
		}
		// The visibility line's groups and weight: the wholly-marked, unprotected groups of the layout the projection
		// actually drops (the entry count comes from the projection's result, the weight from the layout's estimates,
		// labelled so) — a group inside a reword's span is replaced by the note, not dropped, so it is not counted
		// here either (the guard's rule).
		let projectedGroups = 0;
		let projectedEst = 0;
		const layout = layouts.get(conversationId);
		if (layout !== undefined) {
			const spanned = rewordedEntries(marks.rewords(conversationId));
			for (const group of layout.groups) {
				if (group.protected !== undefined || group.entries.length === 0) continue;
				if (group.entries.some((entry) => spanned.has(entry))) continue;
				if (!group.entries.every((entry) => marked.has(entry))) continue;
				projectedGroups++;
				projectedEst += group.estTokens;
			}
		}
		const line = buildVisibilityLine(result.projected, projectedGroups, projectedEst, result.reworded);
		if (line !== undefined) lines.push(line);
		if (lines.length === 0) return undefined;
		return { messages: [...result.messages, ...lines.map(note)] };
	};
}
