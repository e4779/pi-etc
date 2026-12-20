# Design: pi-roam memory door (continuity + topics on a shared OKF base)

**Date:** 2026-12-20
**Status:** proposed (awaiting builder check + operator approval)
**Size:** project (two workstreams: base migration + door plugin)

## Intent and why

The agent's working memory lives in two pi-agent extensions that both hook
`before_agent_start`:

- **pi-topic-memory** (`~/.pi/agent/topics`, 1467 topics): OKF knowledge,
  match-injected per turn by lexical retrieval. The operator's knowledge base.
- **pi-continuity** (`packages/continuity`): a self-improving journal of
  behavioral notes, push-injected into the system prompt every turn. The
  agent's identity/discipline layer.

The operator is rolling from pi-agent to Pi Roam. Pi Roam has no
`before_agent_start`, but source-verified research (2026-12-20) found two
sanctioned per-turn doors, both installable as always-installed extensions via
the `HarnessPlugins` registry:

1. `PromptSection.render` — fires before every model request; Durable diffs
   sections into a minimal `pi.system` patch, so static text is sent once and
   cached afterwards.
2. `hook(GenerationTask, { beforeRequest })` — sees the full `messages` array
   per request attempt and may return modified messages used **for that request
   only** (no transcript pollution). The precise analog of `before_agent_start`.

This design carries both memory layers into Pi Roam through **one** plugin (the
"door"), on top of a single shared knowledge base. The two layers stay separate
engines (different injection policies and storage are deliberate), but share one
door — matching the operator's existing three-layer split (continuity push /
topics pull / pi-recall episodic), which mirrors Letta's core/archival/recall
memory hierarchy.

## Goals / non-goals

- **Goal:** one pi-roam plugin gives a session's agent continuity push (static
  section) + topics pull (`beforeRequest` hook) + a small write/search tool
  surface.
- **Goal:** `~/kn` becomes the single shared base — one private git repo holding
  topics, the continuity journal, and `_sources` (reserved for a future PixelRAG
  card index). Operator decision: reformat the existing repo rather than add
  another one.
- **Goal:** reuse pi-topic's harness-agnostic core (store + lexical retrieval)
  by vendoring; do not rewrite search.
- **Goal:** gardening (distill/consolidate) happens as periodic subagent jobs,
  not in-plugin lanes.
- **Goal:** pi-agent keeps working during the transition (its pi-topic points at
  `~/kn` via `$PI_TOPICS_HOME`), then retires.
- **Non-goal:** a full fork/port of pi-topic (no distill/consolidate/quality/jev
  lanes inside the plugin).
- **Non-goal:** a PixelRAG container in this design (future workstream; the base
  must not block it — `_sources` is reserved).
- **Non-goal:** web-search replacement (settled separately: browser search via
  selkies Chrome).
- **Non-goal:** per-place curation UI / thing kind in v1 (prompt-only injection;
  browsing via git/files). A `thingHarness`-based per-place variant is the
  documented evolution path, not v1.
- **Non-goal:** translating the 1467 Chinese topics (a GLM distill artifact) in
  this design; migrate as-is, the language fix is a separate small task.

## Anti-goals

- **No prompt-cache churn:** the continuity section text changes only when its
  content changes; topic injection rides the request-only hook, never the system
  prompt.
- **No new host services in v1:** the door is pure TS inside Pi Roam; no daemon,
  no GPU, no container.
- **No unreadable git history in `~/kn`:** auto-commits stay per-change
  (pi-topic's write-through model).

## Constraints

- Pi Roam API: `@earendil-works/p4`. Model plugin in this repo:
  `packages/pi-roam-context-control/` (`plugin.json` + `plugin.ts` + `worker.ts`
  + `test/`).
- pi-topic core is Apache-2.0; vendoring requires attribution (LICENSE/NOTICE).
- `okf` CLI is **not** installed on hlab; validation comes from the vendored core
  (`okf.ts`) or an official validator found at migration time.
- GPU is shared with `llama-server` (~13/16 GiB used); irrelevant for the door
  (lexical search, no model calls).
- pi-etc conventions: npm workspaces, per-package README + tests, design docs in
  `docs/superpowers/specs/`.

## Approaches

**A. Thin door + vendored core (chosen).** One new pi-roam plugin: a
`HarnessPlugins` extension with (1) a continuity section, (2) a `beforeRequest`
topics hook, (3) small tools. Vendored harness-agnostic modules from pi-topic
(store/retrieval/config/paths/yaml/okf). Gardening = subagents. The pi-agent
extension keeps running against the same store during transition. *Trade-off:*
no in-plugin lanes; search logic is pinned to the vendored snapshot.

**B. Full fork + port of pi-topic.** Port all host wiring + lanes to the pi-roam
API. *Rejected:* fan56 actively develops upstream (a fork diverges); ~20 modules
+ lanes + jev is the bulk of the work; the lanes' value (curbing sprawl) is
covered by subagent gardening, and the operator has said sprawl is not a problem.

**C. Shared core package + adapters for both harnesses.** Extract `kb-core`,
adapt pi-agent + pi-roam. *Rejected for now:* pi-agent is being retired, so a
second adapter is short-lived; revisit only if another harness consumer appears.
(pi-topic's own dsh/pi split proves the pattern works when needed.)

## The design

### The base: `~/kn`

`~/kn` (private git, currently OKF v0.1, 292 curated concepts in 9 bundles +
264 `_sources`) becomes the single store. Operator decision: "обновить, привести
к виду pi-topic — это окей"; the migration is delegated to a series of subagents
(routine + analysis).

- **Layout:** pi-topic's store layout at the repo root — `topics/` (flat OKF
  v0.2 concept docs), `meta/` (`config.json`, `index.md`, `backlinks.json`),
  plus siblings `continuity/` (JSONL journal) and `_sources/` (unchanged). The
  9 bundles' 292 concepts migrate into `topics/` (upgraded v0.1→v0.2, themes
  carried by tags); bundle dirs retire. Rationale: one flat store makes
  `$PI_TOPICS_HOME=~/kn` work for pi-agent with zero adaptation, and tags carry
  what bundles carried.
- **History:** topic history preserved via `git subtree` merge of
  `~/.pi/agent/topics` if clean; otherwise copy + a provenance merge commit.
  Either way, one repo and one history going forward.
- **Version:** upgrade to OKF v0.2 (the pi-topic core expects it); kn AGENTS.md
  invariants updated to match (no bundles → tags; `_sources` stays outside
  `topics/`).
- **Continuity journal:** placed at `~/kn/continuity/` (operator delegated the
  location; operator decision: stays non-OKF). *Correction after builder-check:*
  the live store (continuity v0.7) is **not** JSONL — it is an atomic-note store
  (~910 content-addressed `.json` note files under `global/`, plus per-project
  scopes), read via continuity's fold engine (`notes.ts`/`journal.ts` →
  `currentSnapshot`: delta application, `supersedesFile` chains, active filter,
  importance sort). The door imports that fold engine from
  `packages/continuity` (same repo) rather than writing a line reader; the
  migration copies the note-file directories verbatim. **Operator decision
  (2026-12-20):** the ~2,000 project-scoped notes are preserved per-project in the
  store; the v1 door reads only the `global/` scope (no place→scope mapping in
  v1); a place→scope mapping — so project notes inject in their own sessions — is
  a v2 step.
- **Language:** content migrated as-is (Chinese topics stay); the distill
  language fix is a separate task and does not block.

### The door plugin: `packages/pi-roam-memory-door`

`@e4779/pi-roam-memory-door`, modeled on `pi-roam-context-control`. One
always-installed `HarnessPlugins` extension (no holding, every conversation)
contributing:

1. **Section — continuity push.** Renders active continuity notes,
   importance-ordered, per-kind caps + total token budget (defaults from
   continuity's `inject.ts`: 800 tokens, 8/kind), emission order cache-stable
   `(createdAt, id)`. Text changes only when content changes.
2. **Hook — topics pull.** `hook(GenerationTask, { beforeRequest })`: reads the
   last user message, runs vendored lexical retrieval (CJK bigrams + words + tag
   weights + `depends` graph walk), appends matched topic pointers (pointer mode,
   topK=4, per-topic 300 tok, total 1500 tok — pi-topic defaults, read from
   `~/kn/meta/config.json`) to the messages **for that request only**.
   Session-level dedup + distill-echo suppression. No system-prompt writes → no
   cache churn.
3. **Tools — small write surface.** `kb_save` (persist/revise a topic),
   `kb_observe` (atomic observation for later gardening), `kb_search` (manual
   search). Exact registration/naming per p4 conventions (builder decides:
   extension `tools` vs namespace); modeled on pi-topic's
   `topic_save`/`topic_observe`/`topic_search`. Writes are git-committed
   write-through (actor `pi-roam-memory-door`).

**Config:** `~/kn/meta/config.json` (pi-topic's key set: `autoInject`, `topK`,
`perTopicBudget`, `totalBudget`, `matchThreshold`, `injectMode`, `graphDepth`,
...). The door is read-only toward config; changes via file/git.

**Vendored core:** a `vendor/` directory inside the package (store.ts,
retrieval.ts, config.ts, paths.ts, yaml.ts, okf.ts + minimal types), copied from
fan56/pi-topic-memory at a pinned commit, with LICENSE/NOTICE attribution.
Extraction to a shared `kb-core` package only if a second consumer appears.

### Gardening (subagents, not lanes)

Periodic subagent jobs with read/write/edit/bash + git, instructed by an updated
kn AGENTS.md: merge duplicates, promote draft→stable, deprecate stale, refresh
metadata, one commit per change (pi-topic's consolidate-lane semantics,
reimplemented as agent work). Cadence: operator-triggered first ("причесать
топики"), scheduled later if desired. No new code. This is what closes the
"84% draft" sprawl without heavy in-plugin lanes.

### Continuity refine (subagent, not frozen)

**Operator decision (2026-12-20): continuity is not frozen in v1 — the
self-improvement loop survives.** The door keeps continuity read-only (its tools
are topics-only), so the refine/decay loop moves to a periodic subagent job
mirroring gardening: read the recent trajectory, propose evidence-backed note
deltas, journal them through continuity's existing refine semantics (`/refine`).
The door's section render records injection counts so decay keeps working; where
those machine-local counters live after the move is a builder detail. No new door
code beyond the injection counter.

### pi-agent transition and retirement

During transition: pi-agent's pi-topic runs with `PI_TOPICS_HOME=~/kn` — same
store, same git history, actor-tagged commits. Both harnesses read/write `~/kn`
on the same filesystem (no sync). Conflict risk is low (sequential atomic
commits); git is the arbiter. When the operator retires pi-agent: remove the
extension, keep the store.

## Work order and sizing

1. **`~/kn` migration** (subagents; can run parallel with 2): inventory +
   v0.1↔v0.2 diff; upgrade the 292 concepts; subtree/copy the 1467 topics;
   update kn AGENTS.md; validate. *Size:* a day of subagent batches.
2. **Door plugin** (this repo): vendor core; section; hook; tools; tests
   (section rendering, hook matching, budgets, dedup) modeled on
   `pi-roam-context-control/test`. *Size:* a focused project, ~1–2 sessions.
3. **Smoke on Pi Roam:** install the plugin, verify injection in a live session
   (`beforeRequest` content injection is unprecedented in the tree — test early),
   then point pi-agent at `~/kn`.
4. **Later (separate designs):** PixelRAG card index (container, ingest of
   invest-research/money docs, topic→card links); gardening schedule; distill
   language fix.

## What's left to the builder

- Exact tool registration surface (extension `tools` vs namespace) and parameter
  schemas.
- Whether the vendored core lives in `vendor/` or as a workspace package
  initially.
- subtree vs copy decision for topic history (decide at migration time,
  evidence-based).
- Test harness details per pi-etc conventions.

## Open questions (for the operator)

Resolved 2026-12-20 (operator): project-scoped continuity notes are preserved
per-project, the v1 door reads only `global/`, and the place→scope mapping is v2;
continuity is **not** frozen — the self-improvement loop survives via a subagent
refine job (see "Continuity refine").

Still open (non-blocking): gardening cadence (operator-triggered vs scheduled);
translation of the 1467 Chinese topics (never / opportunistically / batch).

## Builder-check resolutions (my calls, 2026-12-20)

- **Continuity store format** (builder Q1): corrected above — atomic-note store;
  the door imports the fold engine from `packages/continuity`. Not a question: the
  operator's "оставляем как есть" settles it.
- **pi-continuity write path during transition** (builder Q2): re-point
  pi-continuity's `store.dir` → `~/kn/continuity` (same pattern as
  `$PI_TOPICS_HOME` for pi-topic), carrying `counters.json`/`config.json` and the
  `.migrated-*` markers, so both harnesses write the same store and the push never
  goes stale. Avoids the split-brain the builder flagged.
- **Subagent gating** (builder Q5): the door respects the operator's existing
  `includeSubagents: false` — it gates subagent conversations out of push/pull/
  tools. Technical feasibility of conversation-kind gating in `beforeRequest` is a
  builder item (smoke-test early).
- **Project-scoped continuity notes** (builder Q3) and **continuity frozen?**
  (builder Q4): **operator decisions** (2026-12-20) — preserve per-project with
  v1 reading only `global/` (mapping is v2); continuity survives via a subagent
  refine job. Folded into the design above.

## Risks

- `beforeRequest` content injection is unprecedented in the plugin tree (built-ins
  use it observationally): mitigate with an early smoke test (step 3) before
  building the full surface.
- OKF v0.1→v0.2 differences are not yet diffed: the migration subagent's first
  task; if the delta is large, fall back to keeping kn at v0.1 and adapting the
  vendored core's reader.
- Vendored snapshot drifts from upstream: acceptable (pi-agent retires); re-sync
  only if a security fix lands.