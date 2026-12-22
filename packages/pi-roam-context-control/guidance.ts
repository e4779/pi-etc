// The plugin's own words, as pure data: the pedagogy section's text and the gated usage line, adapted to the tools
// the kind actually offers, plus the `context_usage` tool's text answer. No pi-roam imports at runtime (type-only at
// most), so the unit tests over these run on a clean checkout, as `marks.ts`'s and `meter.ts`'s do. The base text
// is the spec appendix draft (2026-12-20-context-control-meter-guidance-design.md), paragraph by paragraph: a
// tool's paragraph is present only while its tool is offered, so an off switch is never mentioned.
import { fmt } from "./fmt.ts";
import type { MeterReading } from "./meter.ts";
import { CONTEXT_USAGE_TOOL, INSPECT_TOOL, MARK_TOOL, PRUNE_TOOL, REWORD_TOOL } from "./tool-names.ts";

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
	return `[context-control] ${percent}% full (${fmt(reading.tokens)} / ${fmt(reading.contextWindow)}). Not a deadline — keep working. Reword settled spans, mark dead zones, prune at a boundary you name. context_usage: exact numbers.`;
}

/**
 * The pedagogy section's text, or `undefined` when none of mark, prune and context_usage is offered. Each tool's
 * paragraph is present only while its tool is in `toolNames`; the closing "act now" line only while at least one of
 * mark/prune is offered (it tells the model what to do with those levers — and, while reword is offered too, with
 * reword's). The draft's "default 65%" stays as written: the threshold is configurable, and the draft already says
 * "configured threshold".
 */
export function pedagogyText(toolNames: readonly string[]): string | undefined {
	const hasUsage = toolNames.includes(CONTEXT_USAGE_TOOL);
	const hasInspect = toolNames.includes(INSPECT_TOOL);
	const hasMark = toolNames.includes(MARK_TOOL);
	const hasReword = toolNames.includes(REWORD_TOOL);
	const hasPrune = toolNames.includes(PRUNE_TOOL);
	if (!hasUsage && !hasMark && !hasPrune) return undefined;
	const lines = ["Context control (this plugin): you manage your own context window."];
	if (hasUsage) {
		lines.push(
			"- Usage: call `context_usage` any time for exact numbers (tokens in view, window size, percent full, " +
				"projected-out count). A usage line also appears in your prompt once the window crosses the configured " +
				"threshold (default 65%); below it, silence is intentional — you are not missing anything.",
		);
	}
	if (hasInspect) {
		lines.push(
			"- `inspect`: your conversation as the provider sees it, group by group, with an estimated weight per " +
				"group — no arguments for the ten heaviest, `from`/`to` for a range. Dead zones are heavy and old: " +
				(hasReword
					? "find them here, then mark whole groups — or reword a settled stretch under its conclusion."
					: "find them here, then mark whole groups."),
		);
	}
	if (hasMark) {
		lines.push(
			"- `mark`: projects marked entries out of your requests. Reversible: the transcript stays intact, and " +
				"marked entries remain searchable — when you need something you no longer see, search the transcript " +
				"(`pi__context__tools` search/read) before re-deriving it; searching is cheap and models underuse it " +
				"by default. Use mark on dead zones as they form, whole groups (both ids of a pair); protected " +
				"entries are never dropped. The answer says what the marks are worth by estimate; `context_usage` " +
				"after the next reply gives the real numbers. Measure, don't predict: never conclude the tool did or " +
				"did not help before that reading.",
		);
	}
	if (hasReword) {
		lines.push(
			"- `reword`: replaces a contiguous span of whole groups — `entries` ids or `from`/`to` — with one note " +
				"you write: the conclusion of a stretch of investigation in place of the stretch. The transcript stays " +
				"intact and recallable. The answer says the span's weight and the note's by estimate; `context_usage` " +
				"after the next reply gives the real numbers. Revert with `revert: true`.",
		);
	}
	if (hasPrune) {
		lines.push(
			"- `prune`: hands the run to a fresh context at a boundary you name, with a recovery note of your own " +
				"(decisions, blockers, next step, rejected approaches). Use it at task boundaries or when the window " +
				"is full of needed material.",
		);
	}
	if (hasMark || hasPrune) {
		lines.push(
			hasReword
				? "- Usage line up? Do not hurry. Not a deadline — never cram your work into fewer calls. " +
					"Re-orient: what now, what settled, what dead? Reword settled spans, mark dead zones — safe " +
					"mid-task. Prune at a boundary you name, not a rushed one. In doubt, don't cut. Lost ground? " +
					"Search the transcript — it stays."
				: "- Usage line up? Do not hurry. Not a deadline — never cram your work into fewer calls. " +
					"Re-orient: what now, what dead? Mark dead zones — safe mid-task. Prune at a boundary you " +
					"name, not a rushed one. In doubt, don't cut. Lost ground? Search the transcript — it stays.",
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
