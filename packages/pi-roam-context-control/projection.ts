// The pure projection function: given the request's messages, a structural key map built from the conversation's
// entries (`role:timestamp` → entry id), and the conversation's discard marks, it drops the marked entries' messages
// out of the request — whole groups only, the spec's hard guards honored, malformed ranges refused whole — and then
// replaces each reword's span of groups with the one note the model wrote for it. Pure data: no pi-roam at runtime
// (type-only imports, as `marks.ts`'s are), so the unit tests run on a clean checkout.

import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { estimateMessageTokens } from "./estimate.ts";
import type { Reword } from "./marks.ts";
import { buildRewordNote, type RewordedView } from "./visibility.ts";

/**
 * The entry kinds the projection never touches: `pi.compaction` is the head marker (the previous summary, the context's
 * head) and `pi.reset` the handoff/reset note (the first message of the current context). The same list `meter.ts`
 * reads its usage boundary against.
 */
export const PROTECTED_ENTRY_KINDS: readonly string[] = ["pi.compaction", "pi.reset"];

/**
 * An entry as the projection sees it: what `api.entries()` hands out, reduced to the fields the projection reads —
 * the entry id, the kind (the guards read it), and the messages contributed to the model context.
 */
export interface EntryLike {
	readonly id: number;
	readonly kind: string;
	readonly model?: readonly Message[];
}

/** The structural key of one message: its role and its timestamp, the pairing the hook resolves marks through (the
 *  hook sees only messages; identity matching is impossible, entries come back as clones). */
export function messageKey(message: Message): string {
	return `${message.role}:${message.timestamp}`;
}

/**
 * The key map of a conversation's entries: one `` `${role}:${timestamp}` `` key per contributed message, to the id of
 * the entry that carries it. A later entry overwrites an earlier one on a colliding key (two messages sharing a role
 * and timestamp): fail open, the mark drops one message of the pair at worst.
 */
export function buildKeyMap(entries: readonly EntryLike[]): Map<string, number> {
	const map = new Map<string, number>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) map.set(messageKey(message), entry.id);
	}
	return map;
}

/** One message group as a half-open index range `[start, end)`. */
export interface MessageGroup {
	readonly start: number;
	readonly end: number;
}

/**
 * The message list partitioned into whole groups: `{assistant with toolCalls + its toolResults}`,
 * `{assistant text-only}`, `{single user message}`, `{single system message}`, or a stray run of tool results. The
 * view is pair-complete (missing results synthesized), so absorbing the contiguous tool-result run after a calling
 * assistant pairs every group; whole-group drops over this partition keep provider well-formedness. Exported beside
 * `protectedIndices` so the layout builds over the very partition the projection drops by.
 */
export function partitionGroups(messages: readonly Message[]): readonly MessageGroup[] {
	const groups: MessageGroup[] = [];
	let at = 0;
	while (at < messages.length) {
		const message = messages[at];
		const start = at;
		at++;
		if (message.role === "assistant" && message.content.some((c) => c.type === "toolCall")) {
			while (at < messages.length && messages[at].role === "toolResult") at++;
		} else if (message.role === "toolResult") {
			while (at < messages.length && messages[at].role === "toolResult") at++;
		}
		groups.push({ start, end: at });
	}
	return groups;
}

/**
 * The protection predicate, extracted from the projection so the layout can share it: every index the projection
 * refuses to drop, with the reason it is protected — the same rules in the same order of checks as the projection
 * has always run them. System message; the tool-set signals `toolsAdded`/`toolsRemoved` (typed on system messages
 * today, checked on any role — conservative); the last user message; the trailing group (the last group through the
 * end of the list); and the messages of entries whose kind restarts the context (`pi.compaction`, `pi.reset`).
 * A message hitting several checks carries the first one's reason.
 */
export function protectedIndices(
	messages: readonly Message[],
	groups: readonly MessageGroup[],
	keyMap: ReadonlyMap<string, number>,
	entryKinds?: ReadonlyMap<number, string>,
): Map<number, string> {
	const reasons = new Map<number, string>();
	const trailing = groups.length > 0 ? groups[groups.length - 1] : undefined;
	let lastUser = -1;
	for (let at = 0; at < messages.length; at++) if (messages[at].role === "user") lastUser = at;
	for (let at = 0; at < messages.length; at++) {
		const message = messages[at];
		if (message.role === "system") reasons.set(at, "system message");
		else if ("toolsAdded" in message || "toolsRemoved" in message) reasons.set(at, "tool-set signal");
		else if (at === lastUser) reasons.set(at, "last user message");
		else if (trailing !== undefined && at >= trailing.start) reasons.set(at, "trailing group");
		const entryId = keyMap.get(messageKey(message));
		const kind = entryId === undefined || entryKinds === undefined ? undefined : entryKinds.get(entryId);
		if (kind !== undefined && PROTECTED_ENTRY_KINDS.includes(kind) && !reasons.has(at))
			reasons.set(at, "context restart");
	}
	return reasons;
}

/** The indices a group covers. */
function indicesOf(group: MessageGroup): number[] {
	const indices: number[] = [];
	for (let at = group.start; at < group.end; at++) indices.push(at);
	return indices;
}

/**
 * Project the marks out of the request and the rewords into their notes, in the spec's order: the protected message
 * set first (entry kind, role, position, content flags), then the whole-group drops, then the span replacements, then
 * the tail guarantee over what was emitted. A group whose messages all belong to marked entries is dropped; a group
 * touched by a mark but only partly covered is a malformed range, refused whole with a model-visible diagnostic —
 * never partially applied. A mark that lands on a protected message is ignored, never fatal. Stale marks — ids no key
 * resolves to — drop nothing and refuse nothing; a stale reword — a record resolving no entry — is skipped the same
 * way, its groups staying visible.
 *
 * `entryKinds` maps entry ids to their kinds, so the kind guards (`pi.compaction`, `pi.reset`) can read them: the
 * key map carries ids alone. The hook that wires this builds both from the same `api.entries()` scan (Task 3).
 */
export function projectMessages(
	request: { readonly messages: readonly Message[] },
	keyMap: ReadonlyMap<string, number>,
	marks: ReadonlySet<number>,
	entryKinds?: ReadonlyMap<number, string>,
	rewords?: readonly Reword[],
): { readonly messages: readonly Message[]; readonly projected: number; readonly refused?: string; readonly reworded?: RewordedView } {
	const messages = request.messages;
	if (marks.size === 0 && (rewords?.length ?? 0) === 0) return { messages, projected: 0 };

	// The drop set: every message whose structural key resolves to a marked entry.
	const drop = new Set<number>();
	for (let at = 0; at < messages.length; at++) {
		const entryId = keyMap.get(messageKey(messages[at]));
		if (entryId !== undefined && marks.has(entryId)) drop.add(at);
	}

	// The protected set, before any drop is considered: the shared predicate (`protectedIndices`), same rules, same
	// order of checks as the projection has always run them.
	const groups = partitionGroups(messages);
	const protectedSet = new Set<number>(protectedIndices(messages, groups, keyMap, entryKinds).keys());

	const kept = new Set<number>();
	for (let at = 0; at < messages.length; at++) kept.add(at);
	let refused: string | undefined;
	for (const group of groups) {
		const indices = indicesOf(group);
		if (!indices.some((at) => drop.has(at))) continue;
		// A protected member wins over the mark: the group stays whole, the mark on it is ignored.
		if (indices.some((at) => protectedSet.has(at))) continue;
		if (!indices.every((at) => drop.has(at))) {
			refused =
				"Projection refused: the marked entries cut a message group. Mark whole groups only — an " +
				"assistant message with its tool results, a text-only assistant message, or a single user " +
				"message. Nothing was projected.";
			break;
		}
		for (const at of indices) kept.delete(at);
	}

	if (refused !== undefined) return { messages, projected: 0, refused };

	// The reword spans: each record's groups are those of the partition with an index whose key resolves to one of
	// the record's entries; none resolve and the record is stale (skipped, the groups stay); any index of the span
	// `[first.start, last.end)` protected and it is skipped too (defensive — the tool refused it at call time). The
	// span is the whole index range, so a group resolving no entry in between — a stray synthesized tool result —
	// rides with it instead of standing between the note and its neighbours. A mark inside the span is moot: the note
	// replaces the group whatever is marked in it.
	const spanIndices = new Set<number>();
	const notes = new Map<number, Message>();
	let spans = 0;
	for (const reword of rewords ?? []) {
		const wanted = new Set(reword.entries);
		const spanGroups = groups.filter((group) =>
			indicesOf(group).some((at) => {
				const entryId = keyMap.get(messageKey(messages[at]));
				return entryId !== undefined && wanted.has(entryId);
			}),
		);
		if (spanGroups.length === 0) continue;
		const first = spanGroups[0]!;
		const last = spanGroups[spanGroups.length - 1]!;
		let protectedInside = false;
		for (let at = first.start; at < last.end; at++) if (protectedSet.has(at)) protectedInside = true;
		if (protectedInside) continue;
		spans += 1;
		notes.set(
			first.start,
			buildRewordNote(
				reword.entries.length,
				reword.entries[0]!,
				reword.entries[reword.entries.length - 1]!,
				reword.summary,
			),
		);
		for (let at = first.start; at < last.end; at++) spanIndices.add(at);
	}

	// The build, in index order: a span's first index emits its note; a span index otherwise emits nothing (the note
	// stands in for the whole span); a kept index emits its message; a dropped index outside every span counts into
	// `projected` — a mark inside a span is replaced, not dropped, and never counted twice.
	const emitted: Message[] = [];
	let projected = 0;
	for (let at = 0; at < messages.length; at++) {
		const note = notes.get(at);
		if (note !== undefined) {
			emitted.push(note);
			continue;
		}
		if (spanIndices.has(at)) continue;
		if (kept.has(at)) {
			emitted.push(messages[at]);
			continue;
		}
		projected += 1;
	}

	if (projected === 0 && spanIndices.size === 0) return { messages, projected: 0 };

	// The tail guarantee over the emitted list: it must end in a message the model can answer — a user or
	// toolResult message — or in a system message the harness itself placed (the usage-line section and other
	// injections ride the tail; the prepare phase accepted them, and the meter tail-appends a user message above
	// the threshold, so the delivered request stays well-formed). An assistant tail is the one shape the model
	// cannot answer — it would be responding to its own message — and a drop that would leave the list empty is
	// refused. Defensive today — the trailing group is protected, so a mark never changes the tail — and the
	// mark tool's call-time check mirrors it.
	const tailRole = emitted.length === 0 ? undefined : emitted[emitted.length - 1]!.role;
	if (tailRole !== "user" && tailRole !== "toolResult" && tailRole !== "system") {
		return {
			messages,
			projected: 0,
			refused:
				emitted.length === 0
					? "Projection refused: the projection would leave the request empty. Nothing was projected."
					: "Projection refused: the projection would leave the request ending on an assistant message. " +
					  "Mark whole groups only, never the current turn's. Nothing was projected.",
		};
	}

	const reworded =
		spanIndices.size === 0
			? undefined
			: {
					spans,
					entries: spanIndices.size,
					spanEstTokens: [...spanIndices].reduce((sum, at) => sum + estimateMessageTokens(messages[at]), 0),
					noteEstTokens: [...notes.values()].reduce((sum, note) => sum + estimateMessageTokens(note), 0),
				};
	return { messages: emitted, projected, reworded };
}
