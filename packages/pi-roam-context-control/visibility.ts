// The request-only lines the model is told about its own context: what was projected out of its request (with the
// weight it projects out), that a threshold compaction was declined, and that the context restarted — plus the reword
// note the projection rides in the middle of the list, at the span's first position. Request-only like the meter's
// line, never a prompt section (a changing section would drop the prompt cache), and never written to the
// transcript. Pure data, no pi-roam at runtime (type-only at most).

import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { fmt } from "./fmt.ts";

/**
 * The timestamp of the reword note: zero, which no entry carries, so the key map never resolves the note to an
 * entry and the projection's own addressing stays clean over it.
 */
export const REWORD_NOTE_TIMESTAMP = 0;

/** What a request reworded, as the projection's result reports it: how many spans were replaced, how many messages
 *  they held, and the two weights by estimate — the replaced messages' and the notes standing in their place. */
export interface RewordedView {
	readonly spans: number;
	readonly entries: number;
	readonly spanEstTokens: number;
	readonly noteEstTokens: number;
}

/**
 * The note that stands in for a reworded span: one user message — the role the harness's own notes ride — with one
 * text part, at a timestamp no entry carries. The text is pinned by the spec: what was replaced, how much of it,
 * that the transcript stays intact and recallable, and the summary the model wrote.
 */
export function buildRewordNote(entries: number, first: number, last: number, summary: string): Message {
	const span = first === last ? `#${first}` : `#${first}–#${last}`;
	const text =
		`[context-control] reworded: ${entries} ${entries === 1 ? "entry" : "entries"} (${span}) ` +
		`${entries === 1 ? "is" : "are"} replaced by this note; the transcript stays intact and recallable — ` +
		`search and read still return them.\n\n${summary}`;
	return { role: "user", content: [{ type: "text", text }], timestamp: REWORD_NOTE_TIMESTAMP };
}

/**
 * The visibility line for a request with `projected` messages (in `groups` message groups, worth `estTokens` by
 * estimate) projected out of it and `reworded` spans replaced by notes, or undefined when neither happened (no
 * line: an unprojected request says nothing). The counts come from the projection's own result — fact, not the mark
 * set, which may carry stale or refused marks — and the weights from the layout's groups, labelled an estimate by
 * the `≈`.
 */
export function buildVisibilityLine(
	projected: number,
	groups: number,
	estTokens: number,
	reworded?: RewordedView,
): string | undefined {
	const clauses: string[] = [];
	if (groups > 0) {
		clauses.push(
			`projected: ${groups} groups (${projected} entries, ≈${fmt(estTokens)} tokens) out of the request`,
		);
	}
	if (reworded !== undefined && reworded.spans > 0) {
		clauses.push(
			`reworded: ${reworded.spans} ${reworded.spans === 1 ? "span" : "spans"} ` +
				`(${reworded.entries} ${reworded.entries === 1 ? "entry" : "entries"}, ` +
				`≈${fmt(reworded.spanEstTokens)} tokens replaced by notes of ≈${fmt(reworded.noteEstTokens)})`,
		);
	}
	if (clauses.length === 0) return undefined;
	return `[context-control] ${clauses.join("; ")}; the transcript stays intact and recallable — search and read still return them.`;
}

/**
 * The decline line the request after a declined threshold compaction carries, once: the marks made since the last
 * reply are worth `estTokens` out of the request, and the model is told the lever it still has.
 */
export function buildDeclineLine(estTokens: number): string {
	return (
		`[context-control] a threshold compaction was declined: marks made since the last reply leave ≈${fmt(
			estTokens,
		)} out of the request. If usage stays high, curate_view and curate_apply, or prune at a boundary.`
	);
}

/**
 * The restart line the first request after a context restart carries: the usage number in the prompt was read from
 * the context the restart replaced, and the model is told to ignore it. The spec's exact wording.
 */
export function buildRestartLine(): string {
	return (
		"[context-control] the context restarted (a compaction or a handoff) since the usage number in your prompt " +
		"was read: that number is stale, ignore it. Marks are cleared. Call context_usage after your next reply."
	);
}