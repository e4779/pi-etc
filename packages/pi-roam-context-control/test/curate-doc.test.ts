// Unit tests of the curation document's text: the render over a layout with marks and rewords, and the
// fence-aware parse with its refusals. Pure module, type-only pi-roam imports — these run on a clean checkout,
// as `layout.test.ts`'s do.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { GroupView, Layout } from "../layout.ts";
import type { Reword } from "../marks.ts";
import type { MeterReading } from "../meter.ts";
import { parseCurateDoc, renderCurateDoc } from "../curate-doc.ts";

/** The measured reading of the fixtures: never undefined here, so the layout is well-formed. */
const measured: MeterReading = {
	tokens: 140_000,
	contextWindow: 200_000,
	output: 0,
	totalTokens: 140_000,
	stamp: 0,
};

/** One group view as a plain literal — the real `GroupView` shape, entries ascending. */
function g(entries: number[], roles: GroupView["roles"], estTokens: number, preview: string, extra: Partial<GroupView> = {}): GroupView {
	return { entries, roles, estTokens, preview, ...extra };
}

/** The three-group fixture: #1 user, #2 assistant+results, #3 user. */
function threeGroups(): Layout {
	return {
		asOf: 3,
		groups: [
			g([1], "user", 216, "first question"),
			g([2], "assistant+results", 44_000, "the plan and the bash runs"),
			g([3], "user", 20, "thanks"),
		],
		measured,
	};
}

it("renders the collapsed document: one block per group, header, preview and weight lines", () => {
	const text = renderCurateDoc(threeGroups(), new Set(), []);
	assert.equal(
		text,
		[
			"## #1 · user · keep",
			"> first question",
			"> ≈216",
			"## #2 · assistant+results · keep",
			"> the plan and the bash runs",
			"> ≈44.0k",
			"## #3 · user · keep",
			"> thanks",
			"> ≈20",
			"",
		].join("\n"),
		"the exact golden string",
	);
});

it("renders a wholly-marked unprotected group as drop", () => {
	const text = renderCurateDoc(threeGroups(), new Set([2]), []);
	assert.ok(text.includes("## #2 · assistant+results · drop"), `the marked group drops: ${text}`);
	assert.ok(text.includes("## #1 · user · keep"), "the others stay keep");
	assert.ok(text.includes("## #3 · user · keep"), "the others stay keep");
});

it("renders a reword span: every spanned group reword, exactly one fence under the run's last block", () => {
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	const text = renderCurateDoc(threeGroups(), new Set(), rewords);
	assert.equal(
		text,
		[
			"## #1 · user · keep",
			"> first question",
			"> ≈216",
			"## #2 · assistant+results · reword",
			"## #3 · user · reword",
			"~~~note",
			"The conclusion.",
			"~~~",
			"",
		].join("\n"),
		"a reworded block carries only its fence; the run ends at #3",
	);
	const fences = text.split("~~~note").length - 1;
	assert.equal(fences, 1, "exactly one fence in the document");
});

it("round-trips adjacent records: render [2,3] + [4,5], parse ok, two runs each fenced under its own last block", () => {
	const layout: Layout = {
		asOf: 5,
		groups: [
			g([1], "user", 216, "first question"),
			g([2], "assistant+results", 44_000, "the plan and the bash runs"),
			g([3], "user", 20, "thanks"),
			g([4], "assistant", 500, "the answer"),
			g([5], "user", 30, "ok"),
		],
		measured,
	};
	const rewords: readonly Reword[] = [
		{ entries: [2, 3], summary: "First conclusion.", version: 1 },
		{ entries: [4, 5], summary: "Second conclusion.", version: 2 },
	];
	const text = renderCurateDoc(layout, new Set(), rewords);
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `adjacent records parse: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.deepEqual(
		parsed.blocks.map((block) => [block.anchor, block.status, block.note ?? null]),
		[
			["#1", "keep", null],
			["#2", "reword", null],
			["#3", "reword", "First conclusion."],
			["#4", "reword", null],
			["#5", "reword", "Second conclusion."],
		],
		"two runs: each fence sits under its own record's last block",
	);
});

it("renders a protected group with the protected status token", () => {
	const layout: Layout = {
		asOf: 3,
		groups: [
			g([1], "system", 20, "the system line", { protected: "system message" }),
			g([2], "user", 216, "first question"),
			g([3], "user", 20, "thanks"),
		],
		measured,
	};
	const text = renderCurateDoc(layout, new Set(), []);
	assert.ok(text.includes("## #1 · system · protected"), `the protected group renders protected: ${text}`);
	assert.ok(!text.includes("· keep\n> the system line"), "a protected group is never keep");
});

it("renders an id-less group as the fixed line", () => {
	const layout: Layout = {
		asOf: 1,
		groups: [g([1], "user", 216, "first question"), g([], "user", 0, "")],
		measured,
	};
	const text = renderCurateDoc(layout, new Set(), []);
	assert.ok(text.endsWith("## – · user · fixed\n"), `the id-less group renders fixed: ${text}`);
});

it("round-trips: parse(render(...)) is ok and carries the rendered statuses", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	const marked = new Set([1]);
	const text = renderCurateDoc(layout, marked, rewords);
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `round-trip parses: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.deepEqual(
		parsed.blocks.map((block) => block.status),
		["drop", "reword", "reword"],
		"the statuses survive the round-trip",
	);
	assert.deepEqual(
		parsed.blocks.map((block) => block.anchor),
		["#1", "#2", "#3"],
		"the anchors survive the round-trip",
	);
	assert.equal(parsed.blocks[2]?.note, "The conclusion.", "the note rides the run's last block");
	assert.equal(parsed.blocks[1]?.note, undefined, "the earlier block of the run carries no note");
});

it("parses a document with a deleted block: fewer blocks, no error — the differ's business", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · keep", "## #3 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `a missing header is not a parse error: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.deepEqual(parsed.blocks.map((block) => block.anchor), ["#1", "#3"], "the blocks it found, in order");
});

it("refuses an altered anchor with its line number", () => {
	const layout = threeGroups();
	const text = ["## #9 · user · keep", "> nope", "## #2 · assistant+results · keep", "## #3 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "#9 is not a group of the layout");
	if (parsed.ok) return;
	assert.equal(parsed.errors.length, 1);
	assert.equal(parsed.errors[0]?.line, 1, "the error names the line");
	assert.match(parsed.errors[0]?.reason ?? "", /anchor/i);
});

it("refuses an altered anchor that skips backwards over the layout's order", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · keep", "## #3 · user · keep", "## #1 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "the third header repeats #1 — the layout moves forward only");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 3);
});

it("refuses an unknown status with its line number", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · dropz", "## #2 · assistant+results · keep", "## #3 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "`dropz` is not a status");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 1);
	assert.match(parsed.errors[0]?.reason ?? "", /status/i);
});

it("refuses a status change on a protected block, naming the protection reason", () => {
	const layout: Layout = {
		asOf: 3,
		groups: [
			g([1], "system", 20, "the system line", { protected: "system message" }),
			g([2], "user", 216, "first question"),
			g([3], "user", 20, "thanks"),
		],
		measured,
	};
	const text = ["## #1 · system · drop", "## #2 · user · keep", "## #3 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "a protected block's status cannot change");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 1);
	assert.match(parsed.errors[0]?.reason ?? "", /protected/i);
	assert.match(parsed.errors[0]?.reason ?? "", /system message/);
});

it("tolerates a stale protected status: the group is unprotected now, the block parses as keep", () => {
	// The document is a view-time snapshot and protection is positional — the trailing group moves every turn.
	// A group rendered "protected" that the current layout no longer protects is advisory: keep, never a refusal.
	const layout = threeGroups();
	const text = ["## #1 · user · protected", "## #2 · assistant+results · keep", "## #3 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(
		parsed.ok,
		`a stale protected parses: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`,
	);
	if (!parsed.ok) return;
	assert.equal(parsed.blocks[0]?.status, "keep", "the stale protection normalizes to keep");
	assert.equal(parsed.blocks.length, 3, "every block parses");
});

it("tolerates a stale fixed status: the group resolves entries now, the block parses as keep", () => {
	// The id-less token "fixed" over a group that resolves entries now is advisory too: keep, never a refusal.
	// (The parser-visible shape of the staleness: a header carrying the `fixed` token over an entries group —
	// a `–` anchor resolves only an id-less group and never reaches this check.)
	const layout = threeGroups();
	const text = ["## #1 · user · fixed", "## #2 · assistant+results · keep", "## #3 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(
		parsed.ok,
		`a stale fixed parses: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`,
	);
	if (!parsed.ok) return;
	assert.equal(parsed.blocks[0]?.status, "keep", "the stale fixed normalizes to keep");
	assert.equal(parsed.blocks[0]?.first, 1, "the anchor's ids survive the normalization");
});

it("keeps the strict refusals: an id-less group whose status is not fixed still errors", () => {
	// The tolerant directions are the stale ones only — an id-less group rendered anything but "fixed" is a real
	// shape error, and stays one.
	const layout: Layout = {
		asOf: 1,
		groups: [g([1], "user", 216, "first question"), g([], "user", 0, "")],
		measured,
	};
	const text = ["## #1 · user · keep", "## – · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "an id-less block must carry `fixed`");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 2);
	assert.match(parsed.errors[0]?.reason ?? "", /id-less/i);
});

it("refuses two ~~~note fences in one reword run", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · reword",
		"~~~note",
		"one",
		"~~~",
		"~~~note",
		"two",
		"~~~",
		"",
	].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "a run carries exactly one fence");
	if (parsed.ok) return;
	assert.ok(parsed.errors.some((error) => error.line === 5), `the second fence's line is named: ${JSON.stringify(parsed.errors)}`);
	assert.match(parsed.errors[0]?.reason ?? "", /fence/i);
});

it("refuses a ~~~ line inside a note", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · reword", "~~~note", "part one", "~~~text", "part two", "~~~", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "the note body cannot hold fence lines");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 4, "the offending line is named");
	assert.match(parsed.errors[0]?.reason ?? "", /~~~/);
});

it("refuses an extract block carrying a fence", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · extract", "~~~note", "the compiled note", "~~~", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "an extract run carries no fence — the engine fills the note");
	if (parsed.ok) return;
	assert.match(parsed.errors[0]?.reason ?? "", /extract/i);
});

it("refuses a stray fence outside any reword run", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · keep",
		"~~~note",
		"stray",
		"~~~",
		"## #2 · assistant+results · keep",
		"## #3 · user · keep",
		"",
	].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "a fence under a keep block is stray");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 2);
	assert.match(parsed.errors[0]?.reason ?? "", /fence/i);
});

it("refuses a fence before any block", () => {
	const layout = threeGroups();
	const text = ["~~~note", "orphan", "~~~", "## #1 · user · keep", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "a fence with no block under it is stray");
	if (parsed.ok) return;
	assert.equal(parsed.errors[0]?.line, 1);
});

it("terminates the record's run at a fence: a fenced block ends its run even with reword blocks after", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · reword",
		"~~~note",
		"the first record's note",
		"~~~",
		"## #2 · assistant+results · reword",
		"",
	].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `the fence terminates the run at #1; #2 is a second (unfenced) run: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.equal(parsed.blocks[0]?.note, "the first record's note", "the note rides the fenced block");
	assert.equal(parsed.blocks[1]?.note, undefined, "the following reword block starts its own run");
});

it("refuses an unclosed note fence", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · reword", "~~~note", "never closed", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "the fence must close");
	if (parsed.ok) return;
	assert.match(parsed.errors[0]?.reason ?? "", /unclosed/i);
});

it("refuses a note over the summary cap", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · reword", "~~~note", "x".repeat(4001), "~~~", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(!parsed.ok, "the note cap is REWORD_SUMMARY_MAX_CHARS");
	if (parsed.ok) return;
	assert.match(parsed.errors[0]?.reason ?? "", /4000/);
});

it("does not read a ## line inside a note as an anchor — the parser is fence-aware", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · reword",
		"~~~note",
		"## this is prose, not a header",
		"~~~",
		"",
	].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `a ## line inside the fence is note text: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.equal(parsed.blocks.length, 1, "one block, no phantom anchor");
	assert.equal(parsed.blocks[0]?.note, "## this is prose, not a header");
});

it("ignores body lines: only headers, fences and note text carry meaning", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · keep",
		"> first question",
		"> ≈216",
		"any prose between blocks",
		"## #2 · assistant+results · keep",
		"> the plan and the bash runs",
		"## #3 · user · keep",
		"> thanks",
		"",
	].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `body lines are ignored: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.equal(parsed.blocks.length, 3);
});

it("parses the fixed and protected tokens over their groups", () => {
	const layout: Layout = {
		asOf: 2,
		groups: [
			g([1], "system", 20, "the system line", { protected: "system message" }),
			g([], "user", 0, ""),
		],
		measured,
	};
	const text = ["## #1 · system · protected", "## – · user · fixed", ""].join("\n");
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `protected and fixed parse: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) return;
	assert.deepEqual(parsed.blocks.map((block) => block.status), ["protected", "fixed"]);
	assert.equal(parsed.blocks[1]?.first, undefined, "an id-less block carries no ids");
	assert.equal(parsed.blocks[1]?.last, undefined, "an id-less block carries no ids");
});