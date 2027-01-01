# Curation Document and pi-vcc Engine — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the id-based curation tools with one editable curation document (curate_view / curate_apply) and wire pi-vcc as the deterministic engine behind reword-extract and the compaction summary.

**Architecture:** The plugin gains a per-conversation markdown document (the markdown-documents kind) rendered from the existing layout; the model curates by exact-text edits passed to `curate_apply` (or a codemode script editing the document), the plugin parses/diffs/validates against the existing guards and commits to the existing marks/rewords stores last. pi-vcc's `compile()` is vendored and serves two routes: the `extract` status token on the document and the `beforeCompact` summary when `compactionEngine: "pi-vcc"`. The old tools (mark/reword/inspect) are retired; prune and context_usage stay.

**Tech Stack:** TypeScript, the pi-roam plugin API (`@earendil-works/pi-roam` dev 1.11.0, peer ^1.10.0), bun test, the vendored pi-vcc core (pi-ai `Message[]`).

**Spec:** [docs/superpowers/specs/2026-12-23-context-control-curation-document-design.md](../specs/2026-12-23-context-control-curation-document-design.md)

## Global Constraints

- Conventional Commits, English subject ≤ 72 chars, WHY in the body; commit only files under `packages/pi-roam-context-control/`, `vendor/` inside it, and this plan — the working tree holds other sessions' uncommitted files: never stage them.
- Pure modules (`curate-doc.ts`, `curate-plan.ts`, vendored core) import pi-roam type-only or not at all, so unit tests run on a clean checkout; runtime pi-roam imports live in `worker.ts`, `curate-tool.ts`, `contract.ts`, `server.ts`.
- No version bump (release is the operator's step; 0.1.0 stays).
- Tests: `bun test packages/pi-roam-context-control` green; `npm run typecheck` clean; harness suites skip themselves when pi-roam is not installed (on this box it resolves).
- The model never addresses ids on this surface; anchors are `## #first–#last · kind` headers, statuses are the mutable ` · `-segment; exact values from the spec: statuses `keep|drop|reword|extract|protected|fixed`, note fence `~~~note`…`~~~`, note cap `REWORD_SUMMARY_MAX_CHARS` (4000), answer cut 8k chars on a line boundary, expand bound 50 blocks, 100-edit cap per edit call, `compactionEngine: "off" | "pi-vcc"` default off.

## Review Focus

1. A note containing a line that is exactly `~~~`, or any fence outside a reword run's last block → parse error naming the line; nothing applied.
2. A concurrent person edit between the model's edits wave and the regeneration wave → refusal, stores untouched, the document declared non-WYSIWYG until the next view (pin in Task 6's harness test).
3. An apply whose edits wave + regeneration wave would exceed the 100-edit cap → named refusal with the recovery path (`curate_view` collapsed, re-apply) (pin in Task 6).
4. `curate_view` on a cold conversation (no layout yet) → fail-open answer, not an error (pin in Task 5).
5. A threshold compaction with engine on and fresh marks → the guard's decline runs first; the summary route only when not declined (pin in Task 8).
6. An extract run whose `compile()` output is empty or whitespace → named refusal, run unchanged (pin in Task 6).

---

### Task 1: Vendored pi-vcc core

**Files:**
- Create: `packages/pi-roam-context-control/vendor/pi-vcc/**` (the transitive closure of `compile()`), `vendor/pi-vcc/compile.ts` (facade), `vendor/VENDOR.md`
- Modify: `packages/pi-roam-context-control/package.json` (add `@earendil-works/pi-ai` to devDependencies, pinned to the version `node_modules/@earendil-works/pi-ai/package.json` carries)
- Test: `packages/pi-roam-context-control/test/vendor.test.ts`

**Interfaces:**
- Produces: `compile(messages: Message[], input?: { previousSummary?: string }): string` from `vendor/pi-vcc/compile.ts`; `Message` imported type-only from `@earendil-works/pi-ai`. Deterministic: same input twice → byte-identical output.

- [ ] **Step 1: Trace and copy the closure.** From `~/projects/pi-vcc/src/core/summarize.ts` (source commit `9fffc05`), follow every relative import under `src/` transitively (core + extract modules; skip `commands/`, `hooks/`, tools and tests); copy each into `vendor/pi-vcc/` preserving relative structure; rewrite intra-vendor imports to the new relative paths; keep `pi-ai` type imports as-is. Add `vendor/VENDOR.md`: source repo + commit, what was copied, what was stripped (pi-CLI commands/hooks), deviations.

- [ ] **Step 2: Write the failing test**

```ts
import { compile } from "../vendor/pi-vcc/compile.ts";
import type { Message } from "@earendil-works/pi-ai";
test("compile is deterministic and non-empty", () => {
  const messages: Message[] = [
    { role: "user", content: [{ type: "text", text: "Investigate the cache bug." }] },
    { role: "assistant", content: [{ type: "text", text: "Found it in lru.ts." }] },
  ];
  const a = compile(messages);
  const b = compile(messages);
  assert.equal(a, b);
  assert.ok(a.length > 0);
  assert.match(a, /lru\.ts|cache/i);
});
```

- [ ] **Step 3: Run it, watch it fail** — `bun test packages/pi-roam-context-control/test/vendor.test.ts` → FAIL (module missing).

- [ ] **Step 4: Add the facade** `vendor/pi-vcc/compile.ts` re-exporting `compile` from the copied `summarize.ts`, with the `CompileInput`-shaped second argument.

- [ ] **Step 5: Run it green + gates** — `bun test packages/pi-roam-context-control` green; `npm run typecheck` clean.

- [ ] **Step 6: Commit** — `feat(pi-roam-context-control): vendor the pi-vcc compile core` with the WHY body (source commit, closure rule, facade contract).

### Task 2: The document text — render and parse

**Files:**
- Create: `packages/pi-roam-context-control/curate-doc.ts`
- Test: `packages/pi-roam-context-control/test/curate-doc.test.ts`

**Interfaces:**
- Consumes: `Layout`, `GroupView` (`layout.ts`), `Reword` (`marks.ts`), `REWORD_SUMMARY_MAX_CHARS` (`reword.ts`), `PREVIEW_CHARS` (`layout.ts`).
- Produces: `renderCurateDoc(layout: Layout, marked: ReadonlySet<number>, rewords: readonly Reword[]): string`; `CurateBlock = { anchor: string; kind: string; first?: number; last?: number; status: "keep" | "drop" | "reword" | "extract" | "protected" | "fixed"; note?: string }`; `parseCurateDoc(text: string, layout: Layout): { ok: true; blocks: readonly CurateBlock[] } | { ok: false; errors: readonly { line: number; reason: string }[] }`.

- [ ] **Step 1: Write the failing render test** — a layout of three groups (#1 user, #2 assistant+results, #3 user): render → exact golden string: headers `## #1 · user · keep`, `## #2 · assistant+results · keep`, `## #3 · user · keep`, each followed by `> <preview>` and `> ≈<estTokens>` lines; with `marked = {2}` → group #2's status `drop`; with a reword `{ entries: [2, 3], summary: "The conclusion." }` → #2 and #3 status `reword` and exactly one `~~~note\nThe conclusion.\n~~~` fence after #3's block (the last of the run); a protected group renders `· protected`; an id-less group renders `## – · <kind> · fixed`.

- [ ] **Step 2: Run it, watch it fail** — FAIL (module missing).

- [ ] **Step 3: Implement `renderCurateDoc`** — walk `layout.groups` in order; statuses by the spec's rules (wholly-marked unprotected → `drop`; in a reword span → `reword` with the note fence under the run's last block; `protected`/`fixed` as rendered); previews from `GroupView.preview`, weight line from `estTokens`.

- [ ] **Step 4: Write the failing parse tests** — round-trip: `parseCurateDoc(renderCurateDoc(...), layout)` → ok, statuses match; each refusal: an altered anchor (`## #9 · user · keep` where #9 isn't a group) → error with the line number; an unknown status (`## #1 · user · dropz`); two `~~~note` fences in one run; a `~~~` line inside a note; a status change on a `protected` block; an `extract` block carrying a fence; a stray fence outside any reword run. A note containing a line starting `## ` is NOT an error (the parser is fence-aware).

- [ ] **Step 5: Run them, watch them fail.**

- [ ] **Step 6: Implement `parseCurateDoc`** — fence-aware line scan; header grammar `## <anchor> · <status>` with anchor validation against the layout's groups in order; the last ` · `-segment is the status; body lines ignored; errors collected with 1-based line numbers, all-or-nothing.

- [ ] **Step 7: Run it green + gates.**

- [ ] **Step 8: Commit** — `feat(pi-roam-context-control): the curation document render and parse`.

### Task 3: The differ and the plan validation

**Files:**
- Create: `packages/pi-roam-context-control/curate-plan.ts`
- Test: `packages/pi-roam-context-control/test/curate-plan.test.ts`

**Interfaces:**
- Consumes: `CurateBlock` (`curate-doc.ts`), `Layout`, `markWouldTripTailGuard`, `discardYield` (`layout.ts`), `Reword`, `MarksStore` shape (`marks.ts`), `resolveRewordSpan`'s refusal rules as reference (`reword.ts`).
- Produces: `CuratePlan = { marks: number[][]; unmarks: number[][]; rewords: { entries: number[]; summary: string }[]; reverts: { entries: number[] }[]; extracts: { entries: number[] }[] }` (each entry list = one group's entries; `rewords`/`extracts` carry one contiguous span each); `diffCurate(parsed: readonly CurateBlock[], layout: Layout, marked: ReadonlySet<number>, rewords: readonly Reword[]): { ok: true; plan: CuratePlan } | { ok: false; reasons: readonly string[] }`; `validateCuratePlan(plan: CuratePlan, layout: Layout, marked: ReadonlySet<number>, rewords: readonly Reword[]): { ok: true } | { ok: false; reasons: readonly string[] }`.

- [ ] **Step 1: Write the failing tests** — diff cases: rendered `keep` + parsed `drop` → `marks` with that group's entries; rendered `drop` + parsed `keep` → `unmarks`; a deleted block (header absent) → `marks`; a new contiguous `reword` run (two adjacent blocks, note under the last) → one `rewords` entry with both groups' entries and the trimmed note; a changed note in an existing reworded run → `rewords` (rewrite); a deleted block of an existing reworded run → `reverts` with the span's entries; an `extract` run (no fence) → `extracts`. Validation refusals: `reword→keep` inside an existing run → reason naming the span; `reword→drop` inside an existing run → same; a run with a gap (group between first and last not in the run) → reason naming the gap; a summary over `REWORD_SUMMARY_MAX_CHARS` after trim → reason; the tail guard: a plan whose marks trip `markWouldTripTailGuard` against the post-plan state → reason; a reword span intersecting an existing span not being reverted → reason.

- [ ] **Step 2: Run them, watch them fail.**

- [ ] **Step 3: Implement `diffCurate` and `validateCuratePlan`** — pure over the inputs; span merge follows the store's own rule (a record with the same entries rewrites its summary); validation re-checks every refusal the apply must name, in the spec's wording shape ("the span is reworded — delete the run to revert, then re-reword", gap naming, length).

- [ ] **Step 4: Run it green + gates.**

- [ ] **Step 5: Commit** — `feat(pi-roam-context-control): the curation differ and plan validation`.

### Task 4: Kind version 7 — the curate switch and the compaction engine

**Files:**
- Modify: `packages/pi-roam-context-control/contract.ts`, `packages/pi-roam-context-control/server.ts`
- Test: `packages/pi-roam-context-control/test/threshold.test.ts` (extend)

**Interfaces:**
- Produces: `CONTEXT_TOOLS_SWITCHES_V7 = ["prune", "curate"] as const`; `CompactionEngine = union([lit("off"), lit("pi-vcc")])` (default `"off"`); `ContextToolsKindV7` evolving `ContextToolsKindV6` — `state("disabled", ContextToolsOffV7)` + `switchTool` over V7 switches, `addState("compactionEngine", CompactionEngine)` + `addMethod("setCompactionEngine", obj({ engine: CompactionEngine }), CompactionEngine)`, ticks `read`/`edit` extended with `compactionEngine`; `ContextToolsKind = ContextToolsKindV7`; input with `disabled: ContextToolsOffV7` and `compactionEngine` optional, seed `{ disabled: [], compactionEngine: "off" }`.

- [ ] **Step 1: Write the failing tests** — a version-6-shaped make input (no `compactionEngine`) is accepted and reads the default `"off"`; `setCompactionEngine` to `"pi-vcc"` persists; a V6-holder's switches are answered the members they know (the existing mapping pattern, extended); the switch list is `["prune", "curate"]` (the kind-server suite's existing assertions updated).

- [ ] **Step 2: Run them, watch them fail.**

- [ ] **Step 3: Implement the version-7 evolution in `contract.ts`** and the holder mapping in `server.ts` (a version-6 holder never saw `curate` or `compactionEngine`; answer the members it knows — the same pattern the v5→v6 mapping uses).

- [ ] **Step 4: Run it green + gates.**

- [ ] **Step 5: Commit** — `feat(pi-roam-context-control): kind v7 — the curate switch and the compaction engine`.

### Task 5: `curate_view` — the document's door

**Files:**
- Create: `packages/pi-roam-context-control/curate-tool.ts`
- Modify: `packages/pi-roam-context-control/worker.ts` (register the tool, the retained-messages map wired into the projection hook — the hook's pre-projection `request.messages` stored per conversation and cleared on a head change — and the offered check), `packages/pi-roam-context-control/tool-names.ts` (`CURATE_VIEW_TOOL = "curate_view"`, `CURATE_APPLY_TOOL = "curate_apply"`)
- Test: `packages/pi-roam-context-control/test/curate-view.harness.test.ts`

**Interfaces:**
- Consumes: `Layout`, `renderCurateDoc`, `makeAsAgents`, `thingTools`, `getThingWith`, `chord`, `withTicks`, the markdown-documents `DocumentKind` contract.
- Produces: `curateViewTool(deps: { layouts: Map<ConversationId, Layout>; marks: MarksStore; documents: Map<ConversationId, Reference<typeof DocumentKind.contract>>; revisions: Map<ConversationId, string> })` — `direct: true`, `callers: ["model", "tools"]`, params `{ expand?: { from: number; to: number } }`; answer `{ text, document }` where `text` is the document's current text cut at 8k chars on a line boundary with the cut named, `document` the document's id.

- [ ] **Step 1: Pre-flight — the import.** Verify `DocumentKind` is importable from a third-party plugin (`@earendil-works/pi-roam/plugins/markdown-documents/…` subpath, or whatever the installed package's exports allow). If it is not: vendor a copy of the `DocumentKind` contract schema into `vendor/markdown-documents-contract.ts` with the SAME kind name (kind identity is the name string), noting it in `vendor/VENDOR.md`. Record which path worked in the report.

- [ ] **Step 2: Write the failing harness test** — a harness round: call `curate_view` with no layout yet → the fail-open text (no error); after a request ran through the projection hook: `curate_view` → structured output carries `document` and a `text` containing the header line of the heaviest group; the document thing exists in the session's workspace with the reserved name prefix `Context control — curation view`.

- [ ] **Step 3: Run it, watch it fail.**

- [ ] **Step 4: Implement `curateViewTool`** — locate-or-create the conversation's document (reserved name per conversation, kept in `documents`); on worker start or a missing document: full-write the canonical render (A5's startup exception); otherwise read the document's text as it is now; `expand` rewrites the named blocks' bodies (from the retained messages) via exact `edit`s, bounded at 50 blocks, updating `revisions`; the answer cuts the text at 8k chars on a line boundary with the cut named; the `documents` map is cleared with the conversation's marks on a head change (the projection hook's existing clear path). The tool's description must state: the answer's cut is on a line boundary; past the cut the model MUST read the document whole (the document read tool or a script) before writing edits for those blocks — a fragment quoted as `old` would replace a substring of the line, corrupting it.

- [ ] **Step 5: Run it green + gates.**

- [ ] **Step 6: Commit** — `feat(pi-roam-context-control): the curate_view door`.

### Task 6: `curate_apply` — parse, diff, validate, regenerate, commit

**Files:**
- Modify: `packages/pi-roam-context-control/curate-tool.ts`, `worker.ts` (register `curate_apply` behind the `curate` switch)
- Test: `packages/pi-roam-context-control/test/curate-apply.harness.test.ts`

**Interfaces:**
- Consumes: `parseCurateDoc`, `diffCurate`, `validateCuratePlan`, `renderCurateDoc`, `compile`, `MarksStore`, the document thing's `edit`/`readText`/`writeText` members, `DocumentEdit` shape (`old` occurs exactly once, ≤ 100 per call).
- Produces: `curateApplyTool(deps: { layouts; marks; documents; revisions; retained: Map<ConversationId, readonly Message[]> })` — `direct: true`, `callers: ["model", "tools"]`, params `{ edits?: readonly { old: string; new: string }[] }`; answer `{ text }` naming what changed and the estimated yield.

- [ ] **Step 1: Write the failing harness tests** — the happy path: `curate_view`, then `curate_apply` with one `edits` entry changing a group's `keep` to `drop` → the answer names the group; the next request's projection drops it (the visibility line shows it); `context_usage`'s projected count moves. The refusal paths: an `edits` entry whose `old` does not occur exactly once → refusal, nothing applied; a plan violating a guard (e.g. a reword span with a gap) → refusal naming the reason, stores untouched, and the document is declared non-WYSIWYG in the answer; an `extract` run over a small synthetic span → the regenerated document shows the run as `reword` with the produced note (from the real vendored `compile`); an `extract` run whose messages are outside the retained list → named refusal.

- [ ] **Step 2: Run them, watch them fail.**

- [ ] **Step 3: Implement `curateApplyTool`** — the spec's ordering, exactly: (1) the edits wave (chord edit call, ≤ 100, failures refuse); (2) read the document; (3) parse; (4) diff against `revisions`; (5) validate; (6) extract notes (`compile` over the span's messages sliced from `retained`; empty/whitespace output refuses the run by name; clamp to `REWORD_SUMMARY_MAX_CHARS`); (7) compute the final store state and render the canonical text from it; (8) the regeneration wave (exact `edit`s on touched blocks only, ≤ 100 with the named refusal and the `curate_view` collapsed recovery path); (9) re-read and verify byte-equality with the expected canonical — mismatch refuses (concurrent edit), stores untouched; (10) commit the plan to the stores; (11) update `revisions`. The answer names changed groups/spans and the estimated yield; after a refusal it says the document does not match the applied state until the next `curate_view`.

- [ ] **Step 4: Run it green + gates.**

- [ ] **Step 5: Commit** — `feat(pi-roam-context-control): the curate_apply commit gate`.

### Task 7: Retire the old tools and rewrite the words

**Files:**
- Modify: `worker.ts` (remove `markTool`, `rewordTool`, `inspectTool` and their registrations; the offered check becomes `[CURATE_VIEW_TOOL, PRUNE_TOOL, CONTEXT_USAGE_TOOL]`; the tools list behind the switches is `prune` + the two curate tools + `context_usage`), `marks.ts` (drop `MARK_DESCRIPTION`; keep the store), `reword.ts` (drop `REWORD_DESCRIPTION`, `rewordArgsError`, `formatReword`, `formatRevert`, `spanLabel`; keep `REWORD_SUMMARY_MAX_CHARS`, `spanGroupsOf`, `rewordedEntries`, `resolveRewordSpan`), `layout.ts` (drop `formatInspect`, `formatMark`, `expandToGroups` and the now-dead helpers; keep `buildLayout`, `discardYield`, `markWouldTripTailGuard`, `PREVIEW_CHARS`, `DEFAULT_TOP`), `tool-names.ts` (drop `MARK_TOOL`, `INSPECT_TOOL`, `REWORD_TOOL`), `guidance.ts` (rewrite `pedagogyText` — see Step 3), `visibility.ts` (`buildDeclineLine`'s last sentence: `If usage stays high, curate_view and curate_apply, or prune at a boundary.`)
- Delete tests: `mark.harness.test.ts`, `mark-groups.harness.test.ts`, `reword.harness.test.ts`, `inspect.harness.test.ts` and the unit tests for the removed functions only; keep `projection`, `layout`'s yield/tail-guard, `marks` store, `reword` span-resolution tests.
- Test: `guidance.test.ts` (rewritten expectations)

- [ ] **Step 1: Write the failing guidance tests** — `pedagogyText` with the new tool set: a `curate_view` paragraph teaching the boundary ritual verbatim from the spec's pedagogy blockquote (`At a natural boundary, open the curation view (curate_view), drop what you will not need again, write one-line conclusions under settled stretches, curate_apply — pass the edits in the call for everyday changes, run one codemode script for batch passes — then context_usage to measure. This is advice — deviate when the context needs it.`); a `curate_apply` paragraph stating the commit-gate ordering and the non-WYSIWYG window after a refusal; no mention of mark/reword/inspect when their tools are absent; the closing "act now" line covers curate and prune; `buildDeclineLine` ends with the new sentence.

- [ ] **Step 2: Run them, watch them fail.**

- [ ] **Step 3: Rewrite `pedagogyText` and `buildDeclineLine`**, then delete the three tools and the dead code — run `rg` for each removed export and leave no references; the store/guard/projection paths stay byte-for-byte functional.

- [ ] **Step 4: Run the suite green + gates** (expect the removed suites gone, the rest green).

- [ ] **Step 5: Commit** — `feat(pi-roam-context-control): retire mark/reword/inspect; teach the curation view`.

### Task 8: The `beforeCompact` summary route

**Files:**
- Modify: `worker.ts` (the `compactionGuard` handler), `compaction-guard.ts` (a pure `decideSummaryRoute` beside `decideDecline`)
- Test: `test/compaction-summary.test.ts`, `test/compaction-summary.harness.test.ts`

**Interfaces:**
- Consumes: `decideDecline` (unchanged), `compile`, the engine from the held thing's `use` tick (`compactionEngine` mirrored into the worker state like `usage.threshold`), the hook's `compaction` input (verify the installed `CompactionHooks` shape at `pi-durable/dist/harness/types.d.ts:1251-1267` — it carries `messages`, `instructions?`), the fork's `src/hooks/before-compact.ts` as the porting reference.
- Produces: `decideSummaryRoute(input: { engine: "off" | "pi-vcc"; reason: string; instructions: unknown; messageCount: number; outputLength: number }): boolean` — false unless engine is `"pi-vcc"`, reason is `"threshold" | "manual"`, `instructions` is unset/empty, messageCount ≥ 3, outputLength > a trivial bound.

- [ ] **Step 1: Write the failing tests** — `decideSummaryRoute`: engine off → false; reason `"overflow"` → false; `instructions` set → false; 2 messages → false; empty/whitespace `compile` output → false (the caller re-checks); otherwise true. Harness: a threshold compaction with engine on and no fresh marks → the hook answers `{ kind: "summary" }` whose text is `compile`'s output; with fresh marks the guard's decline wins (no summary); a manual compaction with engine off → `undefined` (falls through).

- [ ] **Step 2: Run them, watch them fail.**

- [ ] **Step 3: Implement** — extend the `compactionGuard` handler: the existing `decideDecline` first (byte-identical behavior); then `decideSummaryRoute`; then `compile(compaction.messages, { previousSummary })` where `previousSummary` is folded per the fork's `before-compact.ts` (head-marker extraction and the pi-vcc-summary probe, ported in the simplest correct form); empty/trivial output → `undefined` (fall through to the LLM summarizer); otherwise `{ kind: "summary", summary }`. The engine reading follows the `usage.threshold` mirroring pattern (read on each give of the Use part, fall back to `"off"`).

- [ ] **Step 4: Run it green + gates.**

- [ ] **Step 5: Commit** — `feat(pi-roam-context-control): the pi-vcc compaction summary route`.

### Task 9: README and the live check

**Files:**
- Modify: `packages/pi-roam-context-control/README.md` (rewrite: the curation document, the two pens, the format grammar, the extract token, the engine setting, the switches `prune` + `curate`, the retired tools)

- [ ] **Step 1: Rewrite the README** — every section the implementation changed; the install note and the test command stay.

- [ ] **Step 2: Gates** — suite + typecheck + biome green.

- [ ] **Step 3: Commit** — `docs(pi-roam-context-control): the curation document surface`.

- [ ] **Step 4: The live check (the controller runs it, not a subagent)** — update the plugin on this Pi, restart the worker, and in a real session: `curate_view` → `curate_apply` with a `drop` edit → `context_usage` shows the projection; a `reword` run; an `extract` run; a revert (delete the run). Record the transcript pointers in the report.

## Execution notes

- Model per role: implementers and task reviewers run on `qwen4-35b-a3b-pi` (provider `cf3ad96f-161c-50c9-ba70-2b6ff0df9db2`), sequentially — never two children at once. The final whole-branch review runs on `deepseek-v4-pro` (`f0d0831b-7a52-571a-a96b-39d4d0c7e265`).
- Branch: `context-control-curation-document`, cut from `main` (2581de6). The working tree holds other sessions' uncommitted files: stage only this package's and this plan's paths.
- Rulings to record in the ledger as they come: the DocumentKind import path (Task 5 Step 1), the expand-edit mechanics, any deviation from the spec.
