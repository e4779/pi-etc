// Unit tests only: `guidance.ts` is pure data over plain values, so nothing here needs `@earendil-works/pi-roam`
// at runtime and the suite runs on a clean checkout, as `meter.test.ts`'s does.
import assert from "node:assert/strict";
import { it } from "node:test";
import { formatUsageAnswer, pedagogyText, usageLine } from "../guidance.ts";
import { CONTEXT_USAGE_TOOL, INSPECT_TOOL, MARK_TOOL, PRUNE_TOOL, REWORD_TOOL } from "../tool-names.ts";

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
	const all = pedagogyText([MARK_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(all !== undefined);
	assert.ok(all.includes("Context control (this plugin)"), "the section names itself");
	assert.ok(all.includes("context_usage") && all.includes("mark") && all.includes("prune"));
	const noMark = pedagogyText([PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(!noMark.includes("projects marked entries"), "the mark paragraph is gone");
	assert.ok(noMark.includes("prune"), "the prune paragraph stays");
	const usageOnly = pedagogyText([CONTEXT_USAGE_TOOL])!;
	assert.ok(usageOnly.includes("context_usage"));
	assert.ok(!usageOnly.includes("projects marked entries") && !usageOnly.includes("hands the run"));
	assert.ok(!usageOnly.includes("Usage line up?"), "the closing line needs mark or prune");
});

it("teaches the inspect loop and the measure-don't-predict rule", () => {
	const all = pedagogyText([INSPECT_TOOL, MARK_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(all !== undefined);
	assert.ok(
		all.includes("`inspect`: your conversation as the provider sees it"),
		`the inspect paragraph names what it shows: ${all}`,
	);
	assert.ok(all.includes("Measure, don't predict"), `the mark loop's rule: ${all}`);
	// The inspect switch off removes its paragraph, as the other tools' switches do; the mark paragraph's rule stays.
	const noInspect = pedagogyText([MARK_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(!noInspect.includes("your conversation as the provider sees it"), "the inspect paragraph is gone");
	assert.ok(noInspect.includes("Measure, don't predict"), "the mark loop stays without inspect");
	// Inspect alone (no mark/prune) still teaches it: its paragraph is present while its tool is offered.
	const inspectOnly = pedagogyText([INSPECT_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(inspectOnly.includes("`inspect`: your conversation as the provider sees it"));
	// The inspect paragraph points at the levers: mark whole groups, and — while reword is offered — reword a settled stretch.
	const withReword = pedagogyText([INSPECT_TOOL, MARK_TOOL, REWORD_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
	assert.ok(
		withReword.includes("reword a settled stretch"),
		`inspect names reword while it is offered: ${withReword}`,
	);
	assert.ok(!all.includes("reword"), `inspect does not name reword while it is off: ${all}`);
});

it("the reword paragraph appears only while the tool is offered, and the closing line names it", () => {
	const without = pedagogyText([CONTEXT_USAGE_TOOL, MARK_TOOL, PRUNE_TOOL])!;
	assert.ok(!without.includes("`reword`"), without);
	// `with` is a reserved word in strict mode: the plan's test named it so, renamed here, assertions unchanged.
	const withReword = pedagogyText([CONTEXT_USAGE_TOOL, MARK_TOOL, REWORD_TOOL, PRUNE_TOOL])!;
	assert.ok(withReword.includes("`reword`"), withReword);
	assert.ok(
		withReword.includes("Reword settled spans, mark dead zones"),
		withReword,
	);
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
