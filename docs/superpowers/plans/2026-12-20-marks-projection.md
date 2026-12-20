# Marks + Projection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent mark conversation entries discard/keep; a `beforeRequest` hook projects the marked entries out of the model request, tail-appends a visibility line, and leaves the transcript intact and recallable.

**Architecture:** Plugin-only increment in `packages/pi-roam-context-control`: a marks store in worker-facet memory keyed by entry id; a marking tool on the existing `e4779.context-control.tools` kind (one new switch); a pure projection function working on structural keys (role + timestamp) with whole-group drops and hard guards; a `beforeRequest` hook (projection handler before the meter handler) that clears marks on reset/handoff; the visibility line tail-appended by the same hook, counted from fact.

**Tech Stack:** TypeScript; p4 plugin API (agent tools kind, `defineTool`, worker hooks); node test runner with `@earendil-works/p4/v1/testing/register`.

**Spec:** `docs/superpowers/specs/2026-12-20-marks-projection-design.md` (operator-approved 2026-12-20)

## Global Constraints

- Plugin-only change; `@earendil-works/p4` stays a peer dependency; no core changes.
- Build and test against the installed release folder; test command:
  `node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test "test/*.test.ts"`
- Commits: Conventional Commits, English subject ≤72 chars, WHY in body. Public repo: no machine names, profile paths or addresses in files or commit messages.
- Do not push; do not bump `version` (release is an operator decision).
- Fail open everywhere: stale or missing keys ignored; a malformed range is refused whole with a model-visible diagnostic, never partially applied.
- Marks are cleared when the conversation resets or hands off.

## Review Focus

- Inside a run, old closed groups must be projectable while the trailing group and the last user message stay: the spec's guards are about boundaries, not about "everything after the last user message". → pinned by the group-boundary unit tests in Task 2.
- System messages and assistant messages carrying `toolsAdded`/`toolsRemoved` are never projected. → pinned by unit tests in Task 2.
- The projected list must end in a user or toolResult message; the prepare-phase tail check sees the unprojected list, so the hook guarantees it. → pinned by unit tests in Task 2 and a harness test in Task 3.
- Stale marks (edits replaced the messages, entry fell out of the log) are ignored, not fatal. → pinned by unit tests in Task 2.
- Reset or handoff clears the marks so the new context starts clean. → pinned by a harness test in Task 3.
- The visibility line is tail-appended (not a section), absent when nothing is projected, and its count comes from the messages actually projected. → pinned by harness tests in Task 3.
- The projection handler runs before the meter handler, so both lines coexist in one list. → pinned by a harness test in Task 3.

---

### Task 1: Marks store and marking tool

**Files:**
- Create: `packages/pi-roam-context-control/marks.ts`
- Modify: `packages/pi-roam-context-control/contract.ts`, `server.ts`, `worker.ts`, `plugin.json`
- Test: `packages/pi-roam-context-control/test/marks.test.ts`
- Test: `packages/pi-roam-context-control/test/mark.harness.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `MarksStore` with `mark(conversationId: ConversationId, entryIds: readonly number[]): void`, `unmark(conversationId, entryIds): void`, `clear(conversationId): void`, `snapshot(conversationId): ReadonlySet<number>`; the marking tool `e4779__context_control__tools__mark` with parameters `{ entries: number[], discard: boolean }` and a `mark` switch beside `prune` and `manage`.

- [ ] **Step 1: Write the failing unit test**

```ts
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test test/marks.test.ts`
Expected: FAIL, `createMarksStore` not defined.

- [ ] **Step 3: Implement `createMarksStore()` in `marks.ts`**

A `Map<ConversationId, Set<number>>`; per-conversation sets created on first use; no persistence (facet memory by design).

- [ ] **Step 4: Run the unit test to verify it passes**

Expected: PASS.

- [ ] **Step 5: Write the failing harness tests**

`test/mark.harness.test.ts`: the tool is in the agent's tools by default; with a nearer kind value `disabled: ["mark"]` the tool is absent; a faux call `e4779__context_control__tools__mark { entries: [7], discard: true }` answers and `snapshot` holds 7 for the conversation.

- [ ] **Step 6: Run them to verify they fail**, then wire the tool on the existing kind: add `mark` to the switches in `contract.ts`, serve it in `server.ts`, define the tool in `worker.ts` (same pattern as `prune`), update the `plugin.json` description.

- [ ] **Step 7: Run the harness tests to verify they pass**

- [ ] **Step 8: Commit**

```bash
git add -- packages/pi-roam-context-control
git commit -m "feat(pi-roam-context-control): marks store and marking tool" -- packages/pi-roam-context-control
```

---

### Task 2: Projection function (pure)

**Files:**
- Create: `packages/pi-roam-context-control/projection.ts`
- Test: `packages/pi-roam-context-control/test/projection.test.ts`

**Interfaces:**
- Consumes: entry records shaped `{ id: number; kind: string; model: readonly Message[] }` (from `api.entries()`), marks as `ReadonlySet<number>`.
- Produces: `buildKeyMap(entries): Map<string, number>` with key `` `${role}:${timestamp}` `` per message; `projectMessages(request: { messages: readonly Message[] }, keyMap: ReadonlyMap<string, number>, marks: ReadonlySet<number>): { messages: readonly Message[]; projected: number; refused?: string }`.

- [ ] **Step 1: Write the failing unit test for whole-group drops inside a run**

Messages: `[user U, assistant A1(calls c1), toolResult r1, assistant A2(text), user U2, assistant A3(calls c2), toolResult r3]` with marks on entry A1's messages; assert the result drops exactly `A1, r1`, keeps the trailing group `A3, r3`, keeps `U2`, and `projected === 2`.

- [ ] **Step 2: Run it to verify it fails**, then implement group detection: a group is `{assistant with toolCalls} + its toolResults`, `{assistant text-only}` or `{single user message}`; a mark drops every message whose key belongs to a marked entry, and only whole groups.

- [ ] **Step 3: Run the test to verify it passes**

- [ ] **Step 4: Write the failing unit tests for the guards**

One test per guard, each asserting the guard's messages survive a mark on them: head-marker entry (`kind: "pi.compaction"`), reset note (`kind: "pi.reset"`), every system message, the last user message, the trailing group, assistant messages with `toolsAdded` or `toolsRemoved`; plus: a stale key (marked entry absent from the key map) is ignored; a mark that would cut mid-group or leave the list ending in an assistant message is refused whole with `refused` set and `messages` unchanged.

- [ ] **Step 5: Run them to verify they fail**, then implement the guards in `projection.ts`: protected message set first (by entry kind, role, position, content flags), then group drops, then the tail guarantee (if the projected list would not end in user or toolResult, refuse whole).

- [ ] **Step 6: Run the tests to verify they pass**, then commit

```bash
git add -- packages/pi-roam-context-control
git commit -m "feat(pi-roam-context-control): whole-group projection function with guards" -- packages/pi-roam-context-control
```

---

### Task 3: Hook wiring, reset clearing, visibility line

**Files:**
- Modify: `packages/pi-roam-context-control/worker.ts`
- Create: `packages/pi-roam-context-control/visibility.ts`
- Test: `packages/pi-roam-context-control/test/projection.harness.test.ts`

**Interfaces:**
- Consumes: `MarksStore` (Task 1), `buildKeyMap` + `projectMessages` (Task 2), the meter handler in `meter.ts`.
- Produces: one `beforeRequest` handler registered before the meter handler in the same extension, returning the projected messages with the visibility line tail-appended; `buildVisibilityLine(projected: number): string | undefined`.

- [ ] **Step 1: Write the failing harness test for projection in a live request**

Install a spy plugin after this one whose `beforeRequest` records `request.messages`; faux-call the mark tool on a known entry; ask again; assert the spy's last request lacks the marked messages, carries a line matching `/projected: \d+ entries out of the request/`, and still carries the meter line after it.

- [ ] **Step 2: Run it to verify it fails**, then implement: the projection handler resolves the key map from `api.entries()` with a tail cache, projects, clears marks when the view head changed since the last request (reset/handoff), and appends `buildVisibilityLine` only when `projected > 0`; the refusal case keeps the list unchanged and records a model-visible diagnostic through `api.diagnostic`.

- [ ] **Step 3: Run the test to verify it passes**

- [ ] **Step 4: Write the failing harness tests for reset clearing and empty projection**

After a faux built-in handoff call, the next request carries the full context again (marks cleared); with no marks the spy's request carries no visibility line and equals the unprojected list.

- [ ] **Step 5: Run them to verify they fail**, then finish the handler; run all package tests; commit

```bash
git add -- packages/pi-roam-context-control
git commit -m "feat(pi-roam-context-control): projection hook with reset clearing and visibility line" -- packages/pi-roam-context-control
```

---

### Task 4: Documentation and gates

**Files:**
- Modify: `packages/pi-roam-context-control/README.md`
- Test: whole package suite

- [ ] **Step 1: Extend the README** with a "Marks and projection" section: what marks do, the guards, fail-open on restart, stale marks, the threshold-disagreement note (projection does not defer threshold compaction), and that recall still sees projected entries.
- [ ] **Step 2: Run the gates** — package tests, `tsc -p .`, `biome check`, `pi-roam plugin check .` — all clean (known warnings accepted).
- [ ] **Step 3: Commit**

```bash
git add -- packages/pi-roam-context-control
git commit -m "docs(pi-roam-context-control): marks and projection section" -- packages/pi-roam-context-control
```