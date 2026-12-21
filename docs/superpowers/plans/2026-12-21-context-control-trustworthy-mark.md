# Context control: the trustworthy mark — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Sequencing (read first).** This plan sits on top of the marks-projection and compaction-door increments
> (`packages/pi-roam-context-control/` at HEAD: kind version 4, `ContextToolsKind` = v4). Every "v5" below means
> "the version after the head you find in `contract.ts`"; if the head has moved, evolve **that** and adjust the
> `accepts` table in `server.ts` the same way the previous versions did.

**Goal:** make the model's own curation trustworthy — it sees the weight of what it addresses (`inspect`),
marks whole groups with the yield reported (`mark`), is told when its window restarted, and a threshold
compaction is declined once when the marks made since the measured reply would bring the context a whole
background zone below the background threshold.

**Architecture:** the projection hook already scans entries and builds a structural key map; it now also builds
a per-request **layout** of message groups with estimated weights and protection reasons, from the exact list
the provider gets. A pure `layout.ts` turns a message list plus key map plus entry kinds into that layout; a
pure `estimate.ts` carries Durable's own estimation rule; `marks.ts` gains per-entry stamps and a version
counter; the meter publishes the reading at `afterResponse` too (the tools cannot read entries, so a tool call
in the next round must not read the previous request's numbers); a pure `compaction-guard.ts` decides the one
decline; the kind gains the `inspect` switch (v5) and the worker gains the tool and the `beforeCompact` hook.

**Tech Stack:** TypeScript; p4 plugin API (thing kinds and `evolve`, `serveToolSwitches`/the hand-written
`thingServer`, `defineFacet`, `hook(GenerationTask)`, `hook(CompactionTask)`, `afterResponse`); node test
runner with `@earendil-works/p4/v1/testing/register`; the skip-when-p4-unlinked pattern for harness tests.

**Spec:** `docs/superpowers/specs/2026-12-21-context-control-trustworthy-mark-design.md` (operator-approved
2026-12-21, after a builder check)

## Global Constraints

- Plugin-only change; `@earendil-works/p4` stays an optional peer dependency; no core changes.
- Test command (package suite), verbatim:
  `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test "test/*.test.ts"`
  A single file: the same command with `--test test/<file>.test.ts` instead of the glob.
- Commits: Conventional Commits, English subject ≤ 72 chars, WHY in the body; commit only the task's listed
  paths (`git add -- <paths> && git commit -m "..." -- <paths>`). Public repo: no machine names, profile
  paths, addresses or proxies in files or messages. No version bump in `package.json`/`plugin.json`, no push,
  no publish.
- Numbers are the spec's, verbatim: estimate rule 3.5 chars/token (image part 4800 chars); preview cut 80
  chars; default `top` 10, max 50; range truncation 60 lines; decline slack `2 * backgroundTokens`; Durable
  fallbacks `reserveTokens 16384`, `backgroundTokens 32768`; the guard's basis `totalTokens ||
  tokens + output`.
- Unit tests (`*.test.ts` without `harness`) stay p4-free at runtime, as `test/projection.test.ts`'s are; the
  new pure modules (`estimate.ts`, `layout.ts`, `compaction-guard.ts`, the inspect answer formatting) carry no
  runtime import of p4. Harness suites keep the skip-when-p4-unlinked pattern of `test/meter.harness.test.ts`.
- `projectMessages`'s behaviour does not change: its existing tests stay the arbiter; only the protection
  predicate is extracted, with the same rules and the same order of checks.

## What the builder must NOT do

- **No change to the projection's guards, its whole-group semantics or its refusals.** `projectMessages`
  keeps returning the same lists and the same refusal texts for the same inputs; `test/projection.test.ts`
  is untouched and must stay green at every commit.
- **No change to the usage line's basis or wording** (`input + cacheRead + cacheWrite`, the current text).
  The guard's basis is an extra field of the reading, not a change of the line.
- **No decline for `reason: "manual"` or `"overflow"`, ever.** No decline twice for the same mark-set
  version. No decline without a reading, without new marks, or with fewer marks than one whole group.
- **No new p4 runtime import in the pure modules**, and no `@earendil-works/pi-ai` dependency: `estimate.ts`
  re-states Durable's rule with a comment naming its source (`pi-ai/dist/utils/estimate.js`).
- **No reword, no durable marks store, no page UI, no `pi__context__tools` change** — the spec names them as
  future work.
- **No `pi.json` seeding, no Settings change beyond the kind's new switch**, which seeds default-on like the
  others.
- **No `console.log` of model content** and no transcript writes from this plugin: every line this increment
  appends rides the request only.

## Review Focus

1. **The decline's arithmetic against the harness's own estimate.** A decline is safe only if what the guard
   calls "room" is what `thresholdCompaction` will compute next prepare. The harness test must compare the
   guard's decline decision with the same numbers `estimateContext` would see (pinned by the guard test with
   the exact fixture values below).
2. **Hook-order independence.** The background compaction and the generation's request hooks have no relative
   order. The guard reads only state published by `afterResponse` (before the model can mark again), so the
   decision must not change when the marks store moves between the two hooks: pinned by a guard test that
   moves the store after the reading is taken.
3. **The restart flag's lifetime.** `undefined` publications (no reply after the head marker) must not clear
   it; only a defined reading does. Pinned by a harness sequence: restart → `context_usage` says "restarted"
   → reply → `context_usage` says numbers.
4. **Whole-group expansion vs. the existing refusal.** A mark that expands to a group the key map does not
   resolve (stale) must still refuse the same way as today, not silently project nothing and claim a yield.
5. **Stamps survive `clear()` and `unmark`.** A re-mark after a clear gets a new, larger stamp; a version
   counter monotone per conversation. Pinned in the store's unit tests.

## File Structure

- Create `estimate.ts` — Durable's estimation rule as a pure function (`estimateMessageTokens`).
- Create `layout.ts` — the group layout over a message list (`buildLayout`, `layoutSummary`, `formatInspect`,
  `formatMark`, `expandToGroups`), pure.
- Create `compaction-guard.ts` — the pure decline decision (`decideDecline`) and its constants.
- Create `test/estimate.test.ts`, `test/layout.test.ts`, `test/compaction-guard.test.ts`,
  `test/inspect.harness.test.ts`, `test/mark-groups.harness.test.ts`, `test/restart.harness.test.ts`,
  `test/guard.harness.test.ts`.
- Modify `projection.ts` — extract `protectedIndices` (same rules); `projectMessages` uses it.
- Modify `marks.ts` — stamps, version counter, the new answer format function, the updated description.
- Modify `meter.ts` — `MeterReading` grows `output`, `totalTokens`, `stamp`; `UsageState` grows `restarted`;
  the meter publishes at `afterResponse` too; `formatUsageAnswer`'s restarted branch.
- Modify `guidance.ts` — `formatUsageAnswer` takes `restarted`; the pedagogy's inspect paragraph and mark loop.
- Modify `tool-names.ts` — `INSPECT_TOOL`.
- Modify `contract.ts` — kind v5 with the `inspect` switch.
- Modify `server.ts` — the switch list and the `accepts` mapping for v4 holders.
- Modify `worker.ts` — the layout in the facet, the projection hook's new duties, `inspectTool`, the meter's
  `afterResponse` handler, `beforeCompact` guard, the tool list and switches.
- Modify `visibility.ts` — the line with groups, entries and weight.
- Modify `README.md`, `plugin.json` description.

---

### Task 1: the estimation rule and the protected predicate

**Files:**
- Create: `estimate.ts`
- Modify: `projection.ts`
- Test: `test/estimate.test.ts`
- Test: `test/projection.test.ts` (untouched; must stay green)

**Interfaces:**
- Consumes: nothing (pure).
- Produces: `estimateMessageTokens(message: Message): number` in `estimate.ts`;
  `protectedIndices(messages: readonly Message[], groups: readonly { start: number; end: number }[], keyMap: ReadonlyMap<string, number>, entryKinds?: ReadonlyMap<number, string>): Map<number, string>` in
  `projection.ts` (reason per index; `Group` stays internal but the function takes the partition `projectMessages`
  already builds — export a `partitionGroups(messages): readonly { start: number; end: number }[]` alongside it).
  Task 3 uses both.

- [ ] **Step 1: Write the failing test** `test/estimate.test.ts` (p4-free; fixtures as `test/projection.test.ts` builds them, with the `NO_USAGE` shape):
  - `it("estimates text at 3.5 characters per token")`: a text assistant message with `text` of exactly 70 chars
    → `20` (`Math.ceil(70 / 3.5)`); 71 chars → `21`.
  - `it("counts thinking and tool-call arguments")`: an assistant with thinking 35 chars and one toolCall whose
    `name` is 4 chars and `arguments` `{}` (JSON `"{}"` = 2 chars) → `ceil((35 + 4 + 2) / 3.5)`.
  - `it("counts an image part as 4800 characters")`: a user message with one image content part (`mimeType:
    "image/png"`, `data: ""`) → `ceil(4800 / 3.5)`; a text part adds its own length.
  - `it("counts tool results by their text")`: a toolResult with text of 140 chars → `40`.
  - `it("counts a system message's text and tool sets")`: a system message with `content` text of 70 chars and
    `toolsAdded` of one tool `{ name: "ab" }` → compare against the same computation the fixture states inline
    (write the expected number out in the test, do not call the function).
  - `it("is the rule pi-ai's estimateMessageTokens states")`: a comment-only check is not a test; instead pin
    one value against the installed runtime in the harness-free way the package already does for p4: `import`
    `estimateMessageTokens` from `@earendil-works/pi-ai/utils/estimate` inside the test file (this test file may
    import p4's re-export at runtime — it is not one of the clean-checkout unit tests; keep the other cases in a
    second file if you prefer — but the value must be equal for three fixtures: the 70-char text, the image part,
    the tool result). If the re-export is not reachable, skip this case with a printed reason and say so in the
    report.
- [ ] **Step 2: Run it** — `node … --test test/estimate.test.ts`; expect FAIL (module not found).
- [ ] **Step 3: Implement `estimate.ts`**: `estimateMessageTokens(message: Message): number` copying the rule of
  `pi-ai/dist/utils/estimate.js` (3.5 chars/token; image part 4800; assistant counts text, thinking and
  `name + JSON.stringify(arguments)`; system counts text and toolsAdded/toolsRemoved names). No p4 import.
- [ ] **Step 4: Extract `protectedIndices` + `partitionGroups` in `projection.ts`** — move the existing loop
  verbatim into the exported functions; the reason strings are exactly the four the projection names today
  (`"system message"`, `"tool-set signal"`, `"last user message"`, `"trailing group"`) plus
  `"context restart"` for the kind guard; `projectMessages` calls them and must behave identically. Run
  `test/projection.test.ts` — all green, no assertion changed.
- [ ] **Step 5: Run the whole suite**, `tsc`, `biome check`, then commit `estimate.ts projection.ts test/estimate.test.ts`:
  `feat(pi-roam-context-control): estimation rule and shared protection predicate` (body: WHY — the layout
  needs Durable's own weights and the same protection predicate `inspect` and the projection must agree on).

---

### Task 2: the layout

**Files:**
- Create: `layout.ts`
- Test: `test/layout.test.ts`

**Interfaces:**
- Consumes: Task 1's `estimateMessageTokens`, `protectedIndices`, `partitionGroups`; `buildKeyMap`,
  `messageKey` from `projection.ts`; `MeterReading` type from `meter.ts` (type-only).
- Produces, in `layout.ts`:
  - `interface GroupView { entries: number[]; roles: "user" | "assistant" | "assistant+results" | "system"; estTokens: number; preview: string; toolNames?: readonly string[]; protected?: string }`
  - `interface Layout { asOf: number | undefined; groups: readonly GroupView[]; measured: MeterReading }`
  - `buildLayout(messages: readonly Message[], keyMap: ReadonlyMap<string, number>, entryKinds: ReadonlyMap<number, string> | undefined, measured: MeterReading): Layout`
  - `layoutSummary(layout: Layout, marked: ReadonlySet<number>): { groups: number; estTokens: number; markedGroups: number; markedEstTokens: number; markedEntries: number }`
  - `expandToGroups(layout: Layout, ids: readonly number[]): { known: number[]; unknown: number[]; protected: { entry: number; reason: string }[] }`
  - `formatInspect(layout: Layout, marked: ReadonlySet<number>, args: { from?: number; to?: number; top?: number }): { text: string; groups: GroupView[]; discardEstTokens: number }`
  - `formatMark(marked: readonly number[], markedGroups: number, markedEstTokens: number, expanded: { known: number[]; unknown: number[]; protected: { entry: number; reason: string }[] }): string`
  - `const DEFAULT_TOP = 10; const MAX_TOP = 50; const MAX_RANGE_LINES = 60; const PREVIEW_CHARS = 80;`

- [ ] **Step 1: Write the failing tests** `test/layout.test.ts` over a hand-built fixture list of 6 groups (user,
  assistant+results, text assistant, system, user, assistant+results) with timestamps and a key map built from
  three fake entries (`buildKeyMap` over `{ id, kind, model }`):
  - `it("partitions the list into groups with entry ids and weights")`: the group at entry 2 (assistant + its
    result) reports `entries: [2]`, `roles: "assistant+results"`, `estTokens` equal to the sum stated inline in
    the test; `asOf` is the newest resolved entry id; a system group has `protected: "system message"`.
  - `it("previews the first text of a group, collapsed and cut")`: the preview of the assistant group is the
    first text part, whitespace collapsed, ending with `…` when cut at 80 chars; a group whose first message is a
    toolResult previews its text too.
  - `it("lists the tool names of an assistant+results group")`: `toolNames: ["read", "bash"]` in call order.
  - `it("marks groups protected by the shared predicate")`: the trailing group and the last user message carry
    their reasons; a group whose entry kind is `pi.compaction` carries `"context restart"`.
  - `it("summarises the marked groups by weight")`: `layoutSummary` counts groups and entries whose ids are all
    in the marked set, summing their `estTokens`; a group half-marked is not counted.
  - `it("expands ids to groups and reports unknown and protected")`: `expandToGroups` on id 2 returns the group's
    ids; on id 99 `unknown: [99]`; on a protected group's id, `protected: [{ entry, reason }]` and the group is
    not in `known`.
  - `it("formats inspect with the heaviest groups by default and a range on request")`: no args → the 10 heaviest
    ascending by position, first line names `asOf`, group count, estimated total and the measured line, second
    line the discard-set summary; `{ from: 3, to: 4 }` → those groups ascending, never more than 60 lines with a
    truncation line; `top` above 50 is refused (the tool's `prepareArguments` does that — here just assert the
    formatter takes what it is given).
  - `it("formats the mark answer with the yield and the ignored protected")`: the exact strings of the spec's
    two answer examples, with the fixture's numbers.
- [ ] **Step 2: Run** — expect FAIL (module not found).
- [ ] **Step 3: Implement `layout.ts`** — the types above; `buildLayout` partitions via `partitionGroups`,
  resolves each message to its entry through `keyMap` (a group's `entries` are the distinct resolved ids
  ascending; unresolved messages contribute nothing to `entries` but do count in `estTokens`), weights via
  Task 1, protection via `protectedIndices` (a group is protected with the reason of its first protected
  message), preview from the first text content part found in the group. `formatInspect` and `formatMark`
  produce the spec's shapes; `fmt` from `fmt.ts` for the `k` shorthand.
- [ ] **Step 4: Run** — PASS; whole suite green; `tsc`; `biome check`; commit `layout.ts test/layout.test.ts`:
  `feat(pi-roam-context-control): the group layout with weights` (body: WHY — the tools and the guard address
  and value groups the provider actually receives).

---

### Task 3: the marks store gains stamps, a version, and the new answers

**Files:**
- Modify: `marks.ts`
- Test: `test/marks.test.ts` (extend)

**Interfaces:**
- Consumes: nothing new from p4.
- Produces: `MarksStore` grows `version(conversationId): number` (monotone per conversation, starts 0, bumps on
  every mark/unmark/clear that changes anything) and `stamps(conversationId): ReadonlyMap<number, number>`
  (entry id → version at which it was added; re-adding after an unmark gets the new version); `clear` resets
  both; existing methods keep their signatures. `formatMark(marked, groups, estTokens, expanded)` is Task 2's;
  `formatUnmarked(marked: readonly number[]): string` answers the unmark as today's `formatMarked`.
  `MARK_DESCRIPTION` is rewritten for whole-group marking (see the spec's mark section); `context-control`'s
  pedagogy (Task 6) consumes the tool name `INSPECT_TOOL` from `tool-names.ts`.

- [ ] **Step 1: Extend `test/marks.test.ts`** — keep every existing test; add:
  - `it("bumps the version on every change and not on a no-op")`: mark [3] → version 1; mark [3] again → still
    1; unmark [3] → 2; clear → 3; clear again → 3.
  - `it("stamps a mark with the version it was added at")`: mark [4] at version 1 → `stamps.get(4) === 1`;
    unmark 4, re-mark → `stamps.get(4) === 2`; after `clear` → `stamps.size === 0` and version keeps growing.
  - `it("answers an unmark as the set it left")`: `formatUnmarked([2, 1])` lists sorted ids and the same trailing
    clause as today's `formatMarked` (the string is pinned verbatim in the test).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** in `marks.ts`: the map of per-conversation `{ marks: Map<number, number>, version: number }`
  replacing the set; the three new methods; `snapshot` still returns the ids as a `Set`; rewrite `MARK_DESCRIPTION`
  per the spec ("…`discard: true` marks whole groups: any entry id of a group marks the group; the answer says what
  the marks are worth by estimate; `context_usage` after your next reply gives the real numbers; …"). Remove
  `formatMarked` (Task 5's worker uses `formatMark`/`formatUnmarked`) or keep it as an alias only if a test still
  imports it — then update that test.
- [ ] **Step 4: Run** — PASS; whole suite green; `tsc`; `biome`; commit:
  `feat(pi-roam-context-control): mark stamps and a version counter` (body: WHY — the compaction guard compares
  the marks of a request with the reading of the reply it produced, and only versions are race-free).

---

### Task 4: the reading carries its stamp and output; the meter publishes at `afterResponse`

**Files:**
- Modify: `meter.ts`, `guidance.ts`, `test/meter.test.ts`, `test/guidance.test.ts`

**Interfaces:**
- Consumes: Task 3's `MarksStore.version`.
- Produces: `MeterReading = { tokens, contextWindow, output: number, totalTokens: number | undefined, stamp: number } | undefined`
  (`tokens` stays `input + cacheRead + cacheWrite`; `stamp` the marks version published with it). `UsageState`
  grows `restarted: Set<ConversationKey>` and `stamps: Map<ConversationKey, { request: number; reply: number }>`
  (the two slots the worker shifts; the meter only reads). `latestReading(api, context)` gains an optional
  `stamp: number` argument and fills `output`/`totalTokens` from the reply's usage. New
  `publishReplyReading(usage, conversationId, message: AssistantMessage, stamp: number): void` — called by the
  worker's `afterResponse`; publishes only when the message is an assistant with `usage` whose total is > 0, and
  clears `restarted` for the conversation when it does. `formatUsageAnswer` gains `restarted: boolean` and answers
  `usage unknown (the context restarted since the last reading); …` when the reading is undefined and the flag is
  set.

- [ ] **Step 1: Extend `test/meter.test.ts`** — keep every existing test (the reading shape changes: fixtures
  gain the new fields; assertions on `tokens` and the line's text stay); add:
  - `it("publishes a reply reading and clears the restart flag")`: `createUsageState()`; mark the conversation
    restarted; call `publishReplyReading` with an assistant message whose usage is `{ input: 100, output: 50,
    cacheRead: 200, cacheWrite: 10, totalTokens: 360 }` and stamp 7 → reading `{ tokens: 310, output: 50,
    totalTokens: 360, stamp: 7, contextWindow: 1000 }`; `restarted` empty.
  - `it("ignores a reply without usage and leaves the restart flag")`: zero-usage message → nothing published,
    flag stays.
  - `it("answers usage unknown with the restart wording while the flag is set")`: `formatUsageAnswer` with
    `tokens: undefined, restarted: true` → the exact string; with `restarted: false` → today's unknown wording.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** as above in `meter.ts`/`guidance.ts`. `latestReading` keeps its scan and its
  guards (`tokens <= 0 || contextWindow <= 0 → undefined`); the stamp is the argument, not looked up.
- [ ] **Step 4: Run** — PASS; whole suite; `tsc`; `biome`; commit:
  `feat(pi-roam-context-control): publish the reply reading with its mark stamp` (body: WHY — tools cannot read
  entries, so a `context_usage` call in the round after a reply must read that reply, and the guard compares
  stamps, not hook order).

---

### Task 5: the kind's v5 switch `inspect` and the `inspect` tool

**Files:**
- Modify: `tool-names.ts`, `contract.ts`, `server.ts`, `worker.ts`
- Test: `test/threshold.test.ts` (extend — it is the kind-server suite), `test/inspect.harness.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's `protectedIndices`/`partitionGroups`; `buildKeyMap`, `messageKey` from `projection.ts`;
  `estimateMessageTokens` from Task 2's `estimate.ts` — the layout itself is Task 6's; this task builds the
  tool over a small `layoutOf(messages, keyMap, entryKinds)` helper it defines in `worker.ts`, and Task 6
  replaces that helper's body with the facet's published layout (the helper's signature is the same).
- Produces: `CONTEXT_TOOLS_SWITCHES = ["prune", "mark", "inspect"]`; kind v5 (`ContextToolsKindV5` exported;
  `ContextToolsKind` = v5) adding the switch; `server.ts`'s `accepts` maps v4 holders (their `disabled` list
  has no `inspect`, and a v4 holder's `Use` read gives no `inspect`); the worker's `Use` type gains
  `inspect?: never` (nothing — the switch is in `disabled` only); `inspectTool({ layouts, marks })` in
  `worker.ts` with `parameters = obj({ from: opt(int({ min: 1 })), to: opt(int({ min: 1 })), top: opt(int({ min: 1, max: 50 })) })`,
  `prepareArguments` refusing non-objects and `from > to`, `structuredOutputSchema` per the spec's inspect
  output, `replay: "safe"`, `direct: true`, `callers: ["model"]`, behind `guarded()` and the new switch.

- [ ] **Step 1: Extend `test/threshold.test.ts`** — keep every test; add:
  - `it("a v5 thing defaults the inspect switch on and can switch it off")`: make with `{ disabled: [] }` →
    `disabled` empty; `switchTool("inspect", false)` → `["inspect"]`; the `read` tick gives it.
  - `it("a v4 holder reads and is answered the switches it knows")`: a thing whose value is v4-shaped (write it
    through the v4 contract's input) reads `disabled` and `switchTool` for `prune`/`mark` only; `switchTool("inspect", …)`
    on it is refused or ignored per the `accepts` table's answer (assert what the framework gives; if it throws,
    assert the throw message).
  - `it("a thing made before v5 reads no inspect in its disabled list")`: default seed → `disabled` empty and
    `meterThreshold` default.
- [ ] **Step 2: Run** — FAIL (unknown switch `inspect`).
- [ ] **Step 3: Implement** the kind and server changes following the v3 and v4 patterns exactly
  (`addState`/`changeTick` vs `state`/`method` — tsc is the arbiter, as the previous increments' reports said);
  add `INSPECT_TOOL` to `tool-names.ts`; add `inspectTool` in `worker.ts` with the `layoutOf` helper above
  (scan through the facet's existing `scans` map, `api.entries()` pages, build the key map, call the helper);
  Task 6 swaps the helper for the published layout without changing `inspectTool`'s signature.
- [ ] **Step 4: Write `test/inspect.harness.test.ts`** (skip-when-p4-unlinked; the spy plugin pattern of
  `test/projection.harness.test.ts`): a faux conversation whose entries are a heavy assistant+result group, a
  light one, a protected trailing group; a call of `inspect` with no args returns the heaviest first with its
  estimate and the `asOf` line; a call with `{ from, to }` returns the range; a call after `mark` of the heavy
  group shows it `[marked]`; with the `inspect` switch off the tool is not offered (a nearer thing with
  `disabled: ["inspect"]`); malformed args (`{ top: 0 }`, `{ from: 3, to: 1 }`) are refused with the tool's
  message.
- [ ] **Step 5: Run** — PASS; whole suite; `tsc`; `biome`; commit `tool-names.ts contract.ts server.ts worker.ts test/threshold.test.ts test/inspect.harness.test.ts`:
  `feat(pi-roam-context-control): the inspect tool and its switch` (body: WHY — search indexes prose only and
  the model needs the weights of what it addresses).

---

### Task 6: the worker's layout, the mark yield, the restart line, the guard

**Files:**
- Modify: `worker.ts`, `visibility.ts`
- Test: `test/mark-groups.harness.test.ts`, `test/restart.harness.test.ts`, `test/guard.harness.test.ts` (new)

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces: the facet's `layouts: Map<ConversationId, Layout>`; `layoutOf` in `worker.ts` becomes the facet's
  published layout (Task 5's helper body is replaced; `inspectTool` unchanged); the projection hook's duties
  (layout, stamps shift, restart line); `markTool`'s new answer; the meter extension's `afterResponse`
  handler; the `CompactionTask` hook. `UsageState`'s `stamps` slots are shifted by the projection hook: before
  projecting, `stamps.set(id, { request: store.version(id), reply: prev.request })`; `afterResponse` publishes
  with `reply` and sets `reply = request` for the next round.

- [ ] **Step 1: Write `test/mark-groups.harness.test.ts`** — keep the existing `mark.harness.test.ts` green;
  new file: mark one id of an assistant+result pair → the answer lists the group's ids expanded, the estimate,
  and the next request's spy sees both messages gone and the visibility line with groups and weight; mark a
  protected group's id → the answer names it ignored with the reason and the next request is unchanged; mark an
  id newer than the layout → recorded, reported unknown, projection unchanged (fail open); unmark → exact.
- [ ] **Step 2: Write `test/restart.harness.test.ts`**: after a faux `pi.compaction` entry lands (the harness's
  compaction path or a committed entry with `head`), the next request carries the restart line tail-appended and
  the meter's reading is unknown; `context_usage` answers the restart wording; after the next reply `context_usage`
  answers numbers and the restart line is gone.
- [ ] **Step 3: Write `test/guard.harness.test.ts`**: a conversation whose last reply's usage puts the estimate
  in the background zone; mark a group worth more than one zone; the next prepare declines the threshold
  compaction (assert: no `pi.compaction` entry lands, the visibility/decline line appears once); the prepare
  after declines again? No — the same version does not decline twice: the second threshold compaction proceeds
  (a `pi.compaction` entry lands, marks cleared). `reason: "manual"` never declines (call the guard's pure
  function with it — the harness path for manual compaction is out of scope).
- [ ] **Step 4: Run all three** — FAIL.
- [ ] **Step 5: Implement in `worker.ts`** — the layout built in `projectionBeforeRequest` before projecting
  (and published to `layouts`; `layoutOf` reads it); the restart line through the new pure builder in
  `visibility.ts` (`buildRestartLine(): string | undefined` — the spec's exact wording); `markTool`'s expansion
  and answer via Task 2/3; the `afterResponse` handler on the meter extension calling `publishReplyReading`;
  the `beforeCompact` guard calling Task 7's `decideDecline` (if Task 7 has not landed, declare the pure
  function's signature here and wire it in Task 7).
- [ ] **Step 6: Update `visibility.ts`** — `buildVisibilityLine(projected: number, groups: number, estTokens: number)`,
  and a companion `buildDeclineLine(estTokens: number): string` with the spec's exact wording:
  `[context-control] projected: N groups (M entries, ≈Kk tokens) out of the request; …` and
  `[context-control] a threshold compaction was declined: marks made since the last reply leave ≈Kk out of the
  request. If usage stays high, mark more, or prune at a boundary.` — the existing harness assertions on the old
  visibility wording are rewritten to the new one (they are this plugin's own tests; say so in the report); the
  `usage.projected` publication keeps its meaning (messages), and the groups/weight are published beside it for
  the line.
- [ ] **Step 7: Run** — PASS; whole suite; `tsc`; `biome`; commit:
  `feat(pi-roam-context-control): layout, mark yield, restart line and the compaction guard` (body: WHY — the
  three failures of the first live use: blindness, the stale number, the compaction race).

---

### Task 7: the pure decline decision

**Files:**
- Create: `compaction-guard.ts`
- Test: `test/compaction-guard.test.ts`

**Interfaces:**
- Consumes: `MeterReading`, `Layout`, `GroupView`, `layoutSummary` (Tasks 2, 4); nothing from p4.
- Produces:
  `decideDecline(input: { reason: "manual" | "threshold" | "overflow"; reading: MeterReading; layout: Layout;
  marked: ReadonlySet<number>; stamps: ReadonlyMap<number, number>; declinedVersion: number | undefined;
  contextWindow: number; reserveTokens: number; backgroundTokens: number }): { decline: false } | { decline: true; estTokens: number }`
  with `const DECLINE_SLACK_ZONES = 2;`.

- [ ] **Step 1: Write the failing test** — the exact fixture of Review Focus 1: `contextWindow 327_700`,
  `reserveTokens 16_384`, `backgroundTokens 32_768`; reading `{ tokens: 284_800, totalTokens: undefined,
  output: 0, stamp: 3 }`; a layout whose groups sum to `285_400`; marked: one group of `18_000` stamped 4
  (new), one group of `50_000` stamped 4 (new), a protected group; `declinedVersion: undefined`. Cases:
  - `it("declines when new marks cover a whole zone")`: the 50k group → `decline: true`, `estTokens: 50_000`
    (`basis 284_800 - 50_000 = 234_800 <= 327_700 - 16_384 - 65_536 = 245_780`).
  - `it("does not decline when the marks are too small")`: only the 18k group → `decline: false`
    (`284_800 - 18_000 = 266_800 > 245_780`).
  - `it("does not decline for manual or overflow")`: same input, either reason → false.
  - `it("does not decline twice for the same version")`: `declinedVersion` equals the store version → false.
  - `it("does not decline without new marks or without a reading")`: stamps all ≤ reading stamp → false;
    `reading: undefined` → false.
  - `it("uses totalTokens when the provider reports it")`: reading `totalTokens: 300_000` with `tokens: 284_800`
    → the basis is 300_000 (the 50k case still declines, the 18k case does not).
  - `it("is unchanged when the store moves after the reading was taken")`: the function takes the marked set and
    stamps as arguments — assert that passing the same arguments twice gives the same answer (the race is the
    worker's, not the function's; the harness test in Task 6 pins the worker's side).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `decideDecline` exactly: reasons; reading; new marks = ids whose stamp > reading
  stamp and that are all in one group of the layout (`layout.groups.filter(g => g.entries.every(e => marked.has(e)) && g.entries.some(e => stamps.get(e) > reading.stamp))`), protected groups excluded;
  `declinedVersion` check; `basis = reading.totalTokens ?? reading.tokens + reading.output`; `room = contextWindow
  - reserveTokens - DECLINE_SLACK_ZONES * backgroundTokens`; decline when `basis - newEst <= room`.
- [ ] **Step 4: Run** — PASS; whole suite; `tsc`; `biome`; commit:
  `feat(pi-roam-context-control): the pure decline decision for threshold compaction` (body: WHY — the guard is
  arithmetic the harness itself must be able to reproduce; a pure function is the only place that is checkable).

---

### Task 8: the pedagogy, the README, the plugin description

**Files:**
- Modify: `guidance.ts`, `README.md`, `plugin.json`, `test/guidance.test.ts`

**Interfaces:**
- Consumes: `INSPECT_TOOL`; Task 6's answers.
- Produces: the `context-control` section's inspect paragraph and the mark loop line (the spec's wording);
  README sections for inspect, the mark yield, the restart line and the guard; `plugin.json` description.

- [ ] **Step 1: Extend `test/guidance.test.ts`**: `pedagogyText([INSPECT_TOOL, MARK_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])`
  contains "`inspect`: your conversation as the provider sees it" and "Measure, don't predict"; with the inspect
  switch off the paragraph is gone; the existing tests stay green.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the pedagogy lines verbatim from the spec's "The pedagogy" section; README: a
  section per feature with the sample lines quoted from the code (as the previous README did), the guard's rule
  stated with its two-zone slack and the two reasons it never declines; `plugin.json` description updated.
- [ ] **Step 4: Run** — PASS; whole suite; `tsc`; `biome`; `pi-roam plugin check .` if the CLI is reachable;
  commit: `docs(pi-roam-context-control): inspect, the mark yield, the restart line, the guard` (body: WHY).

---

### Task 9: final gates

- [ ] **Step 1:** whole package suite (the verbatim command) — every suite green, no skips when p4 is linked.
- [ ] **Step 2:** `npm run typecheck` from the repo root; `npx biome check packages/pi-roam-context-control`;
  `npm run lint:skills`; `tools/gate.sh`; `tsk check .` (pre-existing warnings only).
- [ ] **Step 3:** grep the diff for the repo's hygiene rules (no machine names, profile paths, addresses):
  `git diff f1c814f..HEAD -- packages/pi-roam-context-control | grep -inE 'hlab|/home/|192\.168|selkies|amnezia'` —
  empty.
- [ ] **Step 4:** report: commits, test counts, deviations, and the two manual checks the operator does after
  the update — the kind's v5 migration on the running Pi (the mark tool appears with the switch; an old thing
  still reads), and one live `inspect` + `mark` + `context_usage` sequence.
