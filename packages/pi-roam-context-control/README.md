# Context control

`@earendil-works/pi-roam-context-control` — a Pi Roam plugin that shows the model its own context usage and lets it
curate what its requests see through one editable surface: the conversation's **curation document**, a markdown
document the plugin renders and the model curates with exact-text edits — dropping groups for discard, writing
conclusion notes under settled stretches, or asking the vendored pi-vcc engine to extract mechanical ones. Dropped and
reworded groups leave the model's requests through the projection hook, with the yield reported; the transcript stays
intact and recallable throughout. `prune` (the hard cut at a task boundary) and `context_usage` (the exact numbers on
demand) stay beside it.

Both curation pens are two-surfaced: `curate_view` and `curate_apply` sit in the model's tool list and in a codemode
script's `tools` (`callers: ["model", "tools"]`), so a script can read the document and edit it in one run; the tools'
signatures live behind `api("<tool>")`. The decision is the model's — a script never decides (a discipline of the
model's own scripts, not a mechanism); it executes the edits the model composed. The everyday act needs no scripting:
`curate_apply({ edits })` is the direct door, and the script path is the power path for batch passes.

Usage stays out of the way while the window is free. The advisory appears only once the window
crosses a configured threshold (default 65%):

```
[context-control] 71.2% full (142.4k / 200.0k).
```

Below the threshold the silence is deliberate — the model sees no usage numbers in its request,
and it is not missing anything. A system-prompt section teaches the plugin itself regardless of
usage.

## The curation document

The conversation's curation document is a thing of the markdown-documents kind, made per conversation in the session's
workspace under the reserved name `Context control — curation view <conversation-id>`. The plugin generates it from the
current layout; the model edits statuses and note bodies, never the anchor prefix. One block per message group, in
layout order:

```
## #7–#8 · assistant+results · keep
> 12:41  bash: grep -rn 'foo' packages/...
> ≈21.4k
## #9 · user · drop
> A long pasted log; superseded by #12.
> ≈18.3k
## #10–#14 · assistant+results · reword
~~~note
The conclusion of the stretch, in the model's own words.
~~~
```

The grammar, so parsing is deterministic and testable:

- **The anchor prefix** is `## #<first>–#<last> · <kind>` — nothing after it but the status token. The parser
  validates the anchor against the layout's groups, forward only, and refuses alterations with the line number; the
  **status token** (the last ` · `-segment) is the mutable part, and changing it is the normal edit. The `> ` body
  lines are advisory — the parser ignores them; they exist so the model judges content, not weights (the `≈` weight
  line is an estimate, the layout's own).
- **Statuses.** `keep` (default), `drop` (the whole group leaves the requests), `reword` (the model writes the note),
  `extract` (the pi-vcc engine writes the note — see below), `protected` (rendered for groups the projection never
  touches; any change to them is refused with the protection reason), `fixed` (id-less groups — the exact line
  `## – · <kind> · fixed`, no status to change; the parser skips them).
- **Fence rules.** A contiguous run of `reword`/`extract` blocks is one span; its note is exactly one
  `~~~note` … `~~~` fence under the run's **last** block. The parser is fence-aware: nothing inside the fence is an
  anchor or a status; a `~~~`-prefixed line inside a note is a parse error naming the line (the model rephrases); a
  fence anywhere but a reword run's last block is a parse error; an unclosed fence is a parse error. A reworded
  block's only content is its note fence — the note *is* the replacement, there is nothing to preview.
- **Edit semantics.** Deleting a block outright = `drop`; deleting a block of an existing reworded run = revert that
  span (every reword whose span holds the entry is lifted); changing a status back to `keep` = unmark, or, inside an
  existing reworded run, refused with the named reason "the span is reworded — delete the run to revert, then re-reword";
  `reword`→`drop` inside an existing run is refused with the same reason (the two-step path: delete the run to revert,
  then drop).
- **The document is a snapshot.** The layout is fixed at view time; groups that appear after the view are not in it
  and cannot be dropped by it (the snapshot rule: a group the last applied revision never carried is not the model's
  deletion). Stale statuses are advisory, not errors: the document is rendered against the view-time layout but the
  parser validates against the current one, and protection is positional — a group that lost its protection or
  resolved its entries since the render parses as `keep`. The next view heals the rest: when the cached document
  still equals the revision (no model or person edit in flight), `curate_view` regenerates the canonical from the
  current layout and applies it via exact edits — the next view heals a stale document. When the document differs
  from the revision it is read as-is, never clobbered. Marks and rewords live in the existing stores, so the
  compaction guard (fresh marks counted) works unchanged, whatever the surface.
- **Collapse and expand.** Canonical blocks carry previews only; `curate_view` takes an optional
  `expand: { from, to }` (entry ids, at most 50 blocks — a soft bound) and rewrites the named blocks' bodies with
  their full retained text via exact edits, so the model can judge a heavy group's content before dropping it. An
  `expand` answers only the named blocks (from the first through the last), so a block past the answer's 8k cut is
  visible without reading the whole document. After `curate_apply` the document returns to the canonical collapsed
  form — reading cost is paid on demand.

**Restart.** The document reference, its revision and the retained messages are per-context facet state: on a head
change (a compaction or a handoff wrote a new marker) they all go, and the next view makes a fresh document over the
new context's layout — curation rides the context it curated. The old document thing persists in the workspace. The
document is *not* the durable source of truth: on startup or first view the plugin locates the conversation's document
by the reserved name (making one if none exists) and **always regenerates it from the facet state** — a full write is
allowed there, the startup exception — so a stale document can never show curation that is not applied.

## The two pens

### curate_view

`curate_view({ expand?: { from, to } })` — makes or regenerates the conversation's curation document and answers its
**text**: the document as it is now, cut at 8k characters **on a line boundary**, with the cut named — plus the
document's id. Answering the text is load-bearing: the model's edits are exact replacements, and it must see the exact
current lines to write them. Past the cut it **MUST read the document whole** before writing edits for those blocks —
in a codemode script, `tools.pi__markdown_documents__document__read({ document })` with the id this answer carries
(the document read tool is code-mode-only; a direct call does not reach it) — a character cut would break exact
quoting, and a fragment quoted as `old` replaces a substring of the line, corrupting it. A cold conversation (no request through the projection hook yet)
answers a fail-open note, not an error; no document is made over a layout that does not exist.

Every regeneration — by view or by apply — rewrites the facet's canonical revision, so the next diff always runs
against what the model actually saw. Both pens are direct and two-surfaced; both ride the kind's version-7 `curate`
switch.

### curate_apply

`curate_apply({ edits? })` — the model's direct pen. `edits` is an optional list of exact replacements (the
document kind's shape, each `old` occurring exactly once, at most 100 per call) applied to the document first. Then
the tool runs the whole pipeline in one order and no other:

1. the edits wave (the model's replacements, one edit call);
2. read the document;
3. parse it (the fence-aware parse above);
4. diff against the last applied revision — the snapshot rule included — and compute the mark/reword plan;
5. validate the whole plan in a dry run against every guard (protection, gap, intersection, length, the two-step
   path, the mark tail-guard against the post-plan state);
6. compile each `extract` run's note with the vendored pi-vcc (below);
7. render the canonical document from the plan's final store state;
8. regenerate the touched blocks by exact edits — one edit per touched block;
9. re-read and verify byte-for-byte (a concurrent person edit under the waves refuses here);
10. **commit the plan to the marks and rewords stores** — the document is the commit gate;
11. the revision follows the committed state.

**All-or-nothing.** A parse error, an altered anchor, a protection refusal, a plan refusal, an empty `extract`
compile, a regeneration above the document tool's 100-edit cap (the refusal names the recovery path: `curate_view`
collapsed, re-apply), or a detected concurrent edit refuses the whole call with diagnostics naming lines and reasons.
The stores commit last, so they are never touched by a refusal — but the document text may be left partially
regenerated: after a refusal the document does **not** match the applied state (it is not WYSIWYG), and the refusal
says so — the model must re-`curate_view` (which heals it) before trusting the statuses it sees.

The answer names what changed and its estimated yield; `context_usage` after the next reply gives the real numbers —
measure, don't predict.

### The `extract` token

`extract` is the engine's status: a run of `extract` blocks carries no fence, and `curate_apply` compiles the note
with the vendored pi-vcc core from the span's messages in the retained list — deterministic, no LLM call, recall
unaffected. The note is clamped to the note cap (`REWORD_SUMMARY_MAX_CHARS`, 4000 characters; a mid-section clamp is
possible and the answer says so), its `~~~`-prefixed lines are defanged (leading tildes become dashes — a compiled
note can never trip the fence grammar), and an empty or whitespace-only compile refuses the run by name (author the
conclusion yourself with `reword`, or drop the run). The regenerated document shows the produced run as `reword` with
the compiled note; the model rewrites it by editing the fence and re-applying.

**The honest caveat, stated in the tool's description:** pi-vcc's output is structural extraction (sections,
priorities), not a semantic conclusion — the model authors conclusions by default (a `reword` run) and opts into
extraction for mechanical spans.

## The pi-vcc engine

The engine is vendored: `vendor/pi-vcc/` holds the transitive closure of pi-vcc's core (`compile(messages, input?)
-> string`, `Message` from `@earendil-works/pi-ai`), copied from the fork's source with the deviations `vendor/
VENDOR.md` records. It is deterministic — no LLM calls, no clock, no randomness — pinned by `test/vendor.test.ts`.
It serves two routes: the `extract` status token above, and the compaction summary below.

## Marks, rewords and projection

The stores are the plugin's internal mechanism — the retired `mark` and `reword` tools wrote them directly; `curate_apply`
commits them through the document. The projection side is unchanged by the document surface:

- **Projection.** From the next request on, a `beforeRequest` hook projects the wholly-marked groups and reworded
  spans out of the request's messages — one note (the pinned `[context-control] reworded: …` user message, `timestamp: 0`)
  stands in a reworded span's place — and tail-appends a visibility line naming what left:

  ```
  [context-control] projected: 2 groups (6 entries, ≈18.3k tokens) out of the request; the transcript stays intact and
  recallable — search and read still return them.
  ```

- **Nothing is deleted.** The transcript stays intact and recallable — search and read return the projected entries
  whether or not they are marked. The line rides the request only, is absent when nothing is projected, and its counts
  come from the messages actually projected.
- **Whole groups only.** A projection drops whole message groups — an assistant message with its tool results, a
  text-only assistant message, or a single user message — so the projected list stays provider-well-formed. A mark
  that cuts a group part-way is refused whole, with a model-visible diagnostic, never partially applied.
- **The guards.** Some entries are never projected: system messages; any message carrying the tool-set signals
  (`toolsAdded`/`toolsRemoved`); the context's head (`pi.compaction`) and a reset or handoff note (`pi.reset`); the
  last user message; and the current turn's trailing group. The projected list ends in a user or toolResult message.
- **Fail open on restart.** Marks and rewords live in the worker facet's memory, with no persistence: a restart
  loses them, projection fails open — everything is visible again — and the curation document is regenerated from the
  (empty) facet state, so no curation survives a restart it cannot show. A durable store is a named future increment.
- **Stale marks.** Marks resolve to messages through structural keys (role + timestamp); an unresolvable key drops
  nothing and refuses nothing, ignored rather than fatal.
- **Threshold disagreement (stated, accepted).** Threshold compaction is computed on the unprojected view, before
  hooks, so projection does not defer it: the meter and the threshold will disagree. Projection is attention curation,
  not a compaction strategy.

## The compaction guard and the compaction engine setting

The plugin owns the session's `beforeCompact` hook. The handler's order: **the decline first, then the summary
route** — the route only for what the decline let through.

**The decline.** A threshold compaction is declined once when the marks made since the measured reply — and the fresh
rewords' nets — would bring the context a whole background zone below the background threshold. The decline is pure
arithmetic the harness can reproduce (`decideDecline`): with the reading's basis (`totalTokens`, else
`tokens + output`), the new marks' estimated weight plus the fresh rewords' nets, and `room = contextWindow -
reserveTokens - 2 * backgroundTokens` (the two-zone slack), it declines when `basis - newEst <= room`. The guard
never declines for `reason: "manual"` — a person asked — nor for `"overflow"` — the provider already refused the
request. Nor twice for the same mark-set version. Nor without a reading, without new marks, or with fewer marks than
one whole group; protected groups and groups inside any reword's span are excluded from the weight. The request after
a decline tail-appends the decline line, once:

```
[context-control] a threshold compaction was declined: marks made since the last reply leave ≈50.0k out of the
request. If usage stays high, curate_view and curate_apply, or prune at a boundary.
```

**The summary route — `compactionEngine`.** A kind field of version 7, `"off" | "pi-vcc"`, set through the kind's
`setCompactionEngine` method or at make time; things made before version 7 read the default. The default is **off** —
Durable's own LLM summarizer handles every compaction, today's behavior unchanged, until the operator turns the
engine on. When on, it applies to `threshold` and `manual` compactions; **`overflow` always falls through** to
Durable's LLM summarizer — the emergency path, the guard never declines it and the engine never claims it. When the
route runs, the previous summary is folded out of the compaction input's head marker (the fork's probe ported, so
repeated compactions continue sections instead of restarting them) and the vendored core compiles the rest
deterministically.

The route ports the fork's face guards, so a degraded summary is never placed: it stands down when
`compaction.instructions` is set (an instructed compaction must reach the LLM summarizer), when the range is short
(fewer than 3 messages — a fragment, not a conversation), and when the compile's output is empty or trivially short
(32 characters — scaffolding, not a summary; any real compile clears it by a wide margin). An answer that fails any
of these returns no decision and the compaction falls through to the LLM summarizer.

**Never both.** The pi-vcc fork ships a standalone Pi Roam face plugin for setups without context-control; with
context-control present, the face is not installed — installing both and enabling both would make install order
decide the hook (first-decision-wins, one owner per seam). The exclusion is documentation, not code.

## The threshold meter and the guidance sections

The reading is the token usage of the newest committed reply against the model's context window:
tokens are `input + cache read + cache write`. The reading is the newest committed assistant
message, so treat the number as a slight lower bound rather than an exact total — the very newest
tool results may not be counted yet. Right after a compaction, or before the first reply, there is
no reading; the meter publishes nothing and the usage line stays away.

The usage line is gated on the threshold, default 65% (the boundary is inclusive). The threshold
is the tools kind's version-3 field `meterThreshold` (validated 0..1): set it through the kind's
`setMeterThreshold` method, or at make time; things made before version 3 never wrote one and read
the default. A threshold change takes effect from the next request.

The plugin renders two system-prompt sections, kept separate so the stable text stays cacheable
while the numbers move:

- `context-control` — the pedagogy: the boundary ritual, advice never enforced — at a natural boundary, open the
  curation view (`curate_view`), drop what you will not need again, write one-line conclusions under settled
  stretches, `curate_apply` (pass the edits in the call for everyday changes), then `context_usage` to measure. A
  batch pass is one codemode script — read, compose the edits, apply in the same script — and the view and apply
  answers carry the authoritative settled count and the first unsettled assistant block. It adapts to the tools actually offered: a switched-off tool's paragraph
  is gone, and the section itself is absent when none of the curation pens, `prune` and `context_usage` is offered.
- `context-control-usage` — the gated usage line above: rendered only while one of the context tools is offered, and
  absent below the threshold.

The sections render in the prepare phase, before the request hooks publish the reading, so the usage section reflects
the reading the previous request published — "from the last reply" semantics, accepted.

The meter's `beforeRequest` hook tail-appends the same advisory to the request when it fires — request-only, never
committed to the transcript — and the red-zone warning rides the same hook.

## The context_usage tool

`e4779__context_control__tools__context_usage` — the on-demand path to the exact numbers, with no arguments. It
answers with the tokens in view (from the last reply, or "unknown"), the window, the percent full, the projected-out
count, the configured threshold, and whether the usage line is shown; its structured output carries the same numbers
(`tokens`, `contextWindow`, `fraction`, `projectedOut`, `threshold`, `lineShown`). It is offered whenever the kind is
held with Use — available below the threshold like the curation pens and `prune`, and never gated on it; it has no
switch of its own.

## The red-zone warning

When usage enters the warning zone — within 64k tokens of the forced-compaction
threshold (`contextWindow - reserveTokens`; the margin clamps to half the free
space on small windows) — the meter's request note carries the warning line:

```
⚠ [context-control] ~61.3k tokens left before forced compaction (threshold
311.3k). On a natural boundary call e4779__context_control__tools__prune with a
handoff.
```

Past the threshold the wording gets louder. The warning is suppressed when
compaction is off or usage is unknown. It is independent of the usage gate: below
the usage threshold the warning rides alone, and when both fire the advisory leads
and the warning is last.

Two stated limits, the same ones the pi-side extension accepts:

- The meter reads the conversation's own compaction settings; the harness-wide
  ones are not reachable from a hook, so a harness override of `enabled` or
  `reserveTokens` is not seen and the warning may be off or mis-timed.
- On small windows (≤128k) the red zone is a larger fraction of the cycle, so
  the warning shows up more often. Accepted: small windows are honestly near the
  cliff, and pruning more often is the point.

## The prune tool

`e4779__context_control__tools__prune` — a tool the model calls at a task
boundary. It returns control `{ handoff: note }`: at the end of the tool round
Durable writes a `pi.reset` entry and continues the same run in a fresh context,
with the note as its first message; the transcript stays intact and recallable
(search and read of the conversation still reach everything before the cut).

The tool's description carries the protocol:

- call it only at a boundary you name — a task finished or paused — never
  mid-task, and a long context is no reason;
- the note is what survives the cut: decisions with their reasons, open
  blockers, the next step, and rejected approaches — a pointer, not a
  transcript;
- after the cut, answer the three control questions the note carries (big
  picture / right now / exhaustive) from search and read of your own
  conversation. The questions ride the note itself (appended by the tool), so
  recovery does not depend on the model feeling a gap.

The tool is direct and model-only (`callers: ["model"]`), like the built-in
`handoff`: a script never calls it, because a nested call's control is dropped.

## The restart line

After a context restart — a compaction wrote a new head marker, or a handoff/prune wrote a `pi.reset` — the usage
number in the model's prompt was read from the context the restart replaced. The first request after the restart
tail-appends the restart line, and the meter publishes no reading until a reply lands:

```
[context-control] the context restarted (a compaction or a handoff) since the usage number in your prompt was read:
that number is stale, ignore it. Marks are cleared. Call context_usage after your next reply.
```

`context_usage` answers the restart wording while the reading is unknown
(`usage unknown (the context restarted since the last reading); …`), and numbers again once the next reply
publishes. The restart flag is cleared only by a defined reading — an `undefined` publication (no reply after the
head marker) leaves it set. Marks, rewords and the curation document's reference and revision go with the restart:
the new context starts clean, and the next `curate_view` makes a fresh document over the new layout.

## The switches

The tools live in their own agent-tools kind (`e4779.context-control.tools`),
seeded in Pi, so every session has them unless a place hides it or a nearer one
overrides it. The kind's version 7 narrowed the switch list to **`prune` and `curate`** (all default on) —
Settings shows the kind under "Agent tools", one row per switch; a flip applies from the next request, and a call
the model emitted before the harness dropped a switched-off tool is refused. `context_usage` has no switch of its own
— it rides the kind unconditionally.

**The retired tools.** Kind version 7 retired the `mark`, `inspect` and `reword` tools — the document is the only
curation surface: `curate_view` renders the layout that `inspect` used to answer, `curate_apply`'s `drop` status is
what `mark` wrote, and its `reword` runs are what `reword` wrote (the stores and the projection are unchanged, only
the direct tools are gone). Their switches left the list with them; things made before version 7 keep the switches
they know and are answered those alone (`server.ts` maps them), so an older holder still flips `prune`, `mark`,
`inspect` or `reword` and reads the members its version knows. The version-3 meter threshold, the version-4
compaction fields and the version-7 engine all live beside the switches and are not switch-gated.

## The compaction door

The plugin also owns the session's compaction reserve, through two more fields on the tools kind
(version 4), settable individually or together in one `setCompaction` call, or at make time; things made
before version 4 read the defaults:

- `compactionKeepFraction` — the fraction of the model's context window the reserve takes:
validated 0..0.5, default 0.05.
- `compactionReserveOverrides` — a map keyed by the exact `"provider/modelId"` pair, valued in absolute
tokens, applied verbatim per model.

The reserve for a request's model is decided in one order and no other: a listed override wins verbatim,
before any clamping; otherwise the reserve is `clamp(round(window * fraction), 8192, round(window * 0.5))`;
and when the window is unknown or non-positive the fallback is `16384` — Durable's default, never a guess.

The worker contributes the whole compaction settings object to the harness: this reserve beside Durable's
other fields copied verbatim — `enabled: true`, `keepRecentTokens: 20000`, `backgroundTokens: 32768`.
They are never derived, never tuned.

## Install

```
pi-roam plugin install <folder>
```

Turn it off with `pi-roam plugin off e4779.context-control`.

## Development note

`@earendil-works/pi-roam` is published on npm: the root `npm install` resolves it
(a peer dependency, with a dev dependency pinned to the version the plugin runs
on), so `tsc` and the tests resolve it from `node_modules` like any other
package.

Tests:

```sh
bun test
```

or, on node's own runner with the pi-roam test register (the harness suites' door):

```sh
node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register \
  --test "test/*.test.ts"
```

The pure unit suites (`curate-doc.test.ts`, `curate-plan.test.ts`, `compaction-guard.test.ts`,
`compaction-summary.test.ts`, `layout.test.ts`, `marks.test.ts`, `meter.test.ts`, `projection.test.ts`,
`estimate.test.ts`, `guidance.test.ts`, `prune.test.ts`, `reword.test.ts`, `visibility.test.ts`, `vendor.test.ts`)
need no pi-roam at runtime and run on a clean checkout — the pure modules import pi-roam type-only or not at all;
the harness suites (`*.harness.test.ts`) and the kind-server suite (`threshold.test.ts`) skip themselves when
pi-roam is not installed.