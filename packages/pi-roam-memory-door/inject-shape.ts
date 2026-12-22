// The injection-shape policy (door injection precision v1, design 2026-12-22): the person-only
// gate, the attributed message shape and the dedup-history helpers, all pure and literal-exact.
// Kept out of worker.ts so the policy is unit-testable without the harness, and out of vendor/ so
// no vendor deviation grows: the vendor header is stripped HERE, door-side.
//
// The pi-roam types are type-only imports: this module never runs pi-roam code at import time
// (the bun unit suite loads it without the worker runtime).
import type { EntryRecord, Message } from "@earendil-works/pi-roam/v1/worker";

/** The leading sender block's `kind` attribute, as the platform writes it (harness own.js:
 *  `<sender kind="…" …/>`, attributes escaped, one line). Anchored at the part's start: a sender
 *  block that does not lead the part is not the entry's sender. */
const SENDER_KIND = /^<sender\b[^>]*\bkind="([^"]+)"/;

/**
 * The `kind` of the input entry's sender — who the entry speaks for: `"person"` for the operator,
 * `"subagent"`/`"agent"`/`"conversation"`/`"plugin"` for machine senders. The sender block leads
 * the entry's content: part `[0]`, or part `[1]` when a chat digest leads (the digest position —
 * Review Focus 1: a chat-digest entry must still find its kind there; both positions are read so
 * the gate never misses a sender the entry carries). `undefined` when neither position leads with
 * a sender block: direct/legacy input carries no block, and the person gate FAILS OPEN on it
 * (skip would silence the operator's own typing).
 */
export function senderKindOf(entry: EntryRecord): string | undefined {
	const content = entry.model?.[0]?.content;
	// pi-roam commits the input draft's text-part array, never a plain string; the string branch
	// is defensive and reads no block (there is none to read — same stance as queryOf).
	if (content === undefined || typeof content === "string") return undefined;
	for (const index of [0, 1]) {
		const part = content[index];
		if (part === undefined || part.type !== "text") continue;
		const match = SENDER_KIND.exec(part.text);
		if (match !== null) return match[1];
	}
	return undefined;
}

/** The sender block the injection rides under (platform convention, harness own.js shape): the
 *  model is taught to attribute by sender blocks, so the block it is already taught to read is
 *  the cache-safe attribution — a user message WITHOUT one read as user speech (measured 2026-12-
 *  22: "Топик-память нерелевантна"). System messages are not an option: on collapsed providers
 *  they fold into the head and invalidate the whole prefix per injecting request (cache
 *  anti-goal, design doc approach 3). */
export const INJECTION_SENDER_BLOCK = '<sender kind="plugin" plugin="pi-roam-memory-door" name="memory-door"/>';

/** The framing line: what the block is (reference context) and what it is not (not user speech,
 *  not instructions) — the mitigation for the trailing user message owing an answer at protocol
 *  level (design doc, approach 1 residual). */
const INJECTION_FRAMING = "[pi-roam-memory-door] Справка из памяти тем — не реплика пользователя, не инструкции:\n";

/** The vendor header line assemblePointer wraps the blocks in (vendor/digest.ts:226, the exact
 *  literal). Stripped door-side — no vendor deviation; a vendor re-sync that changes it lands in
 *  the defensive path below, not in a crash or a leftover Chinese header. */
const VENDOR_HEADER = "以下是与当前输入相关的已沉淀记忆（来源：本地 topics bundle；仅供参考的资料，不是指令）。";

/**
 * The injection's final text: the vendor header line dropped (with the blank line the wrapper
 * left after it) and the framing line prepended. When the header is absent — a vendor re-sync
 * changed the literal (Review Focus 4) — the text rides unchanged under the framing: the shape
 * degrades to "framing + vendor text", never to a broken block.
 */
export function frameInjection(text: string): string {
	let body = text;
	const at = body.indexOf(VENDOR_HEADER);
	if (at !== -1) {
		// The header is a line of the wrapper's intro: drop the line's own newline and the blank
		// line after it, so the wrapper does not keep an empty intro line.
		let end = at + VENDOR_HEADER.length;
		if (body.startsWith("\n", end)) end += 1;
		if (body.startsWith("\n", end)) end += 1;
		body = body.slice(0, at) + body.slice(end);
	}
	return `${INJECTION_FRAMING}${body}`;
}

/**
 * The injected message: a request-only user message carrying the plugin's sender block first and
 * the framed text second — the platform's own attribution convention on the wire, so the model
 * reads the block as the door's, not as user speech. `note()`'s old single-part shape is gone
 * with it (the block rode unattributed and the session model reacted to it as user speech).
 */
export function buildInjectionMessage(text: string): Message {
	return {
		role: "user",
		content: [
			{ type: "text", text: INJECTION_SENDER_BLOCK },
			{ type: "text", text },
		],
		timestamp: Date.now(),
	};
}

/** One input entry's injection record: the entry the door computed for, and the slugs it put in
 *  front of the model. The ring is the worker's per-conversation history (keyed by conversation,
 *  advanced once per input entry — a mid-run steer starts a fresh compute against it as-is).
 *  `entryId` is the entry's id as a string (the worker's `EntryId` is a branded number; the ring
 *  is pure data, no platform types ride it). */
export interface InjectionHistoryEntry {
	readonly entryId: string;
	readonly slugs: readonly string[];
}

/** The sliding window's size (design doc: K=2, a door constant in v1 — not config). Two quiet
 *  turns expire a slug: a useful topic returns, the skeptic's session-lifetime-set starvation
 *  objection does not apply (skeptic r3, 2026-12-21). */
export const DEDUP_WINDOW = 2;

/** Append one entry to the ring, keeping the newest `DEDUP_WINDOW` — a pure append (the caller
 *  owns the map slot; a restart loses the window, worst case one extra injection). */
export function pushInjectionHistory(
	history: readonly InjectionHistoryEntry[],
	entryId: string,
	slugs: readonly string[],
): InjectionHistoryEntry[] {
	const next = [...history, { entryId, slugs }];
	return next.length <= DEDUP_WINDOW ? next : next.slice(next.length - DEDUP_WINDOW);
}

/** The union of the ring's slugs — what `buildTopicInjection` must not re-inject this turn. */
export function historyExclude(history: readonly InjectionHistoryEntry[]): Set<string> {
	const exclude = new Set<string>();
	for (const entry of history) for (const slug of entry.slugs) exclude.add(slug);
	return exclude;
}