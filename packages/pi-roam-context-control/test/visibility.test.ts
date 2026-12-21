// Unit tests only: `visibility.ts` is pure data over plain numbers, so nothing here needs `@earendil-works/p4`
// at runtime and the suite runs on a clean checkout, as `guidance.test.ts`'s and `meter.test.ts`'s do. The strings
// pinned below are the spec's exact wording (the design doc's "The visibility line" and "The compaction guard"
// sections); the only liberty is the rendered number — the spec's examples show "≈18k" where `fmt` renders
// 18 000 as "18.0k" and 18 100 as "18.1k", so the pinned strings carry the `fmt`-rendered number of the spec's
// example.
import assert from "node:assert/strict";
import { it } from "node:test";
import { buildDeclineLine, buildVisibilityLine } from "../visibility.ts";

it("pins the decline line's full string", () => {
	assert.equal(
		buildDeclineLine(18_000),
		"[context-control] a threshold compaction was declined: marks made since the last reply leave ≈18.0k out of " +
			"the request. If usage stays high, mark more, or prune at a boundary.",
	);
});

it("pins the visibility line's full string", () => {
	assert.equal(
		buildVisibilityLine(14, 9, 18_100),
		"[context-control] projected: 9 groups (14 entries, ≈18.1k tokens) out of the request; the transcript stays " +
			"intact and recallable — search and read still return them.",
	);
});