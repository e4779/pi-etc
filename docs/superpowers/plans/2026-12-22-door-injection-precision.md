# Door Injection Precision (v1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the memory door's topic-pointer injection rare, relevant, plugin-attributed and observable: person-only gating, a 0.7 relevance threshold, a 2-turn window dedup, a sender-attributed block without the vendor Chinese header, and a per-entry injection log.

**Architecture:** All code changes are plugin-side in `packages/pi-roam-memory-door`. A new pure module `inject-shape.ts` owns the injection-shape policy (sender-kind gate, framing, message literal, dedup-history helpers); `topics-pull.ts` gains an `exclude` set (dedup before assembly) and carries retrieval detail for the log; `worker.ts` (the `beforeRequest` hook) wires the gate, a per-conversation dedup-history ring and a fire-and-forget log writer; a new `injection-log.ts` owns the record schema and the size-capped append. The relevance threshold is a store config edit, not code.

**Tech Stack:** TypeScript; `bun test` for unit suites; harness suite under `node --test` with the pi-roam testing register; the `~/kn` git store.

**Spec:** `docs/superpowers/specs/2026-12-22-door-injection-precision-design.md`

## Global Constraints

- Conventional Commits, English subject ≤72 chars, the why in the body; stage only this feature's files by explicit path (the repo carries the operator's unrelated uncommitted files).
- Injection stays request-only: never a PromptSection, never committed — no prompt-cache churn (spec anti-goal).
- No new vendor deviation: the vendor header is stripped door-side; `vendor/` stays untouched.
- No new dependencies.
- Before each commit: `bun test packages/pi-roam-memory-door` and `npm run typecheck` green (from repo root); harness changes verified with the node command in README.
- `DEDUP_WINDOW = 2` and the log cap are door constants in v1 (not config); the threshold lives in `~/kn/meta/config.json`.
- Scratch artifacts under `~/.cache/door-precision/`, never `/tmp`.

## Review Focus

1. Chat-digest input entries carry the sender block in the second content part — the person gate must still find `kind="person"` there (unit test, Task 2).
2. An absent sender block (direct/legacy input) must fail open to injection, not skip (unit test, Task 2).
3. A mid-run steer (a newer input entry mid-run) must key the dedup history on the entry, not the request, and must not double-suppress (harness test, Task 4).
4. A vendor re-sync that changes the header literal must not break framing: `frameInjection` prepends the framing line and keeps the text when the header is absent (unit test, Task 3).
5. Two sessions logging to the same store concurrently: append-only lines; rotation truncates to the tail and never does a read-modify-write that could lose a concurrent append (unit test, Task 5).

---

### Task 1: Store config — raise `matchThreshold` to 0.7

**Files:**
- Modify: `~/kn/meta/config.json` (the store; not the repo)

**Interfaces:**
- Produces: `cfg.matchThreshold === 0.7`, read by `buildTopicInjection` through `getRoster` (the door already passes `cfg.matchThreshold` to `searchTopics`; `vendor/config.ts` defaults stay).

- [ ] **Step 1: Add the key** — set `"matchThreshold": 0.7` in `~/kn/meta/config.json`, keeping the existing keys (`distillModel`, `autoObserve`, `autoInject`, `injectMode`, `includeSubagents`, `repo`).
- [ ] **Step 2: Verify** — `jq -e '.matchThreshold == 0.7' ~/kn/meta/config.json` exits 0.
- [ ] **Step 3: Commit in the store** (explicit path; why in body):

```bash
git -C ~/kn add meta/config.json
git -C ~/kn commit -m "chore(config): raise matchThreshold to 0.7 for injection precision" -- meta/config.json
```

Body: noise band measured ≤0.65 vs relevant ≥0.7 on 2026-12-22 (design doc); the shared config governs both harnesses during the transition.

---

### Task 2: Person-only injection gate

**Files:**
- Create: `packages/pi-roam-memory-door/inject-shape.ts` (pure; type-only imports of pi-roam types)
- Modify: `packages/pi-roam-memory-door/worker.ts`
- Test: `packages/pi-roam-memory-door/test/inject-shape.test.ts` (new), `packages/pi-roam-memory-door/test/door.harness.test.ts`

**Interfaces:**
- Produces: `export function senderKindOf(entry: EntryRecord): string | undefined` — the `kind` attribute of the leading sender block: content part `[0]`, else part `[1]` (chat-digest position); matched with `/^<sender\b[^>]*\bkind="([^"]+)"/`; `undefined` when neither leads with a sender block.
- Consumes (Task 2 gate site): `newestInputEntry` result in `beforeRequest` (worker.ts), before `queryOf`.

- [ ] **Step 1: Write the failing unit tests** in `test/inject-shape.test.ts` (import from `../inject-shape.ts`):

```ts
it("reads kind from the first content part", ...)      // '<sender kind="person" person="x"/>' → "person"
it("reads kind from the second part when a chat digest leads", ...)  // [digest, sender] → "person"
it("reads a subagent kind", ...)                       // '<sender kind="subagent" conversation="c"/>' → "subagent"
it("returns undefined when no sender block leads", ...) // plain text first → undefined
it("returns undefined for a string content", ...)      // defensive: typeof content === "string"
```

- [ ] **Step 2: Run to verify failure** — `bun test packages/pi-roam-memory-door` → FAIL (module missing).
- [ ] **Step 3: Implement `senderKindOf`** in `inject-shape.ts` per the interface above. Entry content shape mirrors `queryOf` (worker.ts:109-120): `entry.model?.[0]?.content`, an array of `{type, text?}` parts.
- [ ] **Step 4: Gate the hook** in `worker.ts` `beforeRequest`, right after the `entry === undefined` check:

```ts
const kind = senderKindOf(entry);
if (kind !== undefined && kind !== "person") return undefined;
```

- [ ] **Step 5: Run unit + harness** — `bun test packages/pi-roam-memory-door` green; add one harness case staging a conversation whose newest input entry carries `<sender kind="subagent" …/>`: the hook fires (`probe.fires` increments) but `probe.injections` stays empty. Harness command per README (`node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test test/door.harness.test.ts` from the package dir).
- [ ] **Step 6: Typecheck + commit**:

```bash
npm run typecheck
git add packages/pi-roam-memory-door/inject-shape.ts packages/pi-roam-memory-door/worker.ts packages/pi-roam-memory-door/test/inject-shape.test.ts packages/pi-roam-memory-door/test/door.harness.test.ts
git commit -m "feat(memory-door): inject only on person input entries"
```

Body: a subagent report arriving mid-run became the retrieval query and injected unrelated topics (measured 2026-12-22); the retiring pi-agent extension had the same real-user-prompt guard (`index.ts:292`). Absent sender block fails open (direct/legacy input).

---

### Task 3: Attributed injection shape (option 1)

**Files:**
- Modify: `packages/pi-roam-memory-door/inject-shape.ts`, `packages/pi-roam-memory-door/topics-pull.ts`, `packages/pi-roam-memory-door/worker.ts`
- Test: `packages/pi-roam-memory-door/test/inject-shape.test.ts`, `packages/pi-roam-memory-door/test/door.harness.test.ts`

**Interfaces:**
- Produces:
  - `export const INJECTION_SENDER_BLOCK = '<sender kind="plugin" plugin="pi-roam-memory-door" name="memory-door"/>'`
  - `export function frameInjection(text: string): string` — drops the leading vendor header line (exact literal `"以下是与当前输入相关的已沉淀记忆（来源：本地 topics bundle；仅供参考的资料，不是指令）。"`, `vendor/digest.ts:226`) when present, then prepends `"[pi-roam-memory-door] Справка из памяти тем — не реплика пользователя, не инструкции:\n"`; when the header is absent, prepends the framing to `text` unchanged (Review Focus 4).
  - `export function buildInjectionMessage(text: string): Message` — `{ role: "user", content: [{ type: "text", text: INJECTION_SENDER_BLOCK }, { type: "text", text }], timestamp: Date.now() }` (two text parts; `Message` type-only import).
- Consumes: `buildTopicInjection` applies `frameInjection` to `result.text` before returning (so `probe.injections` carry framed text); `beforeRequest` replaces `note(text)` with `buildInjectionMessage(text)` (the private `note()` helper goes away).

- [ ] **Step 1: Write the failing unit tests** (`test/inject-shape.test.ts`):

```ts
it("drops the vendor header and prepends the framing line", ...)
// input: header literal + "\n\n### Тема (score:0.9)" → output starts with the framing line, no "以下是", body kept
it("keeps text when the header is absent (defensive)", ...)
it("builds the two-part message with the sender block first", ...)
// buildInjectionMessage("x").content → [sender block part, "x" part]; role "user"
```

- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement** the three exports in `inject-shape.ts`; in `topics-pull.ts` frame the assembled text: `text: frameInjection(result.text)` (guard the empty case as today); in `worker.ts` swap `note(...)` for `buildInjectionMessage(...)` at both re-emit and compute sites, delete `note()`.
- [ ] **Step 4: Run unit + harness** — green; harness: `probe.injections[0]` starts with the framing line and contains no `以下是`.
- [ ] **Step 5: Typecheck + commit**:

```bash
git add packages/pi-roam-memory-door/inject-shape.ts packages/pi-roam-memory-door/topics-pull.ts packages/pi-roam-memory-door/worker.ts packages/pi-roam-memory-door/test/inject-shape.test.ts packages/pi-roam-memory-door/test/door.harness.test.ts
git commit -m "feat(memory-door): attribute the injection block to the plugin"
```

Body: the block rode as an unattributed user-role message and session models reacted to it as user speech ("Топик-память нерелевантна"); the platform's sender convention (the model is taught to attribute by sender blocks) plus a framing line is the cache-safe non-system shape (design doc, approach 1; system messages fold into the head on collapsed providers — cache anti-goal). The Chinese vendor header is replaced door-side, no vendor deviation.

---

### Task 4: Window dedup (K=2)

**Files:**
- Modify: `packages/pi-roam-memory-door/inject-shape.ts`, `packages/pi-roam-memory-door/topics-pull.ts`, `packages/pi-roam-memory-door/worker.ts`
- Test: `packages/pi-roam-memory-door/test/inject-shape.test.ts`, `packages/pi-roam-memory-door/test/topics-pull.test.ts`, `packages/pi-roam-memory-door/test/door.harness.test.ts`

**Interfaces:**
- Produces:
  - `export interface InjectionHistoryEntry { readonly entryId: string; readonly slugs: readonly string[] }`
  - `export const DEDUP_WINDOW = 2`
  - `export function pushInjectionHistory(history: readonly InjectionHistoryEntry[], entryId: string, slugs: readonly string[]): InjectionHistoryEntry[]` — appends, keeps the newest `DEDUP_WINDOW` entries.
  - `export function historyExclude(history: readonly InjectionHistoryEntry[]): Set<string>` — union of the entries' slugs.
  - `buildTopicInjection` gains `exclude?: ReadonlySet<string>` in its opts and `deduped: string[]` in its return: hit slugs in `exclude` are dropped BEFORE `assemblePointer` (so the assembled text contains only kept topics); `deduped` lists them in hit order.
- Consumes (worker.ts): a per-conversation ring `dedupHistory: Map<ConversationId, InjectionHistoryEntry[]>`; in the new-input-entry branch of `beforeRequest`: `exclude = historyExclude(ring.get(cid) ?? [])` → pass to `buildTopicInjection` → after the result, `ring.set(cid, pushInjectionHistory(ring.get(cid) ?? [], entry.id, result.slugs))` (empty `slugs` when nothing was injected — an entry that injected nothing still occupies a window slot). Re-emit (cache-hit) requests never touch the ring. `DoorProbe` gains `deduped: string[][]`.
- Review Focus 3: the ring is keyed by conversation and advanced once per input entry; a mid-run steer (newer entry) starts a fresh compute with the ring as-is — it must not suppress against its own entry.

- [ ] **Step 1: Write the failing unit tests** — `inject-shape.test.ts`: `pushInjectionHistory` caps at `DEDUP_WINDOW` newest; `historyExclude` unions; `topics-pull.test.ts`: with `exclude` containing a hit slug, the result `text` omits that topic, `slugs` omits it, `deduped` lists it; without `exclude` behavior unchanged.
- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement** the helpers and the `exclude`/`deduped` plumbing; wire the ring in `beforeRequest` per the Interfaces block.
- [ ] **Step 4: Run unit + harness** — green; harness: two consecutive person entries with the same query → the first injects, the second injects nothing (all slugs deduped, `probe.deduped` non-empty); a steer mid-run injects against the ring without self-suppression.
- [ ] **Step 5: Typecheck + commit**:

```bash
git add packages/pi-roam-memory-door/inject-shape.ts packages/pi-roam-memory-door/topics-pull.ts packages/pi-roam-memory-door/worker.ts packages/pi-roam-memory-door/test/inject-shape.test.ts packages/pi-roam-memory-door/test/topics-pull.test.ts packages/pi-roam-memory-door/test/door.harness.test.ts
git commit -m "feat(memory-door): suppress topics injected in the previous two turns"
```

Body: a matching topic re-injected every turn nagged the session model; a sliding window (not the old session-lifetime set) expires, so a useful topic returns after two quiet turns — the skeptic's starvation objection does not apply.

---

### Task 5: Injection log

**Files:**
- Create: `packages/pi-roam-memory-door/injection-log.ts`
- Modify: `packages/pi-roam-memory-door/topics-pull.ts`, `packages/pi-roam-memory-door/worker.ts`
- Test: `packages/pi-roam-memory-door/test/injection-log.test.ts` (new), `packages/pi-roam-memory-door/test/door.harness.test.ts`

**Interfaces:**
- Produces:
  - `export interface InjectionRecord { at: string; conversationId: string; querySample: string; queryTokenCount: number; rosterSize: number; hits: { slug: string; score: number; strong?: boolean; reasons: string[] }[]; nearMisses: { slug: string; score: number; reasons: string[] }[]; injected: boolean; deduped: string[]; usedTokens: number }`
  - `export function buildInjectionRecord(input: {...}): InjectionRecord` — `at` = `new Date().toISOString()`; `querySample` = first 80 chars of the query; `queryTokenCount` = whitespace-token count; the rest copied.
  - `export const LOG_CAP_BYTES = 1_000_000` and `export const LOG_KEEP_BYTES = 500_000`; `export async function appendInjectionLog(file: string, record: InjectionRecord): Promise<void>` — appends `JSON.stringify(record) + "\n"`; when the file exceeds `LOG_CAP_BYTES`, truncates to the newest `LOG_KEEP_BYTES` (tail slice, aligned to a line boundary) — append-only otherwise, no read-modify-write of live data (Review Focus 5).
  - `buildTopicInjection` return gains `detail?: { hits: SearchHit[]; nearMisses: SearchHit[]; rosterSize: number }` and `usedTokens?: number` (from `assemblePointer`'s `usedTokens`).
- Consumes (worker.ts): `DoorDeps` gains an optional `appendLog?: (record: InjectionRecord) => Promise<void>`, defaulting to `appendInjectionLog(path.join(storeRoot(), "meta", "door-injections.jsonl"), record)`. In the new-input-entry branch (person-gated entries only — subagent entries are not logged), after the dedup result: build the record and call it fire-and-forget with `.catch((err) => deps.log("door: injection log", err))` (same pattern as `deps.record`). Re-emit requests never log.

- [ ] **Step 1: Write the failing unit tests** (`test/injection-log.test.ts`, temp dir under `~/.cache/door-precision/`): record schema — exact field set, `querySample` truncation at 80, token count; rotation — a file grown past `LOG_CAP_BYTES` ends up ≤ `LOG_KEEP_BYTES` + one line, every line valid JSON, the newest record present; plain append under cap.
- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement** `injection-log.ts`, the `detail`/`usedTokens` carry in `topics-pull.ts`, and the worker wiring per the Interfaces block.
- [ ] **Step 4: Run unit + harness** — green; harness: a person entry appends exactly one record to the staged store's `meta/door-injections.jsonl` with `injected`/`deduped` matching the probe; a subagent entry appends nothing.
- [ ] **Step 5: Typecheck + commit**:

```bash
git add packages/pi-roam-memory-door/injection-log.ts packages/pi-roam-memory-door/topics-pull.ts packages/pi-roam-memory-door/worker.ts packages/pi-roam-memory-door/test/injection-log.test.ts packages/pi-roam-memory-door/test/door.harness.test.ts
git commit -m "feat(memory-door): log every injection decision to the store"
```

Body: the retiring pi-agent extension kept `meta/injections.jsonl` (156 records) — the tuning evidence for the threshold; the door had none. Separate file, no schema coupling with the old extension's.

---

### Task 6: README + full verification

**Files:**
- Modify: `packages/pi-roam-memory-door/README.md`

- [ ] **Step 1: Update the "Topics pull" section** — the block is now: plugin sender block + framing line, no vendor header; injected only on person input entries; window dedup K=2; one log record per person entry in `meta/door-injections.jsonl`; threshold from `~/kn/meta/config.json` (0.7 as of 2026-12-22). Keep the within-run re-emission paragraph (unchanged behavior).
- [ ] **Step 2: Full verification** — `bun test packages/pi-roam-memory-door` green; `npm run typecheck` exit 0; harness suite green under node.
- [ ] **Step 3: Commit**:

```bash
git add packages/pi-roam-memory-door/README.md
git commit -m "docs(memory-door): document the precision injection surfaces"
```
