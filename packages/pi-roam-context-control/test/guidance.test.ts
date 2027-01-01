// Unit tests only: `guidance.ts` is pure data over plain values, so nothing here needs `@earendil-works/pi-roam`
// at runtime and the suite runs on a clean checkout, as `meter.test.ts`'s does.
import assert from "node:assert/strict";
import { it } from "node:test";
import { formatUsageAnswer, pedagogyText, usageLine } from "../guidance.ts";
import { CONTEXT_USAGE_TOOL, CURATE_APPLY_TOOL, CURATE_VIEW_TOOL, PRUNE_TOOL } from "../tool-names.ts";

/** The spec's pedagogy blockquote, verbatim — the boundary ritual the curation paragraph teaches. */
const RITUAL =
	"At a natural boundary, open the curation view (curate_view), drop what you will not need again, write " +
	"one-line conclusions under settled stretches, curate_apply — pass the edits in the call for everyday " +
	"changes — then context_usage to measure. A batch pass is ONE codemode script: read the whole document, " +
	"compose the edits, call curate_apply in the same script — never read in one generation and apply in the " +
	"next. Judge a heavy group with curate_view expand (it answers only the named blocks); read the whole " +
	"document only when writing edits. The view and apply answers carry the authoritative settled count and " +
	"the first unsettled assistant block — trust those, not your own count. This is advice — deviate when the " +
	"context needs it.";

// --- usageLine: the gated advisory ---

it("says nothing below the threshold", () => {
	assert.equal(usageLine(undefined, 0.65), undefined);
	assert.equal(usageLine({ tokens: 100, contextWindow: 1000, output: 0, totalTokens: 100, stamp: 0 }, 0.65), undefined);
});

it("shows the advisory at the threshold and above", () => {
	const at = usageLine({ tokens: 650, contextWindow: 1000, output: 0, totalTokens: 650, stamp: 0 }, 0.65); // boundary is inclusive
	assert.ok(at !== undefined, "the line appears at the threshold");
	assert.ok(at.includes("65.0%"), "the line carries the percent");
	assert.ok(
		!at.includes("Not a deadline") && !at.includes("context_usage"),
		`numbers only, no instructions — the pedagogy section carries those: ${at}`,
	);
	assert.ok(!at.includes("[context]"), `transcript-safe substring: ${at}`);
	const above = usageLine({ tokens: 900, contextWindow: 1000, output: 0, totalTokens: 900, stamp: 0 }, 0.65);
	assert.ok(above !== undefined && above.includes("90.0%"), "the percent has one decimal");
});

// --- pedagogyText: the plugin taught to itself, adapted to the tools offered ---

it("teaches the plugin, adapted to the tools offered", () => {
	assert.equal(pedagogyText([]), undefined, "nothing offered, nothing taught");
	assert.equal(pedagogyText(["other__tool"]), undefined);
	const all = pedagogyText([CURATE_VIEW_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(all !== undefined);
	assert.ok(all.includes("Context control (this plugin)"), "the section names itself");
	assert.ok(all.includes("curate_view") && all.includes("curate_apply") && all.includes("prune") && all.includes("context_usage"));
	const noCurate = pedagogyText([PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(!noCurate.includes("curate_view"), "the curation paragraphs are gone");
	assert.ok(noCurate.includes("prune"), "the prune paragraph stays");
	const usageOnly = pedagogyText([CONTEXT_USAGE_TOOL])!;
	assert.ok(usageOnly.includes("context_usage"));
	assert.ok(!usageOnly.includes("hands the run") && !usageOnly.includes("open the curation view"));
	assert.ok(!usageOnly.includes("Usage line up?"), "the closing line needs curate or prune");
});

it("teaches the boundary ritual verbatim", () => {
	const all = pedagogyText([CURATE_VIEW_TOOL, CURATE_APPLY_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(all.includes(RITUAL), `the ritual is the spec's words, verbatim: ${all}`);
});

it("never mentions the retired tools while they are absent", () => {
	const all = pedagogyText([CURATE_VIEW_TOOL, CURATE_APPLY_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(
		!/\bmark|\breword|\binspect/i.test(all),
		`no trace of the retired tools' words: ${all}`,
	);
});

it("the curate_apply paragraph states the commit-gate ordering and the non-WYSIWYG window", () => {
	const all = pedagogyText([CURATE_VIEW_TOOL, CURATE_APPLY_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(all.includes("commit gate"), `the ordering is named: ${all}`);
	assert.ok(
		all.includes("does not match the applied state"),
		`the non-WYSIWYG window after a refusal is named: ${all}`,
	);
});

it("the closing line covers curate and prune, and needs one of them", () => {
	const withBoth = pedagogyText([CURATE_VIEW_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(withBoth.includes("Usage line up?"), withBoth);
	assert.ok(withBoth.includes("Curate"), `the closing line names curate: ${withBoth}`);
	assert.ok(withBoth.includes("Prune"), `the closing line names prune: ${withBoth}`);
	const curateOnly = pedagogyText([CURATE_VIEW_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(curateOnly.includes("Usage line up?"), "curate alone carries the closing line");
	const pruneOnly = pedagogyText([PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(pruneOnly.includes("Usage line up?"), "prune alone carries the closing line");
	assert.ok(!pruneOnly.includes("Curate"), `prune alone does not name curate: ${pruneOnly}`);
});

// --- formatUsageAnswer: the context_usage tool's text ---

it("answers context_usage with the numbers", () => {
	const text = formatUsageAnswer({
		tokens: 650,
		contextWindow: 1000,
		threshold: 0.65,
		projectedOut: 6,
		lineShown: true,
	});
	assert.ok(text.includes("650") && text.includes("1000") && text.includes("65"), `the numbers: ${text}`);
	assert.ok(text.includes("6") && text.includes("shown"), `the rest of the reading: ${text}`);
});

it("says usage is unknown when there is no reading, still printing the threshold", () => {
	const text = formatUsageAnswer({
		tokens: undefined,
		contextWindow: undefined,
		threshold: 0.65,
		projectedOut: 0,
		lineShown: false,
	});
	assert.ok(text.includes("unknown"), `the unknown reading: ${text}`);
	assert.ok(text.includes("65") && text.includes("not shown"), `threshold and line state: ${text}`);
});