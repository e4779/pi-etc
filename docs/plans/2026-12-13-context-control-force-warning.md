# Context Control — forced-compaction warning — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Grow one warning line on the context-control meter note when the model enters the red zone, so it can write a handoff via `prune_context` before pi force-compacts.

**Architecture:** A pure module (`warning.ts`) resolves pi's runtime compaction settings and formats the warning; `index.ts` appends it to the existing tail-appended meter note in the `context` hook, and hardens the `prune_context` settle path against preemption. Numbers come from `pi.getSettings()` + `ctx.model` + root-exported `shouldCompact` / `DEFAULT_COMPACTION_SETTINGS`; no settings-file parsing.

**Tech Stack:** TypeScript, bun:test, typebox, `@earendil-works/pi-coding-agent` (peer dep).

**Spec:** `docs/specs/2026-12-13-context-control-force-warning-design.md`

## Global Constraints

- Public repo: no machine names, paths, addresses, proxies, or working identities in files or commit messages (spec K3).
- Peer dep `@earendil-works/pi-coding-agent: *`; Node >= 22.19; import only from the package root (exports map allows `.` and `./rpc-entry`, not `dist/core`) (spec K4).
- Engine-neutral wording: say "compaction", never "auto-summary" — under pi-vcc it is a deterministic cut (spec B3).
- Token numbers formatted with the existing `fmt()` in `meter.ts`.
- Conventional Commits: subject <= 72 chars, WHY in the body.

## Review Focus

Failure modes the spec implies that a reasonable user would expect handled; each is pinned to a task test below.

- `compaction.enabled: false` must **suppress** the warning, not fire it (spec CRITICAL #1). → Task 2 test.
- A past-threshold sighting is a last-chance request and must warn **louder**, not be silenced (spec CRITICAL #2). → Task 1 test.
- An invalid override value (string / negative / null) must return `null` — silence, mirroring pi's throw-on-invalid — never yield `NaN` (spec K4). → Task 1 test.
- `reserveTokens >= contextWindow` (free <= 0) must not warn and not throw (spec WARNING). → Task 1 test.
- At the resume cap the note must stop naming `prune_context` — the model cannot act on it (spec WARNING). → Task 2 test.
- Settle-path preemption ("Already compacted"): resume **with the handoff**, do not count a failure (spec CRITICAL #3 / K5). → Task 3 test.
- `usage === undefined` or `tokens === null`: no warning (spec N4). → Task 2 test.

## File Structure

- Create `packages/context-control/warning.ts` — `resolveCompaction`, `computeWarnAt`, `buildWarningNote` (pure).
- Create `packages/context-control/warning.test.ts` — its tests.
- Modify `packages/context-control/index.ts` — `context` handler appends the warning line + passes `atCap`; `agent_settled` handler handles preemption; fix the stale signal-only comment (lines ~20-22).
- Modify `packages/context-control/README.md` — fix stale signal-only statements (lines ~16-19), document the pi-vcc threshold assumption (K6) and the small-window tradeoff (W-c option a).
- Test `packages/context-control/index.test.ts` — extend `makeFake` (add `getSettings`, ctx `model`) for wiring + preemption tests.

---

### Task 1: `warning.ts` pure module

**Files:**
- Create: `packages/context-control/warning.ts`
- Test: `packages/context-control/warning.test.ts`

**Interfaces:**
- Consumes: `shouldCompact`, `DEFAULT_COMPACTION_SETTINGS` (values) and `ContextUsage`, `Settings` (types) from `@earendil-works/pi-coding-agent` root; `fmt` from `./meter.ts`.
- Produces (Task 2 relies on these exact names/signatures):

```ts
export interface ResolvedCompaction { enabled: boolean; reserveTokens: number }
export function resolveCompaction(settings: Settings, model: { provider?: string; id?: string } | undefined): ResolvedCompaction
export function computeWarnAt(contextWindow: number, reserveTokens: number): number | null
export function buildWarningNote(usage: ContextUsage | undefined, resolved: ResolvedCompaction, atCap: boolean): string | null
```

- [ ] **Step 1: Write failing tests for `resolveCompaction`** (precedence + validation + enabled + undefined model). Key assertions:

```ts
const s = (c: any): any => ({ compaction: c });
// override wins
expect(resolveCompaction(s({ modelOverrides: { "prov/big": { reserveTokens: 40000 } }, reserveTokens: 50000 }), { provider: "prov", id: "big" }).reserveTokens).toBe(40000);
// invalid override values mean silence (pi throws on them): string, negative, null entry
expect(resolveCompaction(s({ modelOverrides: { "prov/big": { reserveTokens: "20k" } }, reserveTokens: 50000 }), { provider: "prov", id: "big" })).toBeNull();
expect(resolveCompaction(s({ modelOverrides: { "prov/big": { reserveTokens: -5 } } }), { provider: "prov", id: "big" })).toBeNull();
// no override -> global -> default
expect(resolveCompaction(s({}), undefined).reserveTokens).toBe(16384);
// enabled resolved separately, default true
expect(resolveCompaction(s({ enabled: false }), undefined).enabled).toBe(false);
expect(resolveCompaction({}, undefined).enabled).toBe(true);
```

- [ ] **Step 2: Run, verify fail.** `bun test packages/context-control/warning.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `resolveCompaction`.** Pick first candidate of `[override?.reserveTokens, settings.compaction?.reserveTokens]` passing `Number.isSafeInteger(x) && x >= 0`; any invalid candidate returns `null` (silence — pi throws, so there is no working cliff); else `DEFAULT_COMPACTION_SETTINGS.reserveTokens`; `enabled = settings.compaction?.enabled ?? true`; guard `model === undefined` (skip the override lookup).
- [ ] **Step 4: Write failing tests for `computeWarnAt`** (guard + margin + clamp):

```ts
expect(computeWarnAt(8000, 16384)).toBeNull();      // free <= 0
expect(computeWarnAt(327680, 16384)).toBe(327680 - 16384 - 65536); // margin 64k
expect(computeWarnAt(131072, 16384)).toBe(131072 - 16384 - Math.floor((131072 - 16384) / 2)); // clamp to free/2
```

- [ ] **Step 5: Run, verify fail.** Then **Step 6: implement `computeWarnAt`** — `free = contextWindow - reserveTokens`; return null if `free <= 0`; else `threshold - min(65536, floor(free / 2))` where `threshold = contextWindow - reserveTokens` (name the constant `WARN_MARGIN_TOKENS = 65536`).
- [ ] **Step 7: Write failing tests for `buildWarningNote`** (null cases + three text variants + engine-neutral):

```ts
const r = { enabled: true, reserveTokens: 16384 };
expect(buildWarningNote(undefined, r, false)).toBeNull();
expect(buildWarningNote({ tokens: null, contextWindow: 327680, percent: null }, r, false)).toBeNull();
expect(buildWarningNote({ tokens: 100, contextWindow: 327680, percent: null }, { enabled: false, reserveTokens: 16384 }, false)).toBeNull(); // disabled
const inZone = buildWarningNote({ tokens: 250000, contextWindow: 327680, percent: null }, r, false)!;
expect(inZone).toContain("prune_context"); expect(inZone).toContain("311"); // threshold in k
expect(buildWarningNote({ tokens: 315000, contextWindow: 327680, percent: null }, r, false)).toContain("past"); // past-threshold variant
expect(buildWarningNote({ tokens: 250000, contextWindow: 327680, percent: null }, r, true)).not.toContain("prune_context"); // cap: no tool instruction
```

- [ ] **Step 8: Run, verify fail.** Then **Step 9: implement `buildWarningNote`** — return null when `!resolved.enabled`, `!usage`, or `usage.tokens === null`; compute `warnAt = computeWarnAt(usage.contextWindow, resolved.reserveTokens)`; return null when `usage.tokens < warnAt`; `past = shouldCompact(usage.tokens, usage.contextWindow, resolved)`; pick variant (in-zone / past / cap). Cap variant omits the `prune_context` instruction and says resumes are spent. Numbers via `fmt`. Wording engine-neutral ("compaction").
- [ ] **Step 10: Run full suite, verify pass.** `bun test packages/context-control && npm run typecheck`.
- [ ] **Step 11: Commit.** `git add packages/context-control/warning.ts packages/context-control/warning.test.ts && git commit -m "feat(context-control): add forced-compaction warning module"` (body: why — model cannot see the compaction cliff; numbers from pi runtime).

---

### Task 2: Wire the warning into the `context` meter note

**Files:**
- Modify: `packages/context-control/index.ts`
- Test: `packages/context-control/index.test.ts`

**Interfaces:**
- Consumes: `resolveCompaction`, `buildWarningNote` from `./warning.ts` (Task 1); `MAX_AUTO_RESUMES` from `./prune.ts`.
- Produces: the `context` handler returns the meter note with an appended warning line; `makeFake` in the test gains `getSettings()` and a ctx `model` field.

- [ ] **Step 1: Extend `makeFake`** — add `getSettings: () => fakeSettings` (default `{ compaction: { enabled: true, reserveTokens: 16384 } }`) and `model: { provider: "prov", id: "big" }` to the fake ctx; let a test override settings/usage.
- [ ] **Step 2: Write failing tests** — red zone appends a warning line to the meter note (note content contains both `[context]` and the warning); `enabled: false` → no warning line; usage `undefined` → no warning; at cap (`resumes >= MAX_AUTO_RESUMES`) → warning present but without `prune_context`.
- [ ] **Step 3: Run, verify fail.** `bun test packages/context-control/index.test.ts`.
- [ ] **Step 4: Implement** — in the `context` handler, after `buildMeterNote`, call `resolveCompaction(pi.getSettings(), ctx.model)` and `buildWarningNote(usage, resolved, resumes >= MAX_AUTO_RESUMES)`; append the warning line to the note content (same custom message, one injection). Keep the existing tail-append shape.
- [ ] **Step 5: Run, verify pass.** Full suite + typecheck.
- [ ] **Step 6: Commit.** `feat(context-control): warn in the red zone on the meter note` (body: A1 amendment — prescriptive only near the real trigger).

---

### Task 3: Settle-path preemption (K5)

**Files:**
- Modify: `packages/context-control/index.ts`
- Test: `packages/context-control/index.test.ts`

**Interfaces:**
- Consumes: existing `sendResume`, `pending`, `resumes` in `index.ts`.
- Produces: when pi auto-compacts before `agent_settled` (our `ctx.compact()` errors "Already compacted", or a `session_compact` event lands), the pending prune resumes **with the handoff** and does not count as a failure.

- [ ] **Step 1: Write failing test** — fake `ctx.compact` whose `onError(new Error("Already compacted"))` fires; after settle, the sent resume contains the handoff ("Your note"), does **not** contain "failed", and a subsequent successful prune still works (resume cap not burned). Also a variant where a `session_compact` event precedes settle.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** — in `onError`, detect `/already compacted/i` (or track a `session_compact` event): clear `pending`, call `sendResume` with the handoff, no error toast, do not increment `resumes` as a failure. Keep the genuine-failure path unchanged.
- [ ] **Step 4: Run, verify pass.** Full suite + typecheck.
- [ ] **Step 5: Commit.** `fix(context-control): keep the handoff when pi preempts a prune` (body: post-run threshold check can compact before agent_settled; ctx.compact then throws "Already compacted" and the handoff was dropped).

---

### Task 4: Docs and stale-comment fixes

**Files:**
- Modify: `packages/context-control/README.md`
- Modify: `packages/context-control/index.ts` (comment only, lines ~20-22)

**Interfaces:** none (docs).

- [ ] **Step 1: Update `README.md`** — replace the stale signal-only description with the shipped behavior (meter + red-zone warning); add a note that the warning assumes pi-vcc's own threshold is unset or >= pi's (K6), and the small-window tradeoff (red zone is a larger fraction of the cycle on <= 128k windows; accepted, W-c option a).
- [ ] **Step 2: Update the `index.ts` module comment** — the note is no longer strictly signal-only; the warning is a distinct, conditional, prescriptive line near the real trigger.
- [ ] **Step 3: Verify docs build/lint unaffected.** `npm run lint:skills` is unrelated; just re-read both files for accuracy.
- [ ] **Step 4: Commit.** `docs(context-control): document the warning and its limits`.

---

## Self-review notes

- Spec coverage: W1-W4 → Tasks 1-2; K5/B5 → Task 3; K6 + W-c doc → Task 4; B1 settled (skeptic); B3 → Tasks 1/4; B4 tests → Tasks 1-3. Cap 600→2000 already shipped (separate approved change).
- No task carries a code body the signature + tests do not determine; bodies are one-liners where the spec pins the algorithm (margin/clamp/validation).
- Types consistent across tasks: `ResolvedCompaction`, `resolveCompaction`, `computeWarnAt`, `buildWarningNote` used identically in Tasks 1-2.
