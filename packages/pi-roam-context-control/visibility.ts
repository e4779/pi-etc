// The request-only lines the model is told about its own context: what was projected out of its request (with the
// weight it projects out), that a threshold compaction was declined, and that the context restarted. Request-only
// like the meter's line, never a prompt section (a changing section would drop the prompt cache), and never written
// to the transcript. Pure data, no p4 imports.

import { fmt } from "./fmt.ts";

/**
 * The visibility line for a request with `projected` messages (in `groups` message groups, worth `estTokens` by
 * estimate) projected out of it, or undefined when nothing was projected (no line: an unprojected request says
 * nothing). The counts come from the projection's own result — fact, not the mark set, which may carry stale or
 * refused marks — and the weight from the layout's groups, labelled an estimate by the `≈`.
 */
export function buildVisibilityLine(projected: number, groups: number, estTokens: number): string | undefined {
	if (projected <= 0) return undefined;
	return (
		`[context-control] projected: ${groups} groups (${projected} entries, ≈${fmt(estTokens)} tokens) out of ` +
		"the request; the transcript stays intact and recallable — search and read still return them."
	);
}

/**
 * The decline line the request after a declined threshold compaction carries, once: the marks made since the last
 * reply are worth `estTokens` out of the request, and the model is told the lever it still has.
 */
export function buildDeclineLine(estTokens: number): string {
	return (
		`[context-control] a threshold compaction was declined: marks made since the last reply leave ≈${fmt(
			estTokens,
		)} out of the request. If usage stays high, mark more, or prune at a boundary.`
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