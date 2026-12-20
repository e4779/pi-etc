# Context control: the compaction door — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Sequencing (read first).** This plan is **sequenced after the meter-guidance increment**
> (`docs/superpowers/plans/2026-12-20-context-control-meter-guidance.md`): both touch
> `packages/pi-roam-context-control/worker.ts`, and this one evolves the tools kind from the head that
> increment leaves (v3, with `meterThreshold`). It is written now and executed later. At execution time the
> builder reads the kind's current head in `contract.ts` and evolves **that**; every "v4" below means
> "the version after the head you find". If meter-guidance has not landed, the fields still go on, on the
> head that exists — nothing else in this plan depends on v3.

**Goal:** give the session's compaction a plugin-owned door: two fields on the context-control tools kind
(a window-scaled keep fraction and a per-model absolute override map) that the worker turns into a full
`CompactionSettings` object contributed to `HarnessSettings.compaction`.

**Architecture:** a new pure module `compaction.ts` computes the reserve (clamp of `window * fraction`,
per-model absolute overrides, Durable's default when the window is unknown) with no p4 at runtime, so it
unit-tests on a clean checkout. The kind grows two state fields with a setter, served with defaults for
things made before the version. The worker contributes the **whole** `CompactionSettings` object to
`HarnessSettings.compaction` from a host-lifetime object, re-contributed when the model or either field
changes; `enabled`, `keepRecentTokens` and `backgroundTokens` stay Durable's defaults verbatim.

**Tech Stack:** TypeScript; p4 plugin API (thing kinds and `evolve`, `switchesValue`/`serveToolSwitches`,
`defineFacet`, `contribute`, worker registries); node test runner with `@earendil-works/p4/v1/testing/register`;
`kindServer` for the kind's server test; the existing skip-when-p4-unlinked pattern for harness tests.

**Spec:** `docs/superpowers/specs/2026-12-20-context-control-compaction-door-design.md` (operator-approved 2026-12-20)

## Global Constraints

- Plugin-only change; `@earendil-works/p4` stays an optional peer dependency; no core changes.
- Test command (package suite), verbatim:
  `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test "test/*.test.ts"`
  A single file: the same command with `--test test/<file>.test.ts` instead of the glob.
- Commits: Conventional Commits, English subject ≤ 72 chars, WHY in the body; commit only the task's listed
  paths (`git add -- <paths> && git commit -m "..." -- <paths>`). Public repo: no machine names, profile
  paths, addresses or proxies in files or messages.
- No version bump in `package.json`/`plugin.json`, no push, no publish. The kind's own version chain
  (`evolve`) is contract versioning, not a package release.
- Numbers are the spec's, verbatim: default fraction `0.05`, bounds `0..0.5`, clamp floor `8192`, clamp
  ceiling `round(window * 0.5)`, unknown-window fallback `16384`, `keepRecentTokens: 20000`,
  `backgroundTokens: 32768`, `enabled: true`.
- Harness tests keep the existing skip-when-p4-unlinked pattern (dynamic import inside `if (p4 && …)`,
  else `console.log` skip), as `test/meter.harness.test.ts` does.
- Unit tests (`*.test.ts` without `harness`) stay p4-free at runtime, as `test/meter.test.ts` and
  `test/projection.test.ts` are.

## What the builder must NOT do

- **No partial object contribution.** `HarnessSettings`' object fields (`stream`, `retry`, `compaction`)
  are one field each, not merged across plugins (`p4/plugins/harness/contract.worker.ts:118-124`,
  `harness/compose.ts:44-63`). Contribute the full `{ enabled, reserveTokens, keepRecentTokens,
  backgroundTokens, modelOverrides? }` object or nothing at all.
- **No guess for an unknown window or an unidentified model.** No heuristic, no "typical window", no
  per-provider table invented here: unknown window → `16384`, exactly Durable's default.
- **No change to pi-durable's compaction logic.** This increment only supplies settings;
  `resolveSettings`, `compactionPolicy`, the thresholds and the trigger stay untouched.
- **No touch of the meter/guidance increment's files beyond what this plan lists.** `meter.ts`,
  `guidance.ts` (when it exists), `projection.ts`, `marks.ts`, `visibility.ts`, the usage state and the
  sections are not modified here. `worker.ts` gains the compaction contribution and nothing else.
- **No change to `enabled`, `keepRecentTokens` or `backgroundTokens` semantics** — they are Durable's
  defaults copied verbatim, never derived, never tuned.
- **No second contributor of `compaction`.** This plugin must be the sole contributor of that field on its
  workers; do not add a fallback contribution "in case another plugin needs it".
- **No version bump, no push, no publish.**

## Review Focus

- **Contribution lifecycle across a worker reload.** A facet's contribution lives "from the moment this
  object is live until it ends, fails or restarts" (chord `host/attempt.d.ts:295-297`); a reload must leave
  the compaction contribution re-made, not lost, and the harness must still see one owner of the field.
  → pinned by the reload case in Task 3's harness test (`h.reload(context)` then re-read the registry).
- **Sole-contributor assumption.** `runSettings` gives the field to the first contributor by plugin name and
  reports a second (`compose.ts:44-58`); a duplicate would silently drop this plugin's compaction. No test
  here can prove another plugin's absence, so the pin is the absence of a second `contribute(HarnessSettings, …)`
  in the package: → pinned by the grep step in Task 3 (exactly one contribution site).
- **Overrides map schema shape in Chord.** The kind's map must be a string-keyed record of integers
  (`map(int())`, chord `contracts/schema.d.ts:101`), keyed by exact `"provider/modelId"` as Durable reads
  them (`pi-durable/dist/harness/types.d.ts:686-690`); a wrong shape fails at make/configure time, not at
  use. → pinned by the kindServer tests in Task 2 (a valid map round-trips; a non-integer value and a
  non-string key are refused).
- **`keepRecent`/`background`/`enabled` stay verbatim defaults.** A future reader might "improve" them into
  fractions; the spec forbids it. → pinned by the deep-equal assertion on the contributed object in Task 3.
- **Things made before this version read the defaults.** A thing whose state never carried the two fields
  must read `0.05` and "no overrides", never `undefined`/NaN. → pinned by the kindServer test in Task 2.

---

### Task 1: Pure reserve computation (`compaction.ts`)

**Files:**
- Create: `packages/pi-roam-context-control/compaction.ts`
- Test: `packages/pi-roam-context-control/test/compaction.test.ts`

**Interfaces:**
- Consumes: nothing (no p4 import at runtime; the `CompactionSettings` type is imported type-only from
  `@earendil-works/pi-durable` through `@earendil-works/p4/v1`, which is erased at runtime — the same trick
  `meter.ts` uses).
- Produces (from `compaction.ts`), all used by Task 3:
  - `DEFAULT_KEEP_FRACTION = 0.05`
  - `KEEP_FRACTION_MAX = 0.5`
  - `RESERVE_FLOOR = 8192`
  - `DURABLE_RESERVE_TOKENS = 16384` (the unknown-window fallback; equals `DEFAULT_COMPACTION_POLICY.reserveTokens`)
  - `KEEP_RECENT_TOKENS = 20000`, `BACKGROUND_TOKENS = 32768` (Durable's defaults, verbatim)
  - `modelKey(provider: string, modelId: string): string` → `` `${provider}/${modelId}` ``
  - `reserveTokens(input: { provider?: string; modelId?: string; contextWindow?: number; fraction: number; overrides: Readonly<Record<string, number>> }): number`
  - `compactionSettings(input: { provider?: string; modelId?: string; contextWindow?: number; fraction: number; overrides: Readonly<Record<string, number>> }): CompactionSettings`

- [ ] **Step 1: Write the failing tests**

`test/compaction.test.ts` — plain `node:assert/strict` + `node:test`, no p4 import, as `test/meter.test.ts`.
Assertions, exact values (faux window `128_000` is the test provider's; the numbers below are arithmetic):

```ts
it("takes the fraction of the window, rounded", () => {
  // window 400_000, fraction 0.05 → 20_000
});
it("clamps below the floor", () => {
  // window 128_000, fraction 0.05 → 6_400 → clamped to 8_192
});
it("clamps above half the window", () => {
  // window 128_000, fraction 0.5 → 64_000 (the ceiling); fraction 0.9 is refused by the schema, but the
  // clamp still holds it at 64_000 — the pure function never exceeds round(window * 0.5)
});
it("takes an override verbatim, before the fraction", () => {
  // overrides { "p/m": 65_536 }, window 400_000, fraction 0.05 → 65_536 (not 20_000, not clamped)
});
it("falls back to 16_384 when the window is unknown", () => {
  // contextWindow undefined → 16_384; and 0 → 16_384 (a non-positive window is not a window)
});
it("falls back to 16_384 for an unidentified model with no window", () => {
  // provider/modelId undefined and no window → 16_384 (never a guess)
});
it("builds the full settings object with Durable's other fields verbatim", () => {
  // compactionSettings({ window 400_000, fraction 0.05 }) deep-equals
  // { enabled: true, reserveTokens: 20_000, keepRecentTokens: 20_000, backgroundTokens: 32_768 }
  // and carries no modelOverrides key when the map is empty
});
it("carries the overrides map as modelOverrides when it is not empty", () => {
  // overrides { "p/m": 8_192 } → modelOverrides deep-equals { "p/m": { reserveTokens: 8_192 } }
  // (Durable's shape: a partial policy per key, types.d.ts:686-690)
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test test/compaction.test.ts`
Expected: FAIL — `compaction.ts` does not exist (module not found).

- [ ] **Step 3: Implement `compaction.ts`**

Pure functions and constants, no p4 import at runtime. `reserveTokens` decides in this order and no other:
(1) a listed `"provider/modelId"` key in `overrides` → its number verbatim; (2) `contextWindow` not a
positive finite number → `DURABLE_RESERVE_TOKENS`; (3) else
`Math.min(Math.max(Math.round(contextWindow * fraction), RESERVE_FLOOR), Math.round(contextWindow * KEEP_FRACTION_MAX))`.
`compactionSettings` returns `{ enabled: true, reserveTokens: <the above>, keepRecentTokens: KEEP_RECENT_TOKENS,
backgroundTokens: BACKGROUND_TOKENS }`, plus `modelOverrides` — each override key mapped to
`{ reserveTokens: <its number> }` — only when the map has at least one entry (an empty map is omitted, not
`{}`, so Durable's own layer sees no overrides at all).

- [ ] **Step 4: Run to verify they pass**

Run: the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/compaction.ts packages/pi-roam-context-control/test/compaction.test.ts
git commit -m "feat(pi-roam-context-control): pure compaction reserve computation" -m "The reserve is window-scaled arithmetic with per-model absolutes and a fixed fallback; keeping it in a p4-free module lets the rules be tested on a clean checkout and keeps the worker's contribution a lookup, not a derivation." -- packages/pi-roam-context-control/compaction.ts packages/pi-roam-context-control/test/compaction.test.ts
```

### Task 2: The two kind fields (contract + server)

**Files:**
- Modify: `packages/pi-roam-context-control/contract.ts`, `packages/pi-roam-context-control/server.ts`
- Test: `packages/pi-roam-context-control/test/compaction-fields.test.ts` (create)

**Interfaces:**
- Consumes: `DEFAULT_KEEP_FRACTION`, `KEEP_FRACTION_MAX` from `compaction.ts` (Task 1) — the schema's
  bounds and default come from those constants, not from literals repeated here.
- Produces (from `contract.ts`), used by Task 3:
  - `COMPACTION_KEEP_FRACTION = num({ min: 0, max: KEEP_FRACTION_MAX, default: DEFAULT_KEEP_FRACTION })`
  - `COMPACTION_RESERVE_OVERRIDES = opt(map(int({ min: 0 })))` — a string-keyed record of absolute token counts
  - `DEFAULT_COMPACTION_OVERRIDES: Readonly<Record<string, number>> = {}`
  - the kind head `.evolve(...)` adding state `compactionKeepFraction` and `compactionReserveOverrides`
    and method `setCompaction({ fraction?, overrides? })` (either field alone; both together in one call)
  - from `server.ts`: both fields served, each reading its default for a thing that never wrote one.

- [ ] **Step 1: Write the failing kindServer tests**

`test/compaction-fields.test.ts` follows the harness tests' skip-when-unlinked pattern; `kindServer` comes
from `@earendil-works/p4/v1/testing`, the plugin's server facet is the default export of `../server.ts`
(`KindPlugin = { name, root, server }`), as the meter-guidance plan's `threshold.test.ts` does. Read/write
mechanics (`holding`, `withTicks`, which tick gives a state field) follow `kindServer`'s API in
`p4/dist/src/api/v1/testing/kind-server.d.ts`; the assertions below are what must hold.

```ts
it("reads the defaults for a thing made before this version", async () => {
  // make a thing with the pre-version input shape (no compaction fields);
  // read as an Editor: compactionKeepFraction === 0.05, compactionReserveOverrides deep-equals {}
});
it("sets and re-reads the fraction", async () => {
  // setCompaction({ fraction: 0.2 }) → 0.2
});
it("sets and re-reads the overrides map", async () => {
  // setCompaction({ overrides: { "p/m": 65_536 } }) → { "p/m": 65536 }
});
it("sets both in one call", async () => {
  // setCompaction({ fraction: 0.1, overrides: { "p/m": 8_192 } }) → both landed
});
it("refuses a fraction outside 0..0.5", async () => {
  // setCompaction({ fraction: 0.6 }), ({ fraction: -0.1 }), ({ fraction: "x" }) all refuse
});
it("refuses a malformed overrides map", async () => {
  // { "p/m": 1.5 }, { "p/m": -1 }, { "p/m": "big" } and { 1: 5 } all refuse (schema-checked, not stored)
});
it("keeps the switches working beside it", async () => {
  // switchTool({ tool: "mark", on: false }) → the compaction fields untouched; disabled carries "mark"
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test test/compaction-fields.test.ts`
Expected: FAIL — the state fields and `setCompaction` do not exist yet.

- [ ] **Step 3: Evolve the kind and serve the fields**

In `contract.ts`: evolve the current head (`.evolve((e) => e.state("compactionKeepFraction",
COMPACTION_KEEP_FRACTION).state("compactionReserveOverrides", COMPACTION_RESERVE_OVERRIDES).method("setCompaction", obj({ fraction: opt(COMPACTION_KEEP_FRACTION), overrides: opt(COMPACTION_RESERVE_OVERRIDES) }), …), { input: obj({ compactionKeepFraction: opt(COMPACTION_KEEP_FRACTION), compactionReserveOverrides: opt(COMPACTION_RESERVE_OVERRIDES) }) })`, following the file's existing v1→v2 `evolve` for the input shape and defaults. The method's return type is whatever the file's
other methods return; `tsc` is the arbiter.

In `server.ts`: serve both fields with their defaults, exactly as `ContextSwitches` serves the switches with
`version`/`migrate` — a value stored before this version reads `0.05` and `{}` rather than `undefined`.

- [ ] **Step 4: Run to verify they pass**

Run: the Step 2 command. Expected: PASS. Then the full suite; the existing suites stay green.

- [ ] **Step 5: Commit**

```bash
git add -- packages/pi-roam-context-control/contract.ts packages/pi-roam-context-control/server.ts packages/pi-roam-context-control/test/compaction-fields.test.ts
git commit -m "feat(pi-roam-context-control): compaction fields on the tools kind" -m "The compaction trigger is an absolute headroom with no settings door in Pi Roam, so the operator's tuned per-model values had nowhere to live; the kind now carries a window-scaled keep fraction and an override map, with defaults for things made before this version." -- packages/pi-roam-context-control/contract.ts packages/pi-roam-context-control/server.ts packages/pi-roam-context-control/test/compaction-fields.test.ts
```

### Task 3: The worker's contribution to `HarnessSettings.compaction`

**Files:**
- Modify: `packages/pi-roam-context-control/worker.ts`
- Test: `packages/pi-roam-context-control/test/compaction.harness.test.ts` (create)

**Interfaces:**
- Consumes: `compactionSettings`, `modelKey`, `DEFAULT_KEEP_FRACTION`, `DURABLE_RESERVE_TOKENS` from
  `compaction.ts` (Task 1); the two kind fields and `DEFAULT_COMPACTION_OVERRIDES` from `contract.ts` (Task 2).
- Produces (from `compaction.ts`, unchanged): nothing new. From `worker.ts`: the contribution only — no new
  export other tasks consume.

**Mechanics (grounded; `tsc` is the arbiter for the exact call shape, the harness test for that it lands):**
- `HarnessSettings` is `harnessPlugin.registry<RunSettings, RunSettings>("settings", { version: 1 })`
  (`p4/plugins/harness/contract.worker.ts:124`), exported from `@earendil-works/p4/v1/worker/harness`;
  its composed value is Durable's run settings with one owner per top-level field
  (`harness/compose.ts:44-63`).
- A contribution comes from an object's `self`, and "a registry is read from an object's `self`, so the
  object comes from a host-lifetime object of its own": use
  `contribute(host, contextControlPlugin.id("compaction"), (part) => { … })`, the pattern in
  `p4/plugins/docs/worker.ts:16-22` and `p4/plugins/environments/worker.ts:105-140`. A facet setup's `self`
  contributes plain values only and cannot read what the value depends on.
- The contributed value may be a plain value or a Chord watchable of one, "followed: its change recomposes"
  (chord `registries/registry.d.ts:58`, `host/attempt.d.ts:295-297`). Use `part.writable<…>` (or
  `part.derive`) so a change of the model or of either kind field recomposes the registry instead of
  requiring a second `contribute` (at most one per registry per object).
- The value's three inputs, and where each is read:
  - the two kind fields — the nearest held thing of `ContextToolsKind` out of the `HeldThings` registry
    (`p4/plugins/harness/contract.worker.ts:147`), read off its reference with the tick the existing
    `thingHarness` callback already uses (`withTicks(ref, "use")`); no thing held, or a thing predating the
    version → `DEFAULT_KEEP_FRACTION` and `DEFAULT_COMPACTION_OVERRIDES`;
  - the session's model — the `SessionSettings` registry (`contract.worker.ts:231`), `KnownSettings.model`;
  - the model's window — hold `SessionModels` (`@earendil-works/p4/v1/providers`) for the session's
    workspace and read the model's definition, exactly as `p4/plugins/providers/models-in-use.ts:144` does
    (`hold(SessionModels, { workspace, agents: "own" }, context)`); a hold that is not there, still loading,
    or a model it does not offer → `contextWindow: undefined`, i.e. the `16384` fallback. **No guess.**
- `tsc` decides the hold's exact shape and lifetime; if `SessionModels` turns out not to be reachable from
  this plugin's worker, the pinned fallback is to contribute with `contextWindow: undefined` (reserve
  `16384`, overrides still applied) and to say so in the report — never to invent a window.

- [ ] **Step 1: Count the contribution sites (the sole-contributor pin)**

Run: `grep -rn "HarnessSettings" packages/pi-roam-context-control/`
Expected: exactly one contribution site once Step 3 lands (before it: none). A second site is a bug —
`runSettings` would drop one of them (`compose.ts:50-57`).

- [ ] **Step 2: Write the failing harness tests**

`test/compaction.harness.test.ts` — the scaffolding of `test/meter.harness.test.ts` (dynamic imports of
`@earendil-works/p4/v1`, `/v1/testing`, `/v1/worker` inside `try`, `if (p4 && testing && worker)`, else
`console.log` skip; `testServer({ plugins: [PLUGIN_ROOT, TEST_MODEL_PROVIDER] }, context)` and
`testHarness(t, { plugins: [PLUGIN_ROOT] }, context)` in `beforeEach`, both closed in `afterEach`).

Two more imports the suite needs, both inside the `if` block:
`HarnessSettings` from `@earendil-works/p4/v1/worker/harness` (the registry token to read) — the read is
`await h.host.registry(HarnessSettings, context)`, whose value is the composed run settings.

Make a nearer thing of the kind to set the fields, as `test/mark.harness.test.ts` makes one to switch a tool
off, and build the override key at run time from the session's model choice
(`modelKey(choice.provider, choice.model)`) — the test provider's id is not a literal to hardcode.

```ts
it("contributes the full compaction settings for the session's model", async () => {
  // no nearer thing: the defaults apply. The faux model's window is 128_000, so the fraction gives
  // 6_400, clamped up to 8_192:
  // settings.compaction deep-equals { enabled: true, reserveTokens: 8_192,
  //   keepRecentTokens: 20_000, backgroundTokens: 32_768 } (and no modelOverrides key)
});
it("gives an overridden model its absolute, verbatim", async () => {
  // a nearer thing with compactionReserveOverrides { "<the session model's key>": 65_536 };
  // settings.compaction.reserveTokens === 65_536 and modelOverrides.<key>.reserveTokens === 65_536
});
it("re-contributes when the fraction changes", async () => {
  // a nearer thing with compactionKeepFraction 0.25 → 128_000 * 0.25 = 32_000 (inside the clamp):
  // settings.compaction.reserveTokens === 32_000, after waiting for the contribution to settle
});
it("keeps Durable's other fields verbatim", async () => {
  // enabled === true, keepRecentTokens === 20_000, backgroundTokens === 32_768 — in every case above
});
it("survives a worker reload", async () => {
  // h.reload(context), then read the registry again: the same compaction object is there, and
  // [...h.errors] holds no registry-conflict report
});
```

The unknown-window case (`16384`) is **not** a harness test: the test provider always offers a window. It is
pinned by Task 1's unit test, and the worker's path to it is the `contextWindow: undefined` argument.

- [ ] **Step 3: Run to verify they fail**

Run: `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test test/compaction.harness.test.ts`
Expected: FAIL — `settings.compaction` is `undefined` (no contribution yet).

- [ ] **Step 4: Implement the contribution in `worker.ts`**

Add the host-lifetime object described above. Its contributed value is the watchable holding
`compactionSettings({ provider, modelId, contextWindow, fraction, overrides })`, rebuilt whenever the model
choice, the held thing's fraction or its overrides change; the registry sees the new value through the
watchable, so there is exactly one `contribute(HarnessSettings, …)` call in the package. Change nothing else
in `worker.ts`: the marks store, the scans, the projection and meter hooks, `switchesTools`,
`thingHarness` and the tool guards stay as they are.

- [ ] **Step 5: Run to verify they pass**

Run: the Step 3 command, then the full suite. Expected: PASS; every existing suite stays green
(`meter.harness.test.ts`'s "never writes the meter line to the transcript" included).

- [ ] **Step 6: Typecheck the contribution**

Run: `npm run typecheck` from the repository root. Expected: clean. If `tsc` refuses the `SessionModels`
hold, apply the pinned fallback in the Mechanics block above and note it in the report.

- [ ] **Step 7: Commit**

```bash
git add -- packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/compaction.harness.test.ts
git commit -m "feat(pi-roam-context-control): contribute compaction settings to the harness" -m "Pi Roam has no settings door for compaction, so every session ran on Durable's uniform 16384-token reserve; the worker now contributes the session's full compaction settings, scaled to the model's window with per-model absolutes, and re-contributed when the model or the kind's fields change." -- packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/compaction.harness.test.ts
```

### Task 4: README and plugin description

**Files:**
- Modify: `packages/pi-roam-context-control/README.md`, `packages/pi-roam-context-control/plugin.json`

- [ ] **Step 1: Update the docs**

README: one short section — the two kind fields (their bounds, default and the overrides map's key shape),
the reserve rule (`clamp(round(window * fraction), 8192, round(window * 0.5))`, override verbatim, `16384`
when the window is unknown), and that `enabled`/`keepRecentTokens`/`backgroundTokens` are Durable's defaults
contributed verbatim. Keep the public-repo hygiene rule: no machine names, paths or addresses.

`plugin.json`: extend the description only if it stops being true (it describes the meter today); the kind's
version chain is not a package version.

- [ ] **Step 2: Commit**

```bash
git add -- packages/pi-roam-context-control/README.md packages/pi-roam-context-control/plugin.json
git commit -m "docs(pi-roam-context-control): the compaction door" -m "The README documents the plugin's surface; the compaction fields, the reserve rule and the verbatim defaults belong beside it." -- packages/pi-roam-context-control/README.md packages/pi-roam-context-control/plugin.json
```

### Task 5: Final gates

**Files:** none (verification only; a gate failure's fix gets its own commit).

- [ ] **Step 1: Package suite**

Run: `cd packages/pi-roam-context-control && node --disable-warning=ExperimentalWarning --import @earendil-works/p4/v1/testing/register --test "test/*.test.ts"`
Expected: every suite PASS, including `compaction.test.ts`, `compaction-fields.test.ts` and
`compaction.harness.test.ts`; the harness suites did not skip (p4 is linked).

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck` from the repository root. Expected: clean.

- [ ] **Step 3: Biome**

Run: `npx biome check packages/pi-roam-context-control` from the repository root (the package's `biome.json`
extends Pi Roam's plugin config). Expected: no findings; fix formatting in place, then re-run Step 1.

- [ ] **Step 4: Repo gate and tasks check**

Run: `npm run lint:skills`, `sh tools/gate.sh` (over this increment's changed files) and `tsk check .` from
the repository root. Expected: all pass.

- [ ] **Step 5: Plugin check**

Run: `pi-roam plugin check packages/pi-roam-context-control` if the `pi-roam` CLI is reachable in this shell;
otherwise note in the report that it was skipped. Expected: no findings, or the skip noted.

- [ ] **Step 6: Report**

Report: tasks done, test counts, any deviation (the kind's version number, the exact registry-contribution
call, whether the `SessionModels` hold was reachable) and why. No push, no version bump, no publish.
