# pi-roam memory door — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One always-installed Pi Roam plugin (`@e4779/pi-roam-memory-door`) gives every session continuity push (static `PromptSection`), topics pull (`beforeRequest` hook, request-only), and `kb_save`/`kb_observe`/`kb_search` tools — on `~/kn` as the single shared OKF base, while pi-agent keeps working against the same store.

**Architecture:** Thin door (design approach A): a `HarnessPlugins` extension whose section renders continuity notes folded by `packages/continuity`'s engine, whose hook runs vendored pi-topic lexical retrieval and appends matched topic pointers to the messages of one request only, and whose tools write through git. Vendored harness-agnostic core from fan56/pi-topic-memory at a pinned commit. Gardening and continuity refine are periodic subagent jobs, not plugin lanes.

**Tech Stack:** TypeScript, npm workspaces (pi-etc), `bun test` + `node:test`, `@earendil-works/p4` (optional peer), git.

**Spec:** `docs/superpowers/specs/2026-12-20-pi-roam-memory-door-design.md`

## Global Constraints

- Vendored source: fan56/pi-topic-memory pinned at commit `87cae58` (`~/.cache/checkouts/github.com/fan56/pi-topic-memory`), Apache-2.0 — `vendor/` carries LICENSE + NOTICE + VENDOR.md attribution.
- Door is read-only toward config; config changes happen via file/git only. Store root `~/kn`, config `~/kn/meta/config.json` (pi-topic key set via vendored `loadConfigSync`).
- Budgets: continuity section — `DEFAULT_INJECTION` from continuity (`maxTokens: 800`, `maxPerKind: 8`, `charsPerToken: 4`), order cache-stable; emission order `(createdAt, id)`. Topics pull — pointer mode, `topK: 4`, `perTopicBudget: 300`, `totalBudget: 1500`, `matchThreshold: 0.3` (pi-topic `CONFIG_DEFAULTS`, read from `~/kn/meta/config.json`). NOTE: upstream `service.retrieve` hard-caps pointers at 80/topic · 600 total (`POINTER_PER_TOPIC`/`POINTER_TOTAL`); the door deliberately does NOT apply that cap — the spec pins config-read budgets. Do not "fix" this.
- Write-through commits actor: `pi-roam-memory-door` (via `BundleStore` option `actor`).
- v1 continuity reads only the `global/` scope. Project-scoped notes exist in the store but are not injected in v1.
- Respect `includeSubagents: false` (live config value): subagent conversations get no push, no pull, no tools. Gating mechanism decided by Task B1's verdict.
- No prompt-cache churn: the section text changes only when note content changes; topic injection never touches sections or the system prompt.
- pi-etc conventions (from `pi-roam-context-control`): unit tests run on a clean checkout without `@earendil-works/p4` linked; harness tests skip themselves when p4 is not linked; per-package README; root `typecheck` gains a conditional line for the new package.
- hlab invariants: at most 2 subagents in parallel; subagent reports under `~/.cache/<job>/`, never `/tmp`.

## Review Focus

Five input classes the spec implies whose failure would bite a user; each is pinned to a task's test below.

1. **Store missing or broken** (`~/kn/topics` absent, a topic file unparseable, continuity store empty): every request must still succeed — section renders empty/undefined, hook injects nothing, nothing throws. → pinned in B3 (empty fold), B4 (empty roster), B2 (broken file skipped from roster).
2. **CJK / no-whitespace queries**: 1467 topics are largely Chinese; tokenize must bigram CJK, and sub-threshold queries must inject nothing rather than garbage. → pinned in B4 (CJK hit test + `"zzzqqq"` miss test).
3. **Cache stability**: the continuity section must render byte-identical text across requests when notes are unchanged (order stable), and topic injection must stay request-only. → pinned in B3 (render-twice-identical test) and B1 (transcript-clean verdict).
4. **Subagent gating**: with `includeSubagents: false`, a subagent conversation must see no section, no injection, no tools. → feasibility pinned by B1's Context-shape verdict; verified live in C1.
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
- Produces: the field-mapping table, slug-collision list, subtree-vs-copy verdict, okf-CLI verdict, and digest.ts vendor-closure verdict that A2/A4/B2 consume.

Dispatch one research subagent (native `subagent` tool). Its report must answer, with command output cited for every claim:

- [ ] **Step 1: kn census** — `git -C ~/kn status -sb`, log count; per-bundle concept counts; 2–3 frontmatter samples per shape; the full set of v0.1 frontmatter fields used (rg over `bundles/`).
- [ ] **Step 2: v0.2 schema** — from `~/.cache/checkouts/github.com/fan56/pi-topic-memory/okf.ts` (`parseTopicDoc`, `TopicDoc`, frontmatter fields: title, description, status, tags, depends, generated.at, triggers…), a field-by-field mapping table v0.1→v0.2 (themes→tags, type→?, status default, link syntax change: v0.1 bundle-root-relative `/path.md` → v0.2 topics-root-relative). Ambiguities listed for operator, with the subagent's default choice.
- [ ] **Step 3: collisions** — filename sets of `~/kn/bundles/*/*.md` vs `~/.pi/agent/topics/topics/*.md`; `comm -12` result; proposed rename scheme for collisions.
- [ ] **Step 4: topics repo state** — `git -C ~/.pi/agent/topics status -sb`, branch name, clean?, commit count, tree layout (topics/, meta/, index.md at root?). Verdict: `fetch + merge --allow-unrelated-histories` (history preserved, preferred) vs copy + provenance commit — evidence-based.
- [ ] **Step 5: continuity store** — note counts under `~/projects/dot-pi/common/continuity/{global,projects}`; `config.json` and `counters.json` contents; confirm `~/.pi/agent/continuity` is a symlink there.
- [ ] **Step 6: tooling** — is `okf` CLI installable (`command -v cargo`; is W4G1/okf reachable)? Fallback validation plan via vendored `okf.ts`. Also: `digest.ts` import closure — if every import is within {yaml, okf, paths, git, ilog, config, retrieval, store, embedding}, verdict "vendor digest.ts as 10th file"; else "extract assemblePointer + POINTER constants".

**Verification:** report exists at `~/.cache/kn-migration/01-inventory.md`; every numbered claim has its command output under it; collision list is empty or enumerated.

### Task A2: Merge the pi-topic store into `~/kn`

**Files:** none in pi-etc; `~/kn` git history only. Report: `~/.cache/kn-migration/02-merge.md`.

Depends on: A1 Step 4 verdict.

- [ ] **Step 1:** If verdict is merge (expected): `git -C ~/kn remote add pi-topics ~/.pi/agent/topics && git -C ~/kn fetch pi-topics` then `git -C ~/kn merge pi-topics/<branch-from-A1> --allow-unrelated-histories -m "merge pi-topic store: topics + meta, history preserved"`. If verdict is copy: copy `topics/`, `meta/`, `index.md` and make one provenance commit naming the source and its HEAD.
- [ ] **Step 2: Verify** — `ls ~/kn/topics/*.md | wc -l` ≈ 1467; `~/kn/meta/config.json` exists with the live keys (distillModel, autoInject, injectMode, includeSubagents…); `git -C ~/kn log --oneline | wc -l` ≥ pre-merge count + topics-repo count (merge verdict) or +1 (copy verdict); `git -C ~/kn status` clean. If merge verdict hit conflicts (should not — trees are disjoint: kn has bundles/ _sources/ README AGENTS.md; topics repo has topics/ meta/ index.md), stop and report, do not force.
- [ ] **Step 3:** Remove the remote (`git -C ~/kn remote remove pi-topics`) — the store is local now.

### Task A3: Continuity notes → `~/kn/continuity` + repoint

**Files:** `~/kn/continuity/` (new), `~/.pi/agent/continuity/config.json` (edit). Report: `~/.cache/kn-migration/03-continuity.md`.

Corrects the spec's "carry counters.json/config.json/.migrated-* markers": continuity v0.6 keeps config and counters machine-local by design (`config.ts`: "store root override (NOTES only; config/counters stay machine-local)"; `countersPath()` is hardcoded to `~/.pi/agent/continuity/counters.json`). Only the note-file directories move. Both harnesses then share counters through that one machine-local path — decay keeps working.

- [ ] **Step 1:** `mkdir ~/kn/continuity && cp -a ~/projects/dot-pi/common/continuity/global ~/kn/continuity/ && cp -a ~/projects/dot-pi/common/continuity/projects ~/kn/continuity/` (note files verbatim; config/counters NOT copied). Commit in kn: `git -C ~/kn add continuity && git -C ~/kn commit -m "continuity: v0.7 atomic notes copied from dot-pi store (history not carried)"`.
- [ ] **Step 2: Repoint** — edit `~/.pi/agent/continuity/config.json`: add `"store": { "dir": "/home/e4779/kn/continuity" }`, preserving every existing key (autoRefine etc.). Do not touch `counters.json` or the old dot-pi directory (archive; operator deletes later).
- [ ] **Step 3: Verify** — from `~/projects/pi-etc`, a bun one-liner importing `@e4779/pi-continuity/src/journal.js`: `currentSnapshot("global")` succeeds and its item count equals the count folded from the OLD directory before the repoint (compute both, put numbers in the report). Then confirm `git -C ~/kn status` shows nothing pending and a note written by pi-continuity after the repoint lands under `~/kn/continuity/` (check on the next pi-agent turn, or trust Step 3's fold equality if no turn is available).

### Task A4: Upgrade the 292 kn concepts to v0.2, retire bundles, update kn AGENTS.md

**Files:** `~/kn/topics/*.md` (new, ~292 files), `~/kn/bundles/` (removed), `~/kn/AGENTS.md` (rewritten). Report: `~/.cache/kn-migration/04-upgrade.md`.

Depends on: A2 (topics/ exists). May run as batched subagents, one per bundle.

- [ ] **Step 1: Convert per bundle** — each `bundles/<b>/*.md` → `topics/<slug>.md` with v0.2 frontmatter per A1's mapping table: `tags` ← themes + bundle name; `status` ← A1 default; `depends` rewritten to topics-root-relative; body markdown links rewritten from bundle-root-relative to topics-root-relative; `_sources` references kept as plain text or absolute `/…` per A1 (sources stay outside topics/). Slug collisions per A1's rename scheme, logged in the report. One commit per bundle (`feat(kb): <bundle> → topics/ (v0.2)`).
- [ ] **Step 2: Validate** — every converted file parses under the validator A1 chose (okf CLI if installable, else a script using the vendored `okf.ts` — after B2 exists, else an inline frontmatter check in `~/.cache/kn-migration/`). Output: 0 parse errors; count check `ls ~/kn/topics/*.md | wc -l` = 1467 + 292 − collisions.
- [ ] **Step 3: Retire bundles** — `git -C ~/kn rm -r bundles/` (only after every concept is converted and validated), commit.
- [ ] **Step 4: Update `~/kn/AGENTS.md`** — v0.2; flat `topics/` + `meta/` layout; tags carry what bundles carried; `_sources` invariant unchanged (sibling of topics/, never inside); validation command per A1's verdict; add the gardening contract from the spec: periodic subagent jobs — merge duplicates, promote draft→stable, deprecate stale, one commit per change; add the continuity-refine contract (continuity is not frozen: a periodic subagent job reads the recent trajectory, proposes evidence-backed note deltas, journals them through continuity's existing `/refine` semantics — the door's injection counters feed decay); note that `continuity/` is the shared journal store (non-OKF) written by both harnesses.
- [ ] **Step 5: Verify** — `git -C ~/kn log --oneline -15` sane; `git status` clean; report states final counts and lists any concept that could not be converted (should be zero).

---

## Part B — door plugin (`packages/pi-roam-memory-door`)

### Task B1: `beforeRequest` injection probe (de-risk, earliest possible)

The spec's top risk: content injection through `beforeRequest` is unprecedented in the plugin tree. Probe it before building anything on it. Runs parallel with Part A.

**Files:**
- Create (throwaway, outside the repo): `~/.cache/door-probe/` — plugin dir, `log.jsonl`, `REPORT.md`.

- [ ] **Step 1: Probe plugin** — `~/.cache/door-probe/plugin/` with `plugin.json` (name `e4779.door-probe`) and `worker.ts`: `defineExtension({ name, hooks: [hook(GenerationTask, { beforeRequest })] })`; the handler appends one JSON line per request to `~/.cache/door-probe/log.jsonl` — the request's message count and roles, the full `Object.keys(context)` plus any conversation/kind fields it exposes — and returns `{ messages: [...request.messages, <one marker user message containing "DOOR-PROBE-MARKER">] }`.
- [ ] **Step 2: Install and fire** — install via `pi__control__plugins` (`install`, then `apply`/restart as the tool directs). In this live session, send one turn; then dispatch one subagent so a subagent conversation also fires the hook.
- [ ] **Step 3: Verify three verdicts** — (a) the marker reached the model: the next request's logged message array contains it AND the model can quote it; (b) transcript stays clean: the marker string appears nowhere in the session's stored transcript (find the session store via `pi.debug`/session files; the hook's own log proves what was sent, the store proves what persisted); (c) gating surface: the logged Context shape shows which field distinguishes a subagent conversation — that field is the gating mechanism for B5/B6; if none exists, record what pi-subagents' own gating uses instead.
- [ ] **Step 4: Report + remove** — `~/.cache/door-probe/REPORT.md` with the three verdicts, the exact Context/API access for gating, and any quirk (e.g. beforeRequest runs per attempt → the door needs its own dedup, which B4 has). Uninstall the probe plugin.

### Task B2: Package scaffold + vendored core

**Files:**
- Create: `packages/pi-roam-memory-door/plugin.json`, `package.json`, `tsconfig.json`, `plugin.ts`, `vendor/` (9–10 files + `VENDOR.md` + `LICENSE` + `NOTICE`), `test/vendor.test.ts`
- Modify: root `package.json` (`typecheck` script gains the door line, conditional on p4 linked, mirroring the context-control line)

**Interfaces:**
- Produces: `memoryDoorPlugin = plugin("e4779.memory-door")` (plugin.ts); vendored `BundleStore` (ctor `(root: string, opts?: { actor?: string; gitDisabled?: boolean })`), `listTopics(): Promise<TopicMeta[]>`, `readTopic(slug)`, `saveTopic(...)`, `appendObservation(...)`, `loadConfigSync(root): Config`, `CONFIG_DEFAULTS`, `searchTopics(query, roster, cfg?): SearchOutcome`, `sanitizeQuery`, `okf.parseTopicDoc`, `okf.sectionOf`, `okf.CONCLUSION_HEADING`, `headRev(cwd)`, and the pointer assembler per A1's digest verdict (`assemblePointer` + `POINTER_PER_TOPIC`/`POINTER_TOTAL` if extracted).

- [ ] **Step 1: Write the failing test** — `test/vendor.test.ts` (node:test + node:assert, no p4 import): build a fixture store in a tmpdir (`topics/` with 3 topic `.md` files — one rich (tags, triggers, depends, a `# Conclusion` section), one minimal, one with broken YAML — plus `meta/`); assert `new BundleStore(root, { gitDisabled: true }).listTopics()` returns 2 metas (broken file skipped); `searchTopics("<query hitting the rich topic>", roster)` returns its slug as a hit; `loadConfigSync(root)` on a dir with no config returns `CONFIG_DEFAULTS` with `topK === 4`, `perTopicBudget === 300`, `totalBudget === 1500`, `matchThreshold === 0.3`, `includeSubagents === false`.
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
- Produces: `buildContinuityBlock(items: readonly HarnessItem[], modelKey: undefined, cfg?): { text: string | undefined; ids: string[] }` — pure: `selectForInjection` (kind caps + token budget) → `renderContinuityBlock`; `ids` = selected item ids, for `recordInjections`. v1 passes `modelKey: undefined` (no per-model targeting).

- [ ] **Step 1: Write the failing tests** — synthetic `HarnessItem[]` fixtures: (a) 10 items of one kind → block contains exactly 8 (`maxPerKind`); (b) block char length ≤ `maxTokens * charsPerToken` (800×4) for an oversized input; (c) render twice on the same input → byte-identical strings, and input order shuffled → same strings (cache-stable order `(createdAt, id)`); (d) empty input → `{ text: undefined, ids: [] }`.
- [ ] **Step 2: Run, watch fail** — `bun test packages/pi-roam-memory-door` — FAIL.
- [ ] **Step 3: Implement** `buildContinuityBlock` per the interface above. The real fold (`currentSnapshot("global")`) and `recordInjections` are wired in B5, not here.
- [ ] **Step 4: Run, watch pass** — PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(memory-door): continuity section view (budgets, caps, stable order)"`.

### Task B4: Topics pull view (pure)

**Files:**
- Create: `packages/pi-roam-memory-door/topics-pull.ts`, `test/topics-pull.test.ts`

**Interfaces:**
- Consumes: vendored `searchTopics`, `sanitizeQuery`, `RetrievalConfig` defaults, `assemblePointer` (B2), `Config` shape.
- Produces: `buildTopicInjection(opts: { query: string; roster: readonly RetrievableTopic[]; cfg: Config; seen: ReadonlySet<string> }): { text: string | undefined; slugs: string[] }` — `sanitizeQuery` → `searchTopics(query, roster, { threshold: cfg.matchThreshold, topK: cfg.topK, tagBoost: cfg.tagBoost, graphDepth: cfg.graphDepth, recencyWindowDays: cfg.recencyWindowDays, structuralGate: true })` (v1: no usage signals, empty conflicts set) → skip hits whose slug ∈ `seen` when `cfg.injectDedup` (and echo suppression per `cfg.suppressEcho`) → `assemblePointer(entries, { perTopicBudget: cfg.perTopicBudget, totalBudget: cfg.totalBudget })` → return text + injected slugs (caller adds them to its seen set). Empty query or empty roster → `{ text: undefined, slugs: [] }`.

- [ ] **Step 1: Write the failing tests** — roster fixtures built by hand (RetrievableTopic literals): (a) CJK query (e.g. «контейнер podman» style Chinese/CJK title + triggers) → its topic hits (bigram tokenization works); (b) query `"zzzqqq"` → `text: undefined` (threshold 0.3); (c) 6 matching topics → ≤ `topK` (4) pointers in the block; (d) block chars ≤ hits × `perTopicBudget` and ≤ `totalBudget`; (e) pre-seeded `seen` slug absent from output; (f) empty roster → undefined.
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
- [ ] **Step 2: Section** — `continuitySection: PromptSection = { key: "continuity", render: async (_input, _context) => { if (isSubagent(_context)) return undefined; /* B1 verdict */ const snap = await currentSnapshot("global"); const { text, ids } = buildContinuityBlock(snap.items, undefined); if (text !== undefined) void recordInjections(ids); return text; } }`.
- [ ] **Step 3: Hook** — `pullBeforeRequest(request, _api, context)`: gate per B1 verdict (subagent → return undefined); last user message text → `buildTopicInjection({ query, roster: (await getRoster()).roster, cfg, seen: sessionSeen(context) })`; if text → return `{ messages: [...request.messages, { role: "user", content: <memory-topics block> }] }` (exact Message shape confirmed against `prune.harness.test.ts`/meter usage at implementation time; request-only, never persisted). `sessionSeen`: `Map<ConversationId, Set<string>>` in the worker closure — injected slugs plus slugs saved via `kb_save` this session (B6 adds to it; echo suppression).
- [ ] **Step 4: Harness test** — `door.harness.test.ts`: skip unless `@earendil-works/p4` is linked (copy the guard from `prune.harness.test.ts`); when linked, load the facet and assert the extension registers with one section named `continuity` and one GenerationTask hook.
- [ ] **Step 5: Run unit tests + typecheck** — `bun test packages/pi-roam-memory-door` PASS (unit suite unaffected); `npm run typecheck` green.
- [ ] **Step 6: Commit** — `git commit -m "feat(memory-door): worker wiring — section, pull hook, roster cache, gating"`.

### Task B6: kb tools (`kb_save`, `kb_observe`, `kb_search`)

**Files:**
- Create: `packages/pi-roam-memory-door/kb-protocol.ts` (pure: names, descriptions, arg schemas as plain data, handler functions), `kb-tools.ts` (p4 `defineTool` wrappers over the handlers), `test/kb-tools.test.ts`
- Modify: `worker.ts` (register the three tools on the extension; `kb_save` adds its slug to the session seen set)

**Interfaces:**
- Consumes: vendored `BundleStore` (ctor option `actor: "pi-roam-memory-door"`), `searchTopics`, B4's pointer formatting for `kb_search` output, p4 `defineTool`/`obj`/`str`/`checkValue` (pattern: `pi-roam-context-control/prune-tool.ts`).
- Produces: `kbHandlers(root: string)` → `{ save(args), observe(args), search(args) }` returning `{ output: [{ type: "text", text }], error? }`-shaped results; `kbTools(root: string): Tool[]`. Tool names: `kb_save`, `kb_observe`, `kb_search` — if the harness test or live install rejects unnamespaced names, fall back to `<extension-id>__<tool>` (recorded in the commit); the decision is made here, not at smoke time.

- [ ] **Step 1: Write the failing tests** — `kb-tools.test.ts` (node:test, no p4): fixture git repo in tmpdir with `topics/` + `meta/` (git init + one commit so `gitDisabled: false` works): (a) `save({ slug: "x", title, body, tags })` creates `topics/x.md` and commits (message carries the actor); (b) saving the same slug again revises the file (second commit, content changed); (c) `observe({ text })` appends to `meta/observations.jsonl`; (d) `search(query)` returns formatted hits; (e) conflict simulation — modify `topics/x.md` behind the store's back, `save` again → result is an error text, no throw, no uncommitted mess.
- [ ] **Step 2: Run, watch fail** — FAIL.
- [ ] **Step 3: Implement** `kb-protocol.ts` (handlers over `BundleStore`; catch `StoreError`/`GitError` → error text) and `kb-tools.ts` (`defineTool` wrappers; `parameters` schemas: save `{ slug?, title, body, tags? }`, observe `{ text }`, search `{ query }` — descriptions modeled on pi-topic's `topic_save`/`topic_observe`/`topic_search`).
- [ ] **Step 4: Wire + pass** — register on the extension in `worker.ts`; `bun test packages/pi-roam-memory-door` PASS; `npm run typecheck` green.
- [ ] **Step 5: Commit** — `git commit -m "feat(memory-door): kb_save/kb_observe/kb_search tools (git write-through)"`.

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
- [ ] **Step 3: Pull** — send a turn whose query matches a real migrated topic (pick one from `~/kn/topics` with distinctive triggers); confirm the pointer block reached that request only (debug view or probe log); confirm the next unrelated turn injects nothing new for the same slug (session dedup); confirm the transcript contains no injected block (Review Focus #2/#3).
- [ ] **Step 4: Tools** — call `kb_search` (hits returned); `kb_observe` (line appended to `~/kn/meta/observations.jsonl`, committed); `kb_save` (new `topics/<slug>.md`, committed with actor `pi-roam-memory-door`; delete or keep per operator).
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

PixelRAG card index (container, `_sources` reserved for it); gardening schedule (cadence open); distill language fix; v2 place→scope continuity mapping.