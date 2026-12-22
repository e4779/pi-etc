// Unit tests only: the protocol is pure data, so nothing here needs `@earendil-works/pi-roam` at runtime and the suite
// runs on a clean checkout (as `meter.test.ts`'s do). The plugin-on-a-harness suite lives in
// `prune.harness.test.ts` and skips itself when pi-roam is not linked.
import assert from "node:assert/strict";
import { it } from "node:test";
import { buildHandoff, PRUNE_DESCRIPTION, PRUNE_TOOL, RESUME_PROTOCOL } from "../prune.ts";

it("names the tool under the kind's agent form", () => {
	// The kind is `e4779.context-control.tools`; its agent form writes `.` as `__` and `- as `_`, and the verb is the
	// last part. The harness test calls the tool under this name, so a drift from the kind fails it.
	assert.equal(PRUNE_TOOL, "e4779__context_control__tools__prune");
});

it("builds the handoff as the note plus the resume protocol", () => {
	const handoff = buildHandoff("Decided: X because Y. Open: Z. Next: W. Avoid: V.");
	assert.ok(handoff.startsWith("Decided: X because Y. Open: Z. Next: W. Avoid: V.\n\n"), "the note comes first");
	assert.ok(handoff.endsWith(RESUME_PROTOCOL), "the protocol follows the note");
});

it("the resume protocol carries the three control questions, answered from search and read", () => {
	assert.match(RESUME_PROTOCOL, /search and read of your own conversation/);
	assert.match(RESUME_PROTOCOL, /Q1 \(big picture\)/);
	assert.match(RESUME_PROTOCOL, /Q2 \(right now\)/);
	assert.match(RESUME_PROTOCOL, /Q3 \(exhaustive\?\)/);
	// Q3 is judged from the recall output: thin or empty is a No, never an assumption.
	assert.match(RESUME_PROTOCOL, /thin, empty or unclear, answer No/);
	assert.match(RESUME_PROTOCOL, /do not assume/);
});

it("the description carries the protocol: boundaries, the note's contents, the resume", () => {
	// Call only at task boundaries; a long context is no reason.
	assert.match(PRUNE_DESCRIPTION, /only at a boundary you name/);
	assert.match(PRUNE_DESCRIPTION, /never mid-task/);
	assert.match(PRUNE_DESCRIPTION, /a long context is no reason/);
	// The note = decisions with reasons, open blockers, next step, rejected approaches — a pointer, not a transcript.
	assert.match(PRUNE_DESCRIPTION, /decisions with their reasons/);
	assert.match(PRUNE_DESCRIPTION, /open blockers/);
	assert.match(PRUNE_DESCRIPTION, /the next step/);
	assert.match(PRUNE_DESCRIPTION, /rejected approaches/);
	assert.match(PRUNE_DESCRIPTION, /a pointer, not a transcript/);
	// The cut: the note as the first message, the transcript intact.
	assert.match(PRUNE_DESCRIPTION, /your note as its first message/);
	assert.match(PRUNE_DESCRIPTION, /transcript stays intact/);
	// The resume: the three control questions from search and read.
	assert.match(PRUNE_DESCRIPTION, /three control questions \(big picture \/ right now \/ exhaustive\)/);
	assert.match(PRUNE_DESCRIPTION, /search and read of your own conversation/);
	// Direct, not from a script.
	assert.match(PRUNE_DESCRIPTION, /directly, not from a Code Mode script/);
});
