// The visibility line: what the model is told, tail-appended to the request, that some of its own history was
// projected out — so a gap in its view does not confuse it, and "saw" stays distinct from "remembered" (the
// transcript stays intact and recallable either way). Request-only like the meter's line, never a prompt section (a
// changing section would drop the prompt cache), and never written to the transcript. Pure data, no p4 imports.

/**
 * The visibility line for a request with `projected` messages projected out of it, or undefined when nothing was
 * projected (no line: an unprojected request says nothing). The count comes from the messages actually projected —
 * fact, not the mark set, which may carry stale or refused marks — and the wording is the shape the plan pins:
 * `projected: N entries out of the request`.
 */
export function buildVisibilityLine(projected: number): string | undefined {
	if (projected <= 0) return undefined;
	return (
		`[context-control] projected: ${projected} entries out of the request; the transcript stays intact and ` +
		"recallable — search and read still return them."
	);
}
