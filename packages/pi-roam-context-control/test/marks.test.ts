// Unit tests only: the store the curation document commits to, so nothing here needs `@earendil-works/pi-roam`
// at runtime and the suite runs on a clean checkout (as `meter.test.ts`'s and `prune.test.ts`'s do). (The mark
// tool's name, description and answer line were pinned here while the tool lived; kind version 7 retired it.)
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMarksStore } from "../marks.ts";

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

it("bumps the version on every change and not on a no-op", () => {
	const store = createMarksStore();
	assert.equal(store.version("conv"), 0, "a conversation nobody touched starts at 0");
	store.mark("conv", [3]);
	assert.equal(store.version("conv"), 1);
	store.mark("conv", [3]);
	assert.equal(store.version("conv"), 1, "marking the same id again changes nothing");
	store.unmark("conv", [3]);
	assert.equal(store.version("conv"), 2);
	store.clear("conv");
	assert.equal(store.version("conv"), 3);
	store.clear("conv");
	assert.equal(store.version("conv"), 3, "clearing an already-clear conversation changes nothing");
	store.unmark("conv", [9]);
	assert.equal(store.version("conv"), 3, "unmarking an unknown id changes nothing");
});

it("stamps a mark with the version it was added at", () => {
	const store = createMarksStore();
	store.mark("conv", [4]);
	assert.equal(store.stamps("conv").get(4), 1);
	store.unmark("conv", [4]);
	assert.equal(store.stamps("conv").has(4), false);
	store.mark("conv", [4]);
	// The re-mark is a change of its own and bumps: it lands at version 3, larger than the stamp it replaces —
	// the property the guard needs is "newer than the reading", never a particular number.
	assert.equal(store.stamps("conv").get(4), 3, "a re-mark gets a newer, larger stamp");
	store.clear("conv");
	assert.equal(store.stamps("conv").size, 0, "clear empties the stamps");
	assert.equal(store.version("conv"), 4, "and the version keeps growing past the clear");
	store.mark("conv", [4]);
	assert.equal(store.stamps("conv").get(4), 5, "a mark after the clear is stamped larger than any mark before it");
});

it("reword adds a record stamped with the new version and lifts the span's entries out of the marks", () => {
	const store = createMarksStore();
	store.mark("conv", [5, 6]);
	store.reword("conv", [8, 6, 7], "done: x");
	assert.deepEqual([...store.snapshot("conv")], [5], "6 left the marks: the note replaces it");
	const rewords = store.rewords("conv");
	assert.equal(rewords.length, 1);
	assert.deepEqual(rewords[0]!.entries, [6, 7, 8], "ascending");
	assert.equal(rewords[0]!.summary, "done: x");
	assert.equal(rewords[0]!.version, 2, "stamped with the version the reword bumped to");
	assert.equal(store.version("conv"), 2);
});

it("a reword of the same span rewrites its summary instead of adding a record", () => {
	const store = createMarksStore();
	store.reword("conv", [6, 7], "first");
	store.reword("conv", [7, 6], "second");
	const rewords = store.rewords("conv");
	assert.equal(rewords.length, 1);
	assert.equal(rewords[0]!.summary, "second");
	assert.equal(rewords[0]!.version, 2);
});

it("unreword removes every record whose span holds one of the entries; nothing changed, no bump", () => {
	const store = createMarksStore();
	store.reword("conv", [1, 2], "a");
	store.reword("conv", [3, 4], "b");
	store.reword("conv", [9, 10], "c");
	store.unreword("conv", [2, 10]);
	assert.deepEqual(store.rewords("conv").map((r) => r.summary), ["b"], "both spans holding an asked id go");
	assert.equal(store.version("conv"), 4, "three rewords and one revert that changed something");
	store.unreword("conv", [42]);
	assert.equal(store.version("conv"), 4, "a revert that changes nothing bumps nothing");
	assert.deepEqual([...store.snapshot("conv")], [], "reverted entries are not re-marked");
});

it("clear empties the rewords with the marks", () => {
	const store = createMarksStore();
	store.reword("conv", [1], "a");
	store.clear("conv");
	assert.deepEqual([...store.rewords("conv")], []);
	assert.equal(store.version("conv"), 2);
});

it("rewords is empty for a conversation nothing reworded", () => {
	assert.deepEqual([...createMarksStore().rewords("conv")], []);
});
