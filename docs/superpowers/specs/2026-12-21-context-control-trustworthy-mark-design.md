# Design: trustworthy mark — weights, whole groups, and a projection compaction respects

**Date:** 2026-12-21
**Status:** awaiting operator approval
**Size:** one increment of five tasks on top of the marks-projection and compaction-door increments; the first
step of the "rebase -i for the context" direction, whose second step (reword) is named at the end and not in
this change

**Review:** builder check 2026-12-21 (a fresh reader with the plugin and the runtime at hand); its three
questions — the hook-order race, the token basis, the restart flag's lifetime — are settled in the text
below, in the Mechanics, the restart line and the compaction guard.

## Intent and why

The marks-projection design gave the model a `mark` tool: entries marked discard are projected out of its
requests, whole groups, with hard guards. The first live use of that tool (a long orchestrator session on a
327.7k-window model) showed the tool works mechanically and fails as an instrument: the model could not see
what it was doing, and the harness undid it.

What the session's entries show, reconstructed:

- Three `mark` calls marked 14 entries — subagent reports and the replies to them. By the estimate Durable
  itself uses (text length / 3.5), those 14 entries weigh about **18k tokens of a ~285k context**. The model
  believed it had freed nothing like enough; the operator, after the fact, believed it had freed ~231k. Both
  readings were wrong, and neither the model nor the person could have been right: no tool said the weight.
- Right after the third `mark`, Durable started a **background threshold compaction**. `thresholdCompaction`
  estimates the context from the measured usage of the newest reply (284.8k) plus estimates for the messages
  after it; the background zone starts at `contextWindow - reserveTokens - backgroundTokens` (311.3k - 32.8k =
  278.5k), and 284.8k is inside it. The prepare phase runs before the request hooks, so the marks — which take
  effect in the request phase — never got a chance to lower the estimate. The compaction cut the context to
  46k.
- A compaction is a new head marker, and the projection clears the marks on a head change (by design). The
  whole marking effort was undone one request after it was made — in exactly the zone (within `backgroundTokens`
  of the threshold) where the tool exists to help.
- The model's system-prompt usage section is rendered in the prepare phase from the reading the previous
  request published — "from the last reply" semantics. Right after the compaction that reading was the
  pre-compaction 86.9%, so the model read a nearly-full window, concluded "mark has a ceiling", and proposed
  a prune. After the operator corrected it from the page (51k) it concluded the opposite. Two confident,
  opposite conclusions from one stale number.

So the goals of this increment are three: the model sees the **weight** of what it addresses, the **groups**
it must address, and the **events** of its own window (a restart, a declined compaction); and the projection
gets one request to prove itself before a threshold compaction replaces the context. The model's own
reflection in that session — "measure, don't predict" — is the design principle: every number the tools
hand out is either a measurement or labelled an estimate, and the tools close the loop (mark, then read the
real numbers).

Freehand (the reference the operator named) proves a model can curate its own context when it can see the
result of an edit: its harness journals `transcript_edit: 180 → 95 items, tokens 240k → 90k` and prints a
status line after every turn. Pi Roam's transcript is an append-only durable log, so the edit is a
projection here (the marks-projection design's decision, unchanged); what this increment borrows from
Freehand is the visibility, not the editable file.

## Goals / non-goals

- Goal: `inspect` — the conversation as the provider sees it, group by group, with an estimated weight per
  group, a preview, its mark state and its protection state; the ten heaviest by default, a range on request.
  This is the addressing layer the built-in search lacks: search indexes the prose of user and assistant
  messages only, and the fat is tool results and long thinking.
- Goal: `mark` addresses whole groups. Any entry id of a group expands to the group; the answer reports the
  expansion, the protected groups it ignored, and the estimate of what the marks are worth.
- Goal: the model is told when its context restarted (a compaction or a handoff after the last reading):
  the stale reading is withdrawn and a request-only line says so.
- Goal: a threshold compaction is declined once when the marks made since the measured reply would bring
  the context a whole background zone below the background threshold, so the projection gets the next
  request to prove it; a compaction that comes back proceeds.
- Goal: the visibility line carries the weight it projects out.
- Non-goal: reword or squash (replacing a group with a summary) — the next increment, "the projection plan",
  which builds on this one's layout and needs a durable store.
- Non-goal: a durable store for marks; they stay in the worker facet's memory and fail open on restart.
- Non-goal: changing the projection's guards, its whole-group semantics or its refusals; `projectMessages`
  stays as it is, its protection predicate only extracted so the layout can share it.
- Non-goal: the transcript page's rendering of the plugin's tool calls (reported as "hanging" while the
  results were committed in milliseconds) — a separate investigation in the page, not this plugin.
- Anti-goal: a number the model cannot trust. Weights are estimates and say so; the measured usage is
  labelled as of the last reply; nothing is presented as a measurement that is not one.
- Anti-goal: declining a compaction that the projection cannot save — a decline loop, or a context the
  provider refuses.

## Mechanics, read from the runtime source

- **Weights.** Durable estimates a message's tokens at 3.5 characters per token: for an assistant message
  the text, thinking and tool-call parts; for user and tool results the text and image parts; for a system
  message its text and tool sets (`pi-ai/dist/utils/estimate.js`, `estimateMessageTokens`). The plugin
  carries the same rule as a pure function — `@earendil-works/pi-ai` is not a dependency of the plugin — and
  every number it produces is called an estimate.
- **The threshold estimate respects the projection — one request late.** `estimateContext`
  (`pi-durable/dist/harness/compaction.js`) takes the measured usage of the newest assistant message after
  the head marker (the usage of the request that produced it, projected or not) and adds estimates of the
  messages after it. So after one projected request the estimate follows the projection; but the threshold
  check of the request right after a `mark` still sees the previous, unprojected measurement, and starts a
  compaction if that is inside the background zone (`generation.js`, `thresholdCompaction`: blocking at
  `contextWindow - reserveTokens`, background `backgroundTokens` below it). That is the race this
  increment closes.
- **`beforeCompact` can decline.** `hook(CompactionTask, { beforeCompact })` — `CompactionTask` is exported
  from the root of pi-durable and so from `@earendil-works/p4/v1/worker`. The hook receives
  `{ reason, entries, messages, firstKept, instructions? }` with `reason` one of `"manual" | "threshold" |
  "overflow"`; the first decision wins; `{ kind: "decline" }` completes the compaction task with nothing
  compacted, and `{ kind: "summary", summary }` places a summary of the hook's own (not used here). After a
  decline the next prepare runs `thresholdCompaction` again, on the measurement of the request in between.
- **Sections cannot read entries.** A section renders with `PromptInput.read`, a `DocumentReader`
  (`snapshot`/`snapshotAsOf` of documents), not `TaskRuntime.entries()`. So the usage section cannot look up
  whether a head marker was appended since its reading; the correction rides the request phase instead,
  where the projection hook already scans entries and tracks the head.
- **Tools cannot read entries either; `afterResponse` can publish.** `ToolExecutionApi` extends the same
  `DocumentReader` and has no `entries()`, so `context_usage` can only read what a hook published — and a
  `beforeRequest` publication is one request old by the time the model calls the tool in the next round.
  `GenerationHooks.afterResponse(message, api, context)` runs with the reply in hand, so the meter can
  publish the reply's reading there, and a tool call after that reply reads it fresh.
- **The threshold's token basis.** `estimateContext` measures the newest reply with
  `calculateContextTokens(usage)`: `totalTokens || input + output + cacheRead + cacheWrite` — output
  included — while the meter's reading is `input + cacheRead + cacheWrite`. A guard that compares its
  estimate against the threshold must use the harness's basis, or it declines on numbers the harness never
  saw.
- **No ordering between a background compaction's `beforeCompact` and the generation's request hooks.** The
  prepare commit that creates a background compaction also moves the generation to its request phase, and
  the scheduler gives the two no relative order (in the blocking path the generation waits for the child, so
  there `beforeCompact` runs first). A guard whose inputs a request hook rewrites is therefore written
  against a race; its basis below is chosen so that either order gives the same answer.
- **The hook sees the exact request list.** `beforeRequest` receives `view.messages` — the list the provider
  gets, built by the runtime with tool results ordered and missing ones synthesized. A layout built from
  that list is "what the model sees now", more faithful than one built from raw entries; the key map the
  hook already maintains resolves each message to its entry id.
- **Entries committed after the last request are not in the layout.** The current turn's new results are the
  trailing group, which is protected anyway; the layout states the entry it is as of.

## The design

### The layout (`layout.ts`, pure)

Built by the projection hook at every request from the incoming, unprojected `request.messages`, before any
drop, and kept per conversation in the facet's closure beside the scan:

```
Layout {
  asOf: EntryId | undefined        // the newest entry id the key map resolved; the answer names it
  groups: GroupView[]              // the same partition projectMessages drops by, in list order
  measured: MeterReading           // the reading published by the last request, for the summary line
}
GroupView {
  entries: number[]                // the group's entry ids, ascending; empty when the key map resolves none
  roles: "user" | "assistant" | "assistant+results" | "system"
  estTokens: number                // the sum of estimateMessageTokens over the group's messages
  preview: string                  // the first text of the group, whitespace-collapsed, cut at 80 chars
  toolNames?: string[]             // for assistant+results: the called tools' names
  protected?: string               // the reason, when the group holds a protected message
}
```

The protection predicate moves out of `projectMessages` into an exported pure function of `projection.ts`
(`protectedIndices(messages, groups, keyMap, entryKinds): Map<number, string>`) that returns the reason per
index; `projectMessages` keeps its behaviour byte for byte (its tests stay the arbiter) and the layout uses
the same function, so what `inspect` calls protected is exactly what the projection refuses to drop.

### `inspect` — the addressing layer

`e4779__context_control__tools__inspect`, direct, `callers: ["model"]`, `replay: "safe"`, behind a new switch
`inspect` (kind version 5, default on, beside `prune` and `mark`; `context_usage` keeps no switch).

Arguments: `{ from?: int, to?: int, top?: int }`, all optional and validated (`from`/`to` ≥ 1, `top` 1..50).
With no arguments: the ten heaviest groups. With `from` or `to`: the groups with an entry id inside the
range, ascending, at most 60 lines (the answer says when it truncated). A range wins over `top`.

The answer: two summary lines, then one line per group.

```
layout as of entry 8194 (entries after it are not in the layout yet): 617 groups, ≈285.4k by estimate;
measured at the last reply: 284.8k of 327.7k (86.9%). Discard set: 14 entries in 9 groups, ≈18.1k of it.
#11      system               10.1k  [protected: system message]
#3016    user                 1.2k   [marked]  "rev-t4: Spec compliant — the commit has a body with the WHY…"
#4856–57 assistant+results   0.8k   [protected: trailing group]  (read, bash)  "Plan written and committed…"
```

Structured output: `{ asOf, measured: { tokens, contextWindow } | null, groups: [{ entries, roles, estTokens,
preview, toolNames, marked, protected }], discardEstTokens }`. The text and the structured output carry the
same numbers, as the other tools' do.

### `mark` — whole groups and the yield

The arguments stay `{ entries: number[], discard: boolean }`. On `discard: true` each id is expanded through
the layout to its group's entry ids (ids the layout does not know — newer than `asOf`, or stale — are
recorded as they are and reported as unknown to the layout). A group holding a protected entry is still
recorded (the projection ignores it, never fatal) and reported with the reason. The store keeps, per
marked entry, the version at which it was added — the stamp the compaction guard compares against. The answer:

```
Discard set: 14 entries in 9 groups, ≈18.1k tokens by estimate — they leave your requests from the next
request on; call context_usage after your next reply for the real numbers. Expanded 4856 → [4856, 4857].
Ignored, protected: 4871 (last user message). Transcript intact; unmark with { "discard": false }.
```

Structured output: `{ marked: number[], groups: number, estTokens: number }`. `discard: false` unmarks the
ids as given (no expansion: an unmark is exact) and answers the set after the call as today.

The whole-group refusal in `projectMessages` stays as the defensive guard it became: with expansion the tool
no longer produces a mid-group mark when the layout knows the group.

### The restart line

When the projection hook sees the head marker changed since the last request — the moment it clears the
marks today — it also withdraws the conversation's published reading (`usage.readings.delete`) and sets
`usage.restarted` for that conversation. The same hook appends one request-only user message to the request:

```
[context-control] the context restarted (a compaction or a handoff) since the usage number in your prompt
was read: that number is stale, ignore it. Marks are cleared. Call context_usage after your next reply.
```

`context_usage` answers "usage unknown (the context restarted since the last reading)" while the flag is
set. The stale section text is still committed in the transcript's `pi.system` entry — the transcript is
the audit view and keeps it — but the model is told, in the tail it reads last, that the number is dead.

**The flag clears only on a defined reading.** The meter publishes at two points: `beforeRequest`, from
the newest committed reply, for the sections and the tail advisory (as today); and `afterResponse`, from
the reply in hand, for the tools — so a `context_usage` call in the round after a reply reads that reply's
numbers, not the previous request's. Right after a restart the `beforeRequest` publication is `undefined`
(no reply after the head marker); that is not a reading and leaves the flag set; the first `afterResponse`
publication with a usage clears it. The restart line's "call context_usage after your next reply" is then
true: the reply publishes, the tool reads it.

**The reading carries its stamp.** Every published reading carries the marks-store version in effect for the
request that produced its reply — the version the projection applied — so that "marks made since the
reading" is a comparison of versions, not of hook interleavings. Concretely the projection hook keeps two
slots per conversation, shifted at every request before it projects: `stampAtRequest` (the version it is
about to apply) and `stampAtReply` (the version the previous request applied); `afterResponse` publishes
with the first, `beforeRequest` with the second. `MeterReading` grows two fields for the guard's basis,
`output` and `totalTokens` from the reply's usage; the usage line keeps its `tokens` basis and its wording,
unchanged.

### The compaction guard

`hook(CompactionTask, { beforeCompact })` in the same extension. The guard declines when, and only when,
all of these hold:

1. `compaction.reason === "threshold"` — never `"manual"` (a person asked) or `"overflow"` (the provider
   already refused the request; declining there would loop).
2. A reading exists (no reading, no basis to say the marks made room).
3. There are **new marks**: entries of the discard set whose stamp — the store version at which they were
   added — is greater than `reading.stamp`, and they cover at least one whole group of the layout.
4. The version of the discard set now differs from the version the guard last declined for this conversation:
   one decline per state of the marks.
5. The room condition, in the harness's own basis and with a zone of slack:

   `basis - newEst <= contextWindow - reserveTokens - 2 * backgroundTokens`

   where `basis = totalTokens || tokens + output` of the reading (`calculateContextTokens`'s rule, so the
   guard compares what `thresholdCompaction` compares); `newEst` is the sum of the layout's group weights
   whose entries are all new marks (protected groups excluded); and `reserveTokens` and `backgroundTokens`
   are read from `(await api.agent(context)).compaction`, falling back to Durable's defaults (16384,
   32768 — the values this plugin contributes when it contributes the settings at all).

   The second `backgroundTokens` is deliberate slack. The layout cannot see a re-appended system entry
   (about 10k tokens on a large prompt) or the round's tool results, and the estimate rule is not the
   provider; a decline spent on marks that cannot save the context costs a request and the marks, so the
   guard spends one only when the marks are worth a whole zone. In the session that motivated this design:
   `basis` 284.8k, `newEst` 18k, room required 327.7k - 16.4k - 65.5k = 245.8k — no decline, and the
   compaction that followed was the right outcome; with 50k of new marks the same context would be
   declined and kept.

On a decline the guard records the version and sets a flag the next request's visibility line reports once:

```
[context-control] a threshold compaction was declined: marks made since the last reply leave ≈18k out of
the request. If usage stays high, mark more, or prune at a boundary.
```

Why the decline is safe under either hook order: the reading the guard reads was published by
`afterResponse` of the request that produced the reply it measures — before the model could mark again —
and its stamp is the version that request projected with. Whether the next request's hooks run before or
after `beforeCompact` changes nothing the guard reads: new marks are exactly the marks of the tool round
that followed the measured reply. The request after a decline is sent projected, and its own
`afterResponse` publishes its measurement; if the estimate was optimistic, the compaction comes back with
the same version and proceeds. The blocking path is covered by the same reasoning: the generation waits
for the child, `beforeCompact` runs before any request hook, the request then goes out projected; if the
provider still refuses it, the overflow path compacts with reason `"overflow"`, which the guard never
declines.

### The visibility line

```
[context-control] projected: 9 groups (14 entries, ≈18.1k tokens) out of the request; the transcript stays
intact and recallable — search and read still return them.
```

The counts come from the projection's own result (fact), the weight from the layout's groups (estimate, and
labelled so).

### The pedagogy

The `context-control` section gains an `inspect` paragraph and the mark paragraph learns the loop:

- "`inspect`: your conversation as the provider sees it, group by group, with an estimated weight per group —
  no arguments for the ten heaviest, `from`/`to` for a range. Dead zones are heavy and old: find them here,
  then mark whole groups."
- mark: "…the answer says what the marks are worth by estimate; `context_usage` after the next reply gives
  the real numbers. Measure, don't predict: never conclude the tool did or did not help before that reading."

A switched-off `inspect` removes its paragraph, as the other tools' switches do.

## Debatable decisions

1. **The layout is built from the request list, not from raw entries.** The request list is what the
   provider gets (thinking, ordered results); entries are raw and the hook would have to re-derive the
   pairing. Cost: entries committed after the last request are absent — stated in the answer, and they are
   the protected trailing group anyway.
2. **Expansion on `discard: true`, exact ids on `discard: false`.** Marking is the operation that needs
   whole groups; unmarking one half of a group is harmless (the projection then refuses the whole group
   until the model fixes it, as today) and an exact unmark is the least surprising undo.
3. **A decline is granted once per mark-set version, with a zone of slack.** Simpler than measuring twice,
   and it cannot loop: the same marks never decline twice. The slack (`2 * backgroundTokens` instead of
   one) is a call: rarer declines, none spent on marks that cannot save the context.
4. **The restart correction is a tail line, not a section edit.** The hook could rewrite the stale
   `context-control-usage` text inside the request's system message, saving the line's tokens; rejected
   because editing a system message in a hook is a shape nothing else uses, and because telling the model
   what happened is worth thirty tokens once per restart.
5. **The weight is Durable's own estimate rule, re-implemented.** Depending on pi-ai directly would couple
   the plugin to a package p4 re-exports but the plugin does not list; a copy of a nine-line function with
   a comment naming its source is the smaller commitment.
6. **`inspect` has a switch; `context_usage` keeps none.** `inspect` is a tool a person may reasonably
   withhold (it shows previews of the conversation); the usage numbers are not content.

## Constraints

- Plugin-only change in `e4779.context-control`; `@earendil-works/p4` stays a peer dependency; no core
  (p4) changes.
- Pure modules (`estimate.ts`, `layout.ts`, the inspect formatting, the compaction guard's decision) carry
  no runtime import of p4, so their unit tests run on a clean checkout, as `projection.ts`'s and
  `marks.ts`'s do; the harness suites skip themselves when p4 is not linked.
- Build and test against the installed release (p4 1.10.0 plus unreleased drift), not against published npm.
- The public-repository rules of the repo apply to every committed file and commit: no machine names,
  profile paths, addresses or the working identity.
- No version bump, no push, no publish from this increment; the package is not on npm yet and the
  operator publishes by hand when ready.
- Commits: Conventional Commits, English subject up to 72 characters, the why in the body, committed by
  path so nothing else staged rides along.

## Approaches considered

- **A (chosen). Trustworthy mark:** the layout with weights, `inspect`, whole-group `mark` with the yield,
  the restart line, the compaction guard. Builds the addressing layer the next increment needs and fixes
  the failure the session actually had.
- **B. Reword first ("rebase -i" as one increment):** the layout plus a `reword` that replaces a group
  with a model-written summary. Rejected as the first step: reword needs the layout and a durable store,
  and the session's failure is blindness and the compaction race, which reword does not touch. Named as the
  next increment.
- **C. A file the model edits, as Freehand's `transcript.json`:** rejected — Pi Roam's transcript is an
  append-only durable log and the model works through tools with addressing (search, read, mark), not by
  rewriting a JSON file through bash; the operator's own reading, and the marks-projection design's.
- **D. Visibility only, without the compaction guard:** rejected — the guard is the failure: without it
  every mark made inside the background zone is erased one request later, and the best `inspect` in the
  world shows the model a tool that does not stick.

## Left to the builder

- File split and names beyond the ones named here; the Chord shapes of the kind's version 5 (the switch
  added as the earlier versions added theirs, the type-checker as the arbiter, as the previous increments
  did).
- The preview's exact cut and the lines' exact wording, within the shapes above; the structured-output
  schemas' exact field names beyond those named.
- How the layout reaches the tools and the compaction hook (the facet's closure, beside the scans); the
  store's per-entry stamps and version counter; the two publication points of the reading.
- Test fixtures: a faux conversation with heavy and light groups, marked and protected ones; the harness
  tests drive the tools through the real plugin, as the existing suites do.

## Future increments (named, not in this change)

- **The projection plan:** `reword` (a group replaced by a summary the model writes; vcc summarization
  after that), `keep`, the discard set and the summaries as one plan in a durable store (Chord), `mark`
  becoming the plan's drop.
- A page badge showing the projection state to people.
- Folding marks into compaction summaries through `beforeCompact`'s `summary` decision.
- The transcript page's rendering of the plugin's tool calls (the "hanging" report).
