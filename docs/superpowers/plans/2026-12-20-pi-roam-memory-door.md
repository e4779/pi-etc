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
- Respect `includeSubagents: false` (live config value): subagent conversations get no push, no pull, no tools. **Gating mechanism (skeptic 2026-12-21):** `Context` carries no kind field (`{abortSignal, telemetry, value(), toString()}` — `Object.keys(context)` shows none), so `isSubagent(context)` is unbuildable. Gate from the facet closure: `self.registry(SessionSettings).value.conversations.get(conversationKey(api.conversationId))?.name` (`contract.worker.ts` KnownSettings) or the conversation `owner` (`topLevel()`), plus `scope: "main"` on the kb tools. B1 (a harness test, not a throwaway probe) pins this.
- **Topics dedup is per-run, keyed on the last user entry id** (skeptic 2026-12-21 — the old session-level `seen` starved every request after the first, because the injected block is request-only and never re-committed): the same matched block re-injects on every request of the current run (tool rounds, retries); a fresh computation starts per new user message; the surfaced-slugs set clears when the head-marker changes. The session-level soft-dedup (don't re-surface a topic already shown for a PRIOR user message) must NOT prevent re-injection within the current run. B4 + B5 pin this; C1 Step 3 tests two requests.
- No prompt-cache churn: the section text changes only when note content changes; topic injection never touches sections or the system prompt. On a fold error the section returns `shownText(input.shown, "continuity")` (keep last shown), **never** `undefined` (a drop resends the whole prompt); the `certTag` (Date.now()-relative ages) is stripped so the block stays byte-identical between content changes.
- **Surface parse failures:** `store.ts:275-298` swallows `OkfError` per file (unparseable topics vanish from the roster silently). Port `brokenTopics()`/`status()` and surface them (a `kb_status` line or a count in the section) so silent roster loss is visible.
- **Injection counting:** record injection counts once per new user entry (not per render — the section renders per request, so per-render counting inflates decay N× on a multi-request run; during transition pi-agent counts the same turn again), with `.catch` on the journal lock (`withJournalLock` throws after 10 s; `void` does not catch → unhandled rejection). Machine-local counters stay at `~/.pi/agent/continuity/counters.json` (hardcoded `countersPath()`, `counters.ts:43`); only note files move.
- **Commit authorship:** the `actor` option stamps only `generated.by` (`store.ts:129-133`), not the git author (`git.ts:89` hardcodes `pi-topic-memory`). The write-through commit **message** must carry `pi-roam-memory-door` so both harnesses' commits are distinguishable in `git log`.
- pi-etc conventions (from `pi-roam-context-control`): unit tests run on a clean checkout without `@earendil-works/p4` linked; harness tests skip themselves when p4 is not linked; per-package README; root `typecheck` gains a conditional line for the new package.
- hlab invariants: at most 2 subagents in parallel; subagent reports under `~/.cache/<job>/`, never `/tmp`.

## Review Focus

Five input classes the spec implies whose failure would bite a user; each is pinned to a task's test below.

1. **Store missing or broken** (`~/kn/topics` absent, a topic file unparseable, continuity store empty): every request must still succeed — section returns `shownText(input.shown, "continuity")` on a fold error (keep last shown, **never** `undefined` — a drop resends the prompt), hook injects nothing, nothing throws; parse failures are surfaced via `brokenTopics()`, not silently dropped. → pinned in B3 (empty fold + fold-error→shownText), B4 (empty roster), B2 (broken file skipped from roster + `brokenTopics()` surfaced).
2. **CJK / no-whitespace queries**: 1467 topics are largely Chinese; tokenize must bigram CJK, and sub-threshold queries must inject nothing rather than garbage. → pinned in B4 (CJK hit test + `"zzzqqq"` miss test).
3. **Cache stability + per-run re-injection**: the continuity section must render byte-identical text across requests when notes are unchanged (order stable, `certTag` stripped); topic injection must stay request-only AND re-inject the same block on every request of a run (per-run dedup, not session-level — a session-level `seen` starves request 2+). → pinned in B3 (render-twice-identical test), B4 (two-call re-inject test), B5 (harness two-request test), B1 (transcript-clean verdict).
4. **Subagent gating**: with `includeSubagents: false`, a subagent conversation must see no section, no injection, no tools. `Context` carries no kind field — gate from the facet closure (`SessionSettings.conversations[name]` / conversation `owner`) + `scope: "main"` on kb tools. → pinned by B1 (harness test) + B5; verified live in C1.
5. **Concurrent writers**: pi-agent and Pi Roam both commit to `~/kn`; a commit conflict must surface as a tool error, never crash the session. → pinned in B6 (conflict test on a fixture repo).

## Dependency and parallelism map

```
A1 ──> A2 ──┐
   └─> A3 ──┼──> A4          (A2 ∥ A3; both before A4)
B1 ──────────────────────────────┐          (B1 runs parallel with Part A)
B2 ──> B3 ──┐                   │
      B4 ───┴──> B5 ──> B6 ──> C1 ──> C2   (C1 needs Part A + B done)
```

At most 2 subagents at once (hlab rule). Part B tasks B2–B6 are executed in the pi-etc repo (worktree off `main` per superpowers:using-git-worktrees; cherry-pick the spec + this plan commit onto the worktree branch first). Part A tasks are subagent jobs against `~/kn` and `~/.pi/agent` — no pi-etc commits except none.

---

## Part A — `~/kn` migration (subagent jobs)

### Task A1: Inventory + OKF v0.1↔v0.2 diff report

**Files:**
- Create (report only): `~/.cache/kn-migration/01-inventory.md`

**Interfaces:**
- Produces: the field-mapping table, slug-collision list, merge-vs-copy-fallback verdict (merge is the decided path; copy only on conflict), okf-CLI verdict, and digest.ts vendor-closure verdict that A2/A4/B2 consume.

Dispatch one research subagent (native `subagent` tool). Its report must answer, with command output cited for every claim:

- [ ] **Step 1: kn census** — `git -C ~/kn status -sb`, log count; per-bundle concept counts; 2–3 frontmatter samples per shape; the full set of v0.1 frontmatter fields used (rg over `bundles/`).
- [ ] **Step 2: v0.2 schema** — from `~/.cache/checkouts/github.com/fan56/pi-topic-memory/okf.ts` (`parseTopicDoc`, `TopicDoc`, frontmatter fields: title, description, status, tags, depends, generated.at, triggers…), a field-by-field mapping table v0.1→v0.2 (themes→tags, type→?, status default, link syntax change: v0.1 bundle-root-relative `/path.md` → v0.2 topics-root-relative). Ambiguities listed for operator, with the subagent's default choice.
- [ ] **Step 3: collisions** — filename sets of `find ~/kn/bundles -name '*.md' ! -name index.md` (recursive — 35 files are nested below `bundles/<bundle>/`, invisible to a one-level glob; baseline is **275 concepts + 17 index.md = 292 .md files**) vs `~/.pi/agent/topics/topics/*.md`; `comm -12` result; proposed rename scheme for collisions.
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

### Task A3: Continuity notes → `~/kn/continuity` + repoint

**Files:** `~/kn/continuity/` (new), `~/.pi/agent/continuity/config.json` (edit). Report: `~/.cache/kn-migration/03-continuity.md`.

Corrects the spec's "carry counters.json/config.json/.migrated-* markers": continuity v0.6 keeps config and counters machine-local by design (`config.ts`: "store root override (NOTES only; config/counters stay machine-local)"; `countersPath()` is hardcoded to `~/.pi/agent/continuity/counters.json`). Only the note-file directories move. Both harnesses then share counters through that one machine-local path — decay keeps working.

- [ ] **Step 1:** `mkdir ~/kn/continuity && cp -a ~/projects/dot-pi/common/continuity/global ~/kn/continuity/ && cp -a ~/projects/dot-pi/common/continuity/projects ~/kn/continuity/` (note files verbatim; config/counters NOT copied). Commit in kn: `git -C ~/kn add continuity && git -C ~/kn commit -m "continuity: v0.7 atomic notes copied from dot-pi store (history not carried)"`.
- [ ] **Step 2: Repoint** — edit `~/.pi/agent/continuity/config.json`: add `"store": { "dir": "/home/e4779/kn/continuity" }`, preserving every existing key (autoRefine etc.). Do not touch `counters.json` or the old dot-pi directory (archive; operator deletes later).
- [ ] **Step 3: Verify** — from `~/projects/pi-etc`, a bun one-liner importing `@e4779/pi-continuity/src/journal.js`: `currentSnapshot("global")` succeeds and its item count equals the count folded from the OLD directory before the repoint (compute both, put numbers in the report). Then confirm `git -C ~/kn status` shows nothing pending and a note written by pi-continuity after the repoint lands under `~/kn/continuity/` (check on the next pi-agent turn, or trust Step 3's fold equality if no turn is available).

### Task A4: Upgrade the 275 kn concepts to v0.2, retire bundles, update kn AGENTS.md

**Files:** `~/kn/topics/*.md` (new, ~275 files), `~/kn/bundles/` (removed), `~/kn/AGENTS.md` (rewritten). Report: `~/.cache/kn-migration/04-upgrade.md`.

Depends on: A2 (topics/ exists). May run as batched subagents, one per bundle.

- [ ] **Step 1: Convert per bundle** — enumerate with `find bundles -name '*.md' ! -name index.md` (recursive — do NOT use `bundles/<b>/*.md`, which misses the 35 nested files). Each concept `.md` → `topics/<slug>.md` with v0.2 frontmatter per A1's mapping table: `tags` ← themes + bundle name; `status` ← A1 default; **`generated: { by, at }` is REQUIRED — v0.2 `parseTopicDoc` throws without it (`okf.ts:135-150,181`)**; `depends` rewritten to topics-root-relative; body markdown links rewritten from bundle-root-relative to topics-root-relative; `_sources` references kept as plain text or absolute `/…` per A1 (sources stay outside topics/). Slug collisions per A1's rename scheme, logged in the report. One commit per bundle (`feat(kb): <bundle> → topics/ (v0.2)`).
- [ ] **Step 2: Validate** — every converted file parses under the **vendored `parseTopicDoc`** (after B2 exists; not an "inline frontmatter check" — that misses the `generated:{by,at}` requirement and the rest of the v0.2 schema). Also run `brokenTopics()` against the store and assert it is empty (a non-empty list = silent data loss). Output: 0 parse errors; count check `ls ~/kn/topics/*.md | wc -l` = 1467 + 275 − collisions.
- [ ] **Step 3: Retire bundles** — `git -C ~/kn rm -r bundles/` **only after** `find ~/kn/bundles -name '*.md' ! -name index.md` is empty (every concept converted + validated) AND `brokenTopics()` is empty — otherwise this deletes never-converted nested concepts. Commit.
- [ ] **Step 4: Update `~/kn/AGENTS.md`** — v0.2; flat `topics/` + `meta/` layout; tags carry what bundles carried; `_sources` invariant unchanged (sibling of topics/, never inside); validation command per A1's verdict; add the gardening contract from the spec: periodic subagent jobs — merge duplicates, promote draft→stable, deprecate stale, one commit per change; add the continuity-refine contract (continuity is not frozen: a periodic subagent job reads the recent trajectory, proposes evidence-backed note deltas, journals them through continuity's existing `/refine` semantics — the door's injection counters feed decay); note that `continuity/` is the shared journal store (non-OKF) written by both harnesses.
- [ ] **Step 5: Verify** — `git -C ~/kn log --oneline -15` sane; `brokenTopics()` empty; report states final counts (baseline 275, not 292) and lists any concept that could not be converted (should be zero).

---

## Part B — door plugin (`packages/pi-roam-memory-door`)

### Task B1: Gating + injection harness test (de-risk, earliest possible)

The spec's top risk (content injection through `beforeRequest`) is **already retired**: `pi-roam-context-control` (same repo) injects via two `beforeRequest` hooks with harness tests proving "reaches the model" + "never in the transcript" (`generation.js:143-149,605` consumes the return). So B1 is NOT a throwaway probe — it is a harness test pinning the two things the door actually needs and that context-control has not already proven for the door's shape: (a) the door's own section + hook register and fire, and (b) the **gating mechanism**, since `Context` carries no kind field (`{abortSignal, telemetry, value(), toString()}` — `Object.keys(context)` shows none), so `isSubagent(context)` is unbuildable. Runs parallel with Part A.

**Files:**
- Create (in-repo, it's a real test): `packages/pi-roam-memory-door/test/gating.harness.test.ts` (self-skipping, copy the guard from `meter.harness.test.ts`), and a minimal facet stub if needed.

- [ ] **Step 1: Harness test** — copy `pi-roam-context-control/test/meter.harness.test.ts`'s structure. Load a minimal extension with one section + one `beforeRequest` hook; assert (a) the hook's returned `{messages}` reaches the model, (b) the injected string appears nowhere in the stored transcript.
- [ ] **Step 2: Gating verdict** — from the facet closure, determine the field that distinguishes a subagent conversation: `self.registry(SessionSettings).value.conversations.get(conversationKey(api.conversationId))?.name` (`contract.worker.ts` KnownSettings) or the conversation `owner` (`topLevel()`). Confirm `Context` itself exposes no kind field. Record the exact access path B5/B6 will use; plus `scope: "main"` on the kb tools so subagents never see them.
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
- Produces: `buildContinuityBlock(items: readonly HarnessItem[], modelKey: undefined, cfg?): { text: string | undefined; ids: string[] }` — pure: `selectForInjection` (kind caps + token budget) → `renderContinuityBlock`; `ids` = selected item ids, for `recordInjections`. **Strips the `certTag`** (Date.now()-relative ages, `inject.ts:70-78`) from each item so the block stays byte-identical between content changes — once anything is certified the raw render would change every minute (latent cache churn; 0 certified today). v1 passes `modelKey: undefined` (no per-model targeting).

- [ ] **Step 1: Write the failing tests** — synthetic `HarnessItem[]` fixtures: (a) 10 items of one kind → block contains exactly 8 (`maxPerKind`); (b) block char length ≤ `maxTokens * charsPerToken` (800×4) for an oversized input; (c) render twice on the same input → byte-identical strings, and input order shuffled → same strings (cache-stable order `(createdAt, id)`); (d) empty input → `{ text: undefined, ids: [] }`; **(e) two renders with a mocked `Date.now()` advancing between them → byte-identical** (`certTag` stripped/frozen — the latent-churn regression).
- [ ] **Step 2: Run, watch fail** — `bun test packages/pi-roam-memory-door` — FAIL.
- [ ] **Step 3: Implement** `buildContinuityBlock` per the interface above. The real fold (`currentSnapshot("global")`) and `recordInjections` are wired in B5, not here.
- [ ] **Step 4: Run, watch pass** — PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(memory-door): continuity section view (budgets, caps, stable order)"`.

### Task B4: Topics pull view (pure)

**Files:**
- Create: `packages/pi-roam-memory-door/topics-pull.ts`, `test/topics-pull.test.ts`

**Interfaces:**
- Consumes: vendored `searchTopics`, `sanitizeQuery`, `RetrievalConfig` defaults, `assemblePointer` (B2), `Config` shape.
- Produces: `buildTopicInjection(opts: { query: string; roster: readonly RetrievableTopic[]; cfg: Config; seen: ReadonlySet<string> }): { text: string | undefined; slugs: string[] }` — `sanitizeQuery` → `searchTopics(query, roster, { threshold: cfg.matchThreshold, topK: cfg.topK, tagBoost: cfg.tagBoost, graphDepth: cfg.graphDepth, recencyWindowDays: cfg.recencyWindowDays, structuralGate: true })` (v1: no usage signals, empty conflicts set) → skip hits whose slug ∈ `seen` when `cfg.injectDedup` (and echo suppression per `cfg.suppressEcho`) → `assemblePointer(entries, { perTopicBudget: cfg.perTopicBudget, totalBudget: cfg.totalBudget })` → return text + injected slugs. **`seen` is the session-level set of slugs already surfaced for PRIOR user messages** (soft dedup — do not re-surface a topic the user has already been shown); it must NOT prevent re-injection within the current run — B5's hook caches the computed block per user entry and re-emits it on every request of that run (the block is request-only, so the model needs it re-seen). **`assemblePointer` operates on entries carrying the topic's conclusion — `RetrievableTopic` alone is insufficient (skeptic NIT); the B5 roster cache must retain `TopicDoc` (or the conclusion text) per topic.** Empty query or empty roster → `{ text: undefined, slugs: [] }`.

- [ ] **Step 1: Write the failing tests** — roster fixtures built by hand (RetrievableTopic literals): (a) CJK query (e.g. «контейнер podman» style Chinese/CJK title + triggers) → its topic hits (bigram tokenization works); (b) query `"zzzqqq"` → `text: undefined` (threshold 0.3); (c) 6 matching topics → ≤ `topK` (4) pointers in the block; (d) block chars ≤ hits × `perTopicBudget` and ≤ `totalBudget`; (e) pre-seeded `seen` slug absent from output (prior-message soft dedup); (f) empty roster → undefined; **(g) two calls with the same query and an EMPTY `seen` both times → both return the same block** (the function does not memoize; re-injection within a run is the caller's job — B5 caches per user entry, this is the function-level half of skeptic CRITICAL #1).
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

- [ ] **Step 1: Roster cache** — module-level `let cache: { head: string | undefined; roster: RetrievableTopic[]; cfg: Config } | undefined`; `getRoster()`: `head = await headRev("~/kn")`; on change or first call → `store = new BundleStore("~/kn", { gitDisabled: false })`; for each slug of `store.listTopics()`, `readTopic(slug)` → `RetrievableTopic` with `conclusion: okf.sectionOf(doc.body, okf.CONCLUSION_HEADING) ?? ""`, `links`/`triggers` from the doc (mirror of pi-topic `service.roster()` minus its mtime map — the HEAD key is the cache); parse failures skipped (listTopics already skips; readTopic failures logged, not thrown). `cfg = loadConfigSync("~/kn")`.
- [ ] **Step 2: Section** — `continuitySection: PromptSection = { key: "continuity", render: async (input, context) => { if (await isSubagentConversation(context)) return undefined; /* B1's gating verdict — NOT isSubagent(context); Context has no kind field */ try { const snap = await currentSnapshot("global"); const { text, ids } = buildContinuityBlock(snap.items, undefined); if (text !== undefined) recordInjections(ids).catch(() => {}); /* once per NEW user entry, not per render — track the last user entry id in the closure and only call when it changes; .catch the journal lock */ return text; } catch { return shownText(input.shown, "continuity"); /* keep last shown, never undefined — a drop resends the prompt */ } } }`.
- [ ] **Step 3: Hook** — `pullBeforeRequest(request, _api, context)`: gate per B1's verdict (subagent → return undefined; via `SessionSettings.conversations[name]`/`owner`, NOT `isSubagent(context)`). Compute the last user entry id; **cache the matched block per user entry** — on every request of the same run, re-emit the cached block (request-only, so the model must re-see it on each request); on a new user entry, recompute via `buildTopicInjection({ query, roster: (await getRoster()).roster, cfg, seen: surfacedSlugs(context) })`. `surfacedSlugs` is the session-level set of slugs already surfaced for PRIOR user messages (soft dedup — do not re-surface); it is NOT used to skip within the current run. Clear `surfacedSlugs` when the head-marker changes. `kb_save` (B6) adds its slug to `surfacedSlugs` (echo suppression). If text → return `{ messages: [...request.messages, { role: "user", content: <memory-topics block> }] }` (exact Message shape confirmed against `prune.harness.test.ts`/meter usage; request-only, never persisted).
- [ ] **Step 4: Harness test** — `door.harness.test.ts`: skip unless `@earendil-works/p4` is linked (copy the guard from `prune.harness.test.ts`); when linked, assert: (a) the extension registers with one section named `continuity` and one GenerationTask hook; **(b) per-run re-inject — two requests of the same run (same last user entry) BOTH receive the matched block** (the cached block is re-emitted; the regression test for skeptic CRITICAL #1); (c) the injected block appears nowhere in the stored transcript; (d) a subagent conversation (gated via SessionSettings) sees no section, no injection.
- [ ] **Step 5: Run unit tests + typecheck** — `bun test packages/pi-roam-memory-door` PASS (unit suite unaffected); `npm run typecheck` green.
- [ ] **Step 6: Commit** — `git commit -m "feat(memory-door): worker wiring — section, pull hook, roster cache, gating"`.

### Task B6: kb tools (`kb_save`, `kb_observe`, `kb_search`, `kb_open`)

**Files:**
- Create: `packages/pi-roam-memory-door/kb-protocol.ts` (pure: names, descriptions, arg schemas as plain data, handler functions), `kb-tools.ts` (p4 `defineTool` wrappers over the handlers), `test/kb-tools.test.ts`
- Modify: `worker.ts` (register the four tools on the extension, all `scope: "main"`; `kb_save` adds its slug to `surfacedSlugs`)

**Interfaces:**
- Consumes: vendored `BundleStore` (ctor option `actor: "pi-roam-memory-door"`), `searchTopics`, B4's pointer formatting for `kb_search` output, p4 `defineTool`/`obj`/`str`/`checkValue` (pattern: `pi-roam-context-control/prune-tool.ts`).
- Produces: `kbHandlers(root: string)` → `{ save(args), observe(args), search(args), open(args) }` returning `{ output: [{ type: "text", text }], error? }`-shaped results; `kbTools(root: string): Tool[]`, all `scope: "main"`. Tool names: `kb_save`, `kb_observe`, `kb_search`, `kb_open` — if the harness test or live install rejects unnamespaced names, fall back to `<extension-id>__<tool>` (recorded in the commit); the decision is made here, not at smoke time. **`kb_open` is required** (pointer mode injects only titles + one-liners; without `kb_open` the model can never read a topic body — skeptic CRITICAL #2); it returns the topic's full conclusion/body for a slug (`structuralGate: false` semantics, mirroring upstream `topic_open`, `tools.ts:124`). The write-through commit **message** carries `pi-roam-memory-door` (the `actor` option stamps only `generated.by`, not the git author — `git.ts:89` hardcodes `pi-topic-memory`).

- [ ] **Step 1: Write the failing tests** — `kb-tools.test.ts` (node:test, no p4): fixture git repo in tmpdir with `topics/` + `meta/` (git init + one commit so `gitDisabled: false` works): (a) `save({ slug: "x", title, body, tags })` creates `topics/x.md` and commits (message carries `pi-roam-memory-door`); (b) saving the same slug again revises the file (second commit, content changed); (c) `observe({ text })` appends to `meta/observations.jsonl`; (d) `search(query)` returns formatted hits; (e) conflict simulation — modify `topics/x.md` behind the store's back, `save` again → result is an error text, no throw, no uncommitted mess; **(f) `open({ slug: "x" })` returns the topic's full conclusion/body (not a pointer); `open` on a missing slug → error text, no throw; (g) the commit message carries `pi-roam-memory-door`** (authorship, skeptic NIT).
- [ ] **Step 2: Run, watch fail** — FAIL.
- [ ] **Step 3: Implement** `kb-protocol.ts` (handlers over `BundleStore`; catch `StoreError`/`GitError` → error text) and `kb-tools.ts` (`defineTool` wrappers, all `scope: "main"`; `parameters` schemas: save `{ slug?, title, body, tags? }`, observe `{ text }`, search `{ query }`, open `{ slug }` — descriptions modeled on pi-topic's `topic_save`/`topic_observe`/`topic_search`/`topic_open`).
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
- [ ] **Step 3: Pull** — send a turn whose query matches a real migrated topic (pick one from `~/kn/topics` with distinctive triggers); confirm the pointer block reached that request; **confirm a SECOND request of the same run (e.g. after a tool round) re-injects the same block** (per-run re-inject — the regression for skeptic CRITICAL #1; debug view or probe log); confirm a later unrelated turn does not re-surface the same slug (session soft-dedup); confirm the transcript contains no injected block (Review Focus #2/#3).
- [ ] **Step 4: Tools** — call `kb_search` (hits returned); **`kb_open` (full conclusion/body returned for a slug — proves the model can actually read a topic, skeptic CRITICAL #2)**; `kb_observe` (line appended to `~/kn/meta/observations.jsonl`, committed); `kb_save` (new `topics/<slug>.md`, committed with the message carrying `pi-roam-memory-door`; delete or keep per operator). Confirm a subagent conversation sees none of these tools (`scope: "main"`, Review Focus #4).
- [ ] **Step 5: Gating** — dispatch a subagent from this session; confirm its conversation got no continuity section, no topic injection, no kb tools (B1's verdict is the mechanism; this proves it live, Review Focus #4).
- [ ] **Step 6: Failure drill** — temporarily rename `~/kn/topics` → `topics.bak`; one request must succeed with nothing injected; restore. (Review Focus #1, live.)
- [ ] **Step 7: Report** — all six verdicts with evidence; any deviation from the plan noted with the fix applied.

### Task C2: pi-agent transition check

Depends on: C1 green.

- [ ] **Step 1: Repoint pi-agent's pi-topic** — set `PI_TOPICS_HOME=/home/e4779/kn` for the pi-agent extension (mechanism per pi-agent config at execution time; `paths.ts resolveBundleRoot()` reads the env var).
- [ ] **Step 2: Verify** — one pi-agent session: its topics surface sees the merged store (~1759 concepts); its continuity push reads `~/kn/continuity` (repointed in A3); a write from pi-agent commits to `~/kn` with the pi-topic actor. Then `git -C ~/kn log --oneline -10` shows both actors' commits interleaving cleanly (sequential commits; git arbitrates).
- [ ] **Step 3: Report** — append to `~/.cache/door-smoke/REPORT.md`. pi-agent retirement stays out of scope (operator's later call).

---

## After this plan (separate designs, per spec)

PixelRAG card index (container, `_sources` reserved for it); gardening (resolved 2026-12-21: on-demand, not scheduled); distill language fix; v2 place→scope continuity mapping.