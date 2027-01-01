# Reword Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `reword` tool that replaces one contiguous span of whole message groups in the model's
request by one note the model writes — the "draw the line" lever beside `mark` (drop) and `prune` (the
hard cut) — with the transcript intact and recallable.

**Architecture:** The projection (`projectMessages`, `projection.ts`) gains a second operation after the
marks' drops: each reword's span, resolved by entry id over the pair-complete partition, is replaced by one
user-role note (`buildRewordNote`, `visibility.ts`). The rewords live beside the marks in the worker
facet's store (`marks.ts`) under the same version counter, so the compaction guard reads them as it reads
marks. Addressing and the answer texts are pure functions in a new `reword.ts`; `inspect` flags reworded
groups; the kind's version 6 adds the `reword` switch.

**Tech Stack:** TypeScript; the p4 plugin API (`defineTool`, `beforeRequest`, `beforeCompact`, Chord thing
kinds); `node:test` + `node:assert/strict` for the unit suites; p4's test harness with a spy plugin for the
harness suite.

**Spec:** docs/superpowers/specs/2026-12-21-context-control-reword-design.md

## Global Constraints

- Plugin-only change in `e4779.context-control`; `@earendil-works/p4` stays a peer dependency; no p4 changes.
- `marks.ts`, `projection.ts`, `layout.ts`, `visibility.ts`, `reword.ts` and `compaction-guard.ts` carry no
  runtime import of p4 (type-only at most): their unit tests run on a clean checkout.
- Every committed file and commit message: no machine names, profile paths, addresses or the working identity.
- No version bump, no push, no publish from this increment.
- Commits by path, Conventional Commits, English subject up to 72 characters, the why in the body:
  `git add -- <paths> && git commit -m "<subject>" -- <paths>`.
- Commands run from `packages/pi-roam-context-control/`. One test file: `node --test test/<file>.ts`.
  The typecheck: `npx tsc -p . --noEmit`. Everything: `npm test` from the repository root (the harness
  suites skip themselves when p4 is not linked; here it is linked, so nothing skips).
- Where a step gives a test, the body follows from the test and the signature; where it gives text, copy the
  text verbatim. Existing tests keep passing unchanged unless the step says they change.

## Review Focus

1. A span holding a group that resolves no entry (a stray synthesized tool result): the group rides with the
   span — replaced, not left standing between the note and its neighbours. Test in Task 3.
2. Two rewords on adjacent spans: two notes, each at its span's first position, no index replaced twice.
   Test in Task 3.
3. A revert asked with ids from two spans lifts both; a revert asked with an id no span holds answers
   "Nothing to revert", not an error. Tests in Tasks 4 and 8.
4. A summary of only whitespace is refused as empty. Test in Task 4.
5. `from` greater than `to` selects nothing and gets the "nothing to reword" refusal, never a crash. Test in
   Task 4.

---

### Task 1: The store keeps rewords beside the marks

**Files:**
- Modify: `packages/pi-roam-context-control/marks.ts`
- Test: `packages/pi-roam-context-control/test/marks.test.ts`

**Interfaces:**
- Produces: `interface Reword { readonly entries: readonly number[]; readonly summary: string; readonly version: number }`
  (exported from `marks.ts`); `MarksStore` gains
  `reword(conversationId: ConversationKey, entries: readonly number[], summary: string): void`,
  `unreword(conversationId: ConversationKey, entries: readonly number[]): void`,
  `rewords(conversationId: ConversationKey): readonly Reword[]`.

- [ ] **Step 1: Write the failing tests** (append to `test/marks.test.ts`; add `Reword` is not needed, the
  store's methods are what the tests call)

```ts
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
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/marks.test.ts`
Expected: 5 failures, each `TypeError: store.reword is not a function` (or `unreword`, `rewords`).

- [ ] **Step 3: Extend the store in `marks.ts`**

- Export `Reword` as above. `ConversationMarks` gains `rewords: Reword[]`; `held()` creates it empty; a shared
  `EMPTY_REWORDS: readonly Reword[] = []` and a `NO_REWORDS` read for an unknown conversation, as `EMPTY`/`NO_STAMPS`.
- `reword`: delete every id of `entries` from `record.marks`; a record with the same entries (compare the
  sorted arrays) is replaced, else a record is pushed — stamped with the version after one bump
  (`record.version += 1; record.cleared = false` once per call); entries stored sorted, unique.
- `unreword`: remove every record whose `entries` includes any of the given ids; bump once when something
  was removed.
- `rewords`: the record's list, or `EMPTY_REWORDS`.
- `clear`: also empties `rewords`.
- Update the module comment's first paragraph: it is the store behind the mark and reword tools.

- [ ] **Step 4: Run the file and the typecheck**

Run: `node --test test/marks.test.ts && npx tsc -p . --noEmit`
Expected: all pass, 0 fail; tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/marks.ts packages/pi-roam-context-control/test/marks.test.ts
git commit -m "feat(pi-roam-context-control): keep rewords beside the marks in the store" -- packages/pi-roam-context-control/marks.ts packages/pi-roam-context-control/test/marks.test.ts
```

---

### Task 2: The note and the visibility line's reword clause

**Files:**
- Modify: `packages/pi-roam-context-control/visibility.ts`
- Test: `packages/pi-roam-context-control/test/visibility.test.ts`

**Interfaces:**
- Produces: `REWORD_NOTE_TIMESTAMP = 0`;
  `interface RewordedView { readonly spans: number; readonly entries: number; readonly spanEstTokens: number; readonly noteEstTokens: number }`;
  `buildRewordNote(entries: number, first: number, last: number, summary: string): Message` (`Message` as a
  type-only import from `@earendil-works/p4/v1/worker`, as `projection.ts` imports it);
  `buildVisibilityLine(projected: number, groups: number, estTokens: number, reworded?: RewordedView): string | undefined`.

- [ ] **Step 1: Write the failing tests** (append to `test/visibility.test.ts`)

```ts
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
```

`text(message)` is a helper this file may lack: add `const text = (m: { content: unknown }) => (m.content as { text: string }[]).map((p) => p.text).join("");`
if the file has no equivalent.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/visibility.test.ts`
Expected: 2 failures (`buildRewordNote is not a function`, and the reword clause missing from the line).

- [ ] **Step 3: Implement in `visibility.ts`**

- `buildRewordNote`: one text part; the text is
  `` `[context-control] reworded: ${entries} ${entries === 1 ? "entry" : "entries"} (${first === last ? `#${first}` : `#${first}–#${last}`}) ${entries === 1 ? "is" : "are"} replaced by this note; the transcript stays intact and recallable — search and read still return them.\n\n${summary}` ``;
  `timestamp: REWORD_NOTE_TIMESTAMP`.
- `buildVisibilityLine`: the drops clause exactly as today, only when `groups > 0`; the reword clause
  `` `reworded: ${spans} ${spans === 1 ? "span" : "spans"} (${entries} ${entries === 1 ? "entry" : "entries"}, ≈${fmt(spanEstTokens)} tokens replaced by notes of ≈${fmt(noteEstTokens)})` ``
  only when `reworded !== undefined && reworded.spans > 0`; the clauses joined with `"; "`; then the fixed
  tail `"; the transcript stays intact and recallable — search and read still return them."` (note: today's
  drops clause ends with `" out of the request; the transcript…"` — keep that exact text when the drops
  clause is present; with the reword clause present the `" out of the request"` is followed by
  `"; reworded: …; the transcript…"`). Undefined when neither clause is present.
- Update the module comment: the note rides in the middle of the list, the lines at its tail.

- [ ] **Step 4: Run the file and the typecheck**

Run: `node --test test/visibility.test.ts && npx tsc -p . --noEmit`
Expected: all pass; tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/visibility.ts packages/pi-roam-context-control/test/visibility.test.ts
git commit -m "feat(pi-roam-context-control): the reword note and the line's reword clause" -- packages/pi-roam-context-control/visibility.ts packages/pi-roam-context-control/test/visibility.test.ts
```

---

### Task 3: The projection replaces spans with notes

**Files:**
- Modify: `packages/pi-roam-context-control/projection.ts`
- Test: `packages/pi-roam-context-control/test/projection.test.ts`

**Interfaces:**
- Consumes: `Reword` (Task 1), `RewordedView`, `buildRewordNote` (Task 2).
- Produces: `projectMessages(request: { readonly messages: readonly Message[] }, keyMap: ReadonlyMap<string, number>, marks: ReadonlySet<number>, entryKinds?: ReadonlyMap<number, string>, rewords?: readonly Reword[]): { readonly messages: readonly Message[]; readonly projected: number; readonly refused?: string; readonly reworded?: RewordedView }`.
  `projected` counts the messages the marks dropped **outside** any replaced span; `reworded` is present
  only when at least one span was replaced.

- [ ] **Step 1: Write the failing tests** (append to `test/projection.test.ts`; import `estimateMessageTokens`
  from `../estimate.ts`)

```ts
/** A five-entry conversation: user, two calling pairs, a text reply, user — the span fixture of the reword tests. */
function spanFixture() {
	const u1 = user(1);
	const a2 = assistantCalls(2, ["c1"]);
	const r2 = result(3, "c1");
	const a3 = assistantCalls(4, ["c2"]);
	const r3 = result(5, "c2");
	const a4 = assistantText(6);
	const u5 = user(7);
	const entries = [
		{ id: 1, kind: "user", model: [u1] },
		{ id: 2, kind: "assistant", model: [a2, r2] },
		{ id: 3, kind: "assistant", model: [a3, r3] },
		{ id: 4, kind: "assistant", model: [a4] },
		{ id: 5, kind: "user", model: [u5] },
	];
	return { messages: [u1, a2, r2, a3, r3, a4, u5], keyMap: buildKeyMap(entries), parts: { a2, r2, a3, r3 } };
}

it("a reword replaces its span with the note at the span's first position and counts what it replaced", () => {
	const { messages, keyMap, parts } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set(), undefined, [{ entries: [2, 3], summary: "done", version: 1 }]);
	assert.equal(out.refused, undefined);
	assert.equal(out.messages.length, 4, "user, note, text reply, user");
	assert.equal(out.messages[0], messages[0]);
	assert.equal(out.messages[1]!.role, "user");
	assert.ok(String((out.messages[1]!.content as { text: string }[])[0]!.text).startsWith("[context-control] reworded: 2 entries (#2–#3)"));
	assert.equal(out.messages[2], messages[5]);
	assert.equal(out.messages[3], messages[6]);
	assert.equal(out.projected, 0, "nothing was marked: no drop");
	const spanEst = [parts.a2, parts.r2, parts.a3, parts.r3].reduce((sum, m) => sum + estimateMessageTokens(m), 0);
	assert.deepEqual(out.reworded, { spans: 1, entries: 4, spanEstTokens: spanEst, noteEstTokens: estimateMessageTokens(out.messages[1]!) });
});

it("a mark inside a span is moot: the note replaces the group, and the drop is not counted twice", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set([2]), undefined, [{ entries: [2, 3], summary: "done", version: 1 }]);
	assert.equal(out.messages.length, 4);
	assert.equal(out.projected, 0, "the marked pair is replaced, not dropped");
	assert.equal(out.reworded?.entries, 4);
});

it("a stale reword, resolving no entry, is skipped: the groups stay", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set(), undefined, [{ entries: [99], summary: "gone", version: 1 }]);
	assert.equal(out.messages, messages);
	assert.equal(out.reworded, undefined);
});

it("a reword whose span holds a protected message is skipped", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages({ messages }, keyMap, new Set(), undefined, [{ entries: [5], summary: "the last user", version: 1 }]);
	assert.equal(out.messages, messages);
	assert.equal(out.reworded, undefined);
});

it("a group that resolves no entry rides with the span", () => {
	const { messages, keyMap, parts } = spanFixture();
	// A result with no entry of its own, after the first pair: the partition absorbs it into that pair's
	// group, and the span 2..3 replaces it with the rest.
	const stray = result(9, "c9");
	const withStray = [messages[0]!, messages[1]!, messages[2]!, stray, messages[3]!, messages[4]!, messages[5]!, messages[6]!];
	const out = projectMessages({ messages: withStray }, keyMap, new Set(), undefined, [{ entries: [2, 3], summary: "done", version: 1 }]);
	assert.equal(out.messages.length, 4, "the stray result is replaced with the span");
	assert.equal(out.messages[1]!.role, "user");
	assert.ok(!out.messages.includes(stray));
	assert.equal(out.reworded?.entries, 5);
	void parts;
});

it("two rewords on adjacent spans make two notes, each at its span's first position", () => {
	const { messages, keyMap } = spanFixture();
	const out = projectMessages(
		{ messages },
		keyMap,
		new Set(),
		undefined,
		[
			{ entries: [2], summary: "first", version: 1 },
			{ entries: [3], summary: "second", version: 2 },
		],
	);
	assert.equal(out.messages.length, 5, "user, note, note, text reply, user");
	assert.equal(out.messages[1]!.role, "user");
	assert.equal(out.messages[2]!.role, "user");
	assert.ok(String((out.messages[2]!.content as { text: string }[])[0]!.text).includes("second"));
	assert.equal(out.reworded?.spans, 2);
	assert.equal(out.reworded?.entries, 4);
});

it("a refusal projects nothing, rewords included", () => {
	const { messages, keyMap, parts } = spanFixture();
	// Entry 9 holds the first pair's result alone: marking it cuts the group.
	const cutMap = new Map(keyMap);
	cutMap.set(`toolResult:3`, 9);
	const out = projectMessages({ messages }, cutMap, new Set([9]), undefined, [{ entries: [3], summary: "done", version: 1 }]);
	assert.ok(out.refused !== undefined, "the cutting mark refuses");
	assert.equal(out.messages, messages);
	assert.equal(out.reworded, undefined);
	void parts;
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/projection.test.ts`
Expected: the reword tests fail — the messages come back unchanged (`length` 7, `reworded` undefined); the
refusal test passes already (it asserts nothing was applied).

- [ ] **Step 3: Implement in `projection.ts`**

- Import `Reword` (type-only) from `./marks.ts`, `RewordedView` (type-only) and `buildRewordNote` from
  `./visibility.ts`.
- The two early returns widen. The first, at the top of the function (`if (marks.size === 0) return { messages, projected: 0 }`),
  becomes `if (marks.size === 0 && (rewords?.length ?? 0) === 0) return { messages, projected: 0 }`. The second,
  after the drops (`if (projected === 0) return …`), goes: the build step below replaces it — when nothing was
  dropped and no span was replaced, return `{ messages, projected: 0 }` with the same array reference, as today.
  Everything through the mark refusal stays as is.
- For each reword in order: the span's groups are the groups with an index whose key resolves to an id in
  the reword's entries; none → skip (stale); any index of the span `[first.start, last.end)` protected →
  skip; else record `replaced: Map<firstIndex, Message>` with `buildRewordNote(reword.entries.length,
  reword.entries[0], reword.entries[at last], reword.summary)` and a `Set` of the span's indices.
- Build the output in index order: a span's first index emits its note; a span index otherwise emits
  nothing; a kept index emits its message; a dropped index outside every span counts into `projected`.
- The tail guarantee reads the last **emitted** message's role (user or toolResult), with today's refusal
  text when not.
- `reworded` present only when at least one span was replaced: `{ spans, entries: replaced indices, spanEstTokens:
  Σ estimateMessageTokens of the replaced messages, noteEstTokens: Σ of the notes }` (`estimateMessageTokens`
  from `./estimate.ts`).
- Update the module comment's first paragraph: drops, then replacements.

- [ ] **Step 4: Run the file and the typecheck**

Run: `node --test test/projection.test.ts && npx tsc -p . --noEmit`
Expected: all pass; tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/projection.ts packages/pi-roam-context-control/test/projection.test.ts
git commit -m "feat(pi-roam-context-control): project a reworded span as one note" -- packages/pi-roam-context-control/projection.ts packages/pi-roam-context-control/test/projection.test.ts
```

---

### Task 4: Addressing, refusals and the answers

**Files:**
- Create: `packages/pi-roam-context-control/reword.ts`
- Test: `packages/pi-roam-context-control/test/reword.test.ts`

**Interfaces:**
- Consumes: `Layout`, `GroupView`, `Expansion` (Task 4 uses them from `layout.ts`), `Reword` (Task 1).
- Produces: `REWORD_SUMMARY_MAX_CHARS = 4000`;
  `spanLabel(entries: readonly number[]): string`;
  `spanGroupsOf(layout: Layout, entries: readonly number[]): GroupView[]`;
  `rewordedEntries(rewords: readonly Reword[]): ReadonlySet<number>`;
  `resolveRewordSpan(layout: Layout, rewords: readonly Reword[], args: { entries?: readonly number[]; from?: number; to?: number }): { ok: true; groups: GroupView[]; entries: number[]; unknown: number[] } | { ok: false; refused: string }`;
  `formatReword(out: { entries: readonly number[]; groups: number; spanEstTokens: number; noteEstTokens: number; expanded: readonly Expansion[]; unknown: readonly number[] }): string`;
  `formatRevert(reverted: readonly string[], remaining: readonly Reword[], asked: readonly number[]): string`;
  `rewordArgsError(args: { entries?: unknown; from?: unknown; to?: unknown; summary?: unknown; revert?: unknown }): string | undefined`;
  `REWORD_DESCRIPTION: string`.

- [ ] **Step 1: Write the failing tests** (`test/reword.test.ts`)

```ts
// Unit tests of the reword tool's pure half: the addressing (ids and range to whole groups), the refusals with
// their pinned texts, the two answers and the argument checks. Pure data, no p4 at runtime.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { GroupView, Layout } from "../layout.ts";
import {
	REWORD_SUMMARY_MAX_CHARS,
	formatRevert,
	formatReword,
	rewordArgsError,
	rewordedEntries,
	resolveRewordSpan,
	spanGroupsOf,
	spanLabel,
} from "../reword.ts";

/** A group view fixture: entries, a weight, unprotected unless told. */
function g(entries: number[], extra: Partial<GroupView> = {}): GroupView {
	return { entries, roles: entries.length > 1 ? "assistant+results" : "assistant", estTokens: 100 * entries.length, preview: "", ...extra };
}

/** A layout of the given groups. */
function layoutOf(...groups: GroupView[]): Layout {
	return { asOf: groups.at(-1)?.entries.at(-1), groups, measured: undefined };
}

it("spanLabel names a span by its first and last entry", () => {
	assert.equal(spanLabel([193, 195, 203]), "#193–#203");
	assert.equal(spanLabel([7]), "#7");
});

it("spanGroupsOf returns the groups holding an entry, in list order; rewordedEntries unions the records", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]), g([5, 6]));
	assert.deepEqual(spanGroupsOf(layout, [4]).map((x) => x.entries), [[4]]);
	assert.deepEqual(spanGroupsOf(layout, [6, 2]).map((x) => x.entries), [
		[2, 3],
		[5, 6],
	]);
	assert.deepEqual(spanGroupsOf(layout, [42]), []);
	assert.deepEqual([...rewordedEntries([{ entries: [2, 3], summary: "a", version: 1 }, { entries: [9], summary: "b", version: 2 }])], [2, 3, 9]);
});

it("selects by ids and by range, whole groups, and reports the ids the layout does not know", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]), g([5, 6]));
	const byIds = resolveRewordSpan(layout, [], { entries: [3, 4, 99] });
	assert.equal(byIds.ok, true);
	if (!byIds.ok) return;
	assert.deepEqual(byIds.entries, [2, 3, 4]);
	assert.deepEqual(byIds.unknown, [99]);
	const byRange = resolveRewordSpan(layout, [], { from: 3, to: 5 });
	assert.equal(byRange.ok, true);
	if (!byRange.ok) return;
	assert.deepEqual(byRange.entries, [2, 3, 4, 5, 6], "a group with an entry inside the range goes whole");
	assert.deepEqual(byRange.unknown, []);
});

it("refuses a gap, naming it", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]), g([5, 6]));
	const out = resolveRewordSpan(layout, [], { entries: [3, 5] });
	assert.deepEqual(out, { ok: false, refused: "Reword refused: #4 lies inside the span and is not in it — include it, or narrow the span." });
});

it("refuses a protected group inside the span with its reason, and a protected selected one", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4], { protected: "last user message" }), g([5, 6]));
	assert.deepEqual(resolveRewordSpan(layout, [], { entries: [2, 5] }), {
		ok: false,
		refused: "Reword refused: #4 is protected (last user message).",
	});
	assert.deepEqual(resolveRewordSpan(layout, [], { entries: [4] }), {
		ok: false,
		refused: "Reword refused: #4 is protected (last user message).",
	});
});

it("refuses an already reworded span unless the new span is the same", () => {
	const layout = layoutOf(g([1]), g([2, 3]), g([4]));
	const rewords = [{ entries: [2, 3], summary: "old", version: 1 }];
	assert.deepEqual(resolveRewordSpan(layout, rewords, { entries: [2, 4] }), {
		ok: false,
		refused: "Reword refused: #2–#3 is already reworded; revert it first.",
	});
	const same = resolveRewordSpan(layout, rewords, { entries: [3] });
	assert.equal(same.ok, true);
});

it("refuses when nothing resolves, including from greater than to", () => {
	const layout = layoutOf(g([1]), g([2, 3]));
	assert.deepEqual(resolveRewordSpan(layout, [], { entries: [42] }), {
		ok: false,
		refused: "Reword refused: nothing to reword — the ids resolve to no group of the layout.",
	});
	assert.deepEqual(resolveRewordSpan(layout, [], { from: 3, to: 2 }), {
		ok: false,
		refused: "Reword refused: nothing to reword — the ids resolve to no group of the layout.",
	});
});

it("rewordArgsError: the shape, the revert form and the summary bound", () => {
	assert.equal(rewordArgsError({ entries: [7], summary: "s" }), undefined);
	assert.equal(rewordArgsError({ from: 1, to: 9, summary: "s" }), undefined);
	assert.equal(rewordArgsError({ entries: [7], revert: true }), undefined);
	assert.equal(rewordArgsError({ revert: true }), "Pass { entries } to revert.");
	assert.equal(rewordArgsError({ summary: "s" }), "Pass { entries } or { from, to } and { summary } (1..4000 characters).");
	assert.equal(rewordArgsError({ entries: [7], summary: "  " }), "Reword refused: the summary must be 1..4000 characters.");
	assert.equal(rewordArgsError({ entries: [7], summary: "x".repeat(REWORD_SUMMARY_MAX_CHARS + 1) }), "Reword refused: the summary must be 1..4000 characters.");
});

it("formatReword: the yield, the expansion, the unknown ids, the heavier note, the closing line", () => {
	const text = formatReword({ entries: [193, 195, 203], groups: 3, spanEstTokens: 16000, noteEstTokens: 300, expanded: [{ requested: 195, entries: [195, 196, 197] }], unknown: [42] });
	assert.equal(
		text,
		"Reworded: #193–#203, 3 entries in 3 groups (≈16.0k tokens by estimate) replaced by a note of ≈300 — " +
			"≈15.7k leave your requests from the next request on; call context_usage after your next reply for the " +
			"real numbers. Expanded 195 → [195, 196, 197]. Unknown to the layout: 42. Transcript intact; revert " +
			'with { entries: [...], revert: true }.',
	);
	const heavy = formatReword({ entries: [7], groups: 1, spanEstTokens: 20, noteEstTokens: 3000, expanded: [], unknown: [] });
	assert.ok(heavy.includes("replaced by a note of ≈3.0k. The note is heavier than what it replaces."), heavy);
	assert.ok(!heavy.includes("leave your requests"), heavy);
});

it("formatRevert: both forms", () => {
	assert.equal(formatRevert(["#193–#203"], [], [203]), "Reverted: #193–#203 returned to your view. Reworded now: nothing. Transcript intact.");
	assert.equal(
		formatRevert(["#193–#203"], [{ entries: [7, 8], summary: "b", version: 2 }], [203]),
		"Reverted: #193–#203 returned to your view. Reworded now: 2 entries in 1 span. Transcript intact.",
	);
	assert.equal(formatRevert([], [{ entries: [7], summary: "b", version: 2 }], [42, 43]), "Nothing to revert: no reword holds 42, 43.");
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/reword.test.ts`
Expected: fails to load — `Cannot find module '../reword.ts'`.

- [ ] **Step 3: Create `reword.ts`** (type-only imports from p4 none are needed here; import `fmt` from `./fmt.ts`,
  `Expansion`, `GroupView`, `Layout` types from `./layout.ts`, `Reword` type from `./marks.ts`)

- `REWORD_SUMMARY_MAX_CHARS = 4000`.
- `spanLabel`: `entries` sorted; one id → `#a`; several → `#first–#last`.
- `spanGroupsOf`: `layout.groups.filter((group) => group.entries.some((e) => entries.includes(e)))`.
- `rewordedEntries`: a `Set` of every record's entries.
- `resolveRewordSpan`, in this order of checks: selection — groups with an entry in `args.entries` plus groups
  with an entry in `[from ?? 1, to ?? Number.MAX_SAFE_INTEGER]` (when `from` or `to` is given), in list
  order; `unknown` the asked ids no group holds. Nothing selected → the "nothing to reword" refusal. A
  selected group with `protected` → `Reword refused: #<its first entry> is protected (<reason>).` A selected
  group holding an entry of an existing record whose `entries` differ from the new span's → the "already
  reworded" refusal naming that record (`spanLabel(record.entries)`). Then walk `layout.groups` from the first
  selected to the last selected: a group in between with `protected` → its protected refusal; one with
  entries and not selected → the gap refusal (`spanLabel` of that group); one with no entries → neutral.
  Ok: `{ groups: selected, entries: sorted unique union, unknown }`.
- `formatReword`: the text as the test pins it —
  `Reworded: ${spanLabel(entries)}, ${entries.length} ${entries.length === 1 ? "entry" : "entries"} in ${groups} ${groups === 1 ? "group" : "groups"} (≈${fmt(spanEstTokens)} tokens by estimate) replaced by a note of ≈${fmt(noteEstTokens)}`
  then, only when `spanEstTokens - noteEstTokens > 0`, ` — ≈${fmt(net)} leave your requests from the next request on; call context_usage after your next reply for the real numbers.`
  else `.`; then the expansion clause as `formatMark`'s (`Expanded a → [a, b].`, groups of more than one
  entry, each once); ` Unknown to the layout: 1, 2.` when any; ` The note is heavier than what it replaces.`
  when `noteEstTokens > spanEstTokens`; then ` Transcript intact; revert with { entries: [...], revert: true }.`
  — all joined with spaces (the clauses carry their own leading space or separator as in the test).
- `formatRevert`: as the test pins — `Reverted: <labels joined ", "> returned to your view. Reworded now: <N entries in S spans | nothing>. Transcript intact.` with
  singulars (`1 entry in 1 span`); or `Nothing to revert: no reword holds <asked joined ", ">.`
- `rewordArgsError`: as the tests pin: `revert === true` needs a non-empty integer `entries`; otherwise
  `entries` (non-empty integers) or `from`/`to` (integers ≥ 1) and a `summary` whose trimmed length is
  1..`REWORD_SUMMARY_MAX_CHARS`.
- `REWORD_DESCRIPTION`, one paragraph in `MARK_DESCRIPTION`'s shape:
  `"Replace a contiguous span of whole groups of your own conversation with one note you write: select the span by entry ids (`entries`, any id of a group takes the group) or by a range (`from`/`to`, the groups with an entry inside, as the inspect tool lists them), and give its conclusion in `summary` (1..4000 characters). From the next request on, the span's messages leave your request and one note stands in their place, while the transcript stays intact and recallable — search and read still return them. The answer names the span, its weight and the note's by estimate; context_usage after your next reply gives the real numbers. A group inside the span that is not selected, a protected group (the system message, the context's head, the last user message, the current turn), or a span already reworded is refused by name; nothing is changed. Revert with { entries: [...], revert: true }: the groups return. Use it to draw the line under a settled stretch — the conclusion in place of the investigation; to drop dead weight outright, mark; for the hard cut at a task boundary, prune."`

- [ ] **Step 4: Run the file and the typecheck**

Run: `node --test test/reword.test.ts && npx tsc -p . --noEmit`
Expected: all pass; tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/reword.ts packages/pi-roam-context-control/test/reword.test.ts
git commit -m "feat(pi-roam-context-control): reword addressing, refusals and answers" -- packages/pi-roam-context-control/reword.ts packages/pi-roam-context-control/test/reword.test.ts
```

---

### Task 5: inspect flags reworded groups

**Files:**
- Modify: `packages/pi-roam-context-control/layout.ts`
- Test: `packages/pi-roam-context-control/test/layout.test.ts`

**Interfaces:**
- Consumes: `Reword` (Task 1), `rewordedEntries` (Task 4), `buildRewordNote` (Task 2), `estimateMessageTokens`.
- Produces: `formatInspect(layout: Layout, marked: ReadonlySet<number>, args: { from?: number; to?: number; top?: number }, rewords: readonly Reword[] = []): { text: string; groups: GroupView[]; discardEstTokens: number; reworded: ReadonlySet<number> }`
  — the returned `reworded` is the set the text's flags were drawn from, so the tool's structured output can
  carry the same flag per group.

- [ ] **Step 1: Write the failing test** (append to `test/layout.test.ts`; mirror its existing `formatInspect`
  fixtures — whatever helper builds a `Layout` there, use it)

```ts
it("flags reworded groups and summarizes them beside the discard set", () => {
	const layout = layoutOf(
		g([1]),
		g([2, 3]),
		g([4], { protected: "last user message" }),
	);
	const rewords = [{ entries: [2, 3], summary: "done", version: 1 }];
	const out = formatInspect(layout, new Set(), {}, rewords);
	assert.ok(out.text.includes("Reworded: 2 entries in 1 span, ≈200 by estimate replaced by notes of ≈"), out.text);
	const line = out.text.split("\n").find((l) => l.startsWith("#2–#3"))!;
	assert.ok(line.includes("[reworded]"), line);
	assert.ok(!out.text.split("\n").find((l) => l.startsWith("#4"))!.includes("[reworded]"));
	assert.deepEqual([...out.reworded], [2, 3]);
	assert.equal(formatInspect(layout, new Set(), {}).text.includes("Reworded:"), false, "no rewords, no line");
});
```

(`g` and `layoutOf` here are whatever the file's existing fixtures are named; if none, add the two helpers
from Task 4's test verbatim.)

- [ ] **Step 2: Run it to see it fail**

Run: `node --test test/layout.test.ts`
Expected: the new test fails — no `Reworded:` line, no flag.

- [ ] **Step 3: Implement in `layout.ts` and the worker's inspect output**

- `formatInspect`'s fourth parameter `rewords` (default `[]`); `reworded = rewordedEntries(rewords)`; the
  summary gains, after the `Discard set:` line and only when `rewords.length > 0`:
  `Reworded: ${entries} ${entries === 1 ? "entry" : "entries"} in ${rewords.length} ${rewords.length === 1 ? "span" : "spans"}, ≈${fmt(spanEst)} by estimate replaced by notes of ≈${fmt(noteEst)}.`
  where `entries` is the size of `reworded`, `spanEst` the sum of `estTokens` over the groups with an entry
  in `reworded`, `noteEst` the sum of `estimateMessageTokens(buildRewordNote(r.entries.length, r.entries[0]!, r.entries.at(-1)!, r.summary))`
  over the records.
- `groupLine` pushes `[reworded]` after `[marked]` when the group holds an entry of `reworded`; `groupLine`
  takes the set as a third parameter.
- Return `reworded` beside the other fields.
- Update the doc comment of `formatInspect`.

- [ ] **Step 4: Run the file and the typecheck**

Run: `node --test test/layout.test.ts && npx tsc -p . --noEmit`
Expected: all pass; tsc prints nothing (`formatInspect`'s new parameter is optional, so the worker's call
still compiles).

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/layout.ts packages/pi-roam-context-control/test/layout.test.ts
git commit -m "feat(pi-roam-context-control): inspect flags reworded groups" -- packages/pi-roam-context-control/layout.ts packages/pi-roam-context-control/test/layout.test.ts
```

---

### Task 6: The compaction guard counts a fresh reword's net

**Files:**
- Modify: `packages/pi-roam-context-control/compaction-guard.ts`
- Test: `packages/pi-roam-context-control/test/compaction-guard.test.ts`

**Interfaces:**
- Consumes: `Reword` (Task 1), `spanGroupsOf` (Task 4), `buildRewordNote` (Task 2), `estimateMessageTokens`.
- Produces: `decideDecline`'s input gains `rewords?: readonly Reword[]` (optional, default `[]` — the
  existing calls and tests stay as they are).

- [ ] **Step 1: Write the failing tests** (append to `test/compaction-guard.test.ts`; build the input the way its
  existing tests do — mirror the helper that makes a reading and a layout)

```ts
it("a fresh reword's net counts toward the decline, and a stale one counts nothing", () => {
	// The fixture's big group (entry 200, 50k) reworded at version 4 — newer than the reading's stamp 3: its
	// net is the group minus the note. basis 284_800 - (50_000 - note) = 234_800 + note <= 245_780.
	const note = estimateMessageTokens(buildRewordNote(1, 200, 200, "done"));
	const fresh = [{ entries: [200], summary: "done", version: 4 }];
	assert.deepEqual(decideDecline({ ...base, marked: new Set<number>(), rewords: fresh }), {
		decline: true,
		estTokens: 50_000 - note,
	});
	// A reword at the reading's own stamp is not newer than it: already in its measurement.
	const stale = [{ entries: [200], summary: "done", version: 3 }];
	assert.deepEqual(decideDecline({ ...base, marked: new Set<number>(), rewords: stale }), { decline: false });
});

it("a marked group inside a span is not counted twice", () => {
	// The big group marked with a new stamp — the fixture's own declining case — and inside an old reword's
	// span: its weight is the reword's, already in the reading, so nothing is new.
	const rewords = [{ entries: [200], summary: "old", version: 1 }];
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]), rewords }), { decline: false });
	assert.deepEqual(decideDecline({ ...base, marked: new Set([200]) }), { decline: true, estTokens: 50_000 });
});
```

The file's own fixture is used as is: its `base`, its `reading` (284.8k at stamp 3), its `layout` (the big
group is entry 200 at 50k). Add the two imports the tests need: `estimateMessageTokens` from `../estimate.ts`
and `buildRewordNote` from `../visibility.ts`.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/compaction-guard.test.ts`
Expected: the first test's fresh case fails (`decline: false` — the reword is not read yet); the second
fails (the marked pair is counted).

- [ ] **Step 3: Implement in `compaction-guard.ts`**

- Input gains `readonly rewords?: readonly Reword[]`; `const rewords = input.rewords ?? []; const spanned = rewordedEntries(rewords)`.
- The marked loop skips a group with an entry in `spanned`.
- The `newGroups === 0` gate stays, now over marks and rewords together: a fresh reword's net alone passes it.
  After the marked loop: for each reword with `version > reading.stamp`: `groups = spanGroupsOf(layout, reword.entries)`;
  none, or any `protected` → skip; `net = Σ groups' estTokens − estimateMessageTokens(buildRewordNote(...))`;
  when `net > 0`: `newGroups++; newEst += net`. (The decline rule after it is unchanged.)
- Update the module comment: marks and rewords, one rule.

- [ ] **Step 4: Run the file and the typecheck**

Run: `node --test test/compaction-guard.test.ts && npx tsc -p . --noEmit`
Expected: all pass; tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/compaction-guard.ts packages/pi-roam-context-control/test/compaction-guard.test.ts
git commit -m "feat(pi-roam-context-control): the guard counts a fresh reword's net" -- packages/pi-roam-context-control/compaction-guard.ts packages/pi-roam-context-control/test/compaction-guard.test.ts
```

---

### Task 7: The kind's version 6 — the `reword` switch

**Files:**
- Modify: `packages/pi-roam-context-control/contract.ts`, `packages/pi-roam-context-control/server.ts`,
  `packages/pi-roam-context-control/messages.ts`, `packages/pi-roam-context-control/web.tsx`,
  `packages/pi-roam-context-control/plugin.json`
- Test: `packages/pi-roam-context-control/test/threshold.test.ts`

**Interfaces:**
- Produces: `CONTEXT_TOOLS_SWITCHES_V5 = ["prune", "mark", "inspect"] as const`;
  `CONTEXT_TOOLS_SWITCHES = ["prune", "mark", "inspect", "reword"] as const`;
  `ContextToolsKindV6` (the kind's version 6); `ContextToolsKind = ContextToolsKindV6`;
  `messages.toolReword`.

- [ ] **Step 1: Write the failing tests** (append inside the `describe` of `test/threshold.test.ts`, mirroring
  its v5 tests: the first uses the current kind through the suite's server; the second holds `ContextToolsKindV5`
  the way the "v4 holder" test holds `ContextToolsKindV4`)

```ts
it("a v6 thing defaults the reword switch on and can switch it off", async () => {
	const thing = await s.thingIn(where, "ctx-v6", { disabled: [] });
	await s.holding(ann, where, thing, async (ref, ctx) => {
		await until(ref.disabled!, (off) => off.length === 0, within("the defaults-off list", ctx));
		await ref.switchTool!({ tool: "reword", on: false }, ctx);
		await until(
			ref.disabled!,
			(off) => off.includes("reword") && !off.includes("mark"),
			within("the flipped reword switch", ctx),
		);
	});
});

it("a v5 holder reads and is answered the switches it knows", async () => {
	// A thing made at version 5 (its contract knows `prune`, `mark` and `inspect`), read through a server of
	// that version, as the v4 case above: `reword` is not among its switches, and a call naming it is refused by
	// the version-5 contract's own schema.
	const s5 = await kindServer(
		{ name: contextControlPlugin.name, root: ROOT, server: server.default },
		ContextToolsKindV5,
		context,
	);
	try {
		const where5 = await s5.workspace(`case-v5-${++n}` as SessionId);
		const ann5 = await s5.person("Ann", where5);
		const thing = await s5.thingIn(where5, "ctx-v5", { disabled: [] });
		await s5.holding(ann5, where5, thing, async (ref, ctx) => {
			await until(ref.disabled!, (off) => off.length === 0, within("the v5 holder's defaults", ctx));
			await ref.switchTool!({ tool: "inspect", on: false }, ctx);
			await until(
				ref.disabled!,
				(off) => off.includes("inspect") && !(off as readonly string[]).includes("reword"),
				within("the v5 holder's flipped switch", ctx),
			);
			await refused(ref.switchTool!({ tool: "reword" as never, on: false }, ctx), "invalid");
		});
	} finally {
		s5.close();
	}
});
```

These use the file's own helpers (`s`, `where`, `ann`, `until`, `within`, `kindServer`, `ROOT`, `server`,
`SessionId`, `n`, `refused`), exactly as the v5 test and the v4-holder test above them do. Add `ContextToolsKindV5`
to the `contract` destructuring at the top of the file.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/threshold.test.ts`
Expected: the v6 test fails (`reword` not a known switch, or the default list lacks it); the v5-holder test
fails (`ContextToolsKindV5` is not exported).

- [ ] **Step 3: Implement**

- `contract.ts`: add `CONTEXT_TOOLS_SWITCHES_V5` (the current list) and widen `CONTEXT_TOOLS_SWITCHES` with
  `"reword"` last; after `ContextToolsKindV5` add, exactly as V5 was added over V4:
  `const { Tool: ContextToolSwitchV6, Disabled: ContextToolsOffV6 } = switchSchemas(CONTEXT_TOOLS_SWITCHES);`
  `export const ContextToolsKindV6 = ContextToolsKindV5.evolve((e) => e.state("disabled", ContextToolsOffV6).method("switchTool", obj({ tool: ContextToolSwitchV6, on: bool() }), ContextToolsOffV6), { input: obj({ disabled: ContextToolsOffV6, meterThreshold: opt(MeterThreshold), compactionKeepFraction: opt(COMPACTION_KEEP_FRACTION), compactionReserveOverrides: COMPACTION_RESERVE_OVERRIDES }) });`
  and `export const ContextToolsKind = ContextToolsKindV6;`. Extend the module comment with version 6.
- `server.ts`: import `CONTEXT_TOOLS_SWITCHES_V5`; in `ContextSwitches`'s options `version: 3` → `version: 4`
  (and its comment: version 3's value is version 4's as it is — a version-5 holder's list never held `reword`);
  in `accepts` add a `5:` entry shaped exactly as `4:`, filtering with `CONTEXT_TOOLS_SWITCHES_V5`; extend the
  module comment.
- `messages.ts`: `toolReword: "Reword context"`; in `toolsNote`, after "a mark that projects whole groups out
  of requests," add "a reword that replaces a span of groups with a note the model writes,".
- `web.tsx`: `labels` gains `reword: { label: messages.message("toolReword") }`.
- `plugin.json`: in `description`, after the mark tool's clause, add ", a switchable reword tool replacing a
  contiguous span of whole groups in its requests with one note the model writes".

- [ ] **Step 4: Run the file, the harness suites that read switches, and the typecheck**

Run: `node --test test/threshold.test.ts test/mark.harness.test.ts test/inspect.harness.test.ts && npx tsc -p . --noEmit`
Expected: all pass; tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/contract.ts packages/pi-roam-context-control/server.ts packages/pi-roam-context-control/messages.ts packages/pi-roam-context-control/web.tsx packages/pi-roam-context-control/plugin.json packages/pi-roam-context-control/test/threshold.test.ts
git commit -m "feat(pi-roam-context-control): the tools kind's version 6, the reword switch" -- packages/pi-roam-context-control/contract.ts packages/pi-roam-context-control/server.ts packages/pi-roam-context-control/messages.ts packages/pi-roam-context-control/web.tsx packages/pi-roam-context-control/plugin.json packages/pi-roam-context-control/test/threshold.test.ts
```

---

### Task 8: The reword tool and the hook's wiring

**Files:**
- Modify: `packages/pi-roam-context-control/tool-names.ts`, `packages/pi-roam-context-control/worker.ts`
- Test: `packages/pi-roam-context-control/test/reword.harness.test.ts` (new)

**Interfaces:**
- Consumes: everything above. Produces: `REWORD_TOOL = "e4779__context_control__tools__reword"`;
  in the worker: `rewordTool(store: MarksStore, layouts: Map<ConversationId, Layout>)`, registered behind the
  `reword` switch; `projectionBeforeRequest` passes the rewords into `projectMessages` and publishes
  `projected + reworded.entries` as the projected-out count; `compactionGuard` passes the rewords into
  `decideDecline`; `inspectTool` passes them into `formatInspect` and fills each output group's `reworded`.

- [ ] **Step 1: Write the failing harness suite** — `test/reword.harness.test.ts`, copied in shape from
  `test/mark-groups.harness.test.ts` (the same dynamic imports and skip guard; the spy plugin's manifest name
  `test.reword-spy`, its folder prefix `zz-reword-spy-`, its global `__rewordSpy`; the helpers `seen()`,
  `textOf`, `entriesOf`, `toolNames`). Then the suite:

```ts
describe("the reword tool on a test harness", () => {
	let t: TestServer;
	let h: TestHarness;
	let spyRoot: string;
	before(async () => {
		spyRoot = await mkdtemp(join(tmpdir(), "zz-reword-spy-"));
		await writeFile(join(spyRoot, "plugin.json"), SPY_MANIFEST);
		await writeFile(join(spyRoot, "worker.ts"), SPY_WORKER);
	});
	after(async () => {
		await rm(spyRoot, { recursive: true, force: true });
	});
	beforeEach(async () => {
		t = await testServer({ plugins: [PLUGIN_ROOT, spyRoot, TEST_MODEL_PROVIDER] }, context);
		h = await testHarness(t, { plugins: [PLUGIN_ROOT, spyRoot] }, context);
		delete (globalThis as { __rewordSpy?: unknown }).__rewordSpy;
	});
	afterEach(async () => {
		try {
			await h?.close(context);
		} finally {
			await t?.close(context);
		}
	});

	/** Round 1: a closed exchange — a harmless mark call and its result, a text reply. */
	async function closedExchange() {
		h.respond([
			fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse", timestamp: 1_000 }),
			fauxAssistantMessage([fauxText("ok")], { stopReason: "stop", timestamp: 2_000 }),
		]);
		const first = await h.ask("go", context);
		assert.equal(first.status, "done", `the first run settled: ${JSON.stringify(first)}`);
		const entries = await entriesOf(h);
		const result = entries.find((entry) => entry.kind === "pi.tool-result");
		assert.ok(result !== undefined, `the tool result entry exists; kinds: ${entries.map((e) => e.kind).join(", ")}`);
		return result.id;
	}

	it("gives the tool by default: the seeded thing is held with Use", async () => {
		await (await h.harness(context)).ready(context);
		const names = await toolNames(h);
		assert.ok(names.includes(REWORD_TOOL), `the reword tool is offered; tools: ${names.join(", ")}`);
	});

	it("rewords a closed exchange: the next request carries the note instead of the span", async () => {
		const resultId = await closedExchange();
		h.respond([
			fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], summary: "Round 1: a no-op mark, answered." })], { stopReason: "toolUse", timestamp: 3_000 }),
			fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 4_000 }),
		]);
		const second = await h.ask("again", context);
		assert.equal(second.status, "done", `the second run settled: ${JSON.stringify(second)}`);
		assert.deepEqual([...h.errors], [], "no host errors");
		const answers = h.results().filter((r) => r.tool === REWORD_TOOL);
		const reworded = answers[answers.length - 1]!;
		assert.ok(!reworded.isError, `the reword call succeeded: ${reworded.text}`);
		assert.ok(/^Reworded: #\d+–#\d+, 2 entries in 1 group \(≈/.test(reworded.text), reworded.text);
		assert.ok(reworded.text.includes("call context_usage after your next reply"), reworded.text);
		// The request after the reword: the pair is gone, the note stands in its place, the line says reworded.
		const last = seen().at(-1)!;
		const texts = last.map((m) => m.text);
		assert.ok(!texts.some((text) => text.startsWith("Discard set: 0 entries")), `the pair left the request; texts: ${JSON.stringify(texts)}`);
		const note = texts.find((text) => text.startsWith("[context-control] reworded: 2 entries"));
		assert.ok(note !== undefined && note.endsWith("Round 1: a no-op mark, answered."), `the note carries the summary: ${texts.join(" | ")}`);
		const line = last.find((m) => /reworded: 1 span \(/.test(m.text));
		assert.ok(line !== undefined, `the visibility line says reworded; texts: ${JSON.stringify(texts)}`);
	});

	it("refuses a span with a gap, naming it, and changes nothing", async () => {
		// Two closed exchanges with a text reply between: selecting the first and the last group leaves the
		// reply's group in between — a gap.
		await closedExchange();
		h.respond([
			fauxAssistantMessage([fauxToolCall(MARK_TOOL, { entries: [], discard: true })], { stopReason: "toolUse", timestamp: 3_000 }),
			fauxAssistantMessage([fauxText("ok again")], { stopReason: "stop", timestamp: 4_000 }),
		]);
		const second = await h.ask("more", context);
		assert.equal(second.status, "done");
		const entries = await entriesOf(h);
		const results = entries.filter((entry) => entry.kind === "pi.tool-result");
		assert.equal(results.length, 2, `two tool results; kinds: ${entries.map((e) => e.kind).join(", ")}`);
		h.respond([
			fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [results[0]!.id, results[1]!.id], summary: "both" })], { stopReason: "toolUse", timestamp: 5_000 }),
			fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 6_000 }),
		]);
		const third = await h.ask("even more", context);
		assert.equal(third.status, "done");
		assert.deepEqual([...h.errors], [], "no host errors");
		const answers = h.results().filter((r) => r.tool === REWORD_TOOL);
		const refusal = answers[answers.length - 1]!;
		assert.ok(!refusal.isError, `a refusal is a normal answer, not an error: ${refusal.text}`);
		assert.ok(refusal.text.startsWith("Reword refused: #"), refusal.text);
		assert.ok(refusal.text.includes("lies inside the span and is not in it"), refusal.text);
		const last = seen().at(-1)!;
		assert.ok(last.some((m) => m.text.startsWith("Discard set: 0 entries")), "nothing changed: the pairs are still in the request");
	});

	it("reverts: the groups return to the view", async () => {
		const resultId = await closedExchange();
		h.respond([
			fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], summary: "gone for now" })], { stopReason: "toolUse", timestamp: 3_000 }),
			fauxAssistantMessage([fauxToolCall(REWORD_TOOL, { entries: [resultId], revert: true })], { stopReason: "toolUse", timestamp: 4_000 }),
			fauxAssistantMessage([fauxText("done")], { stopReason: "stop", timestamp: 5_000 }),
		]);
		const second = await h.ask("again", context);
		assert.equal(second.status, "done");
		assert.deepEqual([...h.errors], [], "no host errors");
		const answers = h.results().filter((r) => r.tool === REWORD_TOOL);
		assert.equal(answers.length, 2);
		assert.ok(answers[1]!.text.startsWith("Reverted: #"), answers[1]!.text);
		const last = seen().at(-1)!;
		assert.ok(last.some((m) => m.text.startsWith("Discard set: 0 entries")), "the pair is back in the request");
		assert.ok(!last.some((m) => m.text.startsWith("[context-control] reworded:")), "no note is left");
	});

	it("drops the tool when the switch is off", async () => {
		const by = await owner(t, context);
		const thing = await t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const made = await makeThing(things, ContextToolsKind, { workspace: h.workspace, name: "Context control (reword off)", input: { disabled: ["reword"] }, by: { kind: "person", person: by.person } }, ctx);
			return made.thing;
		}, context);
		await h.held(thing, () => true, context);
		await (await h.harness(context)).ready(context);
		const names = await toolNames(h);
		assert.ok(!names.includes(REWORD_TOOL), `the reword tool is gone; tools: ${names.join(", ")}`);
		assert.ok(names.includes(MARK_TOOL), "the mark tool stays: only the reword switch is off");
	});
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test test/reword.harness.test.ts`
Expected: fails to load — `REWORD_TOOL` is not exported from `../tool-names.ts`.

- [ ] **Step 3: Implement**

- `tool-names.ts`: `export const REWORD_TOOL = "e4779__context_control__tools__reword";` with a comment in the
  file's style (behind the kind's version-6 switch `reword`).
- `worker.ts`:
  - The schemas: `const RewordArgs = obj({ entries: opt(arr(int())), from: opt(int({ min: 1 })), to: opt(int({ min: 1 })), summary: opt(str()), revert: opt(bool()) });`
    and `const Rewords = obj({ rewords: arr(obj({ entries: arr(int()), summary: str() })) });`
  - `rewordTool(store, layouts)` on `markTool`'s model: `defineTool({ name: REWORD_TOOL, direct: true, callers: ["model"], description: REWORD_DESCRIPTION, parameters: RewordArgs, structuredOutputSchema: Rewords, prepareArguments, replay: "safe", execute })`.
    `prepareArguments`: `const error = rewordArgsError(args); if (error !== undefined) throw new Error(error); return args;`.
    `execute`: `const before = store.rewords(api.conversationId);` —
    `revert === true`: `reverted = before.filter((r) => r.entries.some((e) => entries.includes(e))).map((r) => spanLabel(r.entries))`;
    `store.unreword(…, entries)`; `after = store.rewords(…)`; text `formatRevert(reverted, after, entries)`.
    Otherwise: no layout → `"Reword refused: no layout yet — the first request through the projection hook has not run."`;
    `resolveRewordSpan(layout, before, args)` → `!ok` → its `refused` as the text — a normal answer, not an error
    (`isError` stays false), with the structured output of the unchanged records. Else
    `store.reword(…, resolved.entries, summary.trim())`;
    `spanEstTokens = Σ resolved.groups' estTokens`; `noteEstTokens = estimateMessageTokens(buildRewordNote(resolved.entries.length, resolved.entries[0]!, resolved.entries.at(-1)!, summary.trim()))`;
    `expanded = resolved.groups.filter((group) => group.entries.length > 1).map((group) => ({ requested: group.entries.find((e) => entries.includes(e)) ?? group.entries[0]!, entries: group.entries }))`;
    text `formatReword({ entries: resolved.entries, groups: resolved.groups.length, spanEstTokens, noteEstTokens, expanded, unknown: resolved.unknown })`.
    Both branches return `{ output: [{ type: "text", text }], structuredOutput: { rewords: store.rewords(api.conversationId).map((r) => ({ entries: [...r.entries], summary: r.summary })) } }`.
  - Registration: after the `inspectTool` line, `...(off.includes("reword") ? [] : [rewordTool(marks, layouts)]),`.
  - `projectionBeforeRequest`: `const rewords = marks.rewords(conversationId);` and `projectMessages(request, scan.keyMap, marked, scan.entryKinds, rewords)`;
    the published count `result.refused !== undefined ? 0 : result.projected + (result.reworded?.entries ?? 0)`;
    `buildVisibilityLine(result.projected, projectedGroups, projectedEst, result.reworded)`.
  - `compactionGuard`: pass `rewords: marks.rewords(conversationId)` into `decideDecline`.
  - `inspectTool`: `formatInspect(layout, marked, args, marks.rewords(api.conversationId))`; `InspectGroupOut` gains
    `reworded: bool()` and each output group carries `reworded: rewordedSet.has(group.entries[0] ?? -1)`.
  - Update the header comments that list the tools and the hook's description.

- [ ] **Step 4: Run the whole package and the typecheck**

Run: `node --test test/reword.harness.test.ts && npx tsc -p . --noEmit && cd ../.. && npm test`
Expected: the new suite passes (5 tests); tsc prints nothing; the root `npm test` passes with no failures
and no skipped suite (p4 is linked here).

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/tool-names.ts packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/reword.harness.test.ts
git commit -m "feat(pi-roam-context-control): the reword tool, wired into the projection" -- packages/pi-roam-context-control/tool-names.ts packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/reword.harness.test.ts
```

---

### Task 9: The guidance and the README

**Files:**
- Modify: `packages/pi-roam-context-control/guidance.ts`
- Test: `packages/pi-roam-context-control/test/guidance.test.ts`
- Modify: `packages/pi-roam-context-control/README.md`

**Interfaces:**
- Consumes: `REWORD_TOOL` (Task 8).

- [ ] **Step 1: Write the failing test** (append to `test/guidance.test.ts`, mirroring how its tests call
  `pedagogyText` with tool-name lists)

```ts
it("the reword paragraph appears only while the tool is offered, and the act-now line names it", () => {
	const without = pedagogyText([CONTEXT_USAGE_TOOL, MARK_TOOL, PRUNE_TOOL])!;
	assert.ok(!without.includes("`reword`"), without);
	const with = pedagogyText([CONTEXT_USAGE_TOOL, MARK_TOOL, REWORD_TOOL, PRUNE_TOOL])!;
	assert.ok(with.includes("`reword`"), with);
	assert.ok(with.includes("mark dead zones now, reword settled stretches, prune at the next boundary"), with);
});
```

(import `REWORD_TOOL` from `../tool-names.ts`).

- [ ] **Step 2: Run it to see it fail**

Run: `node --test test/guidance.test.ts`
Expected: the second and third assertions fail (no reword paragraph, no act-now wording).

- [ ] **Step 3: Implement**

- `guidance.ts`: import `REWORD_TOOL`; `const hasReword = toolNames.includes(REWORD_TOOL);` keep
  `if (!hasUsage && !hasMark && !hasPrune)` as is; after the `mark` paragraph, while `hasReword`:
  `"- \`reword\`: replaces a contiguous span of whole groups — \`entries\` ids or \`from\`/\`to\` — with one note you write: the conclusion of a stretch of investigation in place of the stretch. The transcript stays intact and recallable. The answer says the span's weight and the note's by estimate; \`context_usage\` after the next reply gives the real numbers. Revert with \`revert: true\`."`
  The act-now line, while `hasReword` is offered (keep today's text otherwise):
  `"- When the usage line appears, act: mark dead zones now, reword settled stretches, prune at the next boundary. When in doubt, don't cut; when you need lost ground, search the transcript for it — it is intact."`
- `README.md`: a section `## The reword tool` after `## Marks and projection`, and inside it a subsection
  `### mark, reword or prune — when which` (the spec's "Goals" names this tail). The prose follows the spec:
  what the tool does, the addressing, the refusals, the revert, the note's text, the switch, and the three
  tools' division — mark drops dead zones as they form; reword replaces a settled stretch with its
  conclusion; prune hands over at a task boundary. In `## The switches`, add the `reword` row.

- [ ] **Step 4: Run the file, the lint, and the typecheck**

Run: `node --test test/guidance.test.ts && npx tsc -p . --noEmit && cd ../.. && npm run lint:skills`
Expected: all pass; tsc prints nothing; the lint prints nothing bad (it does not read this package; it is the
repository's habit before a commit).

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/guidance.ts packages/pi-roam-context-control/test/guidance.test.ts packages/pi-roam-context-control/README.md
git commit -m "docs(pi-roam-context-control): teach and document reword" -- packages/pi-roam-context-control/guidance.ts packages/pi-roam-context-control/test/guidance.test.ts packages/pi-roam-context-control/README.md
```

---

## Self-review notes (for the executor: read once, before Task 1)

- Spec coverage: addressing (Task 4), the note (2), the projection (3), the store (1), the guard (6), the
  visibility line (2, 8), the answer (4, 8), inspect (5, 8), the switch (7), the guidance and the README (9).
- Names to keep identical across tasks: `Reword`, `RewordedView`, `REWORD_NOTE_TIMESTAMP`,
  `REWORD_SUMMARY_MAX_CHARS`, `REWORD_TOOL`, `REWORD_DESCRIPTION`, `buildRewordNote`, `buildVisibilityLine`,
  `spanLabel`, `spanGroupsOf`, `rewordedEntries`, `resolveRewordSpan`, `formatReword`, `formatRevert`,
  `rewordArgsError`, `rewordTool`, `CONTEXT_TOOLS_SWITCHES_V5`, `ContextToolsKindV6`.
- If a test in an earlier suite fails after a change, the change is wrong, not the test: the existing suites
  are the contract of what stays.
