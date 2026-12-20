// Unit tests only: the store and the tool's pure data (its name, its description, its answer line), so nothing here
// needs `@earendil-works/p4` at runtime and the suite runs on a clean checkout (as `meter.test.ts`'s and
// `prune.test.ts`'s do). The plugin-on-a-harness suite lives in `mark.harness.test.ts` and skips itself when p4 is
// not linked.
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMarksStore, formatMarked, MARK_DESCRIPTION, MARK_TOOL } from "../marks.ts";

it("marks, unmarks and clears per conversation", () => {
	const store = createMarksStore();
	store.mark("conv-a", [3, 4]);
	assert.deepEqual([...store.snapshot("conv-a")], [3, 4]);
	store.unmark("conv-a", [3]);
	assert.deepEqual([...store.snapshot("conv-a")], [4]);
	store.clear("conv-a");
	assert.equal(store.snapshot("conv-a").size, 0);
	assert.equal(store.snapshot("conv-b").size, 0);
});

it("marking is idempotent, and an empty list marks nothing", () => {
	const store = createMarksStore();
	store.mark("conv", [5]);
	store.mark("conv", [5]);
	assert.deepEqual([...store.snapshot("conv")], [5], "the same id again adds nothing");
	store.mark("conv", []);
	assert.deepEqual([...store.snapshot("conv")], [5], "an empty list marks nothing");
});

it("unmarking an unknown conversation or id is a no-op, never fatal", () => {
	const store = createMarksStore();
	store.unmark("conv", [3]);
	assert.equal(store.snapshot("conv").size, 0, "an unknown conversation unmarks nothing");
	store.mark("conv", [1]);
	store.unmark("conv", [2]);
	assert.deepEqual([...store.snapshot("conv")], [1], "an unknown id removes nothing");
});

it("names the tool under the kind's agent form", () => {
	// The kind is `e4779.context-control.tools`; its agent form writes `.` as `__` and `-` as `_`, and the verb is
	// the last part. The harness test calls the tool under this name, so a drift from the kind's name fails it.
	assert.equal(MARK_TOOL, "e4779__context_control__tools__mark");
});

it("the answer line lists the discard set, sorted, empty spelled out", () => {
	assert.ok(formatMarked([7]).startsWith("Discard set: [7]."), formatMarked([7]));
	assert.ok(formatMarked([9, 3, 7]).startsWith("Discard set: [3, 7, 9]."), formatMarked([9, 3, 7]));
	assert.ok(formatMarked([]).startsWith("Discard set: []."), formatMarked([]));
});

it("the description carries the protocol: ids from search and read, what marking does, reversibility", () => {
	// Entries are addressed by id, as the conversation's search and read tools hand them out.
	assert.match(MARK_DESCRIPTION, /entry id/);
	assert.match(MARK_DESCRIPTION, /search and read/);
	// What marking does: the marked entries leave the requests, the transcript stays intact and recallable.
	assert.match(MARK_DESCRIPTION, /projected out of what you see/);
	assert.match(MARK_DESCRIPTION, /transcript stays intact and recallable/);
	// Reversibility: unmarking restores; nothing is deleted.
	assert.match(MARK_DESCRIPTION, /discard: false/);
	assert.match(MARK_DESCRIPTION, /restoring them to your view/);
	assert.match(MARK_DESCRIPTION, /nothing is ever deleted/);
	// The guards: protected entries are ignored, never fatal.
	assert.match(MARK_DESCRIPTION, /never projected/);
	assert.match(MARK_DESCRIPTION, /ignored, never fatal/);
	// Complements prune, never replaces it: the hard cut stays the prune tool's.
	assert.match(MARK_DESCRIPTION, /prune tool instead/);
});
