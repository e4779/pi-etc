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

// The mark tool's name lives in the shared p4-free `tool-names.ts`; re-exported here so importers of the marks store
// keep finding it beside it.
export { MARK_TOOL } from "./tool-names.ts";

/**
 * The tool's description: the protocol the model reads before calling — how entries are addressed (by id, from the
 * conversation's search and read), that a mark addresses whole groups, what it is worth (the answer's estimate), how
 * the loop closes (`context_usage` after the next reply), reversibility, the protected entries it cannot touch, and
 * the boundary with the prune tool. Wording follows `PRUNE_DESCRIPTION`'s shape (one paragraph, the rules in order),
 * naming this tool's own contract.
 */
export const MARK_DESCRIPTION =
	"Mark or unmark entries of your own conversation for discard: `entries` are entry ids, as the conversation's " +
	"search and read tools hand them out. `discard: true` marks whole groups: any entry id of a group marks the " +
	"group, and the answer says which ids it expanded to — from the next request on, the marked entries are " +
	"projected out of what you see, while the transcript stays intact and recallable, so search and read still " +
	"return them. The answer says what the marks are worth by estimate; `context_usage` after your next reply gives " +
	"the real numbers. `discard: false` removes them, exactly as given (an unmark is never expanded), restoring them " +
	"to your view; nothing is ever deleted or rewritten, and marks are per conversation. Some entries are never " +
	"projected — system messages, the context's head and handoff note, the last user message, and the current turn's " +
	"trailing group: marks on them are ignored, never fatal. Use this to curate what your requests see, inside a run " +
	"or between boundaries; for the hard cut at a task boundary, with a continuity note, call the prune tool instead.";

/** One conversation's discard marks: the entry ids that leave the model's requests once projected, stamped with the
 *  version at which each was added, beside the conversation's version counter. The stamp is what the compaction guard
 *  compares against a reading: "marks made since the reading" is a comparison of versions, never of hook order. */
interface ConversationMarks {
	/** Entry id → the version at which it was added. */
	readonly marks: Map<number, number>;
	/** Monotone per conversation, starts 0; bumps on every mark/unmark/clear that changes anything. */
	version: number;
	/** Whether the last clear already landed: a second clear over the same clean state changes nothing. */
	cleared: boolean;
}

/** One conversation's discard marks: the entry ids that leave the model's requests once projected. */
export interface MarksStore {
	/** Add `entryIds` to the conversation's discard marks. Idempotent; an empty list marks nothing. */
	mark(conversationId: ConversationKey, entryIds: readonly number[]): void;
	/** Remove `entryIds` from the conversation's discard marks. An unknown conversation or id is a no-op: fail open. */
	unmark(conversationId: ConversationKey, entryIds: readonly number[]): void;
	/** Drop the conversation's marks and stamps whole: a reset or a handoff starts the new context clean. */
	clear(conversationId: ConversationKey): void;
	/** The conversation's discard marks as they stand; empty when nothing is marked, never undefined. */
	snapshot(conversationId: ConversationKey): ReadonlySet<number>;
	/** The conversation's version: monotone, starts 0, bumps on every change; 0 for a conversation nothing touched. */
	version(conversationId: ConversationKey): number;
	/** Entry id → the version at which it was added; a re-mark after an unmark gets the new version. */
	stamps(conversationId: ConversationKey): ReadonlyMap<number, number>;
}

/** The set a snapshot returns for a conversation nothing marked: empty, shared, never mutated (read-only at the type). */
const EMPTY: ReadonlySet<number> = new Set<number>();

/** The stamps a read finds for a conversation nothing stamped: empty, shared, never mutated. */
const NO_STAMPS: ReadonlyMap<number, number> = new Map<number, number>();

/** A marks store in the calling facet's memory: a `Map` of per-conversation stamp maps, created on first mark, no persistence. */
export function createMarksStore(): MarksStore {
	const byConversation = new Map<ConversationKey, ConversationMarks>();
	const held = (conversationId: ConversationKey): ConversationMarks => {
		let record = byConversation.get(conversationId);
		if (record === undefined) {
			record = { marks: new Map<number, number>(), version: 0, cleared: false };
			byConversation.set(conversationId, record);
		}
		return record;
	};
	return {
		mark: (conversationId, entryIds) => {
			const record = held(conversationId);
			let added = false;
			for (const entryId of entryIds) if (!record.marks.has(entryId)) added = true;
			if (!added) return;
			record.version += 1;
			record.cleared = false;
			for (const entryId of entryIds) record.marks.set(entryId, record.version);
		},
		unmark: (conversationId, entryIds) => {
			const record = byConversation.get(conversationId);
			if (record === undefined) return;
			let removed = false;
			for (const entryId of entryIds) if (record.marks.delete(entryId)) removed = true;
			if (removed) {
				record.version += 1;
				record.cleared = false;
			}
		},
		clear: (conversationId) => {
			const record = byConversation.get(conversationId);
			// The clear itself is a change even over an already-empty set — once per clean state: a second clear
			// changes nothing. The version keeps growing past it: a mark after it is stamped larger than any mark
			// before — the guard's "newer than the reading" comparison never regresses across a restart.
			if (record === undefined || record.cleared) return;
			record.version += 1;
			record.cleared = true;
			record.marks.clear();
		},
		snapshot: (conversationId) => {
			const record = byConversation.get(conversationId);
			return record === undefined ? EMPTY : new Set(record.marks.keys());
		},
		version: (conversationId) => byConversation.get(conversationId)?.version ?? 0,
		stamps: (conversationId) => byConversation.get(conversationId)?.marks ?? NO_STAMPS,
	};
}

/**
 * The unmark answer: the discard set the call left, ids sorted (`[]` when none), in the shape the mark tool's answer
 * has always had. The tool's answer is the observation channel for the store — facet memory is not observable from
 * outside the worker — so its text and its structured output both carry the same set; the trailing clause restates
 * the contract in one line. The mark-with-yield answer lives in `layout.ts`'s `formatMark`.
 */
export function formatUnmarked(marked: readonly number[]): string {
	const ids = [...marked].sort((a, b) => a - b);
	return (
		`Discard set: [${ids.join(", ")}]. Marked entries leave your requests; the transcript stays intact and ` +
		'recallable; unmark with { "discard": false }.'
	);
}

/**
 * The old name, kept as an alias while the worker still wires the mark tool over it: the tool's mark-with-yield
 * answer (`layout.ts`'s `formatMark`) and this unmark answer replace it when the worker is rewired.
 */
export const formatMarked = formatUnmarked;
