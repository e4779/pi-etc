# Pi Roam context meter — design (stage 1)

Date: 2026-12-19 · Status: draft, pending operator approval
Target: new package `packages/pi-roam-context-control` in this repo, published
later as `@e4779/pi-roam-context-control` (name free on npm, checked 2026-12-19)

## Intent and why

Freehand's insight, again: the model should see its own context usage and
curate its context; the harness only supplies the meter. On pi-agent that is
`packages/context-control` (`@e4779/pi-context-control`). Pi Roam is becoming
the primary harness, and its sessions run local models with small windows
(this one: qwen4-35b-a3b) — the meter matters more here than anywhere.

Stage 1 ports the meter line only: one request-only line per request, no
compaction trigger. It doubles as the spike that proves pi-roam plugin
mechanics (folder load, hook firing, esbuild resolution, test harness) for the
later compaction face of the pi-vcc fork — which stays a separate repository
because it is a fork.

## Decisions (operator, 2026-12-19)

- **D1. Home: this repo.** `packages/pi-roam-context-control/`, next to the
  old `packages/context-control/`. Not a new repository. Published later as an
  npm package: `publish.yml` packs an explicit list, so the package joins it
  only when a release is wanted.
- **D2. Stages.** 1 = the meter line. 2 = the red-zone warning. 3 =
  `prune_context` (with or after the compaction face).
- **D3. The meter is not part of the pi-vcc face** (settled at the end of
  an earlier session): pi-vcc = compaction only. The matching edits there
  (meter → non-goal, Task 4 out of its plan) are a separate two-line
  follow-up in that repo, not part of this plan.

## The seam (researched 2026-12-19 against release 202612180431)

- `beforeRequest({ messages })` replaces the messages **for that request
  only** (and all its attempts/recoveries). The meter tail-appends one user
  message carrying the line: the transcript stays clean and the cached prompt
  prefix stays byte-identical. A prompt **section** is rejected: it renders
  every request and its changing number drops the prompt cache.
- **No state.** `beforeRequest` reads the newest committed entries
  (`HookApi.entries()`, small limit), takes the newest assistant message that
  carries `usage`; tokens = `input + cacheRead + cacheWrite`; when a
  `pi.compaction` entry is newer than that message, or there is none, the
  reading is unknown. The window comes from
  `api.models.getModel(provider, modelId).contextWindow`. A task memo would
  vanish between runs; hooks cannot write anyway (`HookApi` is read-only plus
  a task memo); a module-level cache is refused by the testing rules.
- **Line format identical to `packages/context-control`:**
  `[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool
  results may not be counted.` — and for unknown usage:
  `[context] usage unknown (just compacted or no reply yet).`

## Goals

- **G1.** The meter line on every request, format identical to the pi-agent
  extension (same tests' shapes).
- **G2.** The plugin loads on this Pi from a folder source, its hook fires,
  and the transcript stays clean — the mechanics spike, proven by tests plus
  one live session.
- **G3.** Publish-ready shape: `plugin.json`, README, peer dependency on
  `@earendil-works/p4` — a later release is one line in `publish.yml`.
- **G4.** Green under pi-etc's gates: typecheck, root test, pre-commit.

## Non-goals

- The red-zone warning (stage 2 — the pi-roam forced-compaction threshold
  seam, `HarnessSettings.compaction`, is unresearched).
- `prune_context` or any compaction trigger (stage 3 — today it would fire
  the built-in LLM compaction; on local models that is exactly what we avoid
  until the pi-vcc face lands).
- Per-plugin toggles or settings: the platform switches the whole plugin off;
  a kind + store + Settings face for one boolean is deferred (the same call
  the pi-vcc plan made).
- Any change to `packages/context-control` — the pi-agent side stays.
- The pi-vcc compaction face — separate repo, separate plan.

## Anti-goals

- No prompt section (prompt cache). No LLM calls. No writes from hooks.
  No fork or patch of p4 / pi-durable.

## Constraints (they shape the design)

- Facets are built by chord through esbuild: relative imports only inside the
  plugin's repository root; `@earendil-works/*` forbidden in `dependencies`
  (peer only); no literal dynamic `import()`, no `import.meta`, no top-level
  await.
- A folder source is linked in place: its dependencies are installed by hand;
  after a `package.json` change — `npm install` there, then restart the Pi.
- Tests run under `node --test` with `@earendil-works/p4/v1/testing/register`.
  `testHarness` has no direct reader for replaced messages — verify
  indirectly: entries stay clean, and the request the model received ends
  with the line.
- pi-etc wiring: the root `tsconfig.json` `include` must list the package;
  root `npm test` is bun, while the plugin suite needs the node register
  loader — wire it like `packages/continuity/tests/run.sh`. Bun also
  discovers `*.test.ts` recursively; whether it tolerates the p4-register
  suite is unverified — settled in Task 1 (runner line, exclusion if needed).
- Test against the installed release binary, not npm 1.10.0: pi-durable
  carries `## [Unreleased]` entries.
- `publish.yml` packs an explicit package list — nothing publishes by
  accident.

## Approaches considered

- **A. The meter inside the pi-vcc fork** — rejected at the end of an earlier session: the upstream proposal stays clean, and the meter touches nothing
  of the engine.
- **B. A new standalone repository** — rejected by the operator: do not
  multiply repositories; pi-etc is the home, the package publishes later.
- **C. (chosen) A package here, worker facet only, the stage-1 line.** Suite
  wiring: the node runner wired into root `npm test` (the continuity
  precedent) over bun compatibility (unverified risk).

## Plugin identity (my call, correctable)

- Package: `@e4779/pi-roam-context-control` — free on npm (checked
  2026-12-19).
- Plugin name (`plugin.json`): `e4779.context-control` — matches the schema
  pattern, scoped, unique on this Pi. The extension inside:
  `e4779.context-control.meter`.

## Left to the builder

- The exact minimal facet file set: `plugin.json`, `worker.ts`, README — and
  whether a `plugin.ts` main facet is required; settled against
  `pi-roam plugin new` / `p4/examples/hello` in Task 1.
- The bun/node test wiring detail: a `run.sh` line versus a root script line,
  and an exclusion if bun chokes on the suite.
- The tsconfig inclusion form: root `include` list (the whoami/co-author
  precedent) versus a package tsconfig plus a script line (the pi-recall /
  continuity precedent) — picked in Task 1.