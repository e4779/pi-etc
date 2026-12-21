# Design: pi-roam memory door (continuity + topics on a shared OKF base)

**Date:** 2026-12-20
**Status:** revised after skeptic review (2026-12-21); awaiting re-review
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
  section) + topics pull (`beforeRequest` hook) + a small tool surface
  (`kb_save`/`kb_observe`/`kb_search`/`kb_open`).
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
  prompt. On a fold error the section **rethrows** — `prompt.js` keeps the last
  shown text and reports the error (no churn, no silent loss); **never** `undefined`
  (a drop triggers a removal + re-add that resends the whole prompt) and never a
  silent swallow (hides diagnostics). The continuity `certTag` (computed from
  `i.cert` at render, `inject.ts:70-78`) is cleared on the selected items so the
  section stays byte-identical between content changes.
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

`~/kn` (private git, currently OKF v0.1, 275 curated concepts + 17 bundle
`index.md` files in 9 bundles + 366 `_sources` files) becomes the single store.
(Enumerate concepts with `find bundles -name '*.md' ! -name index.md` — 35 files
are nested below `bundles/<bundle>/`, invisible to a one-level glob; the old
"292" count was 275 concepts + 17 index files.) Operator decision: "обновить,
привести к виду pi-topic — это окей"; the migration is delegated to a series of
subagents (routine + analysis).

- **Layout:** pi-topic's store layout at the repo root — `topics/` (flat OKF
  v0.2 concept docs), `meta/` (`config.json`, `index.md`, `backlinks.json`),
  plus siblings `continuity/` (atomic-note journal, non-OKF) and `_sources/`
  (unchanged). The
  9 bundles' 275 concepts migrate into `topics/` (upgraded v0.1→v0.2, themes
  carried by tags); bundle dirs retire. Rationale: one flat store makes
  `$PI_TOPICS_HOME=~/kn` work for pi-agent with zero adaptation, and tags carry
  what bundles carried.
- **History:** topic history preserved via `git merge --allow-unrelated-histories`
  of `~/.pi/agent/topics` (the topics repo has ~4646 commits). Worktree dirtiness
  is irrelevant — merge reads the object DB, not the worktree — so there is **no
  "if clean" gate**: merge regardless of `git status` (commit or stash any dirty
  `meta/backlinks.json` in the old repo afterwards). Fallback to copy + a
  provenance commit only if the merge itself conflicts (trees are disjoint, so it
  should not). One repo and one history going forward.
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
  a v2 step. **Store-root caveat (skeptic 2026-12-21):** continuity's
  `currentSnapshot` resolves the store via `~/.pi/agent/continuity/config.json`
  (`store.dir`), **not** `~/kn` — and on a fresh HOME it *creates*
  `~/.pi/agent/continuity/.migrated-global-*`. So the door's continuity root is
  owned by pi-agent's config path: A3's repoint of `store.dir` → `~/kn/continuity`
  is what makes `currentSnapshot` read the shared store; document this rather than
  assume the root is `~/kn`.
- **Language:** content migrated as-is (Chinese topics stay); the distill
  language fix is a separate task and does not block.

### The door plugin: `packages/pi-roam-memory-door`

`@e4779/pi-roam-memory-door`, modeled on `pi-roam-context-control`. One
always-installed `HarnessPlugins` extension (no holding, every conversation)
contributing:

1. **Section — continuity push.** Renders active continuity notes,
   importance-ordered, per-kind caps + total token budget (defaults from
   continuity's `inject.ts`: 800 tokens, 8/kind), emission order cache-stable
   `(createdAt, id)`. Text changes only when content changes. On a fold error the
   section **rethrows** — `prompt.js` keeps the last shown text and reports the
   error (no churn, no silent loss); never `undefined` (a drop resends the whole
   prompt) and never a silent swallow (hides diagnostics). The `certTag` (computed
   from `i.cert` at render, `inject.ts:70-78`) is cleared on the selected items so
   the block stays byte-identical between content changes.
2. **Hook — topics pull.** `hook(GenerationTask, { beforeRequest })`: takes the
   query from the **newest committed input entry** — extracted via `saidParts`
   (below) — **never** from `request.messages`' "last user message" (skeptic
   r3 2026-12-21,
   CRITICAL: `beforeRequest` hooks **chain** (`generation.js:143-148`) and
   `pi-roam-context-control`, always installed and sorting first by plugin name,
   tail-appends a `user`-role meter line at ≥65% usage (`meter.ts:240-247`) — so
   reading the last user message from `request.messages` retrieves against the
   meter text and topics pull silently fails in every long session). Runs vendored
   lexical retrieval (CJK bigrams + words + tag weights + `depends` graph walk),
   appends matched topic pointers (pointer mode, topK=4, per-topic 300 tok, total
   1500 tok — pi-topic defaults, read from `~/kn/meta/config.json`) to the messages
   **for that request only**.
   **Dedup is per-run, with NO session-level set and NO echo suppression** (skeptic
   r3 2026-12-21 — echo is dead code: upstream `echoSlugsSync` is session-scoped +
   provenance-based on a distill lane the door does not have, and `Context` carries
   no shared state across tasks so a tool's `kb_save` cannot reach the generation
   hook; a prior-message suppression set starves follow-up turns because pointers
   are request-only and never in the transcript). The same matched block re-injects
   on every request of the current run (tool rounds, retries); a new user message
   recomputes. **The run key is the newest committed input entry** (skeptic r4
   2026-12-21, correcting r3's kind-exclusion list): the newest entry whose kind
   is the harness input kind — live stores commit every turn as `pi.harness.input`
   (`pi.user` never appears; an agent-to-agent or subagent message is committed as
   `pi.harness.input` too, so the run key advances for them; r3's "NOT pi-durable's
   `InputEntry`" exclusion was false for pi-roam and, read as an exclusion, made
   the predicate never match) — guarded by `model?.[0]?.role === "user"`;
   compaction/reset/assistant/tool-result entries are excluded by kind. **The
   query is extracted from that entry via `saidParts()`**
   (`@earendil-works/p4/v1/harness`, precedent `history-excerpts.ts:94-101`): in
   pi-roam `model[0].content` is never a plain string — it is the input draft's
   text-part array (sender block first, chat digest after, mention expansions
   last, `contract.d.ts:215-230`); `saidParts` returns the parts after the sender
   block and before the expansions, by position, never by reading text, so a
   `@skill` mention's whole-SKILL.md dump stays out of the query; `String(content)`
   or a naive join would retrieve against the sender block + expansions (r4
   CRITICAL). **Paging:** `api.entries` (4-arg: query with `minEntryId`/
   `maxEntryId`/`order`, `limit`, `cursor`, `context`; `Page = {items, next?}`,
   default order descending) may not reach the newest input entry in one page —
   measured: up to 266 entries / 1.17 MB before it, 9 of 93 conversations over 100
   entries — so page on `next` until an input entry is found, and bound later
   scans of the same run with `minEntryId` (r4 WARNING). **A mid-run steer is a
   new input entry** (r4 WARNING): the run key follows it and pointers follow the
   current question — accepted, not a bug. No system-prompt writes → no cache churn.
3. **Tools — small surface.** `kb_save` (persist/revise a topic), `kb_observe`
   (atomic observation for later gardening), `kb_search` (manual search), and
   **`kb_open`** (slug → full conclusion/body). `kb_open` is **required**, not
   optional: pointer mode injects only titles + one-liners (the model pulls full
   content via `topic_open` upstream — `digest.ts:104`, `tools.ts:124`), so without
   an open tool the model can never read a topic body and the whole topics-pull
   premise is unmet. `kb_search` also returns pointers, so `kb_open` is the only
   path to knowledge. All four are `scope: "main"` (subagent conversations get
   none — gating per builder-check Q5). Exact registration/naming per p4
   conventions (builder decides: extension `tools` vs namespace); modeled on
   pi-topic's `topic_save`/`topic_observe`/`topic_search`/`topic_open`. Writes are
   git-committed write-through; the commit **message** carries
   `pi-roam-memory-door` (the `actor` option stamps only `generated.by`,
   `store.ts:129-133`, not the author — `git.ts:89` hardcodes `pi-topic-memory`).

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
The door records injection counts so decay keeps working — but **once per new user
entry, not per render** (skeptic 2026-12-21: the section renders per request, so
per-render counting inflates decay N× on a multi-request run, and during transition
pi-agent counts the same turn again), with `.catch` on the journal lock (which
throws after 10 s; `void` does not catch it → unhandled rejection in the worker).
Machine-local counters stay at `~/.pi/agent/continuity/counters.json` (hardcoded
`countersPath()`, `counters.ts:43`) — only the note files move. No new door code
beyond the injection counter.

### pi-agent transition and retirement

During transition: pi-agent's pi-topic runs with `PI_TOPICS_HOME=~/kn` — same
store, same git history, actor-tagged commits. Both harnesses read/write `~/kn`
on the same filesystem (no sync). Conflict risk is low (sequential atomic
commits); git is the arbiter. When the operator retires pi-agent: remove the
extension, keep the store.

## Work order and sizing

1. **`~/kn` migration** (subagents; can run parallel with 2): inventory +
   v0.1↔v0.2 diff; upgrade the 275 concepts; merge the 1467 topics;
   update kn AGENTS.md; validate. *Size:* a day of subagent batches.
2. **Door plugin** (this repo): vendor core; section; hook; tools; tests
   (section rendering, hook matching, budgets, dedup) modeled on
   `pi-roam-context-control/test`. *Size:* a focused project, ~1–2 sessions.
3. **Smoke on Pi Roam:** install the plugin, verify injection in a live session
   (mirror `pi-roam-context-control`'s harness tests — the path is proven, but
   verify the door's own section + hook + per-run dedup + `kb_open`), then point
   pi-agent at `~/kn`.
4. **Later (separate designs):** PixelRAG card index (container, ingest of
   invest-research/money docs, topic→card links); gardening schedule; distill
   language fix.

## What's left to the builder

- Test harness details per pi-etc conventions.

(Tool registration surface and `vendor/`-vs-package are decided in the plan —
B6 and B2 respectively; not left open here.)

## Open questions (for the operator)

Resolved 2026-12-20 (operator): project-scoped continuity notes are preserved
per-project, the v1 door reads only `global/`, and the place→scope mapping is v2;
continuity is **not** frozen — the self-improvement loop survives via a subagent
refine job (see "Continuity refine").

Resolved 2026-12-21 (operator): gardening is **on-demand** ("раз в неделю
запустить сессию и попросить разобрать заметки"), not scheduled — scheduling is
over-engineering.

Still open (non-blocking): translation of the 1467 Chinese topics (never /
opportunistically / batch).

## Builder-check resolutions (my calls, 2026-12-20)

- **Continuity store format** (builder Q1): corrected above — atomic-note store;
  the door imports the fold engine from `packages/continuity`. Not a question: the
  operator's "оставляем как есть" settles it.
- **pi-continuity write path during transition** (builder Q2): re-point
  pi-continuity's `store.dir` → `~/kn/continuity` (same pattern as
  `$PI_TOPICS_HOME` for pi-topic). **Correction (skeptic 2026-12-21, matches plan
  A3):** continuity v0.6+ keeps `config.json`/`counters.json` **machine-local by
  design** — only the note-file directories move. `countersPath()` is hardcoded to
  `~/.pi/agent/continuity/counters.json`, so both harnesses share counters through
  that one path and decay keeps working. Do **not** carry counters/config into
  `~/kn`. Also: the door's continuity root is resolved through
  `~/.pi/agent/continuity/config.json` (`store.dir`), not hardcoded to `~/kn` —
  A3's repoint is what makes `currentSnapshot` read `~/kn/continuity`; document
  this rather than assume it.
- **Subagent gating** (builder Q5): the door respects the operator's existing
  `includeSubagents: false` — it gates subagent conversations out of push/pull/
  tools. **Mechanism (skeptic re-review 2026-12-21):** `Context` carries no kind
  field (`{abortSignal, telemetry, value(), toString()}` — `Object.keys(context)`
  shows none), so `isSubagent(context)` is unbuildable, and `topLevel()` requires
  `Pick<ToolExecutionApi,"commit"|"conversationId">` which a hook cannot build.
  Gate from the facet closure:
  `self.registry(SessionSettings).value.conversations.get(conversationKey(api.conversationId))?.name !== undefined`
  (`contract.worker.ts` KnownSettings; `name` required in `SpawnArgs`, carrier
  awaits it before the first message — `tasks.ts:163-167`), plus `scope: "main"`
  on the kb tools so subagents never see them. B1 is a harness test (copy
  `meter.harness.test.ts`), not a throwaway probe — the injection-through-
  `beforeRequest` path is already proven in `pi-roam-context-control`.
- **Project-scoped continuity notes** (builder Q3) and **continuity frozen?**
  (builder Q4): **operator decisions** (2026-12-20) — preserve per-project with
  v1 reading only `global/` (mapping is v2); continuity survives via a subagent
  refine job. Folded into the design above.

## Risks

- `beforeRequest` content injection: **no longer unprecedented** —
  `pi-roam-context-control` (same repo) already injects via two `beforeRequest`
  hooks with harness tests proving "reaches the model" + "never in the transcript"
  (`generation.js:143-149,605` consumes the return). Mitigated by mirroring that
  package's test pattern (B1).
- OKF v0.1→v0.2 differences: the migration subagent runs the vendored `parseTopicDoc`
  over all 275 concepts first (A1 Step 1). **Measured (skeptic re-review 2026-12-21,
  ran it):** 235/275 parse OK with zero `generated` fields — `generated` is
  OPTIONAL (`okf.ts:185-188` defaults a missing one; the first review's "REQUIRED"
  claim was false, do NOT add it to all 275). The **40 real failures** are three
  classes: 33× block-scalar YAML (`description: >`/`|` — the vendored `yaml.ts`
  throws), 4× non-string list entries, 3× `status: alive|dead` (v0.2 only accepts
  `draft|stable|deprecated`; on `type: source` files). A1 Step 2's mapping and A4
  Step 1's recipe must name these three conversions. Also `store.ts:275-298`
  swallows `OkfError` per file (unparseable topics vanish silently), so the
  migration validates with `parseTopicDoc` and `getRoster()` logs `brokenTopics()`
  (filenames, `store.ts:318`).
- Vendored snapshot drifts from upstream: acceptable (pi-agent retires); re-sync
  only if a security fix lands.