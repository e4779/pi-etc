# pi-roam memory door — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One always-installed Pi Roam plugin (`@e4779/pi-roam-memory-door`) gives every session continuity push (static `PromptSection`), topics pull (`beforeRequest` hook, request-only), and `kb_save`/`kb_observe`/`kb_search`/`kb_open` tools — on `~/kn` as the single shared OKF base, while pi-agent keeps working against the same store.

**Architecture:** Thin door (design approach A): a `HarnessPlugins` extension whose section renders continuity notes folded by `packages/continuity`'s engine, whose hook runs vendored pi-topic lexical retrieval and appends matched topic pointers to the messages of one request only, and whose tools write through git. Vendored harness-agnostic core from fan56/pi-topic-memory at a pinned commit. Gardening and continuity refine are periodic subagent jobs, not plugin lanes.

**Tech Stack:** TypeScript, npm workspaces (pi-etc), `bun test` + `node:test`, `@earendil-works/p4` (optional peer), git.

**Spec:** `docs/superpowers/specs/2026-12-20-pi-roam-memory-door-design.md`

## Global Constraints

- Vendored source: fan56/pi-topic-memory pinned at commit `87cae58` (`~/.cache/checkouts/github.com/fan56/pi-topic-memory`), Apache-2.0 — `vendor/` carries LICENSE + NOTICE + VENDOR.md attribution.
- Door is read-only toward config; config changes happen via file/git only. Store root `~/kn`, config `~/kn/meta/config.json` (pi-topic key set via vendored `loadConfigSync`).
- Budgets: continuity section — `DEFAULT_INJECTION` from continuity (`maxTokens: 800`, `maxPerKind: 8`, `charsPerToken: 4`), order cache-stable; emission order `(createdAt, id)`. Topics pull — pointer mode, `topK: 4`, `perTopicBudget: 300`, `totalBudget: 1500`, `matchThreshold: 0.3` (pi-topic `CONFIG_DEFAULTS`, read from `~/kn/meta/config.json`). The 80/topic · 600 total cap lives in `service.ts:924-931` (the caller), **not** in `assemblePointer` (`digest.ts:325`) — vendoring `digest.ts` and passing 300/1500 works. At `topK: 4` the cap (~4×≤100 tok) never binds anyway, so the old "do not fix" note documented a non-difference; the config-read budgets stand.
- Write-through commits actor: `pi-roam-memory-door` (via `BundleStore` option `actor`).
- v1 continuity reads only the `global/` scope. Project-scoped notes exist in the store but are not injected in v1.
- Respect `includeSubagents: false` (live config value): subagent conversations get no push, no pull, no tools. **Gating mechanism (skeptic r3 2026-12-21):** `Context` carries no kind field (`{abortSignal, telemetry, value(), toString()}`), so `isSubagent(context)` is unbuildable; `topLevel()` requires `Pick<ToolExecutionApi,"commit"|"conversationId">` which a hook/section cannot build — **dropped**. Gate from the facet closure: `const s = self.registry(SessionSettings).value; if (s?.known === true && s.conversations.get(conversationKey(conversationId))?.name !== undefined) → subagent` (guard `known`: `SessionSettings.value` is `undefined|null|{known:false}|Known` — `contract.worker.ts:157`, harness guards `value?.known===false?null:value`, `runtime.ts:454`), plus `scope: "main"` on the kb tools. In a section use `input.conversationId` (not `api.`). B1 (a harness test) pins this.
- **Topics dedup is per-run, with NO session-level set, and NO echo suppression** (skeptic r3 2026-12-21 — the first fix over-corrected by adding a session-level `surfacedSlugs`; the second fix left echo suppression, which is dead code: upstream `echoSlugsSync` is session-scoped + provenance-based on a distill lane the door does not have, and `Context` carries no shared state across tasks so a tool's `kb_save` cannot reach the generation hook). The same matched block re-injects on every request of the current run (tool rounds, retries); a new user message recomputes. **The run key is the newest committed user-input entry**, defined as: newest entry whose `model[0].role === "user"` and whose kind is not `AssistantEntry`/`ToolResultEntry`/`SystemEntry` (compaction/reset count as a new run) — NOT a message id (pi-ai `UserMessage` is `{role, content, timestamp}`, no id), and NOT pi-durable's `InputEntry` (a different thing: an application kind for another agent's message). **The query is taken from that same committed entry's `model[0].content`** — never from `request.messages`' "last user message": `beforeRequest` hooks **chain** (`generation.js:143-148`) and `pi-roam-context-control` (always installed, sorts first by plugin name) tail-appends a `user`-role meter line at ≥65% usage (`meter.ts:240-247`, README:29) — so reading the last user message from `request.messages` retrieves against the meter text and topics pull silently fails in every long session (skeptic r3 CRITICAL). Use `api.entries` (4-arg: `query, limit, cursor, context`, `types.d.ts:1052-1071`) → `entry.model[0].content`. B4 + B5 pin this; B5 adds a harness case with a preceding user-message-appending hook; C1 Step 3 tests two requests.
- No prompt-cache churn: the section text changes only when note content changes; topic injection never touches sections or the system prompt. On a fold error the section **rethrows** — `prompt.js` keeps the last shown text and reports the error (no churn, no silent loss); do NOT return `undefined` (a drop resends the whole prompt) and do NOT swallow the error (hides diagnostics). The `certTag` (Date.now()-relative ages, computed from `i.cert` at render, `inject.ts:70-78`) is cleared on the selected items before render so the block stays byte-identical between content changes.
- **Surface parse failures:** `store.ts:275-298` swallows `OkfError` per file (unparseable topics vanish from the roster silently). Port `brokenTopics()`/`status()` and give them a runtime owner: `getRoster()` (B5) logs a warning with the `brokenTopics()` count on every cache refresh, so silent roster loss is visible in the session log (not just read by A4's migration guard). `brokenTopics()` returns **filenames** (`x.md`, `store.ts:318`), not slugs.
- **Injection counting:** record injection counts once per new user entry (not per render — the section renders per request, so per-render counting inflates decay N× on a multi-request run; during transition pi-agent counts the same turn again), with `.catch(err => log.warn(...))` on the journal lock (`withJournalLock` throws after 10 s; `void` does not catch → unhandled rejection; a bare `.catch(()=>{})` hides lock contention — log it). Machine-local counters stay at `~/.pi/agent/continuity/counters.json` (hardcoded `countersPath()`, `counters.ts:43`); only note files move.
- **Commit authorship:** the `actor` option stamps only `generated.by` (`store.ts:129-133`), not the git author (`git.ts:89` hardcodes `pi-topic-memory`). The write-through commit **message** must carry `pi-roam-memory-door` so both harnesses' commits are distinguishable in `git log`.
- pi-etc conventions (from `pi-roam-context-control`): unit tests run on a clean checkout without `@earendil-works/p4` linked; harness tests skip themselves when p4 is not linked; per-package README; root `typecheck` gains a conditional line for the new package.
- hlab invariants: at most 2 subagents in parallel; subagent reports under `~/.cache/<job>/`, never `/tmp`.

## Review Focus

Five input classes the spec implies whose failure would bite a user; each is pinned to a task's test below.

1. **Store missing or broken** (`~/kn/topics` absent, a topic file unparseable, continuity store empty): every request must still succeed — section **rethrows** on a fold error (`prompt.js` keeps the last shown text and reports it — no churn, no silent loss; never `undefined`, never a silent swallow), hook injects nothing, nothing crashes the session; parse failures are surfaced via `brokenTopics()` (logged by `getRoster()`), not silently dropped. → pinned in B3 (empty fold), B4 (empty roster), B2 (broken file skipped from roster + `brokenTopics()` surfaced), B5 (fold-error rethrow).
2. **CJK / no-whitespace queries**: 1467 topics are largely Chinese; tokenize must bigram CJK, and sub-threshold queries must inject nothing rather than garbage. → pinned in B4 (CJK hit test + `"zzzqqq"` miss test).
3. **Cache stability + per-run re-injection**: the continuity section must render byte-identical text across requests when notes are unchanged (order stable, `certTag` stripped); topic injection must stay request-only AND re-inject the same block on every request of a run (per-run dedup, not session-level — a session-level `seen` starves request 2+). → pinned in B3 (render-twice-identical test), B4 (two-call re-inject test), B5 (harness two-request test), B1 (transcript-clean verdict).
4. **Subagent gating**: with `includeSubagents: false`, a subagent conversation must see no section, no injection, no tools. `Context` carries no kind field — gate from the facet closure (`SessionSettings.conversations[name]`, guarded on `known`) + `scope: "main"` on kb tools. → pinned by B1 (harness test) + B5; verified live in C1.
5. **Concurrent writers**: pi-agent and Pi Roam both commit to `~/kn`; a commit conflict must surface as a tool error, never crash the session. → pinned in B6 (conflict test on a fixture repo).

## Dependency and parallelism map

```
A1 ──> A2 ──┐
   └─> A3 ──┼──> A4          (A2 ∥ A3; both before A4; A4 also needs B2's vendored parser)
B1 ──────────────────────────────┐          (B1 runs parallel with Part A)
B2 ──> B3 ──┐                   │
      B4 ───┴──> B5 ──> B6 ──> C1 ──> C2   (C1 needs Part A + B done)
```

At most 2 subagents at once (hlab rule). Part B tasks B2–B6 are executed in the pi-etc repo (worktree off `main` per superpowers:using-git-worktrees; cherry-pick the spec + this plan commit onto the worktree branch first). Part A tasks are subagent jobs against `~/kn` and `~/.pi/agent` — no pi-etc commits except none. **A4 depends on B2** (the vendored `parseTopicDoc`/`brokenTopics()` must exist before A4 can validate) — dispatch A4 only after B2 lands.

---

## Part A — `~/kn` migration (subagent jobs)

### Task A1: Inventory + OKF v0.1↔v0.2 diff report

**Files:**
- Create (report only): `~/.cache/kn-migration/01-inventory.md`

**Interfaces:**
- Produces: the field-mapping table, slug-collision list, merge-vs-copy-fallback verdict (merge is the decided path; copy only on conflict), okf-CLI verdict, and digest.ts vendor-closure verdict that A2/A4/B2 consume.

Dispatch one research subagent (native `subagent` tool). Its report must answer, with command output cited for every claim:

- [ ] **Step 1: kn census** — `git -C ~/kn status -sb`, log count; per-bundle concept counts; **run the vendored `parseTopicDoc` over ALL 275 concepts** (not 2–3 samples — sample-based diagnosis misses failures) and enumerate the failure classes with counts (the re-review found 40/275 fail: 33× block-scalar YAML `description: >`/`|`, 4× non-string list entries, 3× `status: alive|dead` on `type: source` files); the full set of v0.1 frontmatter fields used (rg over `bundles/`).
- [ ] **Step 2: v0.2 schema** — from `~/.cache/checkouts/github.com/fan56/pi-topic-memory/okf.ts` (`parseTopicDoc`, `TopicDoc`), a field-by-field mapping table v0.1→v0.2 covering the **measured** conversions (from Step 1's parser run, not guesses): (a) **flatten block scalars** — `description: >`/`|` must become single-line (the vendored `yaml.ts` throws on block scalars); (b) **remap `status: alive|dead` → `draft|stable|deprecated`** (v0.2 only accepts the latter three; `type: source` files use alive/dead); (c) **coerce non-string list entries to strings**; (d) themes→tags, type→?, link syntax v0.1 bundle-root-relative → v0.2 topics-root-relative. **`generated` is OPTIONAL** — `okf.ts:185-188` defaults a missing `generated` to `{by:"unknown", at:1970}`; only a present-but-malformed one throws (the first review's "REQUIRED" claim was false — do NOT add it to all 275). Ambiguities listed for operator, with the subagent's default choice.
- [ ] **Step 3: collisions** — filename sets of `find ~/kn/bundles -name '*.md' ! -name index.md` (recursive — 35 nested `.md` files = 27 concepts + 8 nested `index.md`, invisible to a one-level glob; baseline is **275 concepts + 17 top-level index.md = 292 .md files**) vs `~/.pi/agent/topics/topics/*.md`; `comm -12` result; proposed rename scheme for collisions.
- [ ] **Step 4: topics repo state** — `git -C ~/.pi/agent/topics status -sb`, branch name, commit count, tree layout (topics/, meta/, index.md at root?). **Verdict is merge regardless of worktree dirtiness** (merge reads the object DB, not the worktree — `git status` is irrelevant; the repo is currently dirty with ` M meta/backlinks.json`, which is fine). Copy + provenance commit only if the merge itself conflicts (trees are disjoint, so it should not). Note any dirty file to commit/stash in the old repo afterwards.
- [ ] **Step 5: continuity store** — note counts under `~/projects/dot-pi/common/continuity/{global,projects}`; `config.json` and `counters.json` contents; confirm `~/.pi/agent/continuity` is a symlink there.
- [ ] **Step 6: tooling** — is `okf` CLI installable (`command -v cargo`; is W4G1/okf reachable)? Fallback validation plan via vendored `okf.ts`. Also: `digest.ts` import closure — if every import is within {yaml, okf, paths, git, ilog, config, retrieval, store, embedding}, verdict "vendor digest.ts as 10th file"; else "extract assemblePointer + POINTER constants".

**Verification:** report exists at `~/.cache/kn-migration/01-inventory.md`; every numbered claim has its command output under it; collision list is empty or enumerated.

### Task A2: Merge the pi-topic store into `~/kn`

**Files:** none in pi-etc; `~/kn` git history only. Report: `~/.cache/kn-migration/02-merge.md`.

Depends on: A1 Step 4 verdict.

- [ ] **Step 1:** Merge (the expected path — **no "if clean" gate**; worktree dirtiness is irrelevant since merge reads the object DB): `git -C ~/kn remote add pi-topics ~/.pi/agent/topics && git -C ~/kn fetch pi-topics` then `git -C ~/kn merge pi-topics/<branch-from-A1> --allow-unrelated-histories -m "merge pi-topic store: topics + meta, history preserved"`. Fall back to copy (`topics/`, `meta/`, `index.md` + one provenance commit naming source + HEAD) **only if the merge conflicts** — trees are disjoint (kn: bundles/ _sources/ README AGENTS.md; topics: topics/ meta/ index.md), so it should not. Commit/stash any dirty `meta/backlinks.json` in the old repo afterwards.
- [ ] **Step 2: Verify** — `ls ~/kn/topics/*.md | wc -l` ≈ 1467; `~/kn/meta/config.json` exists with the live keys (distillModel, autoInject, injectMode, includeSubagents…); `git -C ~/kn log --oneline | wc -l` ≥ pre-merge count + topics-repo count (merge verdict) or +1 (copy verdict); `git -C ~/kn status` clean. If merge verdict hit conflicts (should not — trees are disjoint: kn has bundles/ _sources/ README AGENTS.md; topics repo has topics/ meta/ index.md), stop and report, do not force.
- [ ] **Step 3:** Remove the remote (`git -C ~/kn remote remove pi-topics`) — the store is local now.
- [ ] **Step 4: Repoint pi-agent's pi-topic NOW** — set `PI_TOPICS_HOME=/home/e4779/kn` for the pi-agent extension (same mechanism as C2 Step 1). **Why now, not at C2:** pi-agent keeps writing topics during Part B (1–2 sessions); if the repoint waits for C2, those writes land only in `~/.pi/agent/topics` and are absent from `~/kn` at C2 (asymmetric with A3, which repoints continuity immediately). Repointing at A2 means both harnesses write `~/kn` from the merge onward. Verify: a pi-agent `topic_save` during Part B commits to `~/kn`.

### Task A3: Continuity notes → `~/kn/continuity` + repoint

**Files:** `~/kn/continuity/` (new), `~/.pi/agent/continuity/config.json` (edit). Report: `~/.cache/kn-migration/03-continuity.md`.

Corrects the spec's "carry counters.json/config.json/.migrated-* markers": continuity v0.6 keeps config and counters machine-local by design (`config.ts`: "store root override (NOTES only; config/counters stay machine-local)"; `countersPath()` is hardcoded to `~/.pi/agent/continuity/counters.json`). Only the note-file directories move. Both harnesses then share counters through that one machine-local path — decay keeps working.

- [ ] **Step 1:** `mkdir ~/kn/continuity && cp -a ~/projects/dot-pi/common/continuity/global ~/kn/continuity/ && cp -a ~/projects/dot-pi/common/continuity/projects ~/kn/continuity/` (note files verbatim; config/counters NOT copied). Commit in kn: `git -C ~/kn add continuity && git -C ~/kn commit -m "continuity: v0.7 atomic notes copied from dot-pi store (history not carried)"`.
- [ ] **Step 2: Repoint** — edit `~/.pi/agent/continuity/config.json`: add `"store": { "dir": "/home/e4779/kn/continuity" }`, preserving every existing key (autoRefine etc.). Do not touch `counters.json` or the old dot-pi directory (archive; operator deletes later).
- [ ] **Step 3: Verify** — from `~/projects/pi-etc`, a bun one-liner importing `@e4779/pi-continuity/src/journal.js`: `currentSnapshot("global")` succeeds and its item count equals the count folded from the OLD directory before the repoint (compute both, put numbers in the report). Then confirm `git -C ~/kn status` shows nothing pending and a note written by pi-continuity after the repoint lands under `~/kn/continuity/` (check on the next pi-agent turn, or trust Step 3's fold equality if no turn is available).

### Task A4: Upgrade the 275 kn concepts to v0.2, retire bundles, update kn AGENTS.md

**Files:** `~/kn/topics/*.md` (new, ~275 files), `~/kn/bundles/` (removed), `~/kn/AGENTS.md` (rewritten). Report: `~/.cache/kn-migration/04-upgrade.md`.

Depends on: A2 (topics/ exists) **and B2 (vendored `parseTopicDoc`/`brokenTopics()` must exist — the map now shows `B2 → A4`)**. May run as batched subagents, one per bundle. **Dispatch A4 only after B2 lands.**

- [ ] **Step 1: Convert per bundle** — enumerate with `find bundles -name '*.md' ! -name index.md` (recursive — do NOT use `bundles/<b>/*.md`, which misses the 27 nested concept files). Each concept `.md` → `topics/<slug>.md` with v0.2 frontmatter per A1's mapping table: `tags` ← themes + bundle name; `status` ← A1 default; **the three measured conversions from A1 Step 2** (flatten `description: >`/`|` block scalars to single-line; remap `status: alive|dead` → `draft|stable|deprecated`; coerce non-string list entries to strings); `depends` rewritten to topics-root-relative; body markdown links rewritten from bundle-root-relative to topics-root-relative; `_sources` references kept as plain text or absolute `/…` per A1 (sources stay outside topics/). **`generated` is OPTIONAL — do NOT add it to every file** (`okf.ts:185-188` defaults a missing one; the first review's "REQUIRED" claim was false). Slug collisions per A1's rename scheme, logged in the report. One commit per bundle (`feat(kb): <bundle> → topics/ (v0.2)`).
- [ ] **Step 2: Validate** — every converted file parses under the **vendored `parseTopicDoc`** (B2 must exist first). The expected failures are the **measured 40** from A1 Step 1 (block scalars, alive/dead status, non-string lists) — after Step 1's conversions, `parseTopicDoc` must return 0 errors and `brokenTopics()` must be empty. Not an "inline frontmatter check" — that misses the block-scalar and status-enum failures the real parser catches. Count check `ls ~/kn/topics/*.md | wc -l` = 1467 + 275 − collisions.
- [ ] **Step 3: Retire bundles** — `git -C ~/kn rm -r bundles/` **only after a set comparison**: every slug from `find ~/kn/bundles -name '*.md' ! -name index.md` has a parsing `topics/<slug>.md` (validate each via `parseTopicDoc`) AND `brokenTopics()` is empty. (The old "`find bundles` is empty" guard was circular — Step 1 *copies* into `topics/`, so `bundles/` still holds the files until this step removes them; the set comparison is the non-circular form.) Commit.
- [ ] **Step 4: Update `~/kn/AGENTS.md`** — v0.2; flat `topics/` + `meta/` layout; tags carry what bundles carried; `_sources` invariant unchanged (sibling of topics/, never inside); validation command per A1's verdict; add the gardening contract from the spec: periodic subagent jobs — merge duplicates, promote draft→stable, deprecate stale, one commit per change; add the continuity-refine contract (continuity is not frozen: a periodic subagent job reads the recent trajectory, proposes evidence-backed note deltas, journals them through continuity's existing `/refine` semantics — the door's injection counters feed decay); note that `continuity/` is the shared journal store (non-OKF) written by both harnesses.
- [ ] **Step 5: Verify** — `git -C ~/kn log --oneline -15` sane; `brokenTopics()` empty; report states final counts (baseline 275, not 292) and lists any concept that could not be converted (should be zero).

---

## Part B — door plugin (`packages/pi-roam-memory-door`)

### Task B1: Gating + injection harness test (de-risk, earliest possible)

The spec's top risk (content injection through `beforeRequest`) is **already retired**: `pi-roam-context-control` (same repo) injects via two `beforeRequest` hooks with harness tests proving "reaches the model" + "never in the transcript" (`generation.js:143-149,605` consumes the return). So B1 is NOT a throwaway probe — it is a harness test pinning the two things the door actually needs and that context-control has not already proven for the door's shape: (a) the door's own section + hook register and fire, and (b) the **gating mechanism**, since `Context` carries no kind field (`{abortSignal, telemetry, value(), toString()}` — `Object.keys(context)` shows none), so `isSubagent(context)` is unbuildable. Runs parallel with Part A.

**Files:**
- Create (in-repo, it's a real test): `packages/pi-roam-memory-door/test/gating.harness.test.ts` (self-skipping, copy the guard from `meter.harness.test.ts`), and a minimal facet stub if needed.

- [ ] **Step 1: Harness test** — copy `pi-roam-context-control/test/meter.harness.test.ts`'s structure. Load a minimal extension with one section + one `beforeRequest` hook; assert (a) the hook's returned `{messages}` reaches the model, (b) the injected string appears nowhere in the stored transcript.
- [ ] **Step 2: Gating verdict** — from the facet closure, determine the field that distinguishes a subagent conversation: `self.registry(SessionSettings).value.conversations.get(conversationKey(api.conversationId))?.name !== undefined` (`contract.worker.ts` KnownSettings; `name` is required in `SpawnArgs` and the carrier awaits it before the first message — `tasks.ts:163-167`). **Drop `topLevel()`** — it requires `Pick<ToolExecutionApi,"commit"|"conversationId">` which a hook cannot build, and `Context` carries no conversation `ContextKey`. Confirm `Context` itself exposes no kind field. Record the exact access path B5/B6 will use; plus `scope: "main"` on the kb tools so subagents never see them.
- [ ] **Step 3: Report** — `~/.cache/door-review/b1-gating.md`: the gating access path (or, if none, what pi-subagents' own gating uses), the transcript-clean confirmation, and any quirk (beforeRequest runs per attempt → the door needs its own per-run dedup, which B4/B5 implement). No plugin install needed — this is a test, not a live probe.

### Task B2: Package scaffold + vendored core

**Files:**
- Create: `packages/pi-roam-memory-door/plugin.json`, `package.json`, `tsconfig.json`, `plugin.ts`, `vendor/` (9–10 files + `VENDOR.md` + `LICENSE` + `NOTICE`), `test/vendor.test.ts`
- Modify: root `package.json` (`typecheck` script gains the door line, conditional on p4 linked, mirroring the context-control line)

**Interfaces:**
- Produces: `memoryDoorPlugin = plugin("e4779.memory-door")` (plugin.ts); vendored `BundleStore` (ctor `(root: string, opts?: { actor?: string; gitDisabled?: boolean })`), `listTopics(): Promise<TopicMeta[]>`, `readTopic(slug)`, `saveTopic(...)`, `appendObservation(...)`, `loadConfigSync(root): Config`, `CONFIG_DEFAULTS`, `searchTopics(query, roster, cfg?): SearchOutcome`, `sanitizeQuery`, `okf.parseTopicDoc`, `okf.sectionOf`, `okf.CONCLUSION_HEADING`, `headRev(cwd)`, **`brokenTopics()` / `status()`** (surface silent parse failures — `store.ts:299`; the spec requires surfacing them, not swallowing), and the pointer assembler per A1's digest verdict (`assemblePointer` + `POINTER_PER_TOPIC`/`POINTER_TOTAL` if extracted).

- [ ] **Step 1: Write the failing test** — `test/vendor.test.ts` (node:test + node:assert, no p4 import): build a fixture store in a tmpdir (`topics/` with 3 topic `.md` files — one rich (tags, triggers, depends, a `# Conclusion` section), one minimal, one with broken YAML — plus `meta/`); assert `new BundleStore(root, { gitDisabled: true }).listTopics()` returns 2 metas (broken file skipped) **and `brokenTopics()` reports the broken file's slug** (silent-loss surfacing); `searchTopics("<query hitting the rich topic>", roster)` returns its slug as a hit; `loadConfigSync(root)` on a dir with no config returns `CONFIG_DEFAULTS` with `topK === 4`, `perTopicBudget === 300`, `totalBudget === 1500`, `matchThreshold === 0.3`, `includeSubagents === false`.
- [ ] **Step 2: Run it, watch it fail** — Run: `bun test packages/pi-roam-memory-door` — Expected: FAIL (module not found).
- [ ] **Step 3: Scaffold** — `plugin.json` (schema `https://pi.dev/schemas/pi-roam-plugin.schema.json`, name `e4779.memory-door`, version `0.1.0`, title `Memory door`, description one line); `package.json` mirroring `pi-roam-context-control` (`@e4779/pi-roam-memory-door`, type module, engines node `>=26.3.1`, peerDep `@earendil-works/p4` optional, scripts `check`/`test`) plus dependency `"@e4779/pi-continuity": "*"` (used by B3); `tsconfig.json` extends `@earendil-works/p4/tsconfig.plugin.json`, include `*.ts` + `test/**/*.ts`; `plugin.ts` exports `memoryDoorPlugin`; root `package.json` typecheck line added.
- [ ] **Step 4: Vendor** — copy from `~/.cache/checkouts/github.com/fan56/pi-topic-memory` @ `87cae58`, byte-exact: `yaml.ts okf.ts paths.ts git.ts ilog.ts config.ts retrieval.ts store.ts embedding.ts` (+ `digest.ts` as the 10th file if A1's closure verdict allows, else extract `assemblePointer` + the two POINTER constants into `vendor/pointer.ts` — the only allowed edit, recorded in VENDOR.md). `vendor/VENDOR.md`: upstream URL, commit `87cae58`, copy date, Apache-2.0, file list, any extraction. `LICENSE` = upstream Apache-2.0 text; `NOTICE` = attribution line.
- [ ] **Step 5: Run tests, watch them pass** — `bun test packages/pi-roam-memory-door` — Expected: PASS. Also `npm run typecheck` green (the door's line resolves; if `@e4779/pi-continuity` deep-import resolution misbehaves at typecheck time, that is B3's problem, not yet reachable).
- [ ] **Step 6: Commit** — `git add packages/pi-roam-memory-door package.json && git commit -m "feat(memory-door): scaffold + vendored pi-topic core (87cae58)"`.

### Task B3: Continuity section view (pure)

**Files:**
- Create: `packages/pi-roam-memory-door/continuity-view.ts`, `test/continuity-view.test.ts`

**Interfaces:**
- Consumes: `@e4779/pi-continuity/src/` deep imports — `selectForInjection`, `renderContinuityBlock`, `DEFAULT_INJECTION` (`inject.js`), `HarnessItem`/`JournalSnapshot` (`types.js`), `currentSnapshot` (`journal.js`), `recordInjections` (`counters.js`). Fallback if deep-import resolution fails under bun/tsc: relative imports `../../continuity/src/*.js` (same repo), noted in the commit message.
- Produces: `buildContinuityBlock(items: readonly HarnessItem[], modelKey: undefined, cfg?): { text: string | undefined; ids: string[] }` — pure: `selectForInjection(items)` → `{selected, omitted}` → **`renderSelectedBlock(selected, omitted)`** (NOT `renderContinuityBlock`, which re-runs `selectForInjection` internally — that would double-select and never expose `ids`); `ids` = `selected` item ids, for `recordInjections`. **Clear `cert` on the selected items before render** (`certTag` is a private fn computed from `i.cert` at render, `inject.ts:70-78` — `HarnessItem` has no `certTag` field to strip; clearing `cert` (or regex-stripping ` \[(certified|VIOLATED) [^\]]* ago\]`) makes the block byte-identical between content changes — once anything is certified the raw render would change every minute; 0 certified today). v1 passes `modelKey: undefined` (no per-model targeting).

- [ ] **Step 1: Write the failing tests** — synthetic `HarnessItem[]` fixtures: (a) 10 items of one kind → block contains exactly 8 (`maxPerKind`); (b) block char length ≤ `maxTokens * charsPerToken` (800×4) for an oversized input; (c) render twice on the same input → byte-identical strings, and input order shuffled → same strings (cache-stable order `(createdAt, id)`); (d) empty input → `{ text: undefined, ids: [] }`; **(e) two renders with a mocked `Date.now()` advancing between them → byte-identical** — the fixture MUST include an item with `cert: { status: "certified", at: <ts> }` (without it the test is vacuous — no live item is certified today); `cert` cleared on selected so the age string never reaches the block.
- [ ] **Step 2: Run, watch fail** — `bun test packages/pi-roam-memory-door` — FAIL.
- [ ] **Step 3: Implement** `buildContinuityBlock` per the interface above. The real fold (`currentSnapshot("global")`) and `recordInjections` are wired in B5, not here.
- [ ] **Step 4: Run, watch pass** — PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(memory-door): continuity section view (budgets, caps, stable order)"`.

### Task B4: Topics pull view (pure)

**Files:**
- Create: `packages/pi-roam-memory-door/topics-pull.ts`, `test/topics-pull.test.ts`

**Interfaces:**
- Consumes: vendored `searchTopics`, `sanitizeQuery`, `RetrievalConfig` defaults, `assemblePointer` (B2), `Config` shape.
- Produces: `buildTopicInjection(opts: { query: string; roster: readonly RetrievableTopic[]; cfg: Config }): { text: string | undefined; slugs: string[] }` — `sanitizeQuery` → `searchTopics(query, roster, { threshold: cfg.matchThreshold, topK: cfg.topK, tagBoost: cfg.tagBoost, graphDepth: cfg.graphDepth, recencyWindowDays: cfg.recencyWindowDays, structuralGate: true })` (v1: no usage signals, empty conflicts set) → `assemblePointer(entries, { perTopicBudget: cfg.perTopicBudget, totalBudget: cfg.totalBudget })` → return text + injected slugs. **No `suppress` param, no session-level set, no echo suppression** (skeptic r3 2026-12-21 — echo is dead code: upstream `echoSlugsSync` is session-scoped + provenance-based on a distill lane the door does not have, and `Context` carries no shared state across tasks so a tool's `kb_save` cannot reach the generation hook; a prior-message suppression set starves follow-up turns because pointers are request-only). B5's hook caches the computed block per newest-user-entry and re-emits it on every request of that run. **`assemblePointer` takes `DigestInput[]` needing `doc: TopicDoc` (`digest.ts:60-64`) — `RetrievableTopic` alone is insufficient; the B5 roster cache must retain `TopicDoc` (or build `DigestInput[]`) per topic.** Empty query or empty roster → `{ text: undefined, slugs: [] }`.

- [ ] **Step 1: Write the failing tests** — roster fixtures built by hand (RetrievableTopic literals): (a) CJK query (e.g. «контейнер podman» style Chinese/CJK title + triggers) → its topic hits (bigram tokenization works); (b) query `"zzzqqq"` → `text: undefined` (threshold 0.3); (c) 6 matching topics → ≤ `topK` (4) pointers in the block; (d) block chars ≤ hits × `perTopicBudget` and ≤ `totalBudget` (assert via `estimateTokens` or ×4 — `perTopicBudget` is tokens, `digest.ts:48-54`); (e) empty roster → undefined; **(f) two calls with the same query → both return the same block** (the function does not memoize; re-injection within a run is the caller's job — B5 caches per newest-user-entry; the function-level half of skeptic CRITICAL #1).
- [ ] **Step 2: Run, watch fail** — FAIL.
- [ ] **Step 3: Implement** per the interface.
- [ ] **Step 4: Run, watch pass** — PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(memory-door): topics pull view (CJK retrieval, budgets, dedup)"`.

### Task B5: Worker wiring — extension, section, hook, gating

**Files:**
- Create: `packages/pi-roam-memory-door/worker.ts`, `test/door.harness.test.ts` (self-skipping, mirroring `prune.harness.test.ts`)
- Modify: `packages/pi-roam-memory-door/package.json` if a dep is confirmed here

**Interfaces:**
- Consumes: B2 (`memoryDoorPlugin`, vendored `BundleStore`, `loadConfigSync`, `headRev`), B3 (`buildContinuityBlock`), B4 (`buildTopicInjection`), continuity (`currentSnapshot`, `recordInjections`), B1's gating verdict.
- Produces: the default-export facet contributing one `defineExtension({ name: memoryDoorPlugin.id("door"), sections, hooks })`; internally: `continuitySection` (PromptSection `key: "continuity"`), `pullBeforeRequest`, and the roster/config cache.

- [ ] **Step 1: Roster cache** — module-level `let cache: { head: string | undefined; roster: RetrievableTopic[]; docs: Map<string, TopicDoc>; cfg: Config } | undefined`; `getRoster()`: `head = await headRev("~/kn")`; on change or first call → `store = new BundleStore("~/kn", { gitDisabled: false })`; for each slug of `store.listTopics()`, `readTopic(slug)` → keep BOTH the `RetrievableTopic` (for retrieval) AND the `TopicDoc` (B4's `assemblePointer` needs `doc: TopicDoc`, `digest.ts:60-64`); parse failures skipped (listTopics already skips; readTopic failures logged, not thrown). **Surface `brokenTopics()`**: log a warning with the count on every refresh (runtime owner for silent-loss visibility; it returns filenames, `store.ts:318`). **Perf note:** a full re-read of ~1742 files on every HEAD change is on the request path — during transition pi-agent commits often; consider incremental re-read via `git diff --name-only HEAD` (re-read only changed topics) or measure in C1 and accept if cheap. `cfg = loadConfigSync("~/kn")`.
- [ ] **Step 2: Section** — `continuitySection: PromptSection = { key: "continuity", render: async (input, context) => { if (isSubagentConversation(input.conversationId)) return undefined; /* B1's gating verdict — use input.conversationId (PromptInput is {conversationId,agent,env,shown,read}, types.d.ts:447-457 — there is NO `api` in a section); gate via SessionSettings.conversations[conversationKey(id)]?.name, guarded on settings?.known===true (value is undefined|null|{known:false}|Known, contract.worker.ts:157) */ const snap = await currentSnapshot("global"); const { text, ids } = buildContinuityBlock(snap.items, undefined); if (text !== undefined) recordInjections(ids).catch(err => log.warn("door: injection counter", err)); /* once per NEW user entry, not per render — track the newest committed user-input entry (input.read) in the closure and only call when it changes; .catch logs, never swallows */ return text; /* on fold error: RETHROW — prompt.js keeps the last shown text and reports it (no churn, no silent loss); do NOT catch→undefined (resends prompt), do NOT catch→silent */ } }`.
- [ ] **Step 3: Hook** — `pullBeforeRequest(request, api, context)`: gate per B1's verdict (subagent → return undefined; via `SessionSettings.conversations[conversationKey(api.conversationId)]?.name`, guarded on `known`, NOT `isSubagent(context)`). Determine the **newest committed user-input entry** via `api.entries` (4-arg: `query, limit, cursor, context`, `types.d.ts:1052-1071`) — newest entry whose `model[0].role === "user"` and kind not `AssistantEntry`/`ToolResultEntry`/`SystemEntry` (compaction/reset count as a new run); NOT a message id (`UserMessage` has no id), NOT pi-durable's `InputEntry`. **Take the query from that entry's `model[0].content`** — NEVER from `request.messages`' "last user message": `beforeRequest` hooks **chain** (`generation.js:143-148`) and `pi-roam-context-control` (always installed, sorts first by plugin name) tail-appends a `user`-role meter line at ≥65% usage (`meter.ts:240-247`) — reading the last user message from `request.messages` retrieves against the meter text and topics pull silently fails in every long session (skeptic r3 CRITICAL). **Cache the matched block per newest-user-entry** — on every request of the same run (same newest entry), re-emit the cached block (request-only, so the model must re-see it on each request); on a new newest-entry, recompute via `buildTopicInjection({ query: <entry.model[0].content>, roster: (await getRoster()).roster, cfg })`. **No `suppress`/`turnEchoSlugs`, no session-level set** (skeptic r3 2026-12-21 — echo is dead code; a session set starves follow-ups). If text → return `{ messages: [...request.messages, { role: "user", content: <memory-topics block> }] }` (request-only, never persisted).
- [ ] **Step 4: Harness test** — `door.harness.test.ts`: skip unless `@earendil-works/p4` is linked (copy the guard from `prune.harness.test.ts`); when linked, assert: (a) the extension registers with one section named `continuity` and one GenerationTask hook; **(b) per-run re-inject — two requests of the same run (same newest user entry) BOTH receive the matched block** (regression for r2 CRITICAL #1); **(c) query source — a preceding `beforeRequest` hook that appends a `user`-role message (mimicking `pi-roam-context-control`'s meter line) does NOT change the door's query** (the door reads the committed user-input entry, not `request.messages`; regression for r3 CRITICAL); (d) the injected block appears nowhere in the stored transcript; (e) a subagent conversation (gated via SessionSettings) sees no section, no injection; **(f) fold-error rethrow — mock `currentSnapshot` to reject → `render` rejects and a previously shown section text is kept (not `undefined`, not swallowed)** (pins Review Focus #1's fold-error pin, skeptic r3 WARNING 4).
- [ ] **Step 5: Run unit tests + typecheck** — `bun test packages/pi-roam-memory-door` PASS (unit suite unaffected); `npm run typecheck` green.
- [ ] **Step 6: Commit** — `git commit -m "feat(memory-door): worker wiring — section, pull hook, roster cache, gating"`.

### Task B6: kb tools (`kb_save`, `kb_observe`, `kb_search`, `kb_open`)

**Files:**
- Create: `packages/pi-roam-memory-door/kb-protocol.ts` (pure: names, descriptions, arg schemas as plain data, handler functions), `kb-tools.ts` (p4 `defineTool` wrappers over the handlers), `test/kb-tools.test.ts`
- Modify: `worker.ts` (register the four tools on the extension, all `scope: "main"`)

**Interfaces:**
- Consumes: vendored `BundleStore` (ctor option `actor: "pi-roam-memory-door"`), `searchTopics`, B4's pointer formatting for `kb_search` output, p4 `defineTool`/`obj`/`str`/`checkValue` (pattern: `pi-roam-context-control/prune-tool.ts`).
- Produces: `kbHandlers(root: string)` → `{ save(args), observe(args), search(args), open(args) }` returning `{ output: [{ type: "text", text }], error? }`-shaped results; `kbTools(root: string): Tool[]`, all `scope: "main"`. Tool names: `kb_save`, `kb_observe`, `kb_search`, `kb_open` — if the harness test or live install rejects unnamespaced names, fall back to `<extension-id>__<tool>` (recorded in the commit); the decision is made here, not at smoke time. **`kb_open` is required** (pointer mode injects only titles + one-liners; without `kb_open` the model can never read a topic body — skeptic CRITICAL #2); it returns the topic's full conclusion/body for a slug (`structuralGate: false` semantics, mirroring upstream `topic_open`, `tools.ts:124`). The write-through commit **message** carries `pi-roam-memory-door` (the `actor` option stamps only `generated.by`, not the git author — `git.ts:89` hardcodes `pi-topic-memory`).

- [ ] **Step 1: Write the failing tests** — `kb-tools.test.ts` (node:test, no p4): fixture git repo in tmpdir with `topics/` + `meta/` (git init + one commit so `gitDisabled: false` works): (a) `save({ slug: "x", title, body, tags })` creates `topics/x.md` and commits (message carries `pi-roam-memory-door`); (b) saving the same slug again revises the file (second commit, content changed); (c) `observe({ text })` appends to `meta/observations.jsonl`; (d) `search(query)` returns formatted hits; (e) conflict simulation — modify `topics/x.md` behind the store's back, `save` again → result is an error text, no throw, no uncommitted mess; **(f) `open({ slug: "x" })` returns the topic's full conclusion/body (not a pointer); `open` on a missing slug → error text, no throw; `open` on a BROKEN (unparseable) slug → error text, no throw** (the `OkfError` escape, skeptic WARNING 4); (g) the commit message carries `pi-roam-memory-door`** (authorship, skeptic NIT).
- [ ] **Step 2: Run, watch fail** — FAIL.
- [ ] **Step 3: Implement** `kb-protocol.ts` (handlers over `BundleStore`; catch `StoreError`/`GitError` **and `OkfError`** → error text — `readTopic` rethrows `OkfError` for an unparseable file (`store.ts:324-333`); the three are unrelated classes (`okf.ts:116`, `store.ts:87`, `git.ts:21`), so a handler catching only the first two lets `kb_open` on a broken topic throw out) and `kb-tools.ts` (`defineTool` wrappers, all `scope: "main"`; `parameters` schemas: save `{ slug?, title, body, tags? }`, observe `{ text }`, search `{ query }`, open `{ slug }` — descriptions modeled on pi-topic's `topic_save`/`topic_observe`/`topic_search`/`topic_open`).
- [ ] **Step 4: Wire + pass** — register on the extension in `worker.ts`; `bun test packages/pi-roam-memory-door` PASS; `npm run typecheck` green.
- [ ] **Step 5: Commit** — `git commit -m "feat(memory-door): kb_save/kb_observe/kb_search/kb_open tools (git write-through, scope:main)"`.

### Task B7: README + repo integration

**Files:**
- Create: `packages/pi-roam-memory-door/README.md`
- Modify: `~/projects/pi-etc/README.md` (catalog line), `~/projects/pi-etc/AGENTS.md` (extensions list gains the door)

- [ ] **Step 1: README** — what the door is; the three surfaces; budgets (and the deliberate 300/1500-vs-upstream-80/600 note); config source `~/kn/meta/config.json`; store `~/kn`; actor; subagent gating; vendoring + re-sync policy (only on security fixes); transition notes (pi-agent repoint).
- [ ] **Step 2: Verify full gate** — `npm run typecheck && npm test && npm run gate` from repo root — all green.
- [ ] **Step 3: Commit** — `git commit -m "docs(memory-door): README + catalog"`.

---

## Part C — smoke + transition

### Task C1: Live verification on Pi Roam

Depends on: A2–A4 done (migrated `~/kn`), B5–B6 done (plugin).

**Report:** `~/.cache/door-smoke/REPORT.md`.

- [ ] **Step 1: Install** — via `pi__control__plugins` (`install` the package path, `apply`/restart as directed); confirm it appears in `list` with state loaded.
- [ ] **Step 2: Section** — start/continue a session; confirm the continuity block appears in the resolved prompt (Session Info / `pi.debug` resolved-prompt view, or the B1 probe-log pattern with a temporary door-side debug log removed afterwards). Confirm two consecutive requests in an idle session produce byte-identical section text (cache stability, Review Focus #3).
- [ ] **Step 3: Pull** — send a turn whose query matches a real migrated topic (pick one from `~/kn/topics` with distinctive triggers); confirm the pointer block reached that request; **confirm a SECOND request of the same run (e.g. after a tool round) re-injects the same block** (per-run re-inject — the regression for skeptic CRITICAL #1; debug view or probe log); confirm a follow-up turn that re-matches the same topic injects it again (no session-level suppression — pointers are request-only, the model needs them re-seen); confirm the transcript contains no injected block (Review Focus #2/#3).
- [ ] **Step 4: Tools** — call `kb_search` (hits returned); **`kb_open` (full conclusion/body returned for a slug — proves the model can actually read a topic, skeptic CRITICAL #2)**; `kb_observe` (line appended to `~/kn/meta/observations.jsonl`, committed); `kb_save` (new `topics/<slug>.md`, committed with the message carrying `pi-roam-memory-door`; delete or keep per operator). Confirm a subagent conversation sees none of these tools (`scope: "main"`, Review Focus #4).
- [ ] **Step 5: Gating** — dispatch a subagent from this session; confirm its conversation got no continuity section, no topic injection, no kb tools (B1's verdict is the mechanism; this proves it live, Review Focus #4).
- [ ] **Step 6: Failure drill** — temporarily rename `~/kn/topics` → `topics.bak`, **restart the plugin/worker** (the module-level roster cache is HEAD-keyed — renaming alone doesn't move HEAD, so the stale roster would still serve; a restart clears it), then one request must succeed with nothing injected; restore. (Review Focus #1, live; skeptic r3 WARNING 5.)
- [ ] **Step 7: Report** — all six verdicts with evidence; any deviation from the plan noted with the fix applied.

### Task C2: pi-agent transition check

Depends on: C1 green.

- [ ] **Step 1: Confirm pi-agent's pi-topic is repointed** — `PI_TOPICS_HOME=/home/e4779/kn` was already set at A2 Step 4; confirm it's still in effect (mechanism per pi-agent config; `paths.ts resolveBundleRoot()` reads the env var at call time).
- [ ] **Step 2: Verify** — one pi-agent session: its topics surface sees the merged store (**1742 concepts** = 1467 topics + 275 kn concepts − collisions, per A4; not the old ~1759); its continuity push reads `~/kn/continuity` (repointed in A3); a write from pi-agent commits to `~/kn` with the pi-topic actor (pi-agent's `PI_TOPICS_HOME` was already repointed at A2 Step 4, so writes during Part B already landed here). Then `git -C ~/kn log --oneline -10` shows both actors' commits interleaving cleanly (sequential commits; git arbitrates).
- [ ] **Step 3: Report** — append to `~/.cache/door-smoke/REPORT.md`. pi-agent retirement stays out of scope (operator's later call).

---

## After this plan (separate designs, per spec)

PixelRAG card index (container, `_sources` reserved for it); gardening (resolved 2026-12-21: on-demand, not scheduled); distill language fix; v2 place→scope continuity mapping.