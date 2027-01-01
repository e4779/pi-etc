// The plugin's own words, as pure data: the pedagogy section's text and the gated usage line, adapted to the tools
// the kind actually offers, plus the `context_usage` tool's text answer. No pi-roam imports at runtime (type-only at
// most), so the unit tests over these run on a clean checkout, as `marks.ts`'s and `meter.ts`'s do. The curation
// paragraph's ritual is the curation-document spec's pedagogy blockquote, verbatim: the boundary ritual replaces the
// old weight talk («dead zones are heavy and old — find them, then mark»). A tool's paragraph is present only while
// its tool is offered, so an off switch is never mentioned.
import { fmt } from "./fmt.ts";
import type { MeterReading } from "./meter.ts";
import { CONTEXT_USAGE_TOOL, CURATE_APPLY_TOOL, CURATE_VIEW_TOOL, PRUNE_TOOL } from "./tool-names.ts";

/**
 * The gated usage line, or `undefined` below the threshold: silence by design while the window is free. At or above
 * it (the boundary is inclusive), one advisory line naming both levers and the on-demand tool. The `[context-
 * control]` tag is transcript-safe: the forbidden substring is `"[context]"`, which it does not contain.
 */
export function usageLine(reading: MeterReading, threshold: number): string | undefined {
	if (reading === undefined) return undefined;
	const fraction = reading.tokens / reading.contextWindow;
	if (fraction < threshold) return undefined;
	const percent = (fraction * 100).toFixed(1);
	return `[context-control] ${percent}% full (${fmt(reading.tokens)} / ${fmt(reading.contextWindow)}).`;
}

/**
 * The pedagogy section's text, or `undefined` when none of the curation tools, prune and context_usage is offered.
 * Each paragraph is present only while its tool is in `toolNames` (the curation paragraphs ride either curate tool);
 * the closing "act now" line only while at least one of curate/prune is offered (it tells the model what to do with
 * those levers). The curation paragraph is the spec's pedagogy blockquote verbatim — advice, never enforced. The
 * usage bullet's "default 65%" stays as written: the threshold is configurable, and the bullet already says
 * "configured threshold".
 */
export function pedagogyText(toolNames: readonly string[]): string | undefined {
	const hasUsage = toolNames.includes(CONTEXT_USAGE_TOOL);
	const hasCurate = toolNames.includes(CURATE_VIEW_TOOL) || toolNames.includes(CURATE_APPLY_TOOL);
	const hasPrune = toolNames.includes(PRUNE_TOOL);
	if (!hasUsage && !hasCurate && !hasPrune) return undefined;
	const lines = ["Context control (this plugin): you manage your own context window."];
	if (hasUsage) {
		lines.push(
			"- Usage: call `context_usage` any time for exact numbers (tokens in view, window size, percent full, " +
				"projected-out count). A usage line also appears in your prompt once the window crosses the configured " +
				"threshold (default 65%); below it, silence is intentional — you are not missing anything.",
		);
	}
	if (hasCurate) {
		lines.push(
			"- Curation: " +
				"At a natural boundary, open the curation view (curate_view), drop what you will not need again, " +
				"write one-line conclusions under settled stretches, curate_apply — pass the edits in the call for " +
				"everyday changes — then context_usage to measure. A batch pass is ONE codemode script: read the " +
				"whole document, compose the edits, call curate_apply in the same script — never read in one " +
				"generation and apply in the next. Judge a heavy group with curate_view expand (it answers only " +
				"the named blocks); read the whole document only when writing edits. The view and apply answers " +
				"carry the authoritative settled count and the first unsettled assistant block — trust those, " +
				"not your own count. This is advice — deviate when the context needs it.",
		);
		lines.push(
			"- `curate_apply` is the commit gate, not a door: it applies your exact replacements, parses the " +
				"document, validates the plan against every guard, regenerates the touched blocks, and only then " +
				"commits — a refusal changes nothing, and the document then does not match the applied state until " +
				"the next `curate_view`. Dropped groups leave your requests from the next request on; the transcript " +
				"stays intact and recallable — search and read still return them.",
		);
	}
	if (hasPrune) {
		lines.push(
			"- `prune`: hands the run to a fresh context at a boundary you name, with a recovery note of your own " +
				"(decisions, blockers, next step, rejected approaches). Use it at task boundaries or when the window " +
				"is full of needed material.",
		);
	}
	if (hasCurate || hasPrune) {
		lines.push(
			"- Usage line up? Do not hurry. Not a deadline — never cram your work into fewer calls. " +
				(hasCurate && hasPrune
					? "Re-orient: what now, what settled, what dead? Curate at a natural boundary — drop dead " +
						"zones, conclude settled stretches. "
					: hasCurate
						? "Re-orient: what now, what settled, what dead? Curate at a natural boundary — drop dead " +
							"zones, conclude settled stretches. "
						: "Re-orient: what now, what dead? ") +
				(hasPrune ? "Prune at a boundary you name, not a rushed one. " : "") +
				"In doubt, don't cut. Lost ground? Search the transcript — it stays.",
		);
	}
	return lines.join("\n");
}

/**
 * The `context_usage` tool's text answer, one line: tokens in view (or unknown), the window, the percent, the
 * projected-out count, the threshold and whether the usage line is shown. Exact numbers, not the `fmt` shorthand:
 * the tool exists to answer with numbers, and its caller reads the raw counts.
 */
export function formatUsageAnswer(a: {
	tokens: number | undefined;
	contextWindow: number | undefined;
	threshold: number;
	projectedOut: number;
	lineShown: boolean;
	/** Whether the context restarted since the last reading: the unknown is then the restart's, named as such. */
	restarted?: boolean;
}): string {
	const threshold = `${(a.threshold * 100).toFixed(0)}%`;
	const shown = a.lineShown ? "shown" : "not shown";
	if (a.tokens === undefined || a.contextWindow === undefined) {
		if (a.restarted === true)
			return `usage unknown (the context restarted since the last reading); ${a.projectedOut} projected out; usage line ${shown} (threshold ${threshold}).`;
		return `usage unknown (no reading yet); ${a.projectedOut} projected out; usage line ${shown} (threshold ${threshold}).`;
	}
	const percent = ((a.tokens / a.contextWindow) * 100).toFixed(1);
	return `usage ${a.tokens} / ${a.contextWindow} tokens (${percent}%); ${a.projectedOut} projected out; usage line ${shown} (threshold ${threshold}).`;
}
