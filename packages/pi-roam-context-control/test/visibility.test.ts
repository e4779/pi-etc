// Unit tests only: `visibility.ts` is pure data over plain numbers, so nothing here needs `@earendil-works/pi-roam`
// at runtime and the suite runs on a clean checkout, as `guidance.test.ts`'s and `meter.test.ts`'s do. The strings
// pinned below are the spec's exact wording (the design doc's "The visibility line" and "The compaction guard"
// sections); the only liberty is the rendered number — the spec's examples show "≈18k" where `fmt` renders
// 18 000 as "18.0k" and 18 100 as "18.1k", so the pinned strings carry the `fmt`-rendered number of the spec's
// example.
import assert from "node:assert/strict";
import { it } from "node:test";
import { buildDeclineLine, buildRewordNote, buildVisibilityLine } from "../visibility.ts";

it("pins the decline line's full string", () => {
	assert.equal(
		buildDeclineLine(18_000),
		"[context-control] a threshold compaction was declined: marks made since the last reply leave ≈18.0k out of " +
			"the request. If usage stays high, curate_view and curate_apply, or prune at a boundary.",
	);
});

it("pins the visibility line's full string", () => {
	assert.equal(
		buildVisibilityLine(14, 9, 18_100),
		"[context-control] projected: 9 groups (14 entries, ≈18.1k tokens) out of the request; the transcript stays " +
			"intact and recallable — search and read still return them.",
	);
});
/** The text of a message's content parts, joined — what the pinned strings are compared against. */
const text = (m: { content: unknown }) => (m.content as { text: string }[]).map((p) => p.text).join("");

it("builds the note as a user message with a timestamp no entry carries and the pinned text", () => {
	const note = buildRewordNote(11, 193, 203, "Conclusion: x.");
	assert.equal(note.role, "user");
	assert.equal(note.timestamp, 0);
	assert.equal(
		text(note),
		"[context-control] reworded: 11 entries (#193–#203) are replaced by this note; the transcript stays " +
			"intact and recallable — search and read still return them.\n\nConclusion: x.",
	);
	assert.equal(
		text(buildRewordNote(1, 193, 193, "s")),
		"[context-control] reworded: 1 entry (#193) is replaced by this note; the transcript stays intact and " +
			"recallable — search and read still return them.\n\ns",
	);
});

it("the visibility line carries a reword clause beside the drops, and stands alone without drops", () => {
	assert.equal(
		buildVisibilityLine(0, 0, 0, { spans: 1, entries: 11, spanEstTokens: 16000, noteEstTokens: 300 }),
		"[context-control] reworded: 1 span (11 entries, ≈16.0k tokens replaced by notes of ≈300); the " +
			"transcript stays intact and recallable — search and read still return them.",
	);
	assert.equal(
		buildVisibilityLine(96, 46, 105100, { spans: 2, entries: 11, spanEstTokens: 16000, noteEstTokens: 300 }),
		"[context-control] projected: 46 groups (96 entries, ≈105.1k tokens) out of the request; reworded: " +
			"2 spans (11 entries, ≈16.0k tokens replaced by notes of ≈300); the transcript stays intact and " +
			"recallable — search and read still return them.",
	);
	assert.equal(buildVisibilityLine(0, 0, 0), undefined);
	assert.equal(buildVisibilityLine(0, 0, 0, { spans: 0, entries: 0, spanEstTokens: 0, noteEstTokens: 0 }), undefined);
});
