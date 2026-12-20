// The marks store behind the mark tool: which entries of which conversation the agent marked for discard, keyed by
// entry id. Worker-facet memory by design — the same facet that later projects the marks out of the requests, so the
// tool that marks and the hook that projects share one closure — with no persistence: a restart loses the marks and
// projection fails open (everything visible again, the visibility line gone with them). Pure data and a plain map: no
// runtime imports of p4 (type-only at most), so the unit tests over these run on a clean checkout, as `meter.ts`'s
// and `prune.ts`'s do.

import type { ConversationId } from "@earendil-works/p4/v1/worker";

/**
 * What keys one conversation's marks: p4's `ConversationId` (a branded number — what the apis hand the tool and the
 * hook) or any string (what the unit tests key by). At runtime either is a plain `Map` key.
 */
export type ConversationKey = ConversationId | string;

/**
 * The mark tool's installed name: the kind's agent form (`e4779.context-control.tools` with `.` written `__` and `-`
 * written `_`) with the verb `mark` — `agentTool(ContextToolsKind.name, "mark")`, spelled here so this module stays
 * free of p4 at runtime. The harness test calls the tool under this name, so a drift from the kind's name fails it.
 */
export const MARK_TOOL = "e4779__context_control__tools__mark";

/**
 * The tool's description: the protocol the model reads before calling — how entries are addressed (by id, from the
 * conversation's search and read), what a mark does (projected out of the requests, the transcript intact and
 * recallable), reversibility, the protected entries it cannot touch, and the boundary with the prune tool. Wording
 * follows `PRUNE_DESCRIPTION`'s shape (one paragraph, the rules in order), naming this tool's own contract.
 */
export const MARK_DESCRIPTION =
	"Mark or unmark entries of your own conversation for discard: `entries` are entry ids, as the conversation's " +
	"search and read tools hand them out. `discard: true` adds them to the discard set — from the next request on, " +
	"the marked entries are projected out of what you see, while the transcript stays intact and recallable, so " +
	"search and read still return them. `discard: false` removes them, restoring them to your view; nothing is ever " +
	"deleted or rewritten, and marks are per conversation. The answer lists the discard set after the call. Some " +
	"entries are never projected — system messages, the context's head and handoff note, the last user message, and " +
	"the current turn's trailing group: marks on them are ignored, never fatal. Use this to curate what your " +
	"requests see, inside a run or between boundaries; for the hard cut at a task boundary, with a continuity note, " +
	"call the prune tool instead.";

/** One conversation's discard marks: the entry ids that leave the model's requests once projected. */
export interface MarksStore {
	/** Add `entryIds` to the conversation's discard marks. Idempotent; an empty list marks nothing. */
	mark(conversationId: ConversationKey, entryIds: readonly number[]): void;
	/** Remove `entryIds` from the conversation's discard marks. An unknown conversation or id is a no-op: fail open. */
	unmark(conversationId: ConversationKey, entryIds: readonly number[]): void;
	/** Drop the conversation's marks whole: a reset or a handoff starts the new context clean. */
	clear(conversationId: ConversationKey): void;
	/** The conversation's discard marks as they stand; empty when nothing is marked, never undefined. */
	snapshot(conversationId: ConversationKey): ReadonlySet<number>;
}

/** The set a snapshot returns for a conversation nothing marked: empty, shared, never mutated (read-only at the type). */
const EMPTY: ReadonlySet<number> = new Set<number>();

/** A marks store in the calling facet's memory: a `Map` of per-conversation sets, created on first mark, no persistence. */
export function createMarksStore(): MarksStore {
	const byConversation = new Map<ConversationKey, Set<number>>();
	return {
		mark: (conversationId, entryIds) => {
			let marks = byConversation.get(conversationId);
			if (marks === undefined) {
				marks = new Set<number>();
				byConversation.set(conversationId, marks);
			}
			for (const entryId of entryIds) marks.add(entryId);
		},
		unmark: (conversationId, entryIds) => {
			const marks = byConversation.get(conversationId);
			if (marks === undefined) return;
			for (const entryId of entryIds) marks.delete(entryId);
		},
		clear: (conversationId) => {
			byConversation.delete(conversationId);
		},
		snapshot: (conversationId) => byConversation.get(conversationId) ?? EMPTY,
	};
}

/**
 * The mark tool's answer line: the discard set after the call, ids sorted (`[]` when none). The tool's answer is the
 * observation channel for the store — facet memory is not observable from outside the worker — so its text and its
 * structured output both carry the same set; the trailing clause restates the contract in one line.
 */
export function formatMarked(marked: readonly number[]): string {
	const ids = [...marked].sort((a, b) => a - b);
	return (
		`Discard set: [${ids.join(", ")}]. Marked entries leave your requests; the transcript stays intact and ` +
		'recallable; unmark with { "discard": false }.'
	);
}
