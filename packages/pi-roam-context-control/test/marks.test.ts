// Unit tests only: the store and the tool's pure data (its name, its description, its answer line), so nothing here
// needs `@earendil-works/pi-roam` at runtime and the suite runs on a clean checkout (as `meter.test.ts`'s and
// `prune.test.ts`'s do). The plugin-on-a-harness suite lives in `mark.harness.test.ts` and skips itself when pi-roam is
// not linked.
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMarksStore, formatUnmarked, MARK_DESCRIPTION, MARK_TOOL } from "../marks.ts";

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
	assert.ok(formatUnmarked([7]).startsWith("Discard set: [7]."), formatUnmarked([7]));
	assert.ok(formatUnmarked([9, 3, 7]).startsWith("Discard set: [3, 7, 9]."), formatUnmarked([9, 3, 7]));
	assert.ok(formatUnmarked([]).startsWith("Discard set: []."), formatUnmarked([]));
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

it("answers an unmark as the set it left", () => {
	assert.equal(
		formatUnmarked([2, 1]),
		"Discard set: [1, 2]. Marked entries leave your requests; the transcript stays intact and " +
			'recallable; unmark with { "discard": false }.',
	);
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
	// The tail guard: a mark that would end the request on an assistant or system message is declined at the call.
	assert.match(MARK_DESCRIPTION, /declined at the call/);
	// Complements prune, never replaces it: the hard cut stays the prune tool's.
	assert.match(MARK_DESCRIPTION, /prune tool instead/);
	// Whole-group marking and the yield: any id of a group marks the group, the answer says what the marks are
	// worth by estimate, and the loop closes with context_usage after the next reply.
	assert.match(MARK_DESCRIPTION, /marks whole groups/);
	assert.match(MARK_DESCRIPTION, /any entry id of a group marks the group/);
	assert.match(MARK_DESCRIPTION, /what the marks are worth by estimate/);
	assert.match(MARK_DESCRIPTION, /`context_usage` after your next reply gives the real numbers/);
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
