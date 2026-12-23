// Unit tests of the curation differ and the plan validation: the parsed document mapped to a mark/reword plan, and
// the dry-run refusals the apply must name. Pure module, type-only pi-roam imports — these run on a clean checkout,
// as `curate-doc.test.ts`'s do.
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseCurateDoc, renderCurateDoc } from "../curate-doc.ts";
import type { GroupView, Layout } from "../layout.ts";
import type { Reword } from "../marks.ts";
import type { MeterReading } from "../meter.ts";
import { REWORD_SUMMARY_MAX_CHARS } from "../reword.ts";
import { diffCurate, validateCuratePlan, type CuratePlan } from "../curate-plan.ts";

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

/** The five-group fixture: #1 user, #2 assistant+results, #3 user, #4 assistant, #5 user. */
function fiveGroups(): Layout {
	return {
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
}

/** Parse the text or fail the test with the errors — the tests below diff well-formed documents. */
function mustParse(text: string, layout: Layout) {
	const parsed = parseCurateDoc(text, layout);
	assert.ok(parsed.ok, `the document parses: ${JSON.stringify(parsed.ok === false ? parsed.errors : null)}`);
	if (!parsed.ok) throw new Error("unreachable");
	return parsed.blocks;
}

/** The empty plan: every list empty. */
function emptyPlan(): CuratePlan {
	return { marks: [], unmarks: [], rewords: [], reverts: [], extracts: [] };
}

// ——the diff ————————————————————————————————————————————————————————————————————————————————————————

it("diffs a rendered keep edited to drop: marks carry the group's entries", () => {
	const layout = threeGroups();
	const text = renderCurateDoc(layout, new Set(), []).replace("## #2 · assistant+results · keep", "## #2 · assistant+results · drop");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), []);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.marks, [[2]], "the group's entries are the mark");
	assert.deepEqual(out.plan.unmarks, []);
	assert.deepEqual(out.plan.rewords, []);
	assert.deepEqual(out.plan.reverts, []);
	assert.deepEqual(out.plan.extracts, []);
});

it("diffs a rendered drop edited back to keep: unmarks carry the group's entries", () => {
	const layout = threeGroups();
	const text = renderCurateDoc(layout, new Set([2]), []).replace("## #2 · assistant+results · drop", "## #2 · assistant+results · keep");
	const out = diffCurate(mustParse(text, layout), layout, new Set([2]), []);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.unmarks, [[2]]);
	assert.deepEqual(out.plan.marks, []);
});

it("diffs a deleted block: the missing group's entries are marked", () => {
	const layout = threeGroups();
	const text = ["## #1 · user · keep", "## #3 · user · keep", ""].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), []);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.marks, [[2]], "the deleted group is the mark");
});

it("diffs a new contiguous reword run: one rewords entry with both groups' entries and the trimmed note", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · keep",
		"## #2 · assistant+results · reword",
		"## #3 · user · reword",
		"~~~note",
		"  The conclusion.  ",
		"~~~",
		"",
	].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), []);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.rewords, [{ entries: [2, 3], summary: "The conclusion." }], "one entry, both groups, note trimmed");
	assert.deepEqual(out.plan.marks, [], "a reworded block is never also a mark");
});

it("diffs a changed note in an existing reworded run: a rewords rewrite of the same span", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The old note.", version: 1 }];
	const text = renderCurateDoc(layout, new Set(), rewords).replace("The old note.", "The new note.");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.rewords, [{ entries: [2, 3], summary: "The new note." }], "the same span rewrites its summary");
	assert.deepEqual(out.plan.reverts, []);
});

it("diffs an unchanged store: an empty plan", () => {
	const layout = fiveGroups();
	const rewords: readonly Reword[] = [
		{ entries: [2, 3], summary: "First conclusion.", version: 1 },
		{ entries: [4, 5], summary: "Second conclusion.", version: 2 },
	];
	const out = diffCurate(mustParse(renderCurateDoc(layout, new Set(), rewords), layout), layout, new Set(), rewords);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan, emptyPlan(), "adjacent records map to two runs, each unchanged — nothing to do");
});

it("diffs a deleted block of an existing reworded run: a revert with the span's entries", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	// The model deletes block #3 — header and its fence together.
	const text = ["## #1 · user · keep", "## #2 · assistant+results · reword", ""].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.reverts, [{ entries: [2, 3] }], "the whole span reverts");
	assert.deepEqual(out.plan.rewords, [], "the run's remainder is not re-added as a record");
	assert.deepEqual(out.plan.marks, [], "the revert lifts the span; the entries are not re-marked");
});

it("diffs a whole-run deletion: the revert only — no block of the span is re-marked", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	// Both blocks of the record gone — header and fence together: the revert lifts the whole span, and the second
	// deleted block must not fall through to a mark because the first already consumed the revert.
	const text = ["## #1 · user · keep", ""].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.reverts, [{ entries: [2, 3] }], "the span reverts once");
	assert.deepEqual(out.plan.marks, [], "the revert lifts the span; neither block is re-marked");
	assert.deepEqual(out.plan.rewords, []);
});

it("refuses an unfenced run extending a surviving record: the intersection reason, not silence", () => {
	const layout = fiveGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	// #4 joins the run with the fence deleted: the run touches the record and differs — the extension must never
	// reach a store silently as an empty plan.
	const text = [
		"## #1 · user · keep",
		"## #2 · assistant+results · reword",
		"## #3 · user · reword",
		"## #4 · assistant · reword",
		"## #5 · user · keep",
		"",
	].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(!out.ok, "the unfenced extension is refused, not dropped");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#2–#3") && reason.includes("already reworded") && reason.includes("revert it first")),
		`the reason names the record and the two-step path: ${JSON.stringify(out.reasons)}`,
	);
});

it("refuses an unfenced run beyond a reverted record with the missing-fence reason, not silence", () => {
	const layout = fiveGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3, 4], summary: "The conclusion.", version: 1 }];
	// Block #2 deleted: the record reverts. The remaining #3–#5 run touches only the reverted record — the reverted
	// record refuses nothing, so the run is the missing-fence authoring mistake it is, never a silent drop.
	const text = [
		"## #1 · user · keep",
		"## #3 · user · reword",
		"## #4 · assistant · reword",
		"## #5 · user · reword",
		"",
	].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(!out.ok, "the run is refused, not dropped");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#3–#5") && reason.includes("carries no ~~~note fence")),
		`the reason names the run and the missing fence: ${JSON.stringify(out.reasons)}`,
	);
});

it("diffs an extract run without a fence: one extracts entry with the run's entries", () => {
	const layout = threeGroups();
	const text = [
		"## #1 · user · keep",
		"## #2 · assistant+results · extract",
		"## #3 · user · extract",
		"",
	].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), []);
	assert.ok(out.ok, `the diff succeeds: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
	if (!out.ok) return;
	assert.deepEqual(out.plan.extracts, [{ entries: [2, 3] }]);
	assert.deepEqual(out.plan.rewords, []);
});

it("refuses a reword edited back to keep inside an existing run, naming the span", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	// The fence goes with the status change — a fence under a keep block is a parse error (review focus 1).
	const text = [
		"## #1 · user · keep",
		"> first question",
		"> ≈216",
		"## #2 · assistant+results · reword",
		"## #3 · user · keep",
		"",
	].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(!out.ok, "reword→keep inside an existing run is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#2–#3") && reason.includes("delete the run to revert, then re-reword")),
		`the reason names the span and the two-step path: ${JSON.stringify(out.reasons)}`,
	);
});

it("refuses a reword edited to drop inside an existing run, naming the span", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The conclusion.", version: 1 }];
	const text = [
		"## #1 · user · keep",
		"> first question",
		"> ≈216",
		"## #2 · assistant+results · reword",
		"## #3 · user · drop",
		"",
	].join("\n");
	const out = diffCurate(mustParse(text, layout), layout, new Set(), rewords);
	assert.ok(!out.ok, "reword→drop inside an existing run is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#2–#3") && reason.includes("delete the run to revert, then re-reword")),
		`the reason names the span and the two-step path: ${JSON.stringify(out.reasons)}`,
	);
});

// ——the validation ——————————————————————————————————————————————————————————————————————————————————————————

it("validates an empty plan: ok", () => {
	const out = validateCuratePlan(emptyPlan(), threeGroups(), new Set(), []);
	assert.ok(out.ok, `the empty plan validates: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
});

it("refuses a reword run with a gap: the reason names the group inside the span", () => {
	const layout = threeGroups();
	// A new run over #1 and #3 with #2's header deleted: the run spans the gap.
	const blocks = mustParse(
		["## #1 · user · reword", "## #3 · user · reword", "~~~note", "The conclusion.", "~~~", ""].join("\n"),
		layout,
	);
	const diff = diffCurate(blocks, layout, new Set(), []);
	assert.ok(diff.ok, `the diff produces the plan: ${JSON.stringify(diff.ok === false ? diff.reasons : null)}`);
	if (!diff.ok) return;
	assert.deepEqual(diff.plan.rewords, [{ entries: [1, 3], summary: "The conclusion." }]);
	const out = validateCuratePlan(diff.plan, layout, new Set(), []);
	assert.ok(!out.ok, "the gapped span is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#2") && reason.includes("lies inside the span and is not in it")),
		`the reason names the gap: ${JSON.stringify(out.reasons)}`,
	);
});

it("refuses a summary over the cap after trim: the length reason", () => {
	const layout = threeGroups();
	const plan: CuratePlan = { ...emptyPlan(), rewords: [{ entries: [1], summary: `${"x".repeat(REWORD_SUMMARY_MAX_CHARS + 1)} ` }] };
	const out = validateCuratePlan(plan, layout, new Set(), []);
	assert.ok(!out.ok, "the over-cap summary is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("1..4000") || reason.includes(String(REWORD_SUMMARY_MAX_CHARS))),
		`the reason names the bound: ${JSON.stringify(out.reasons)}`,
	);
});

it("refuses a reword span intersecting an existing span not being reverted", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The old note.", version: 1 }];
	const plan: CuratePlan = { ...emptyPlan(), rewords: [{ entries: [3], summary: "A new note." }] };
	const out = validateCuratePlan(plan, layout, new Set(), rewords);
	assert.ok(!out.ok, "the intersecting span is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#2–#3") && reason.includes("already reworded") && reason.includes("revert it first")),
		`the reason names the existing record: ${JSON.stringify(out.reasons)}`,
	);
});

it("validates a plan whose marks trip the tail guard against the post-plan state", () => {
	// A layout whose trailing group is an assistant message: dropping the last user group would end the
	// request on the assistant — the projection's refused shape.
	const layout: Layout = {
		asOf: 2,
		groups: [g([1], "user", 216, "first question"), g([2], "assistant", 500, "the answer")],
		measured,
	};
	const blocks = mustParse(["## #1 · user · drop", "## #2 · assistant · keep", ""].join("\n"), layout);
	const diff = diffCurate(blocks, layout, new Set(), []);
	assert.ok(diff.ok, `the diff produces the plan: ${JSON.stringify(diff.ok === false ? diff.reasons : null)}`);
	if (!diff.ok) return;
	assert.deepEqual(diff.plan.marks, [[1]]);
	const out = validateCuratePlan(diff.plan, layout, new Set(), []);
	assert.ok(!out.ok, "the tail-tripping plan is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("assistant message")),
		`the reason names the tail guard: ${JSON.stringify(out.reasons)}`,
	);
});

it("refuses a protected group inside a span with the protected reason, ahead of the gap reason", () => {
	const layout: Layout = {
		asOf: 3,
		groups: [
			g([1], "user", 216, "first question"),
			g([2], "assistant+results", 44_000, "the plan and the bash runs", { protected: "pinned by the user" }),
			g([3], "user", 20, "thanks"),
		],
		measured,
	};
	// A run over #1 and #3 with the protected #2 between: resolveRewordSpan's walk refuses a protected group with
	// its own reason before the gap reason — checkSpan runs in the same order.
	const plan: CuratePlan = { ...emptyPlan(), rewords: [{ entries: [1, 3], summary: "The conclusion." }] };
	const out = validateCuratePlan(plan, layout, new Set(), []);
	assert.ok(!out.ok, "the protected group inside the span is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("protected") && reason.includes("pinned by the user")),
		`the protected reason is there: ${JSON.stringify(out.reasons)}`,
	);
	assert.ok(
		!out.reasons.some((reason) => reason.includes("lies inside the span and is not in it")),
		`the gap reason does not shadow the protected one: ${JSON.stringify(out.reasons)}`,
	);
});

it("refuses an extract run intersecting a surviving reworded record", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The old note.", version: 1 }];
	// An all-extract run over entries the surviving record holds: the diff maps it to an extracts entry unchecked,
	// and `store.reword` would silently push an intersecting record — the validation is the dry run that refuses.
	const plan: CuratePlan = { ...emptyPlan(), extracts: [{ entries: [3] }] };
	const out = validateCuratePlan(plan, layout, new Set(), rewords);
	assert.ok(!out.ok, "the intersecting extract is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("#2–#3") && reason.includes("already reworded") && reason.includes("revert it first")),
		`the reason names the existing record and the two-step path: ${JSON.stringify(out.reasons)}`,
	);
});

it("validates an extract run with the same entries as a surviving record: the compiled note rewrites it", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The old note.", version: 1 }];
	// The model turned a fenced run into an extract run over the same entries: the compiled note rewrites the
	// record's summary — the store's same-entries rewrite — so nothing refuses.
	const plan: CuratePlan = { ...emptyPlan(), extracts: [{ entries: [2, 3] }] };
	const out = validateCuratePlan(plan, layout, new Set(), rewords);
	assert.ok(out.ok, `the same-entries extract validates: ${JSON.stringify(out.ok === false ? out.reasons : null)}`);
});

it("validates marks that intersect an existing reword span not being reverted", () => {
	const layout = threeGroups();
	const rewords: readonly Reword[] = [{ entries: [2, 3], summary: "The old note.", version: 1 }];
	const plan: CuratePlan = { ...emptyPlan(), marks: [[2]] };
	const out = validateCuratePlan(plan, layout, new Set(), rewords);
	assert.ok(!out.ok, "a mark inside a reworded span is refused");
	if (out.ok) return;
	assert.ok(
		out.reasons.some((reason) => reason.includes("delete the run to revert, then re-reword")),
		`the reason is the two-step path: ${JSON.stringify(out.reasons)}`,
	);
});