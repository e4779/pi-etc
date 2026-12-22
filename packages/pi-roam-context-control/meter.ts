import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Cursor, HookApi, Message } from "@earendil-works/pi-roam/v1/worker";
import { fmt } from "./fmt.ts";
import { usageLine } from "./guidance.ts";
import type { ConversationKey } from "./marks.ts";
import { PRUNE_TOOL } from "./prune.ts";

/**
 * A published reading: `tokens` on the usage line's basis (`input + cacheRead + cacheWrite`), the window, the
 * reply's `output` and its provider-reported `totalTokens` (undefined when the provider reported none), and the
 * marks-store version published with it — the stamp the compaction guard compares new marks against, so "marks made
 * since the reading" is a comparison of versions, never of hook interleavings.
 */
export type MeterReading = {
	tokens: number;
	contextWindow: number;
	output: number;
	totalTokens: number | undefined;
	stamp: number;
} | undefined;

/** The compaction settings the meter resolves a warning against: whether compaction runs, and the room it keeps free. */
export type ResolvedCompaction = { enabled: boolean; reserveTokens: number };

/** Durable's built-in reserve (`DEFAULT_COMPACTION_POLICY.reserveTokens`): the fallback when the conversation carries
 *  no compaction settings of its own and the harness-wide ones are not reachable from a hook. A harness override of
 *  `enabled` or `reserveTokens` is therefore not seen — accepted, as the pi-side warning accepts an earlier engine
 *  threshold; the warning is a nudge, never a guarantee. */
const DEFAULT_RESERVE_TOKENS = 16_384;

/** Warning zone before the forced-compaction threshold; clamped to half the free space on small windows. */
export const WARN_MARGIN_TOKENS = 65_536;

/**
 * The threshold a thing reads until it writes one: the usage line appears at/above it. It lives here — the pi-roam-free
 * module the meter's own tests run against — and `contract.ts` re-exports it beside the threshold's schema.
 */
export const DEFAULT_METER_THRESHOLD = 0.65;

/**
 * The worker's published usage, one facet-closure object both `beforeRequest` handlers write and the sections (and,
 * on demand, the usage tool) read: `threshold` mirrors the held thing's `meterThreshold` (the Use part writes it on
 * every give), `offered` mirrors whether the held thing offers any of the usage tools (the same give writes it; false
 * while no thing is held), `readings` the newest per-conversation meter reading, `projected` the per-conversation
 * projected-out count. No persistence: a restart empties it and the next request republishes.
 */
export type UsageState = {
	threshold: number;
	offered: boolean;
	readings: Map<ConversationKey, MeterReading>;
	projected: Map<ConversationKey, number>;
	/** Conversations whose context restarted (a compaction or a handoff) after the last defined reading: the stale
	 *  number is withdrawn and the usage tool answers the restart wording until a reply publishes a reading. */
	restarted: Set<ConversationKey>;
	/** The marks-store versions the worker shifts around the request: the version the request is about to project
	 *  with (`request`) and the version its reply's reading was published with (`reply`). The meter only reads. */
	stamps: Map<ConversationKey, { request: number; reply: number }>;
};

/** A fresh usage state: the default threshold, nothing offered, read or projected yet. */
export function createUsageState(): UsageState {
	return {
		threshold: DEFAULT_METER_THRESHOLD,
		offered: false,
		readings: new Map(),
		projected: new Map(),
		restarted: new Set(),
		stamps: new Map(),
	};
}

/**
 * Entry kinds that start a context afresh: a reply older than one of them carries the usage of the context it replaced,
 * not of the one the model is looking at now. `pi.compaction` is the summary that replaces the history; `pi.reset` is the
 * handoff reset (`Conversation.reset()`), which does the same by hand.
 */
const CONTEXT_RESTARTS: readonly string[] = ["pi.compaction", "pi.reset"];

/** Entries read per page of the newest-entries scan. */
const ENTRY_PAGE = 32;

/** Pages read at most, so a huge history cannot slow every request down: the scan stops at 256 entries. */
const ENTRY_PAGES = 8;

/**
 * The newest committed assistant message carrying `usage`, newest first, or undefined: none in the scanned history, or a
 * context restart before it — everything older than a restart belongs to the context that restart replaced, so the scan
 * stops there and says nothing rather than reporting the replaced context's usage.
 *
 * The scan pages back through the history instead of reading one short page: a tool-heavy session puts many entries
 * between the newest reply and the head, and a page of 8 used to miss the reply and degrade a fresh reading to unknown.
 */
async function newestUsage(api: HookApi, context: Context): Promise<AssistantMessage | undefined> {
	let cursor: Cursor | undefined;
	for (let page = 0; page < ENTRY_PAGES; page++) {
		const { items, next } = await api.entries({ order: "descending" }, ENTRY_PAGE, cursor, context);
		for (const entry of items) {
			if (CONTEXT_RESTARTS.includes(entry.kind)) return undefined;
			for (const message of entry.model ?? []) {
				if (message.role === "assistant" && message.usage) return message;
			}
		}
		if (next === undefined || items.length === 0) break;
		cursor = next;
	}
	return undefined;
}

/**
 * The newest committed assistant `usage` and the model's window, or undefined when the reading is unknown: no
 * usage-bearing reply in the current context, or an unknown model window.
 */
export async function latestReading(
	api: HookApi,
	context: Context,
	stamp = 0,
): Promise<MeterReading> {
	const usageMessage = await newestUsage(api, context);
	if (usageMessage === undefined) return undefined;
	const ref = (await api.agent(context)).model;
	if (!ref) return undefined;
	const model = api.models.getModel(ref.provider, ref.modelId);
	if (!model) return undefined;
	const tokens = usageMessage.usage.input + usageMessage.usage.cacheRead + usageMessage.usage.cacheWrite;
	const contextWindow = model.contextWindow;
	// A zero-token reading or a non-positive window is not a usable reading: report unknown rather than print the
	// forbidden "0 / N (0.0%)" or divide by a non-positive window. Any real reply carries a system prompt, so this
	// only catches degenerate usage (the faux provider stamps an all-zero default).
	if (tokens <= 0 || contextWindow <= 0) return undefined;
	return readingFrom(usageMessage.usage, contextWindow, stamp);
}

/** The reading a usage record states: the line's basis, the reply's output and total, and the stamp. A reported
 *  total of 0 (the provider reported none) stays undefined, so the guard's `totalTokens || tokens + output` basis
 *  falls back rather than trusting a zero. */
function readingFrom(
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number },
	contextWindow: number,
	stamp: number,
): NonNullable<MeterReading> {
	return {
		tokens: usage.input + usage.cacheRead + usage.cacheWrite,
		contextWindow,
		output: usage.output,
		totalTokens: usage.totalTokens > 0 ? usage.totalTokens : undefined,
		stamp,
	};
}

/**
 * The reply reading `afterResponse` publishes: only for an assistant message carrying usage whose total is above
 * zero, and it clears the conversation's restart flag when it does — the flag's lifetime is "until a defined
 * reading", and an undefined publication (no reply after the head marker) is not one. The window comes from the
 * argument or, when the caller has none, from the conversation's last reading; without either there is nothing to
 * publish against and the flag stays. The worker's handler calls this with the reply in hand, so a tool call in the
 * round after a reply reads that reply's numbers, not the previous request's.
 */
export function publishReplyReading(
	usage: UsageState,
	conversationId: ConversationKey,
	message: AssistantMessage,
	stamp: number,
	contextWindow?: number,
): void {
	if (message.role !== "assistant" || !message.usage) return;
	const reported = message.usage;
	const total =
		reported.totalTokens || reported.input + reported.output + reported.cacheRead + reported.cacheWrite;
	if (!(total > 0)) return;
	const window = contextWindow ?? usage.readings.get(conversationId)?.contextWindow;
	if (window === undefined || window <= 0) return;
	usage.readings.set(conversationId, readingFrom(reported, window, stamp));
	usage.restarted.delete(conversationId);
}

/**
 * Token count where the warning starts: the forced-compaction threshold (`contextWindow - reserveTokens`) minus a
 * margin that leaves a few turns of headroom. On small windows the margin clamps to half the free space, so the
 * warning never sits below token zero. Null when the threshold itself is unreachable (free <= 0).
 */
export function computeWarnAt(contextWindow: number, reserveTokens: number): number | null {
	const free = contextWindow - reserveTokens;
	if (free <= 0) return null;
	return free - Math.min(WARN_MARGIN_TOKENS, Math.floor(free / 2));
}

/**
 * The red-zone warning line, or null when there is nothing to warn about: no reading, compaction off, or usage below
 * the warning zone. Engine-neutral — Durable cuts at `contextWindow - reserveTokens` — and it names the prune tool,
 * so the nudge points at the lever it exists for. Past the threshold the wording gets louder; there is no resume cap
 * on this side (the pi-side's spent-cap wording has no here analogue), so both wordings name the tool.
 */
export function buildWarningNote(reading: MeterReading, resolved: ResolvedCompaction | null): string | null {
	if (!resolved || !resolved.enabled || !reading) return null;
	const warnAt = computeWarnAt(reading.contextWindow, resolved.reserveTokens);
	if (warnAt === null || reading.tokens < warnAt) return null;
	const threshold = reading.contextWindow - resolved.reserveTokens;
	if (reading.tokens > threshold) {
		return `⚠ [context-control] past the forced-compaction threshold (${fmt(threshold)} tokens): compaction may run imminently. Call ${PRUNE_TOOL} now if you have anything worth keeping.`;
	}
	return `⚠ [context-control] ~${fmt(threshold - reading.tokens)} tokens left before forced compaction (threshold ${fmt(threshold)}). On a natural boundary call ${PRUNE_TOOL} with a handoff.`;
}

/**
 * The compaction settings to warn against: the conversation's own when it carries them, else the built-in default —
 * the harness-wide settings are not reachable from a hook (see `DEFAULT_RESERVE_TOKENS`).
 */
async function resolvedCompaction(api: HookApi, context: Context): Promise<ResolvedCompaction> {
	const compaction = (await api.agent(context)).compaction;
	return {
		enabled: compaction?.enabled ?? true,
		reserveTokens: compaction?.reserveTokens ?? DEFAULT_RESERVE_TOKENS,
	};
}

/**
 * The meter's `beforeRequest` handler over one shared `UsageState`: publishes the conversation's reading, then
 * tail-appends the gated usage advisory (only while a thing of the kind is held and offers the usage tools, and only
 * at/above the threshold — silence by design below it and while nothing is held) and/or the red-zone warning, the
 * advisory first when both fire. Request-only, never a prompt section, and nothing here is written to the transcript;
 * the unchanged list when nothing appends.
 */
export function meterBeforeRequest(
	usage: UsageState,
): (
	request: { readonly messages: readonly Message[] },
	api: HookApi,
	context: Context,
) => Promise<{ readonly messages: readonly Message[] }> {
	return async (request, api, context) => {
		// The stamp is the reply slot's: the reading measures the previous request's reply, and the previous request
		// projected with the version the projection hook shifted into `reply` (the worker shifts the slots before it
		// projects, and this hook runs after it in the same request).
		const reading = await latestReading(api, context, usage.stamps.get(api.conversationId)?.reply ?? 0);
		usage.readings.set(api.conversationId, reading);
		const appended: Message[] = [];
		// The advisory gates on `offered` as well as the threshold: `threshold` keeps the last mirrored value while no
		// thing is held, and a stale low one must not append an advisory the usage section (which checks the offered
		// tools) suppresses — the two renderings of the same line stay in step.
		if (usage.offered) {
			const line = usageLine(reading, usage.threshold);
			if (line !== undefined)
				appended.push({ role: "user", content: [{ type: "text", text: line }], timestamp: Date.now() });
		}
		const warning = buildWarningNote(reading, await resolvedCompaction(api, context));
		if (warning !== null)
			appended.push({ role: "user", content: [{ type: "text", text: warning }], timestamp: Date.now() });
		if (appended.length === 0) return { messages: request.messages };
		return { messages: [...request.messages, ...appended] };
	};
}
