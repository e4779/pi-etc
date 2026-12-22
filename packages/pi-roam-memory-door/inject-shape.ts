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