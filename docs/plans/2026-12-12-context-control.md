# Context Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pi extension (`@e4779/pi-context-control`) that shows the model its own context usage on every request and lets it trigger compaction on demand, with an automatic resume afterwards.

**Architecture:** Two pure modules (`meter.ts`, `prune.ts`) behind thin wiring in `index.ts`. The meter rides pi's `context` hook as a request-only tail-appended custom message (never persisted, cache prefix untouched). The `prune_context` tool records a pending prune and returns `terminate: true`; compaction fires at `agent_settled` (pi's documented tool-to-settle pattern), routed to pi-vcc via its `__pi_vcc__` sentinel when loaded, else pi-native; the model resumes via a followUp user message.

**Tech Stack:** TypeScript (ESM, `verbatimModuleSyntax`), pi extension API (`@earendil-works/pi-coding-agent` peer dep `*`), TypeBox for tool parameters, `bun:test` for tests, `bun` runtime.

**Spec:** `docs/specs/2026-12-12-context-control-design.md`

## Global Constraints

- Node ≥ 22.19; peer dependency `@earendil-works/pi-coding-agent: *` (spec C5).
- Public repo: no machine names, paths, addresses, proxies, or working identities in files or commit messages (spec C4).
- Conventional Commits: English subject ≤ 72 chars, WHY in the body.
- Gate before every commit: `npm run lint:skills`, `npm run gate`, `bun test`; `tsk check .` (pre-commit runs all three; a failure blocks).
- pi 1.10 API surface only: `pi.on("context")`, `pi.on("agent_settled")`, `pi.on("session_start")`, `pi.registerTool`, `pi.getCommands()`, `pi.sendUserMessage`, `ctx.getContextUsage()`, `ctx.compact()` (spec C1–C3).
- Compaction fires ONLY from `agent_settled`, never mid-run: `AgentSession.compact()` aborts the running turn (spec C2).
- pi-vcc sentinel is the exact string `__pi_vcc__`, nothing appended (pi-vcc matches by strict equality).
- Settings follow the shell-gate pattern: JSON at `~/.pi/agent/context-control.json` (path override `PI_CONTEXT_CONTROL_CONFIG`), env kill switch `PI_CONTEXT_CONTROL=off`.
- Test style: `bun:test`, flat `*.test.ts` next to the source (co-author pattern); root `tsconfig.json` `include` must list the new package.

## Review Focus

Failure modes the spec implies but no single task's happy-path exercises. Each is pinned to a test in the owning task.

1. **Cache prefix safety** — the meter note must be the LAST message of the request and must not mutate existing entries; a mid-array injection makes every turn pay a cache miss. → Task 1 wiring test.
2. **Request-only persistence** — the meter note must never reach the session file; any `appendEntry`/`sendMessage` call from the meter path is a bug. → Task 1 wiring test.
3. **Mid-run compaction kills the task** (spec C2) — `ctx.compact()` must not be called from the tool's `execute()`; only from `agent_settled`. → Task 2 wiring test.
4. **Aborted runs** — `AgentSettledEvent.aborted === true` must drop the pending prune: no compaction, no resume. → Task 2 wiring test.
5. **Sentinel strictness** — the routed `customInstructions` for pi-vcc is exactly `__pi_vcc__`; appending agent text corrupts the match. → Task 2 unit test.
6. **Resume loop** — at most `MAX_AUTO_RESUMES` (5) resumes per session; `session_start` resets the counter. → Task 2 unit + wiring tests.
7. **No-instruction pi-native path** — with no params and no pi-vcc, `customInstructions` is `undefined` (pi's default summary prompt), not an empty string. → Task 2 unit test.

---

### Task 1: Package scaffolding, meter, settings

**Files:**
- Create: `packages/context-control/package.json`
- Create: `packages/context-control/meter.ts`
- Create: `packages/context-control/settings.ts`
- Create: `packages/context-control/index.ts`
- Test: `packages/context-control/meter.test.ts`
- Test: `packages/context-control/settings.test.ts`
- Modify: `tsconfig.json` (root — add `"packages/context-control/**/*.ts"` to `include`)

**Interfaces:**
- Consumes: pi `context` event (`ContextEvent.messages: AgentMessage[]`, result `{ messages?: AgentMessage[] }`), `ctx.getContextUsage(): ContextUsage | undefined` (`{ tokens: number | null; contextWindow: number; percent: number | null }`).
- Produces (Task 2 imports these):
  - `buildMeterNote(usage: ContextUsage | undefined): string | null` from `meter.ts`
  - `interface ContextControlSettings { enabled: boolean; engine: "auto" | "pi-vcc" | "pi-native" }` and `loadSettings(env: Record<string, string | undefined>, readFile?: (p: string) => string): ContextControlSettings` from `settings.ts`

- [ ] **Step 1: Scaffold the package**

Create `packages/context-control/package.json` mirroring `packages/whoami/package.json` (keywords `pi-package`, `pi-extension`; `pi.extensions: ["./index.ts"]`; peer dep `@earendil-works/pi-coding-agent: "*"`; name `@e4779/pi-context-control`; version `0.1.0`; license `ISC`). Add `"packages/context-control/**/*.ts"` to root `tsconfig.json` `include`.

- [ ] **Step 2: Write the failing tests**

`meter.test.ts` — exact strings:

```typescript
test("known usage formats as k-notation with percent", () => {
  expect(buildMeterNote({ tokens: 41200, contextWindow: 200000, percent: 20.6 }))
    .toBe("[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool results may not be counted.");
});
test("unknown tokens yields the unknown note", () => {
  expect(buildMeterNote({ tokens: null, contextWindow: 200000, percent: null }))
    .toBe("[context] usage unknown (just compacted or no reply yet).");
  expect(buildMeterNote(undefined)).toBe("[context] usage unknown (just compacted or no reply yet).");
});
```

`settings.test.ts` — cases: no env and no file → `{ enabled: true, engine: "auto" }`; `PI_CONTEXT_CONTROL=off` → `enabled: false`; injected `readFile` returning `{"enabled":false,"engine":"pi-vcc"}` → both reflected; unknown engine string → `"auto"`; malformed JSON → defaults, no throw.

- [ ] **Step 3: Run tests to verify they fail**

Run: `bun test packages/context-control`
Expected: FAIL — modules `./meter.ts` / `./settings.ts` do not exist.

- [ ] **Step 4: Implement `meter.ts` and `settings.ts`**

`meter.ts`: `fmt(n)` → `${(n/1000).toFixed(1)}k` for n ≥ 1000, else `String(n)`; percent via `usage.percent ?? (tokens/contextWindow)*100`, one decimal. Exact note strings as pinned in Step 2.

`settings.ts`: path = `env.PI_CONTEXT_CONTROL_CONFIG ?? join(homedir(), ".pi", "agent", "context-control.json")`; read through the injected `readFile` (default `readFileSync`); missing file or malformed JSON → defaults; `env.PI_CONTEXT_CONTROL === "off"` forces `enabled: false`; engine whitelist `auto | pi-vcc | pi-native`, anything else → `"auto"`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `bun test packages/context-control`
Expected: PASS.

- [ ] **Step 6: Wire the meter in `index.ts`**

```typescript
pi.on("context", (event, ctx) => {
  const settings = loadSettings(process.env);
  if (!settings.enabled) return;
  const note = buildMeterNote(ctx.getContextUsage());
  if (!note) return;
  return {
    messages: [...event.messages, {
      role: "custom", customType: "context-control-meter",
      content: note, display: false, timestamp: Date.now(),
    }],
  };
});
```

Tail append only (Review Focus 1); no session writes anywhere in this path (Review Focus 2).

- [ ] **Step 7: Verify typecheck and full test suite**

Run: `npm run typecheck && bun test`
Expected: green (root tsconfig now covers the package).

- [ ] **Step 8: Commit**

```bash
git add -- packages/context-control tsconfig.json
git commit -m "feat(context-control): add model-visible context meter

The model never sees its own context usage in pi, so it cannot decide
when to compress. This rides pi's context hook as a request-only,
tail-appended custom message: the session file stays untouched and the
cached prefix survives (Freehand's meter, signal-only per the spec's
anti-goal A1)." -- packages/context-control tsconfig.json
```

---

### Task 2: `prune_context` tool, settle compaction, resume

**Files:**
- Create: `packages/context-control/prune.ts`
- Test: `packages/context-control/prune.test.ts`
- Test: `packages/context-control/index.test.ts`
- Modify: `packages/context-control/index.ts`

**Interfaces:**
- Consumes (Task 1): `buildMeterNote`, `loadSettings`, `ContextControlSettings`.
- Consumes (pi): `pi.registerTool`, `pi.getCommands()` (`SlashCommandInfo[]`, check `name === "pi-vcc"`), `pi.sendUserMessage(content, options?)`, `pi.on("agent_settled")` (`AgentSettledEvent { type; aborted: boolean }`), `ctx.compact({ customInstructions, onComplete, onError })`, tool result `{ content, details, terminate?: boolean }`.
- Produces (exact strings pinned below; wiring in `index.ts` depends on these names):
  - `PI_VCC_SENTINEL = "__pi_vcc__"`, `MAX_AUTO_RESUMES = 5`
  - `interface PruneParams { instructions?: string; next_step?: string }`, `interface PendingPrune { instructions?: string; nextStep?: string }`
  - `routeInstructions(engine: ContextControlSettings["engine"], vccPresent: boolean, params: PruneParams): string | undefined`
  - `buildNativeInstructions(instructions?: string, nextStep?: string): string | undefined`
  - `buildToolResultText(usage: ContextUsage | undefined, vccPresent: boolean): string`
  - `buildResumeMessage(nextStep: string | undefined, before: number | undefined, after: number | undefined, opts: { vccPresent: boolean; failure?: string }): string`

- [ ] **Step 1: Write the failing unit tests (`prune.test.ts`)**

Pin these exact behaviours:
- `routeInstructions("auto", true, {})` → `"__pi_vcc__"` (exact, nothing appended — Review Focus 5).
- `routeInstructions("auto", false, { instructions: "keep the API contract" })` → native text containing `"keep the API contract"`.
- `routeInstructions("pi-vcc", false, {})` → native fallback (`undefined`), never the sentinel (garbage if pi-vcc absent).
- `routeInstructions("pi-native", true, {})` → native path, never the sentinel.
- `buildNativeInstructions(undefined, undefined)` → `undefined` (Review Focus 7).
- `buildToolResultText({tokens: 41200, contextWindow: 200000, percent: 20.6}, true)` → `"[prune_context] queued (ctx 41.2k / 200.0k, 20.6%): compaction runs when this turn settles; you will be resumed automatically. Pruned content stays searchable via vcc_recall."`; with `vccPresent: false` the trailing recall sentence is absent.
- `buildResumeMessage("fix the test", 41200, 9100, { vccPresent: true })` → `"[context-control] compaction done: 41.2k → 9.1k tokens. Continue with: fix the test. Pruned content stays searchable via vcc_recall."`; with `failure: "boom"` → `"[context-control] compaction failed (boom); context unchanged. Continue with: fix the test. ..."`; `nextStep` undefined → no "Continue with" clause.
- `MAX_AUTO_RESUMES === 5`.

- [ ] **Step 2: Write the failing wiring test (`index.test.ts`)**

Minimal fake pi in the test file (co-author flat style): an object capturing `on` handlers and `registerTool` definitions, plus `getCommands: () => [{ name: "pi-vcc" }]`, `sendUserMessage: spy`, `appendEntry: spy`. A fake tool ctx with `getContextUsage` and a `compact: spy` that invokes `onComplete({ tokensBefore: 41200, estimatedTokensAfter: 9100 })` or `onError` on command. Cases:

- `context` handler returns `[...event.messages, meter custom message]`; the input array is not mutated; `appendEntry`/`sendUserMessage` never called (Review Focus 1–2).
- tool `execute()` returns `terminate: true` and does NOT call `ctx.compact` (Review Focus 3).
- `agent_settled` with `aborted: false` → `ctx.compact` called once with `customInstructions === "__pi_vcc__"`; its `onComplete` → `sendUserMessage` called once with the resume text (Review Focus 3).
- `agent_settled` with `aborted: true` → `ctx.compact` not called, pending dropped, no resume (Review Focus 4).
- resume cap: after `MAX_AUTO_RESUMES` completed resumes, the tool refuses with the cap message and sets no pending (Review Focus 6).
- `session_start` resets pending and the resume counter.

- [ ] **Step 3: Run tests to verify they fail**

Run: `bun test packages/context-control`
Expected: FAIL — `prune.ts` missing, wiring absent.

- [ ] **Step 4: Implement `prune.ts`**

Exact strings as pinned in Step 1. `routeInstructions`: `engine === "pi-vcc" && vccPresent` → `PI_VCC_SENTINEL`; otherwise `buildNativeInstructions(params.instructions, params.next_step)`. `buildNativeInstructions`: base text `"Preserve: the current task state, decisions and their reasons, paths of files read, changed or created, and test status. Drop: exploration output, full file contents, and superseded attempts."`, then `" Agent priorities: {instructions}."` when `instructions`, then `" Next step after compaction: {nextStep}."` when `nextStep`; all absent → `undefined`. `fmt` shared with `meter.ts` (export `fmt` from `meter.ts`, import in `prune.ts`).

- [ ] **Step 5: Wire `index.ts`**

Module state: `pending: PendingPrune | null`, `resumes: number`.

- `session_start`: `pending = null; resumes = 0`.
- `prune_context` tool (`parameters: Type.Object({ instructions: Type.Optional(Type.String()), next_step: Type.Optional(Type.String()) })`): if `resumes >= MAX_AUTO_RESUMES` → result `"[prune_context] resume cap reached (5 per session); compact manually with /compact."`, no `terminate`, no pending. Else if `pending` → `"[prune_context] a prune is already queued for this turn."` with `terminate: true`. Else set `pending`, return `buildToolResultText(ctx.getContextUsage(), vccPresent())` with `terminate: true`. `vccPresent()` = `pi.getCommands().some(c => c.name === "pi-vcc")`.
- `agent_settled`: if `!pending || event.aborted` → `pending = null`, return. Else take the request, `pending = null`, call `ctx.compact({ customInstructions: routeInstructions(settings.engine, vccPresent(), request), onComplete: result => { resumes++; pi.sendUserMessage(buildResumeMessage(request.nextStep, result.tokensBefore, result.estimatedTokensAfter, { vccPresent })); }, onError: err => { resumes++; pi.sendUserMessage(buildResumeMessage(request.nextStep, undefined, undefined, { vccPresent, failure: err.message })); } })`.

- [ ] **Step 6: Run tests to verify they pass**

Run: `bun test packages/context-control && npm run typecheck`
Expected: PASS, typecheck green.

- [ ] **Step 7: Commit**

```bash
git add -- packages/context-control
git commit -m "feat(context-control): add agent-triggered prune_context

The model decides when to compress (Freehand's self-management): the
tool queues a prune, ends the batch with terminate, compaction runs at
agent_settled where ctx.compact() is safe (mid-run it aborts the task),
and a followUp message resumes the model with its next step. Routes to
pi-vcc's __pi_vcc__ sentinel when loaded, else pi-native; five resumes
per session cap the loop; aborted runs drop the pending prune." -- packages/context-control
```

---

### Task 3: README and final gate

**Files:**
- Create: `packages/context-control/README.md`

**Interfaces:**
- Consumes: everything above (documents it).

- [ ] **Step 1: Write the README**

Sections: what it is (meter + `prune_context`, Freehand motivation in one line); install (`pi install path:./packages/context-control` or from git); the meter note example; `prune_context` usage and the terminate→settle→resume flow; settings (`~/.pi/agent/context-control.json`, `PI_CONTEXT_CONTROL_CONFIG`, `PI_CONTEXT_CONTROL=off`, `engine` override); engine routing (pi-vcc sentinel detection, pi-native fallback); recall hint (`vcc_recall` keeps pruned content searchable); the pi-fabric note per spec C6 (no integration; tool hidden under `fullCodeMode` unless surfaced via `foreground.tools`; Fabric's native path remains `compact.request`). Public-repo rules: no machine names or paths beyond repo-relative ones.

- [ ] **Step 2: Run the full gate**

Run: `npm run lint:skills && npm run typecheck && bun test && npm run gate`
Expected: all green.

- [ ] **Step 3: Commit**

```bash
git add -- packages/context-control/README.md
git commit -m "docs(context-control): add README

Install, meter and prune usage, settings, engine routing, and the
pi-fabric boundary (spec C6): the package integrates with nothing and
works beside any engine." -- packages/context-control/README.md
```

---

## Self-review notes (written by the plan author)

- Spec coverage: G1→Task 1, G2/G3→Task 2, G4→Task 3 gate; C1–C6 embedded in Global Constraints and task steps; B1→context-hook tail append (Task 1), B2→schema pinned in Task 2 Step 1, B3→file layout in Tasks 1–2, B4→name/version in Task 1 Step 1, B5→on by default in Task 1 settings.
- Non-goals N1–N5 and anti-goals A1–A3: nothing in the plan builds them; A1 enforced by the meter's signal-only text, A2/A3 by design (no session edits, no engine coupling).
- Type consistency: `fmt` exported from `meter.ts` and imported by `prune.ts`; `ContextControlSettings` defined in `settings.ts`, consumed by both `index.ts` and `prune.ts`; pending-prune field name `nextStep` (camel) vs tool parameter `next_step` (snake, wire format) — deliberate, matching pi's snake_case tool params.
