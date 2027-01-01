# Design: the curation document and the pi-vcc engine — the model curates content, not addresses

**Date:** 2026-12-23
**Status:** revised after four skeptic reviews (2026-12-23, deepseek-v4-pro) — the findings are folded
in below and listed in "Revisions after the skeptic review". Pending operator approval.
**Size:** medium — two increments in one story: (A) the curation document, (B) the pi-vcc engine

## Intent and why

The plugin today gives the model four levers over its context (`mark`, `reword`, `prune`,
`context_usage`) and one read surface (`inspect`: groups with ids and estimated weights). The observed
behavior in real sessions is mechanical: the model inspects, discards the heaviest groups, and treats
the warning line as a deadline. The diagnosis (2026-12-23 session):

1. The edit surface is **addresses, not content**: the model works with entry ids and weights; it never
   sees the material it curates, so its decision degenerates to weight optimization.
2. FreeHand's insight is that the model's context is an **artifact it edits** (`transcript.json`, edited
   through bash) — the harness only reloads it and shows a meter. A verb menu over an immutable log is
   a filter, not curation; the filter is what we built.
3. `git rebase -i` works because one buffer shows every commit with its verb, and the model edits the
   buffer, not addresses. MemGPT/Letta add the third tradition: the model maintains an editable
   **working memory** while the log stays archival — exactly this setup's shape (append-only transcript
   + a projection the model controls).

The operator's approvals this session: the curation surface becomes one editable document (the
operator's own «работа через файл» intuition); pi-vcc joins the story as the deterministic engine
(«модель решает ГДЕ, компактор пишет ЧТО»); the boundary checklist stays **advice** in the guidance
section, never enforced. Two increments, one story: the document is the surface, pi-vcc is the engine
behind `reword` and the compaction summary.

## What I take the idea to be

1. **The curation document.** The plugin owns a document thing per conversation — the *curation view*:
   one block per message group, each block a stable anchor line, a mutable status verb, and a preview.
   The model curates by editing the document — and the markdown-documents tools themselves are
   code-mode-only (`callers: ["tools"]`,
   `installed-tool.js:26-27`; the plugin's own README says "behind code mode"), so the plugin gives
   the model its own two pens. The curation
   flow is: `curate_view` answers the document's text (bounded, so the model sees the exact current
   lines) — then the model either passes its edits straight to `curate_apply({ edits })` (exact
   replacements, the same shape the document kind uses) or runs one codemode script that reads the
   document, edits it and calls `curate_apply` — the FreeHand-bash pattern, the model's pen. **The
   decision is always the model's — the script is the pen, never an independent decider: it executes
   the edits the model composed.** This is a stated discipline of the model's own scripts, not a
   mechanism — the tools cannot tell who composed the edits; a script the model wrote is the model's
   hand, and its edits are the model's edits. The direct `edits` door is the everyday path (no
   scripting for a status change); the script is the power path for batch passes — and, as the
   operator puts it, what everything ends in anyway. Change
   `keep` to `drop` → mark; delete a block → mark; write a one-line conclusion under a settled
   stretch → reword; rewrite the conclusion → update; delete a reworded block → revert. `curate_apply`
   parses the document, diffs it against the last applied revision, and applies marks/rewords with
   the existing guards. What the document shows is what the next request will show after a
   successful apply — WYSIWYG curation (a refused apply leaves the document ahead of the stores until
   the next view heals it; see the apply tool below).
2. **pi-vcc as the engine, two routes — one owner.** Context-control *already* owns the `beforeCompact`
   hook through its compaction guard (`worker.ts:282-284`). It stays the single owner: the guard's
   decline decision runs first; when it does not decline and the compaction engine is pi-vcc, the same
   handler answers `{ kind: "summary", summary: compile(messages) }` — a deterministic summary instead
   of the LLM summarizer. The fork's face plugin remains for setups *without* context-control; the two
   never answer the hook together. On the reword side, the document's `extract` status token runs
   pi-vcc's `compile()` on the span's messages; the produced note stands in the run, and the model
   rewrites it by editing the fence and re-applying. The model-authored conclusion stays the default.
3. **One curation surface — the old tools are retired.** `mark`, `reword` and `inspect` go away
   with this increment; the document is their replacement, not an addition. The operator's ruling
   (2026-12-23): two surfaces leave the model the cheap id-based path, and the id-based path is
   exactly the mechanical weight-discard behavior this design kills. The stores, the projection and
   the compaction guard stay — they are the runtime mechanism, not the surface; the document's apply
   produces the same records. `context_usage` stays (the meter's on-demand door, not a curation
   tool) and `prune` stays (the boundary tool, not a curation tool). Nothing is deleted or
   rewritten in the transcript, ever; search/read keep working.

## Mechanics, read from the runtime source

- **Documents are a thing kind** (`DocumentKind` in the installed `pi-roam` plugins). The
  markdown-documents plugin builds its agent tools with `thingTools(self, DocumentKind, …)` and creates
  documents with `makeAsAgents` — both exported from `@earendil-works/pi-roam/v1/worker/harness`,
  usable by any plugin (`plugins/markdown-documents/worker.ts:1-29`). A document is chord-backed; its
  instructions state every change is kept as it is made, and the person sees it beside the transcript
  through the things `open` tool (`worker.ts:84-91`, `OPEN` at `worker.ts:39`).
- **The document tools are code-mode-only — hence the plugin's own pens.** `make`/`write`/`edit`/`read`
  carry no `direct: true` and no `callers` (`plugins/markdown-documents/worker.ts:111-190`), so the
  harness installs them `deferred: true, callers: ["tools"]` (`dist/plugins/harness/installed-tool.js:26-27`);
  the plugin's README says so ("behind code mode", `plugins/markdown-documents/README.md:21`). The
  model has no direct document-edit tool — its pen is a codemode script, or the `edits` argument of
  `curate_apply` below. The edit contract: exact replacements, each `old` must occur exactly once,
  at most 100 per call, else nothing is changed (`plugins/markdown-documents/contract.ts:43-52`,
  `worker.ts:150-170`); `write` overwrites whole; `read` answers `{ markdown }` whole
  (`worker.ts:172-190`). The document is a **collaborative live text**: concurrent edits merge with
  typing (the document kind's live-text server; `server.ts` wires the members), and `withTicks` narrows which members a
  principal's ticks give — it is *not* a version and there is no stale-write refusal. `curate_apply`
  therefore never regenerates with a full `write`: it computes exact `edit` replacements against the
  text as it is now, and a person edit inside any touched region makes an `old` no longer occur exactly
  once — the edit changes nothing, the apply detects the mismatch on re-read and refuses. Person edits
  elsewhere merge safely.
- **The projection's groups are the document's groups.** The layout is built from the exact message
  list the provider receives, through the same protection predicate the projection uses — an inspect
  group and a projection group are the same group (plugin README, "The inspect tool"). The document
  renders the same layout, so the parser can hand each block's entries straight to the existing
  mark/reword execution paths with their guards.
- **Tools cannot read entries.** A tool executes with the document-reader API, without `entries()`;
  the layout rides the facet's memory beside the scans for exactly that reason (`worker.ts:224-226`).
  Consequence for the extract route: the worker facet **retains the hook's pre-projection
  `request.messages`** per conversation — the same list `buildLayout` consumes — one list per
  conversation, replaced on every request, no growth beyond the current request's size. `engine:
  "extract"` resolves the span against this retained list; a span not fully present refuses by name.
  The retention is the route's dominant cost: the list is full content (tool results, pasted logs) —
  orders of magnitude larger than the 80-char previews beside it, about one context copy per active
  conversation in facet memory — which is why the route is opt-in per call, never a default.
- **`beforeCompact`** (the installed pi-durable 1.10.0, `dist/harness/types.d.ts` — the interface at
  :1251, the hook at :1257): after
  range selection, before summarization; the first decision wins; `{ kind: "summary", summary }` places
  that summary instead of calling the model; `{ kind: "decline" }` skips; no decision falls through to
  the built-in LLM summarizer. Context-control's handler is the owner (`worker.ts:282-284`): decline
  check first (the existing `decideDecline`), then the engine summary when pi-vcc, else no decision.
  pi-vcc's `compile()` consumes pi-ai `Message[]` — the same type the hook's messages are
  (`~/projects/pi-vcc/docs/pi-roam-face-design.md`, verified against the current install).
- **The plugin's own store.** Marks and rewords live in the worker facet's memory; restart fails open
  (everything visible again); protected groups are never projected; refusals are normal answers with
  named reasons; a reword on an existing span rewrites its summary (plugin README, "Marks and
  projection", "The reword tool").

## The document format (canonical)

The plugin generates the document; the model edits statuses and note bodies (through the pens above),
never the anchor prefix. One block per group, in layout order:

````
## #7–#8 · assistant+results · keep
> 12:41  bash: grep -rn 'foo' packages/...
> 12:42  (tool result, 9.1k)
> ≈21.4k
## #9 · user · drop
> A long pasted log; superseded by #12.
> ≈18.3k
## #10–#14 · assistant+results · reword
~~~note
The conclusion of the stretch, in the model's own words.
~~~
````

The grammar, so parsing is deterministic and testable:

- **The anchor prefix** is `## #<first>–#<last> · <kind>` — nothing after it but the status token. The
  parser validates the anchor against the expected group and refuses alterations with the line number;
  the **status token** (`keep` | `drop` | `reword`, the last ` · `-segment) is the mutable part, and
  changing it is the normal edit. Weights are not in the header: the `> ≈…k` body line is advisory
  text the parser ignores. Previews are the layout's own (`PREVIEW_CHARS = 80`, `layout.ts:26`); body
  lines are advisory and ignored by the parser — they exist so the model judges content, not weights.
- **Statuses.** `keep` (default), `drop` (mark the whole group), `reword` (the model writes the
  note), `extract` (the pi-vcc engine writes the note: an `extract` run carries no fence; the parser
  fills the note from `compile()` and the regenerated document shows the run as `reword` with the
  produced note). A contiguous run of
  `reword`/`extract` blocks is one span; its note is exactly one `~~~note` … `~~~` fence under the **last** block of
  the run — more than one fence in a run is a parse error, named. The parser is fence-aware: nothing
  inside the fence is an anchor or a status; a `~~~` line inside the note itself is a parse error
  (named — the model rephrases). Deleting a block outright = `drop`;
  deleting a block of an existing reworded run = revert that span (the existing revert semantics: every
  reword whose span holds the entry is lifted); changing a status back to `keep` = unmark, or, inside
  an existing reworded run, refused with the named reason "the span is reworded — delete the run to
  revert, then re-reword"; `reword→drop` inside an existing run is refused with the same reason (the
  two-step path: delete the run to revert, then `drop`). Protected groups render `· protected` as
  their status token and any change to them is refused with the protection reason. Groups with no
  resolved entries render as fixed blocks with the exact line `## – · <kind> · fixed` — no status
  token to change; the parser skips them.
- **Collapse and expand.** Canonical blocks carry previews only; a reworded block's only content is
  its note fence (the note *is* the replacement — there is nothing to preview). `curate_view` takes an
  optional range and regenerates with full bodies for those groups, from the retained messages; an `expand`
  answers only the named blocks (from the first through the last), so a block past the answer's 8k cut is visible
  without reading the whole document. After `curate_apply` the document returns to the canonical collapsed form.
  Reading cost is paid on demand.
- The document is a **snapshot**: the layout is fixed at view time. Groups that appear after the view
  are not in it and cannot be dropped by it (the current turn's trailing group is protected anyway);
  the next view refreshes the layout. Marks/rewords are applied through the existing stores, so the
  compaction guard (fresh marks counted) works unchanged, whatever the surface.

## The two new tools

- `curate_view({ expand?: { from, to } })` — makes or regenerates the conversation's curation document,
  and answers its **text** — the collapsed layout, cut at 8k characters **on a line boundary**, with
  the cut named — plus its reference (a mention the model can open/read; the document's `read` gives
  the whole text). Answering the text is load-bearing: the model's edits are exact replacements, and
  it must see the exact current lines to write them — past the cut it MUST read the document whole
  before writing edits for those blocks, in a codemode script via
  `tools.pi__markdown_documents__document__read({ document })` (the document read tool is code-mode-only;
  a direct call does not reach it) (a character cut would break exact quoting; a fragment quoted
  as `old` replaces a substring of the line, corrupting it). The expand range is bounded at 50 blocks
  — a soft bound; the hard guarantee is the apply's refusal when the regeneration wave would exceed
  the 100-edit cap. Every regeneration, by view or by
  apply, rewrites the facet's canonical revision, so the next diff always runs against what the model
  actually saw. Behind the kind's version-7 `curate` switch, default on, offered beside `prune` and
  `context_usage` (v7 also retires the `mark`, `inspect` and `reword` switches). Both new tools carry
  `callers: ["model", "tools"]` — the script path is a first-class edit path, not a fallback.
- `curate_apply({ edits? })` — the model's direct pen: `edits` is an optional list of exact
  replacements (the document kind's shape, each `old` occurring exactly once) applied to the document
  first — a failed replacement refuses the call (the `edits` wave and the regeneration wave
  below are two separate edit calls, each within the document tool's 100-edit cap). Then it reads the
  document, parses it, diffs against
  the last applied canonical revision (kept in the facet), computes the mark/reword plan, and
  **validates the whole plan in a dry run against every existing guard**. Then it regenerates the
  canonical document from the plan via exact `edit` replacements on the touched blocks only (one edit
  per touched block — statuses, notes, deletions, expanded bodies collapsed back) and re-reads to
  verify; **only after the document verifies does it commit the plan to the stores** — the document
  is the commit gate. **All-or-nothing**: a parse error, an altered anchor, a protection refusal, the
  mark tail-guard decline, a reword gap/intersection/length refusal, a regeneration needing more than
  the 100-edit cap (the answer says to `curate_view` collapsed and re-apply), or a detected concurrent
  edit (the re-read verification) refuses the whole call with diagnostics naming lines and reasons —
  the stores were never touched, because they commit last; the document text may be left partially
  regenerated — the document does NOT match the applied state in that window, so after a refusal the
  model must re-`curate_view` and must not trust the statuses it sees until then (the next
  `curate_view` heals it). The answer names what changed and its estimated
  yield; `context_usage` after the next reply gives the real numbers.

The last applied revision lives in the facet beside the marks. **Restart:** the facet loses the marks
and the document reference together; the document thing persists. On startup/first view the plugin
locates its kind's document by the per-conversation reserved name (making one if none exists) and
**always regenerates it from the facet state before the model sees it** (a full `write` is allowed
there — A5's startup exception) — so a stale document can
never show curation that is not applied. Making the document the durable source of truth (re-apply it
after a restart) is a named future increment — the document makes it cheap, and it is not this story's
scope.

## pi-vcc wiring

- **Compaction route — one owner, already ours, behind an explicit setting.** Context-control owns
  `beforeCompact` through the compaction guard today (`worker.ts:282-284`). A new kind field
  `compactionEngine: "off" | "pi-vcc"` (version 7, beside the `curate` switch, set through
  `setCompactionEngine` or at make time) defaults to **off** — today's behavior is unchanged until the
  operator turns it on. When on, it applies to `threshold` and `manual` compactions; `overflow` always
  falls through to Durable's LLM summarizer (the emergency path — the guard never declines it either).
  The handler's order: the existing `decideDecline` first (unchanged — it returns no decline for
  manual and overflow); then, if not declined, the reason is in scope and the engine is on, answer
  `{ kind: "summary", summary: compile(messages) }`; otherwise return no decision and fall through to
  the LLM summarizer. The route ports the fork's face guards (`pi-vcc/docs/pi-roam-face-design.md:128-141`),
  so a degraded summary is never placed: decline when `compaction.instructions` is set (an instructed
  compaction must reach the LLM summarizer), when the range is short (~3 messages), and when compile's
  output is empty or trivially short; fold `previousSummary` per the face (head-marker extraction and
  the pi-vcc-summary probe), so repeated compactions continue sections instead of restarting them.
  Ordering is internal to one handler — no cross-plugin landmine. The fork's face plugin remains the
  standalone option for setups without context-control; installing both and enabling both would make
  install order decide the hook, so the docs state it: **never both** — with context-control present,
  the face is not needed. The exclusion is documentation, not code: a harness test can only pin our
  own handler's order, not another plugin's absence.
- **Reword route — the `extract` status token.** On the document surface the engine is a status:
  a run of `extract` blocks is one span whose note pi-vcc's `compile()` writes from the span's
  messages in the retained list, clamped to the note cap (1..4000 characters; a mid-section clamp is
  possible and the answer says so). The regenerated document shows the produced note as a reworded
  run; the model rewrites it by editing the fence and re-applying. Deterministic, no LLM call,
  recall unaffected. An empty or whitespace-only `compile()` output refuses the run by name (the same
  decline the compaction route carries), and the span's messages are resolved through the scan bound
  to the same request as the retained list — the layout's own resolution.
- **Dependency shape.** Both routes need pi-vcc's core reachable from the plugin: either a published
  package from the fork (`@e4779/pi-vcc-…`), or a vendored core. Which one is the builder's question
  below; both keep the engine's determinism and the no-LLM-calls invariant.
- **The honest caveat, stated in the tool's description.** pi-vcc's output is structural extraction
  (sections, priorities), not a semantic conclusion — the model authors conclusions by default and
  opts into extraction for mechanical spans.

## The pedagogy (advice, never enforced)

The guidance section's curation paragraph stops teaching weight («dead zones are heavy and old — find
them, then mark») and teaches the boundary ritual instead:

> At a natural boundary, open the curation view (`curate_view`), drop what you will not need again,
> write one-line conclusions under settled stretches, `curate_apply` — pass the edits in the call for
> everyday changes, run one codemode script for batch passes — then `context_usage` to measure. This
> is advice — deviate when the context needs it.

The usage line stays brief (the 2026-12-22 caveman pass); no deadline pressure.

## Decision reversals

Recorded for the decision trail, on the operator's explicit instruction (2026-12-23: «модель решает
ГДЕ, компактор пишет ЧТО»):

- The 2026-12-21 reword design listed "non-goal: pi-vcc summarization of the span" — **reversed** by
  `engine: "extract"`.
- The 2026-12-22 scripted-curation design parked "a reword note produced by an extractor" on the
  blocker "no extractor reachable from a Pi Roam script" — **the blocker is removed** by making the
  core a plugin dependency (published or vendored).
- The fork's face design (2026-12-18/20) anticipated coexistence — the meter "ships separately…
  installed beside this face". This design **reverses** that into mutual exclusion for the compaction
  route: with context-control present, the face is not installed; the rationale is the
  first-decision-wins hook (one owner per seam). The face stays the standalone option.

## Goals

- G1. A curation document per conversation: generated, canonical, WYSIWYG — what it shows is what the
  next request shows.
- G2. The model curates content: it writes prose conclusions and drops blocks; the plugin maps to
  entries. No id-addressing on this surface.
- G3. The `extract` status token on the document surface (pi-vcc core); the model-authored
  conclusion stays the default.
- G4. Single `beforeCompact` owner: the existing guard's decline first, then the pi-vcc summary when
  the engine is enabled; the fork's face never answers the hook beside us.
- G5. The guidance teaches a boundary ritual as advice.
- G6. The transcript stays intact and recallable; the existing guards and the compaction guard keep
  working unchanged; the tool switches simplify to `curate` and `prune`.

## Non-goals

- N1. Editing or rewriting the transcript — settled by the marks-projection design; never revisited.
- N2. Watching the document and auto-applying — apply is explicit, one tool call.
- N3. Durability of marks/rewords via the document (re-apply after restart) — named future increment.
- N4. Nothing else is removed: `context_usage` stays (the meter's door) and `prune` stays (the
  boundary tool); only the three curation tools are retired.
- N5. Porting `vcc_recall`, changing Durable's compaction policy or range selection.
- N6. A human-facing UI beyond the document itself — the document, shown beside the transcript, is the
  audit view the marks-projection design deferred.
- N7. The fork's face plugin installed beside context-control — the docs state the exclusion; the face
  itself is not modified by this design.

## Anti-goals

- A1. The model must never need ids on this surface; anchors are the plugin's concern.
- A2. The checklist is never enforced (no required tool sequence, no refusals for deviation).
- A3. No LLM calls inside the engine path — determinism is the point.
- A4. No forking or patching Durable or the markdown-documents plugin; no changes to the fork's core.
- A5. No full-document `write` regeneration mid-session: the plugin applies and regenerates through
  exact `edit` replacements only, so concurrent person edits merge instead of being clobbered. The
  one exception is startup: a stale or mid-state document (a refused apply, a crash) is healed by a
  full `write` from the facet state before the model sees it — no person is typing at startup, so
  the clobber rationale does not apply.

## Approaches considered

**The surface.** A (picked): the document thing + explicit apply, and the retirement of
`mark`/`reword`/`inspect` — one curation surface (the operator's ruling: two surfaces leave the model
the cheap id-based path). B: enrich `inspect` with
full-text expansion and batch verbs — rejected: still id-addressing, no WYSIWYG write, no prose notes
in place. C: FreeHand-true — make the projection itself an editable file the harness reads — rejected:
the append-only durable log is a core product decision, not a plugin seam (settled 2026-12-20). D:
MemGPT-style core-memory block maintained by the model, projection derived from it — rejected for v1:
two sources of truth; the reword notes are its seed. E: pedagogy-only — rejected: the surface is the
cause; the observed mechanical behavior is the product of ids + weights + the teaching line.

**pi-vcc.** A (picked): context-control keeps sole ownership of `beforeCompact` (decline first, then
the engine summary) and imports the core for the extract route. B: the fork's face answers the hook
beside the guard — rejected by the skeptic and this revision: two plugins on one first-decision-wins
hook make install order silently decisive, and the guard's bookkeeping is bypassed when the face wins.
C: port the engine into context-control — rejected: duplicates pi-vcc, kills the upstream offer.

## Risks and open questions

1. **Parse fragility.** The model may alter anchors or produce unparseable blocks. Mitigation:
   strict, all-or-nothing parse with line-numbered diagnostics; the tool description shows the format;
   the parser is unit-testable pure code. Residual risk: a model that corrupts the doc repeatedly —
   then `curate_view` regenerates a fresh one, one call away.
2. **Concurrent person edits.** The document is a collaborative live text without stale-write
   refusal. Mitigation: apply edits and regenerates through exact `edit` replacements plus a re-read
   verification; a person edit inside a touched region refuses the apply mechanically, elsewhere it
   merges. The precise behavior of a failed `edit` call (does it answer DONE anyway?) is builder
   verification against the markdown-documents tool; the verification re-read is the guarantee, not
   the edit's answer.
3. **Document size.** Full-text expansion of a large window is big; collapse-by-default plus range
   expansion bounds the cost, and the document is a file the model reads in slices, never injected
   into context.
4. **Extract-note quality and cost.** pi-vcc's output is structural; the cap clamps (mid-section
   clamp flagged in the answer); the model rewrites when it matters. `compile()` over a full-content
   span has real CPU cost on the worker — accepted, it is a one-off per extract run, and the route is
   opt-in per call.
5. **Dependency shape for the core** (published package vs vendored): decide in the plan; a published
   `@e4779/pi-vcc-…` package keeps one source of truth, a vendored core removes the publish step.
6. **Retention cost.** One pre-projection message list per active conversation, replaced each request
   — about a context copy per conversation in facet memory, the price of the extract route; stated,
   accepted.
7. **Does the model actually use the document?** The live check is the pin, as in the scripted-
   curation increment: a real session opens the view, drops a dead group, writes a conclusion,
   applies, and reads the numbers.
8. **One document per conversation** — made with a reserved per-conversation name; on restart the
   plugin adopts-or-makes and regenerates before the model sees it; a document of a dead conversation
   is an archived thing, harmless.
9. **Single-op friction (accepted).** Dropping one group now costs `curate_view` + `curate_apply`
   with edits (two calls) instead of one mark call — and the edit must quote the exact current line.
   Accepted deliberately: the boundary ritual is the point, the document persists once made, and the
   one-call path is exactly the behavior this design kills. `curate_view` answering the document's
   text keeps the quoting burden low.

## Revisions after the skeptic review

Skeptic review 2026-12-23 (deepseek-v4-pro): verdict **not sound** — 3 critical, 6 important, minors.
All are folded in above; the load-bearing corrections:

- **Critical 1 — the plugin already owns `beforeCompact`** (the compaction guard, `worker.ts:282-284`):
  the coexistence contract was premised on a false claim and contradicted the guard internally. Fixed:
  single owner, decline-first-then-summary inside one handler; the face never answers beside us (G4,
  N7, Approaches/pi-vcc B).
- **Critical 2 — `engine: "extract"` had no message source** (tools cannot read entries,
  `worker.ts:224-226`). Fixed: the facet retains the hook's pre-projection `request.messages` per
  conversation, with the memory bound stated (Mechanics, Risks 6).
- **Critical 3 — the header was both anchor and status**, so every status change was an anchor
  corruption. Fixed: anchor prefix (`## #first–#last · kind`) split from the mutable status token; the
  grammar specifies it (The document format).
- Important: concurrency claim corrected (no versioning in the document kind; exact-`edit` + re-read
  verification instead); the note-fence grammar and the multi-block span rules specified; the two
  decision reversals recorded; the restart locate-and-regenerate story specified; the all-or-nothing
  refusal list completed (tail-guard decline, reword gap/intersection/length, concurrent edit).
- Minors: pi-durable version corrected to the installed 1.10.0; the sample's protected block now
  renders `· protected` as its status token; id-less groups covered; previews pinned to
  `PREVIEW_CHARS = 80`; the 4000-char cap and its clamp rule stated; citations re-checked against the
  sources.

**Second skeptic review** (2026-12-23, deepseek-v4-pro): verdict **not sound** — the r1 findings are
resolved (two PARTIAL, completed), and two new criticals were folded in: (1) the engine setting is
now defined (kind field, default off, scope threshold+manual, overflow falls through) and the face's
guards are ported, so a degraded summary is never placed; (2) the apply order is pinned — regenerate
and verify the document first, commit the plan to the stores last, restoring the all-or-nothing
guarantee. Also folded: the 50-block expand bound against the 100-edit cap, the revision re-sync on
every regeneration, the exact id-less block line, the `~~~note` fence with a fence-aware parser,
`reword→drop`-in-run refusal, honest retention-cost wording, the third decision reversal (face
coexistence), and the corrected claim that the cross-plugin exclusion is documentation, not a testable
pin.

**Operator ruling** (2026-12-23): the old curation tools are removed — the document is the only
curation surface. Folded in above: point 3 of the idea, the `extract` status token, G3/G6/N4, the v7
switch retirement, the approach-A note, and the accepted single-op friction risk. `context_usage` and
`prune` stay — the meter's door and the boundary tool, not curation tools.

**Third skeptic review** (2026-12-23, deepseek-v4-pro): verdict **not sound** — all r2 findings
resolved, one new critical folded: the markdown-documents tools are code-mode-only (no direct model
edit door), so the design now states the pen explicitly — the model passes edits in `curate_apply`
or runs one codemode script — and `curate_view` answers the document's text so exact-replacement
edits quote real lines. Also folded: the decline line's "mark more" rewrite, the extract route's
empty-output refusal and scan-bound resolution, explicit `callers: ["model", "tools"]` for both new
tools, the CPU-cost note, and the self-healing wording for a partially regenerated document.

**Operator note** (2026-12-23): the decision is the model's — a script never decides (a discipline,
not a mechanism), it executes the edits the model composed; the direct `curate_apply({ edits })` door
exists so the everyday act needs no scripting, and the script path stays as the power path (what
everything ends in anyway). Folded into point 1 of the idea and the pedagogy.

**Fourth skeptic review** (2026-12-23, deepseek-v4-pro): verdict **not sound** — all r3 findings
resolved; one new critical and three importants folded: the 8k cut is now line-aligned with a
mandate to read the whole document past the cut; a refused apply is declared non-WYSIWYG until the
next view heals it; "the script never decides" is stated as a discipline of the model's own scripts,
not a mechanism; A5 gains a startup-only full-write exception for healing stale/mid-state documents.
Minors folded: the leftover "pen is codemode" wording, the soft-bound phrasing for the 50-block
limit, the loose server.ts citation.

## What's left to the builder

The plan tasks, once the operator approves: the document kind and the canonical generator (the layout
reused); the parser/differ; the two tools and the kind's version-7 switch; the retained-messages facet
and the `extract` status token with the pi-vcc core dependency (empty-output refusal; span
resolution through the same-request scan); the retirement of the `mark`/`inspect`/`reword` tools and
switches plus the decline line's advice rewrite (`visibility.ts:73-77` still says "mark more"); the
`beforeCompact` summary route
behind the engine setting; the guidance rewrite; unit + harness tests (a live document in the harness
suite — the markdown-documents kind is in the installed runtime, so no new fixture store; the
single-owner hook order pinned); the README; the live check.
