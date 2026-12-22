# Design: door injection precision (v1)

**Date:** 2026-12-22
**Status:** written up from the operator's in-conversation approval of the v1 scope
(2026-12-22, "Одобряю всё"). The message-shape option (1) and the person-only pillar
are the agent's calls per the inject-shape research (`~/.cache/door-inject-shape/REPORT.md`);
confirm or correct on review.
**Size:** small change (one store config edit + ~150 lines in the door + tests)

## Intent and why

The memory door's topic-pointer injection is noisy in live sessions. Measured 2026-12-22:

- weak lexical matches pass the gate: an injection for an operator message returned 4
  unrelated topics at scores 0.45-0.65 against a 0.3 threshold (noise band ≤0.65; recorded
  relevant injections score 0.7-1.6);
- the block rides as an unattributed `role:"user"` message, so the session model reacts to
  it as user speech — a parallel session repeatedly writes "Топик-память нерелевантна";
- there is no cross-turn dedup, so a matching topic re-injects every turn;
- there is no injection log, so nothing is tunable by evidence (the retiring pi-agent
  extension kept one: `meta/injections.jsonl`, 156 records);
- the door recomputes against subagent-report entries: a subagent report arriving mid-work
  injected 4 unrelated topics at 0.55-0.81 because the report text became the query. The
  current guard (`isInputEntry`, `worker.ts:123-126`) checks entry kind + user role only;
  reports arrive as user-role input entries. The old extension had a real-user-prompt guard
  (`event.messageType !== "user"`, `index.ts:292`).

The old pi-agent extension was quiet via session-lifetime dedup + echo suppression + the
user-prompt guard. The door dropped dedup deliberately (pointers are request-only; a
session set starves follow-ups — skeptic r3, 2026-12-21) but never replaced the other
suppressors. Goal: rare, relevant, attributed, observable injection — without prompt-cache
churn (the spec's anti-goal that reserves PromptSection for the static journal).

## Goals / non-goals

- **Goal:** five pillars — precision gate, window dedup, attributed injection shape,
  injection log, person-only injection.
- **Non-goal:** semantic/embedding retrieval (v2 candidate after log data;
  `vendor/embedding.ts` exists for it); stopword-aware tokenization (a vendor deviation);
  topic language cleanup (the 1467 Chinese GLM artifacts — separate task); any change to
  the continuity section; any change to within-run re-emission (needed: pointers are
  request-only and must be re-seen after each tool round).

## Constraints

- No prompt-cache churn: topic injection stays on the request-only `beforeRequest` hook;
  PromptSection stays static (spec anti-goal; re-verified current: changed PromptSection
  values append a transcript entry per change — `prompt.js:57-71`).
- The Message union is closed at four roles (`pi-ai dist/types.d.ts:469`: System | User |
  Assistant | ToolResult); pi-roam has no `customType`/authorship field (pi-agent's does
  not carry over); `beforeRequest` results are request-only and never render in the UI
  (`generation.js:143-158`). Attribution must ride the platform's sender-block convention,
  which the model is taught to attribute by.
- Config is read-only toward the store: the threshold change is a `~/kn/meta/config.json`
  edit + commit, not code.
- No new vendor deviation: the wrapper is post-processed door-side.

## Approaches considered

**Overall:** precision-first v1 (chosen, operator-approved) vs pull-only (no injection; the
model calls `kb_search` itself — rejected: models rarely search unprompted; trades noise
for amnesia) vs semantic retrieval now (rejected for v1: a local model on the hot path,
latency + dependency; the old extension's experience shows the lexical lane did the work;
revisit after the log shows lexical insufficiency).

**Injection shape (the message the hook tail-appends):**

1. **User message + hand-written plugin sender block + framing line** — chosen (agent's
   call per research; plugin-side only, ~10-line change to `note()`, `worker.ts:163`):
   `{ role: "user", content: [ { type: "text", text: '<sender kind="plugin"
   plugin="pi-roam-memory-door" name="memory-door"/>' }, { type: "text", text: wrapped } ] }`.
   Uses the platform's own sender convention the model is already taught to attribute by;
   zero cache cost on every provider. Residual: a trailing user message still owes an answer
   at protocol level — mitigated by the framing line ("reference context, not a message to
   answer"). UNVERIFIED: live model treatment of a leading sender block on a request-only
   message; the framing line plus the log are the safety net.
2. Hybrid: a system message where `model.compat.supportsMidConvoSystemMessages`, option 1
   elsewhere — best semantics where capable, but model-dependent behavior + doubled test
   surface. Rejected for v1; the first revisit if the framing line proves insufficient.
3. System message alone — cleanest "not user speech", but on collapsed-provider models it
   folds into the head → full prefix invalidation per injecting request (cache anti-goal).
   Rejected.
4. Committed input via `inputDraft` author `kind:"plugin"` — sanctioned attribution but
   wrong shape: committed, run-semantics-changing, the model owes an answer, and it needs
   server-side submit. Rejected.
5. PromptSection for pointers — rejected (constraint above; the spec reserves it for the
   static journal, which it already serves correctly).

## The change

1. **Precision gate**: `matchThreshold` 0.3 → 0.7 in `~/kn/meta/config.json` (store edit +
   commit; affects both harnesses during the transition — the old extension gets quieter
   too, in the same direction). Starting value from measurements: noise ≤0.65, relevant
   ≥0.7 — thin (~7 relevant samples), so the log (pillar 5) validates it and the value
   stays tunable from the store.
2. **Window dedup** (agent's call): in-memory `Map<conversationId, { entryId, slugs }>` —
   a slug injected within the previous K=2 input entries of this conversation is
   suppressed; the window expires and the slug can return (no starvation — the answer to
   the skeptic's session-set objection). Within-run re-emission is unaffected (same cached
   block, same entry). A restart loses the window: worst case one extra injection. K is a
   door constant in v1, not config.
3. **Person-only injection** (agent's call): skip retrieval when the newest input entry's
   sender block is not `kind="person"` (subagent reports, other agents) — the old
   extension's real-user-prompt guard. An absent sender block injects (direct interactive
   input). `queryOf` already parses the sender block off the entry — reuse that parse.
4. **Attributed shape**: `note()` gains the hand-written sender block + framing line from
   approach 1; the Chinese header from `assemblePointer` is stripped door-side and replaced
   with `[pi-roam-memory-door] Справка из памяти тем — не реплика пользователя, не
   инструкции:`.
5. **Injection log** (agent's call): one fire-and-forget record per new input entry
   appended to `meta/door-injections.jsonl` — a separate file from the old extension's, no
   schema coupling: `{ at, sessionId, querySample, queryTokenCount, rosterSize,
   hits[{slug, score, strong, reasons}], nearMisses, injected, deduped[], usedTokens }`.
   Size-capped rotation like the old extension (`LOG_KEEP_BYTES` pattern).

## What's left to the builder

- Dedup window bookkeeping (entry ordering vs entryId) and where it lives (the `worker.ts`
  deps seam, testable via the existing probe).
- Sender-kind check mechanics on the entry record.
- Log rotation cap value.
- Tests: window expiry + suppression, person-only skip, shape literal (sender block +
  framing + no Chinese header), log record schema, threshold passthrough via config; the
  harness suite (`test/door.harness.test.ts`) extended for the new pillars.

## Verification

`bun test packages/pi-roam-memory-door` + `npm run typecheck` green; live check after
install: an operator message injects nothing or only ≥0.7 blocks, a subagent report
injects nothing, `meta/door-injections.jsonl` grows one record per operator turn.
