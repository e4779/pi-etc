# Pi Roam context meter (stage 1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a Pi Roam plugin in `packages/pi-roam-context-control` that appends one request-only context-usage line to every model request, format-identical to `@e4779/pi-context-control`.

**Architecture:** a p4 plugin with a worker facet only: one harness extension whose `beforeRequest` hook reads the newest committed entries, takes the last assistant `usage`, and tail-appends the meter line to the request's messages. No state, no prompt section, no transcript writes. The package is publish-ready (manifest, README, peer on p4) and wired into pi-etc's gates.

**Tech Stack:** TypeScript shipped as source; `@earendil-works/p4` 1.10.0 (peer only, linked from the local release — not on npm); bun test (the root runner; the pib `node` shim on this machine is bun, so the scaffold's node+register script is not usable here); tsc.

**Spec:** `docs/specs/2026-12-19-pi-roam-context-meter-design.md`

## Global Constraints

- `@earendil-works/p4` is a **peer only** (with `peerDependenciesMeta` optional), never a `dependency`; no other `@earendil-works/*` host package appears in dependencies. p4 is **not on npm** (checked 2026-12-19): link the installed release's packages into the package's `node_modules` (gitignored) for tsc and tests; re-link after any root `npm install` prunes it; drop the optional meta and switch to a real devDependency when p4 lands on npm.
- Plugin name `e4779.context-control`; extension `e4779.context-control.meter`; package `@e4779/pi-roam-context-control` (free on npm, checked 2026-12-19).
- The meter line format is fixed by `packages/context-control/meter.ts`:
  `[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool results may not be counted.` — and for unknown usage `[context] usage unknown (just compacted or no reply yet).`
- Tokens = `usage.input + usage.cacheRead + usage.cacheWrite`; the reading is unknown when a `pi.compaction` entry is newer than the last assistant message carrying `usage`, or there is none, or the model's window is unknown.
- Tail-append only; never a prompt section (it would drop the prompt cache every request). No writes from hooks. No LLM calls.
- A folder source's dependencies are installed by hand; after a `package.json` change — install there, then `pi-roam apply` (or restart the Pi).
- pi-etc gates: the root `typecheck` script gains a line for the package tsconfig; root `npm test` (bun) discovers `*.test.ts` recursively; the pre-commit gate fires typecheck and tests; `tsk check .` stays green.
- `publish.yml` packs an explicit package list — the release itself is out of this plan.
- Public repo: committed files carry no machine names or profile paths; the p4 link step is a local command, and the README describes it generically.

## Review Focus

- A request right after a compaction: usage is unknown — the line must say so, never `0 / N (0.0%)`. → Task 3, unit test.
- The newest entries carry no assistant `usage` yet (only the person's input, or only tool results): the same unknown line. → Task 3, unit test.
- The model's window is unknown (`api.models` has no entry for the agent's model ref): the unknown line, no throw. → Task 3, unit test.
- The line must never reach the transcript: a regression here silently persists it on every request and breaks the cached prefix. → Task 3, harness test; Task 4, live check.
- The line must be the **last** message of the request, leaving the cached prefix byte-identical. → Task 3, unit test asserts position.

---

## File Structure

```
packages/pi-roam-context-control/
  plugin.json          NEW  manifest: name e4779.context-control, version, title, description
  plugin.ts            NEW  plugin identity: plugin("e4779.context-control")
  worker.ts            NEW  the facet: defineFacet → contribute(HarnessPlugins, [meter extension])
  meter.ts             NEW  pure: fmt, MeterReading, formatMeter, latestReading, meterBeforeRequest
  README.md            NEW  what it does, the line, install, the dev p4 link (generic wording)
  package.json         NEW  type module; peer p4 (optional meta); scripts check/test
  tsconfig.json        NEW  extends @earendil-works/p4/tsconfig.plugin.json
  test/meter.test.ts   NEW  unit: line shapes, hook tail/reading/unknown; harness: loads, clean transcript
  node_modules/@earendil-works/   symlinked to the local release — gitignored, never committed
package.json (root)    MODIFY  typecheck script: add the package tsconfig line
```

The root `tsconfig.json` `include` is **not** touched: the package keeps its own tsconfig (the pi-recall / continuity / riff precedent), and the root `typecheck` script runs it.

---

### Task 1: The plugin folder loads on this Pi

**Files:**
- Create: `packages/pi-roam-context-control/plugin.json`
- Create: `packages/pi-roam-context-control/plugin.ts`
- Create: `packages/pi-roam-context-control/worker.ts`
- Create: `packages/pi-roam-context-control/package.json`
- Create: `packages/pi-roam-context-control/tsconfig.json`
- Create: `packages/pi-roam-context-control/README.md`
- Modify: `package.json` (root) — the `typecheck` script line

**Interfaces:**
- Consumes: nothing.
- Produces: the loaded plugin `e4779.context-control` on this Pi; the facet shape (`defineFacet` → `contribute(HarnessPlugins, [defineExtension({ name, hooks })])`) that Task 3 fills; the root typecheck line covering the package.

- [ ] **Step 1: `plugin.json`**

```json
{
  "$schema": "https://pi.dev/schemas/pi-roam-plugin.schema.json",
  "name": "e4779.context-control",
  "version": "0.1.0",
  "title": "Context control",
  "description": "Shows the model its own context usage: one request-only line per request."
}
```

- [ ] **Step 2: `plugin.ts`**

```ts
import { plugin } from "@earendil-works/p4/v1";

export const contextControlPlugin = plugin("e4779.context-control");
```

- [ ] **Step 3: `worker.ts` — the stub face**

The stub hook appends a marker line so that "the hook fires" is provable live before the real reading lands; Task 3 replaces it.

```ts
import { defineFacet } from "@earendil-works/p4/v1";
import { GenerationTask, defineExtension, hook } from "@earendil-works/p4/v1/worker";
import { HarnessPlugins } from "@earendil-works/p4/v1/worker/harness";
import { contextControlPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
  self.contribute(HarnessPlugins, [
    defineExtension({
      name: contextControlPlugin.id("meter"),
      hooks: [
        hook(GenerationTask, {
          beforeRequest: ({ messages }) => ({
            messages: [
              ...messages,
              { role: "user", content: [{ type: "text", text: "[context-control] stub loaded" }] },
            ],
          }),
        }),
      ],
    }),
  ]);
});
```

- [ ] **Step 4: `package.json`**

No `devDependencies`: p4 is not on npm, so npm must never try to install it; the local link (Step 8) supplies it for tsc and tests. The peer stays declared (the staging policy requires it) with optional meta so root `npm install` does not break.

```json
{
  "name": "@e4779/pi-roam-context-control",
  "version": "0.1.0",
  "description": "pi-roam plugin: model-visible context meter, one request-only line per request",
  "type": "module",
  "engines": { "node": ">=26.3.1" },
  "peerDependencies": { "@earendil-works/p4": "^1.10.0" },
  "peerDependenciesMeta": { "@earendil-works/p4": { "optional": true } },
  "scripts": {
    "check": "tsc -p . --noEmit",
    "test": "bun test"
  }
}
```

- [ ] **Step 5: `tsconfig.json`**

```json
{
  "extends": "@earendil-works/p4/tsconfig.plugin.json",
  "include": ["*.ts", "test/**/*.ts"]
}
```

- [ ] **Step 6: `README.md`** — short: what the plugin does, the two line shapes, how to install (`pi-roam plugin install <folder>`), how to turn it off (`pi-roam plugin off e4779.context-control`), and a dev note: p4 is not on npm yet, so during development its packages are linked from the installed Pi Roam release into `node_modules` (generic wording, no absolute paths).

- [ ] **Step 7: join the workspace**

Run: `npm install` (repo root)
Expected: no errors; `npm ls @e4779/pi-roam-context-control` lists it.

- [ ] **Step 8: link p4 for tsc and tests**

```bash
mkdir -p packages/pi-roam-context-control/node_modules/@earendil-works
ln -sfn <pi-roam-install>/node_modules/@earendil-works/* \
  packages/pi-roam-context-control/node_modules/@earendil-works/
```

Expected: `packages/pi-roam-context-control/node_modules/@earendil-works/p4/package.json` reads `"version": "1.10.0"`. Re-run this step after any root `npm install` prunes the link.

- [ ] **Step 9: root typecheck line**

In the root `package.json`, append to `typecheck`: ` && tsc --noEmit -p packages/pi-roam-context-control/tsconfig.json`.

Run: `npm run typecheck`
Expected: PASS (the stub `worker.ts` typechecks).

- [ ] **Step 10: `pi-roam plugin check`**

Run: `pi-roam plugin check packages/pi-roam-context-control`
Expected: exit 0, no errors. (If it refuses the optional peer meta, stop and report — the npm-side constraint and the staging policy must both hold.)

- [ ] **Step 11: install into the running Pi**

Run: `pi-roam plugin install packages/pi-roam-context-control --yes`
Expected: exit 0 — installed as a folder source and rolled out.

- [ ] **Step 12: prove it is loaded**

Run: `pi-roam plugin list --json`
Expected: `e4779.context-control` present, on, coming from the folder source.

- [ ] **Step 13 (optional, not blocking): the stub fires**

The next request of any session on this Pi carries `[context-control] stub loaded` as its last message; in a draft session, asking the model to quote the last line of its context confirms it. The transcript stays clean (the line is request-only).

- [ ] **Step 14: commit**

```bash
git add packages/pi-roam-context-control package.json
git commit -m "feat(pi-roam-context-control): plugin folder that loads on this Pi"
```

The pre-commit gate runs typecheck (staged `.ts` under `packages/`); it must pass.

---

### Task 2: The meter line (pure)

**Files:**
- Create: `packages/pi-roam-context-control/meter.ts`
- Create: `packages/pi-roam-context-control/test/meter.test.ts`

**Interfaces:**
- Consumes: nothing (pure; no p4 imports yet).
- Produces: `type MeterReading = { tokens: number; contextWindow: number } | undefined`; `fmt(n: number): string`; `formatMeter(reading: MeterReading): string`.

- [ ] **Step 1: write the failing tests**

`test/meter.test.ts` (bun test, `node:assert/strict` + `node:test`), three cases — the shapes `packages/context-control/meter.ts` already uses, kept identical:

1. `formatMeter({ tokens: 41200, contextWindow: 128000 })` → `` `[context] 41.2k / 128.0k tokens (32.2%) · from the last reply; newest tool results may not be counted.` ``
2. `formatMeter(undefined)` → `` `[context] usage unknown (just compacted or no reply yet).` ``
3. `formatMeter({ tokens: 812, contextWindow: 32768 })` → `` `[context] 812 / 32.8k tokens (2.5%) · from the last reply; newest tool results may not be counted.` `` (below 1000 stays exact)

- [ ] **Step 2: run them to verify they fail**

Run: `cd packages/pi-roam-context-control && bun test test/meter.test.ts`
Expected: FAIL — `Cannot find module '../meter.ts'`.

- [ ] **Step 3: implement `meter.ts`**

`fmt(n)`: `n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n)` (shared shape with `packages/context-control/meter.ts`). `formatMeter(reading)`: unknown line when `reading` is undefined; otherwise `[context] ${fmt(tokens)} / ${fmt(contextWindow)} tokens (${((tokens / contextWindow) * 100).toFixed(1)}%) · from the last reply; newest tool results may not be counted.`

- [ ] **Step 4: run them to verify they pass**

Run: `cd packages/pi-roam-context-control && bun test test/meter.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: commit**

```bash
git add packages/pi-roam-context-control/meter.ts packages/pi-roam-context-control/test/meter.test.ts
git commit -m "feat(pi-roam-context-control): the meter line, format-identical to the pi-agent extension"
```

The gate runs typecheck and the root test suite (a `*.test.ts` is staged); both must pass.

---

### Task 3: The hook fires — the reading and the tail

**Files:**
- Modify: `packages/pi-roam-context-control/meter.ts` — add `latestReading`, `meterBeforeRequest`
- Modify: `packages/pi-roam-context-control/worker.ts` — replace the stub hook with `meterBeforeRequest`
- Modify: `packages/pi-roam-context-control/test/meter.test.ts` — add the hook unit tests and the harness test

**Interfaces:**
- Consumes: Task 2's `formatMeter`, `MeterReading`, `fmt`.
- Produces: `latestReading(api: HookApi, context: Context): Promise<MeterReading>`; `meterBeforeRequest(request: { readonly messages: readonly Message[] }, api: HookApi, context: Context): Promise<{ readonly messages: readonly Message[] }>`; the extension `e4779.context-control.meter` wired in `worker.ts`; the stub line gone.

- [ ] **Step 1: write the failing unit tests for `meterBeforeRequest`**

A fake `api` standing in for `HookApi` (shape from `pi-durable/dist/harness/types.d.ts`): `entries(query, limit, cursor, context)` returning a page of `EntryRecord`, `models.getModel(provider, modelId)` returning `{ contextWindow } | undefined`, `agent(context)` returning `{ model: { provider, id } }`. Cases:

1. Entries whose newest assistant message carries `usage` `{ input: 41200, cacheRead: 1000, cacheWrite: 200 }`, window 128000 → the returned messages are the input messages plus one user message whose text is exactly `[context] 42.4k / 128.0k tokens (33.1%) · from the last reply; newest tool results may not be counted.`, and it is the **last** message.
2. No assistant message with `usage` → the unknown line.
3. A `pi.compaction` entry newer than the last usage-bearing assistant message → the unknown line.
4. `models.getModel` returns undefined → the unknown line.

- [ ] **Step 2: run them to verify they fail**

Run: `cd packages/pi-roam-context-control && bun test test/meter.test.ts`
Expected: FAIL — `meterBeforeRequest` is not exported.

- [ ] **Step 3: implement `latestReading` and `meterBeforeRequest` in `meter.ts`**

`latestReading`: read the newest committed entries (small limit, 8); take the newest assistant message carrying `usage`; tokens = `input + cacheRead + cacheWrite`; return undefined when a `pi.compaction` entry is newer than that message or there is none; window from `api.models.getModel(agent.model.provider, agent.model.id)?.contextWindow`, undefined when the model is unknown. `meterBeforeRequest`: `formatMeter(await latestReading(api, context))`, tail-append it as one user message: `{ messages: [...messages, { role: "user", content: [{ type: "text", text: line }] }] }`. Type-only imports from `@earendil-works/p4/v1/worker`; read the `EntryRecord` shape from `pi-durable/dist/harness/types.d.ts` for the assistant/compaction discrimination.

- [ ] **Step 4: run them to verify they pass**

Run: `cd packages/pi-roam-context-control && bun test test/meter.test.ts`
Expected: PASS (the three Task-2 cases plus the four new ones).

- [ ] **Step 5: write the harness test (integration guard)**

On `testHarness` (`@earendil-works/p4/v1/testing`): load the plugin folder — resolve its path from the test file (`new URL("..", import.meta.url)`) so the suite works from any cwd; `respond([...])` one faux assistant message, `ask("hi", ctx)`. Assert: `h.errors` is empty (the facet loaded clean), the submission settles, and the conversation's entries hold no entry whose text contains `[context]` — reach the conversation through `(await h.harness(ctx)).durable` (the same handle the rc-tally recipe uses; check its entries reader in `pi-durable/dist/harness/types.d.ts`). If that handle exposes no entries reader, keep the errors and settled assertions and move the cleanliness check to Task 4's live verification.

- [ ] **Step 6: wire `worker.ts`**

Replace the stub hook body with `meterBeforeRequest` (imported from `./meter.ts`); the extension name stays `contextControlPlugin.id("meter")`.

- [ ] **Step 7: run the whole suite**

Run: `cd packages/pi-roam-context-control && bun test`
Expected: PASS (all tests).

- [ ] **Step 8: commit**

```bash
git add packages/pi-roam-context-control/meter.ts packages/pi-roam-context-control/worker.ts packages/pi-roam-context-control/test/meter.test.ts
git commit -m "feat(pi-roam-context-control): request-only meter line on every request"
```

---

### Task 4: Gates green, live proof, README

**Files:**
- Modify: `packages/pi-roam-context-control/README.md` — the usage section

**Interfaces:**
- Consumes: the working plugin from Task 3.
- Produces: nothing further — the stage ends green.

- [ ] **Step 1: typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 2: root test suite**

Run: `npm test`
Expected: PASS, and the output counts the package's tests — bun discovers `packages/pi-roam-context-control/test/*.test.ts` recursively. If bun does not pick them up, name the path in the root `test` script and re-run.

- [ ] **Step 3: `tsk check .`**

Run: `tsk check .`
Expected: PASS.

- [ ] **Step 4: roll out and prove live**

Run: `pi-roam apply`
Expected: the changed plugin is built and rolled out. Then the next request of any session on this Pi carries the meter line as its last message: ask the executing agent (or, if it cannot observe its own request, ask the person for one message in a draft session) to quote the last message of its context — it quotes `[context] …` (or the unknown line right after a compaction). Also confirm the session's transcript holds no `[context]` text.

- [ ] **Step 5: README usage section**

What the line means (`from the last reply; newest tool results may not be counted`), the unknown case, and how to silence it: `pi-roam plugin off e4779.context-control`.

- [ ] **Step 6: commit**

```bash
git add packages/pi-roam-context-control/README.md package.json
git commit -m "docs(pi-roam-context-control): usage section; gates green"
```

(Only if Step 2 changed the root `test` script; otherwise `git add packages/pi-roam-context-control/README.md`.)

---

## After this plan

- Stage 2 (red-zone warning) needs the pi-roam forced-compaction threshold seam (`HarnessSettings.compaction`) — unresearched; its own spec.
- Stage 3 (`prune_context`) belongs with or after the pi-vcc compaction face (separate repo).
- The pi-vcc design doc and plan still carry the meter as a goal / Task 4 — the two-line follow-up from the spec's D3 (meter → non-goal of that face).
- Release: raise the version, add `pi-roam-context-control` to `publish.yml`'s pack list, register the trusted publisher on npm; when p4 is on npm, drop the optional peer meta and the local link.