# Threshold meter + guidance section — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the always-on usage line with a threshold-gated advisory (default 65%), teach the plugin to itself through a switch-adaptive system-prompt section, and add an on-demand `context_usage` tool whose threshold is a kind config field.

**Architecture:** Plugin-only increment in `packages/pi-roam-context-control`. The tools kind evolves to version 3 with a `meterThreshold` state field (validated, default 0.65) and a `setMeterThreshold` method; the worker publishes per-conversation usage readings and projected counts from its existing `beforeRequest` handlers into a facet-closure `UsageState`; two prompt sections (`Extension.sections`) render the stable pedagogy text (adapted to the tools actually offered) and the gated usage line (`undefined` below threshold); a `context_usage` tool answers on demand from the same state.

**Tech Stack:** TypeScript; p4 plugin API (thing kinds and `evolve`, `thingServer`/`thingValue`, `defineTool`, worker hooks, `section`, `thingHarness`); node test runner with `@earendil-works/p4/v1/testing/register`; `kindServer` for the kind's server test.

**Spec:** `docs/superpowers/specs/2026-12-20-context-control-meter-guidance-design.md` (operator-approved; the appendix instruction draft is the pedagogy section's starting text)

## Global Constraints

- Plugin-only change; `@earendil-works/p4` stays an optional peer dependency; no core changes.
- Test command (package suite), verbatim:
  `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test "test/*.test.ts"`
  A single file: same command with `--test test/<file>.test.ts` instead of the glob.
- Commits: Conventional Commits, English subject ≤72 chars, WHY in the body; commit only the task's listed paths (`git add -- <paths> && git commit -m "..." -- <paths>`). Public repo: no machine names, profile paths or addresses in files or messages.
- Do not push; do not bump `version` in `package.json` or `plugin.json` (release is an operator decision, follows this increment's approval).
- No publish; the kind's own version chain (`evolve` to 3) is contract versioning, not a package release.
- The red-zone warning (`buildWarningNote`, `computeWarnAt`, `WARN_MARGIN_TOKENS`) is untouched: it is a compaction-proximity advisory, and the spec's non-goal forbids runtime-compaction changes.
- Harness tests keep the existing skip-when-p4-unlinked pattern (dynamic import, `if (p4 && ...)`, else `console.log` skip).
- Unit tests (`*.test.ts` without `harness`) stay p4-free at runtime, as the existing ones are.

## What the builder must NOT do

- **No projection/mark semantics change.** `projection.ts`, `marks.ts` guards, the visibility line, whole-group drops, refusal behavior, and reset-clearing stay exactly as they are. The projection hook only *additionally publishes* its projected count (Task 3).
- **No runtime compaction change.** No touch of compaction settings, thresholds, or Durable policy; `buildWarningNote` and its wiring stay.
- **No always-on meter regression.** The old `[context] N / M tokens (P%) · from the last reply...` line is replaced, never kept, never re-added in another guise. Below the threshold the model sees no usage numbers in its request — silence by design.
- **Never gate `mark`/`prune` on the threshold.** Both tools stay offered exactly as today; the threshold gates only the usage line's rendering.
- **No switch for `context_usage`.** It rides the kind without a switch (the spec adds none); `CONTEXT_TOOLS_SWITCHES` stays `["prune", "mark"]`.
- **No `pi.json` seeding / `thingServer` policy hook** — the spec defers that; the kind's own field is the path.
- **No version bump, no push, no publish.**

## Review Focus

- **Sections render in the prepare phase, before the request-phase hooks** (`pi-durable/dist/harness/generation.js`: `renderSections` at :85, `beforeRequest` hooks at :144), so the usage section reflects the reading the previous request's hook published — "from the last reply" semantics, accepted. → pinned by the three-ask sequence harness test in Task 3.
- **Things made before kind v3 must read the default 0.65**, not `undefined`/NaN, from a threshold value never started. → pinned by the kindServer test in Task 1.
- **The old always-on line must not come back**: below the threshold `meterBeforeRequest` appends nothing usage-related, and `formatMeter` (the builder of the old line) is gone. → pinned by the rewritten unit tests in Task 3.
- **Transcript hygiene:** the existing harness test asserts the transcript never contains `"[context]"`; the new sections land in the transcript as `pi.system` entries, so their text must not contain that substring (`"[context-control]"` does not — verified). → pinned by keeping that test green in Task 3 and asserting the pedagogy section's presence in the same task.
- **`mark`/`prune` availability below the threshold** is independent of usage: both offered with a low-usage conversation. → pinned by the harness test in Task 4 (and the existing default-offered tests stay green).

---

### Task 1: Threshold field on the tools kind (contract v3 + server)

**Files:**
- Modify: `packages/pi-roam-context-control/contract.ts`, `packages/pi-roam-context-control/server.ts`
- Test: `packages/pi-roam-context-control/test/threshold.test.ts` (create)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces (from `contract.ts`): `MeterThreshold = num({ min: 0, max: 1 })`; `DEFAULT_METER_THRESHOLD = 0.65`; `CONTEXT_USAGE_TOOL = "e4779__context_control__tools__context_usage"` (the kind's agent name with the verb `context_usage`, spelled out as `marks.ts` spells `MARK_TOOL`); `ContextToolsKindV2` (the old `ContextToolsKind`, renamed) and `ContextToolsKind` = v2 `.evolve(...)` adding state `meterThreshold` and method `setMeterThreshold({ threshold })`. From `server.ts`: both fields served — `meterThreshold` reads the default for anything that never wrote one; `setMeterThreshold` validates through the schema.

- [ ] **Step 1: Write the failing kindServer test**

`test/threshold.test.ts` follows the harness tests' skip-when-unlinked pattern; `kindServer` comes from `@earendil-works/p4/v1/testing`, the plugin's server facet is `await import("../server.ts")`'s default (a `KindPlugin` is `{ name, root, server }`). Assertions, exact values:

```ts
it("reads the default threshold for a thing that never wrote one", async () => {
  const thing = await s.thingIn(s.pi, "ctx", { disabled: [] });   // v2-shaped input, no meterThreshold
  // held as an Editor, read through the read tick: meterThreshold === 0.65
});
it("sets and re-reads the threshold", async () => {
  // setMeterThreshold({ threshold: 0.8 }) → meterThreshold === 0.8
});
it("refuses a threshold outside (schema-checked, not stored)", async () => {
  // setMeterThreshold({ threshold: 1.5 }) and ({ threshold: -0.1 }) and ({ threshold: "x" }) all refuse
});
it("keeps the switches working beside it", async () => {
  // switchTool({ tool: "mark", on: false }) → meterThreshold untouched, disabled carries "mark"
});
```

Read/write mechanics (`holding`, `withTicks`, the exact tick that gives `meterThreshold`) follow `kindServer`'s API in `p4/dist/src/api/v1/testing/kind-server.d.ts`; the assertions above are what must hold.

- [ ] **Step 2: Run it to verify it fails**

Run: `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test test/threshold.test.ts`
Expected: FAIL — `meterThreshold` is not in the contract; `setMeterThreshold` unknown.

- [ ] **Step 3: Evolve the kind in `contract.ts`**

Keep `ContextToolsKindV1`/`CONTEXT_TOOLS_SWITCHES`/`ContextToolsKindV2` as they are (rename the current `ContextToolsKind` export to `ContextToolsKindV2`; re-export `ContextToolsKind` as the new v3). Add:

```ts
export const MeterThreshold = num({ min: 0, max: 1 });
export const DEFAULT_METER_THRESHOLD = 0.65;
export const CONTEXT_USAGE_TOOL = "e4779__context_control__tools__context_usage";

export const ContextToolsKind = ContextToolsKindV2.evolve(
  (e) =>
    e
      .state("meterThreshold", MeterThreshold)
      .method("setMeterThreshold", obj({ threshold: MeterThreshold }), MeterThreshold),
  {
    input: obj({ disabled: ContextToolsOff, meterThreshold: opt(MeterThreshold) }),
    seed: { name: "Context control", input: { disabled: [], meterThreshold: DEFAULT_METER_THRESHOLD } },
  },
);
```

The `read` tick must give `meterThreshold` and the `edit` tick must give `setMeterThreshold` (Edit stays `{ people: editor, agents: admin }`; Read stays Viewer). The exact Chord edit call for extending an existing tick's `gives` (`toolSwitches` declares them): let `tsc` and the kind's own declaration checks pick it — a member no tick gives draws the author-mistake warning, so do not leave it ungiven. Update the header comment: version 3 added the threshold field; version 1/2 holders keep their switches and are answered the members they know.

- [ ] **Step 4: Serve both fields in `server.ts`**

`serveToolSwitches` hardcodes an implementation over one value, so replace the call with a hand-written `thingServer` implementation modelled on `p4/plugins/harness/tool-switches-server.ts` (62 lines — read it; keep its `inOrder`, transactional flip, and `older` mapping verbatim in spirit):

- A second value: `const Thresholds = contextControlPlugin.thingValue(ContextToolsKind, "thresholds", { version: 1, schema: MeterThreshold, empty: DEFAULT_METER_THRESHOLD })`.
- `values: [ContextSwitches, Thresholds]`; `implement` returns `disabled` (derived from `ContextSwitches`, as `serveToolSwitches` does), `switchTool` (the same transactional flip), `meterThreshold` (derived from `Thresholds`), `setMeterThreshold` (writes the value, answers the threshold).
- `making` starts both values: switches from `input.disabled`, threshold from `input.meterThreshold ?? DEFAULT_METER_THRESHOLD`.
- `accepts`: keep the v1 mapping (`{ 1: CONTEXT_TOOLS_SWITCHES_V1 }` semantics — prune-only `disabled` filtering) and add `{ 2: CONTEXT_TOOLS_SWITCHES }` (v2 holders read and are answered `disabled`/`switchTool` alone; neither knows `meterThreshold`).

A thing made before this version never started `Thresholds`: the expected behavior is that it reads `empty` (0.65). If the value layer proves otherwise, migrate at the value (`version`/`migrate` per `p4/docs/data.md`) — the test in Step 1 is the arbiter.

- [ ] **Step 5: Run the test and the full suite**

Run: the single-file command, then the full suite command (Global Constraints).
Expected: PASS both; the existing marks/projection/prune/meter suites stay green (`ContextToolsKind` importers in `worker.ts`/`server.ts` keep compiling — v3 is a superset).

- [ ] **Step 6: Commit**

```bash
git add -- packages/pi-roam-context-control/contract.ts packages/pi-roam-context-control/server.ts packages/pi-roam-context-control/test/threshold.test.ts
git commit -m "feat(pi-roam-context-control): threshold field on the tools kind" -m "The usage gate needs a configured fill threshold; the kind's own field is the spec's default path (writing-plugins §5), validated and defaulting to 0.65 for things made before version 3." -- packages/pi-roam-context-control/contract.ts packages/pi-roam-context-control/server.ts packages/pi-roam-context-control/test/threshold.test.ts
```

### Task 2: Pure guidance builders (`guidance.ts`)

**Files:**
- Create: `packages/pi-roam-context-control/guidance.ts`
- Test: `packages/pi-roam-context-control/test/guidance.test.ts` (create)

**Interfaces:**
- Consumes: `MeterReading` and `fmt` from `meter.ts` (unchanged); `MARK_TOOL` from `marks.ts`, `PRUNE_TOOL` from `prune.ts`, `CONTEXT_USAGE_TOOL` from `contract.ts` (Task 1).
- Produces (from `guidance.ts`, pure data, no p4 at runtime):
  - `usageLine(reading: MeterReading, threshold: number): string | undefined` — `undefined` when there is no reading or `tokens / contextWindow < threshold`; at/above it, the advisory line.
  - `pedagogyText(toolNames: readonly string[]): string | undefined` — `undefined` when none of `MARK_TOOL`, `PRUNE_TOOL`, `CONTEXT_USAGE_TOOL` is in `toolNames`; otherwise the appendix draft, each tool's paragraph present only while its tool is offered.
  - `formatUsageAnswer(a: { tokens: number | undefined; contextWindow: number | undefined; threshold: number; projectedOut: number; lineShown: boolean }): string` — the `context_usage` tool's text answer.

- [ ] **Step 1: Write the failing unit tests**

`test/guidance.test.ts` (no p4 imports; `assert/strict` + `node:test`, as `meter.test.ts`):

```ts
it("says nothing below the threshold", () => {
  assert.equal(usageLine(undefined, 0.65), undefined);
  assert.equal(usageLine({ tokens: 100, contextWindow: 1000 }, 0.65), undefined);
});
it("shows the advisory at the threshold and above", () => {
  const at = usageLine({ tokens: 650, contextWindow: 1000 }, 0.65);   // boundary is inclusive
  assert.ok(at !== undefined && at.includes("mark") && at.includes("prune"));
  assert.ok(at !== undefined && !at.includes("[context]"));           // transcript-safe substring
});
it("teaches the plugin, adapted to the tools offered", () => {
  assert.equal(pedagogyText([]), undefined);
  const all = pedagogyText([MARK_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
  assert.ok(all.includes("Context control (this plugin)"));
  assert.ok(all.includes("context_usage") && all.includes("mark") && all.includes("prune"));
  const noMark = pedagogyText([PRUNE_TOOL, CONTEXT_USAGE_TOOL])!;
  assert.ok(!noMark.includes("projects marked entries"));            // mark paragraph gone
  assert.ok(noMark.includes("prune"));
});
it("answers context_usage with the numbers", () => {
  const text = formatUsageAnswer({ tokens: 650, contextWindow: 1000, threshold: 0.65, projectedOut: 6, lineShown: true });
  assert.ok(text.includes("650") && text.includes("1000") && text.includes("65"));
  // unknown reading: the text says usage is unknown and lineShown false, threshold still printed
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `... --test test/guidance.test.ts`
Expected: FAIL — module `../guidance.ts` not found.

- [ ] **Step 3: Implement `guidance.ts`**

Starting texts (wording polish is in scope; the assertions above are the contract):

- `usageLine` above/equal: `[context-control] usage at ${percent}% of the window (${fmt(tokens)} / ${fmt(window)} tokens): consider mark on dead zones now, or prune at the next boundary; call context_usage for exact numbers.` — `percent` with one decimal, as `formatMeter` did.
- `pedagogyText`: the spec appendix draft verbatim as the base — the usage bullet only while `CONTEXT_USAGE_TOOL` is offered, the `mark` bullet only while `MARK_TOOL` is, the `prune` bullet only while `PRUNE_TOOL` is; the closing "When the usage line appears, act…" sentence only while at least one of mark/prune is offered. The draft's "default 65%" stays as written (the threshold is configurable; the draft already says "configured threshold").
- `formatUsageAnswer`: one line — tokens in view (or "unknown"), window, percent, projected-out count, threshold, and whether the usage line is shown (`lineShown`). Reuse `fmt`.

- [ ] **Step 4: Run to verify it passes**

Run: the single-file command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/guidance.ts packages/pi-roam-context-control/test/guidance.test.ts
git commit -m "feat(pi-roam-context-control): pure guidance text builders" -m "The pedagogy and usage wording is pure data, unit-testable without p4: the section renders and the tool answer both come from here." -- packages/pi-roam-context-control/guidance.ts packages/pi-roam-context-control/test/guidance.test.ts
```

### Task 3: Worker wiring — gated line, published readings, two sections

**Files:**
- Modify: `packages/pi-roam-context-control/meter.ts`, `packages/pi-roam-context-control/worker.ts`
- Test: `packages/pi-roam-context-control/test/meter.test.ts` (rewrite the line tests), `packages/pi-roam-context-control/test/guidance.harness.test.ts` (create)

**Interfaces:**
- Consumes: `usageLine`, `pedagogyText` from `guidance.ts` (Task 2); `MeterThreshold`-served kind (Task 1): the worker reads `meterThreshold` off the held thing's `use` tick (`withTicks`).
- Produces (from `meter.ts`): `UsageState` — `{ threshold: number; readings: Map<ConversationId, MeterReading>; projected: Map<ConversationId, number> }` — and `createUsageState(): UsageState` with `threshold` starting at `DEFAULT_METER_THRESHOLD`; `meterBeforeRequest(usage: UsageState)` returning the same hook shape as today (`(request, api, context) => Promise<{ messages }>`) but publishing the reading and appending only the gated advisory and/or the unchanged red-zone warning. `worker.ts` produces: one `usage` object in the facet closure, published to by both `beforeRequest` handlers and read by the sections and (Task 4) the tool.
- Section keys: `"context-control"` (pedagogy, stable per switch state) and `"context-control-usage"` (dynamic, gated) — separate sections so the stable text stays cacheable while numbers move (spec decision).

- [ ] **Step 1: Rewrite the line unit tests (RED)**

In `test/meter.test.ts`: delete the `formatMeter` tests and the "appends the meter line as the last message when usage is known" test (that line is replaced, never kept); keep every `buildWarningNote`/`computeWarnAt` test untouched. Add, against `meterBeforeRequest(createUsageState())` with the existing fake api:

```ts
it("appends nothing usage-related below the threshold", async () => {
  // reading known, fraction 0.2 < 0.65, compaction warning not in play:
  // result.messages deep-equals request.messages; usage.readings.get(convId) holds the reading
});
it("appends the advisory at/above the threshold", async () => {
  // fraction >= 0.65: one appended user message; text includes "mark", "prune", the percent;
  // text does NOT include "from the last reply" (the old always-on format)
});
it("still appends the red-zone warning when it fires below the threshold", async () => {
  // small window where warnAt < threshold*window: warning appended, no usage advisory
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `... --test test/meter.test.ts`
Expected: FAIL — `createUsageState`/`UsageState` not exported; the old always-on behavior contradicts the new tests.

- [ ] **Step 3: Rework `meter.ts`**

- Add `UsageState`, `createUsageState()` (`threshold: DEFAULT_METER_THRESHOLD`, two empty maps), imported from `contract.ts`/types only — `meter.ts` stays p4-type-only at runtime.
- `meterBeforeRequest(usage)` (factory, like `projectionBeforeRequest`): compute `reading = await latestReading(api, context)`; `usage.readings.set(api.conversationId, reading)`; `line = usageLine(reading, usage.threshold)`; `warning = buildWarningNote(reading, await resolvedCompaction(api, context))` unchanged; append `line` when defined, `warning` when non-null, both when both are (line first), and return `{ messages: [...request.messages, ...appended] }` — the unchanged list when nothing appends.
- Delete `formatMeter` (its line is gone; `fmt` stays — the warning and `guidance.ts` use it).

- [ ] **Step 4: Wire the worker (`worker.ts`)**

- `const usage = createUsageState();` in the facet closure; pass it to `meterBeforeRequest(usage)`; `projectionBeforeRequest(marks, scans, usage)` additionally does `usage.projected.set(conversationId, result.refused !== undefined ? 0 : result.projected)` — the only change to that handler (no semantics change).
- Extend the `Use` type: `{ disabled: NativeWatchable<readonly string[]>; meterThreshold: NativeWatchable<number> }`. In the `thingHarness` callback: `usage.threshold = use.meterThreshold?.value ?? DEFAULT_METER_THRESHOLD` (a version-1/2 holder's tick may not give it — fall back); add `use.meterThreshold` to the `againWhen` watch list so a threshold change re-gives the part and takes effect from the next request.
- The meter extension gains the two sections (import `section` from `@earendil-works/p4/v1/worker`, as `defineExtension`/`hook` come from there):

```ts
sections: [
  section("context-control", (input) => pedagogyText(input.agent.tools.map((tool) => tool.name))),
  section("context-control-usage", (input) => {
    const offered = input.agent.tools.some((tool) =>
      [MARK_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL].includes(tool.name));
    if (!offered) return undefined;
    return usageLine(usage.readings.get(input.conversationId), usage.threshold);
  }),
],
```

- Update the `switchesTools` description to name the guidance section and `context_usage` beside the meter.

- [ ] **Step 5: Run the unit suite**

Run: `... --test test/meter.test.ts` then the full suite. Expected: PASS; `projection.harness.test.ts`, `mark.harness.test.ts`, `meter.harness.test.ts` stay green — including "never writes the meter line to the transcript" (the new section texts must not contain `"[context]"`; `"[context-control]"` does not).

- [ ] **Step 6: Write the failing harness tests**

`test/guidance.harness.test.ts` — same scaffolding as `meter.harness.test.ts`/`mark.harness.test.ts` (dynamic import + skip; `testServer`/`testHarness`; read the transcript via `conversation.entries` and search `JSON.stringify(items)`). A high-usage reply is stamped through a `FauxResponseStep` factory (`(context, options, state, model) => AssistantMessage`): spread `fauxAssistantMessage([fauxText("ok")], { stopReason: "stop" })` and override `usage` so `tokens / window >= 0.9` for the test model's window (stamp generously, e.g. `input: 10_000_000`; the faux provider's own stamp is all-zero). Tests:

```ts
it("teaches the plugin in the system prompt", async () => {
  // one ask; the transcript's pi.system entries include "Context control (this plugin)",
  // "context_usage", "mark", "prune"
});
it("drops the mark paragraph when the mark switch is off", async () => {
  // nearer thing with input { disabled: ["mark"] } held (as mark.harness.test.ts does);
  // the pedagogy text has no "projects marked entries", keeps the prune paragraph
});
it("shows no usage line below the threshold", async () => {
  // one ask (zero usage); no transcript entry contains "context-control-usage"
});
it("shows the usage section above the threshold", async () => {
  // ask 1 answers with the stamped high-usage factory; asks 2 and 3 answer normally
  // (sections render in prepare, before the request hook publishes: the reading from ask 1
  // lands in the section at ask 3); the transcript now contains the advisory text
});
```

- [ ] **Step 7: Run to verify the harness tests fail, then adjust only if a test is wrong**

Run: `... --test test/guidance.harness.test.ts`. Expected: the first three pass if Step 4 landed; the fourth may need the exact ask count the phase order implies — the sequence above (three asks) is the pinned expectation; if the observed lag differs by one request, fix the test's ask count, never the publish timing.

- [ ] **Step 8: Run the full suite, then commit**

Run: the full suite command. Expected: PASS.

```bash
git add -- packages/pi-roam-context-control/meter.ts packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/meter.test.ts packages/pi-roam-context-control/test/guidance.harness.test.ts
git commit -m "feat(pi-roam-context-control): gated usage line and prompt sections" -m "The always-on meter competed for attention while the window was free and the plugin's capabilities were undiscoverable; the usage line now appears only at/above the configured threshold and two system-prompt sections teach the plugin itself." -- packages/pi-roam-context-control/meter.ts packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/meter.test.ts packages/pi-roam-context-control/test/guidance.harness.test.ts
```

### Task 4: `context_usage` tool

**Files:**
- Modify: `packages/pi-roam-context-control/worker.ts`
- Test: `packages/pi-roam-context-control/test/guidance.harness.test.ts` (extend)

**Interfaces:**
- Consumes: `UsageState` (Task 3), `formatUsageAnswer` (Task 2), `CONTEXT_USAGE_TOOL` (Task 1); the existing `guarded()` wrapper and the `thingHarness` tools list in `worker.ts`.
- Produces: the tool `e4779__context_control__tools__context_usage` — `direct: true`, `callers: ["model"]`, `replay: "safe"`, parameters `obj({})`, structured output `obj({ tokens: union([int(), nul()]), contextWindow: union([int(), nul()]), fraction: union([num({ min: 0, max: 1 }), nul()]), projectedOut: int(), threshold: num(), lineShown: bool() })`; offered beside `prune`/`mark` while the kind is held with Use, never gated on the threshold and never switch-gated (`switchOf` yields `context_usage`, which no thing's `disabled` list carries).

- [ ] **Step 1: Write the failing harness tests**

Extend `test/guidance.harness.test.ts`:

```ts
it("offers context_usage, mark and prune below the threshold", async () => {
  // default hold, zero usage: agent.tools names include all three tool names
});
it("answers context_usage with the numbers", async () => {
  // respond [fauxToolCall(CONTEXT_USAGE_TOOL, {}), fauxText("ok")]; one ask:
  // the tool answered once, not an error; structuredOutput.threshold === 0.65,
  // lineShown === false, projectedOut === 0, tokens === null (the faux usage is all-zero →
  // latestReading unknown); the text names the threshold
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `... --test test/guidance.harness.test.ts`. Expected: FAIL — the tool is not offered.

- [ ] **Step 3: Implement the tool in `worker.ts`**

A `usageTool(usage: UsageState)` beside `markTool`, wrapped in the existing `guarded(...)` and added to the `tools` array unconditionally (no `off.includes(...)` filter — no switch). `execute` reads `usage.readings.get(api.conversationId)` and `usage.projected.get(api.conversationId) ?? 0`; `lineShown` is `reading !== undefined && reading.tokens / reading.contextWindow >= usage.threshold`; the text comes from `formatUsageAnswer`; `fraction` is `tokens / contextWindow` or `null` with the reading. `prepareArguments` refuses a non-object argument as `markTool` does. The tool description carries the call semantics: exact numbers on demand — tokens in view (from the last reply), window size, percent, projected-out count, threshold, and whether the usage line is shown; no arguments.

- [ ] **Step 4: Run the suite**

Run: the single file, then the full suite. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/guidance.harness.test.ts
git commit -m "feat(pi-roam-context-control): context_usage tool" -m "The system-prompt section tells the model the numbers exist; the tool is the on-demand path answering with tokens in view, window, fraction, projected-out count, threshold and whether the line is shown — available below the threshold like mark and prune." -- packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/guidance.harness.test.ts
```

### Task 5: README and plugin description

**Files:**
- Modify: `packages/pi-roam-context-control/README.md`, `packages/pi-roam-context-control/plugin.json`

**Interfaces:**
- Consumes: everything above; produces no code interfaces.

- [ ] **Step 1: Update `plugin.json` description**

Replace "one request-only usage line per request" with the threshold behavior: the usage line appears only at/above a configured threshold (default 65%), a system-prompt section teaches the plugin, and `context_usage` answers on demand. Keep the prune/mark clauses. No version change.

- [ ] **Step 2: Update `README.md`**

- Intro and the opening code block: the always-on sample line is gone; show the gated advisory instead (above-threshold wording from Task 2) and state that below the threshold there is deliberate silence.
- "The meter" section → the threshold meter + guidance section: what the two sections are, the switch-adaptivity (off tools are not mentioned), the prepare-phase staleness ("from the last reply"), the `context_usage` tool with its answer fields, and the threshold as the kind's v3 field (default 0.65, set through `setMeterThreshold`; things made before v3 read the default).
- "The red-zone warning" section: unchanged behavior, but note it now rides alone when usage is below the threshold.
- Keep the prune/marks/projection/switches sections as they are; the switches section notes `context_usage` has no switch of its own.
- Public repo hygiene: no machine names, paths or addresses.

- [ ] **Step 3: Commit**

```bash
git add -- packages/pi-roam-context-control/README.md packages/pi-roam-context-control/plugin.json
git commit -m "docs(pi-roam-context-control): threshold meter and guidance section" -m "The README described the always-on line this increment replaced; the docs now state the gated behavior, the two sections, the tool and the threshold field." -- packages/pi-roam-context-control/README.md packages/pi-roam-context-control/plugin.json
```

### Task 6: Final gates

**Files:** none (verification only; commit nothing unless a gate failure forced a fix — then that fix gets its own commit).

- [ ] **Step 1: Package suite**

Run: `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test "test/*.test.ts"`
Expected: every suite PASS, including the new `threshold.test.ts` and `guidance*.test.ts`; harness suites did not skip (p4 is linked).

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck` from the repository root (it typechecks `packages/pi-roam-context-control` when p4 is linked). Expected: clean.

- [ ] **Step 3: Biome**

Run: `npx biome check packages/pi-roam-context-control` from the repository root (the package's `biome.json` extends Pi Roam's plugin config). Expected: no findings; fix formatting in place if any, then re-run Step 1.

- [ ] **Step 4: Repo gate + tasks check (AGENTS.md pre-commit description)**

Run: `npm run lint:skills`, `sh tools/gate.sh` (over the staged/changed files of this increment), and `tsk check .` from the repository root. Expected: all pass.

- [ ] **Step 5: Plugin check**

Run: `pi-roam plugin check packages/pi-roam-context-control` if the `pi-roam` CLI is reachable in this shell; otherwise note in the report that it was skipped (writing-plugins §2: it reads the files only and reports rule breaks). Expected: no findings, or the skip noted.

- [ ] **Step 6: Report**

Report: tasks done, test counts, any deviation from the plan (naming, ask counts, tick-edit mechanics) and why. No push, no version bump, no publish — those stay operator decisions.