# Design: reword — a span of groups replaced by a note the model writes

**Date:** 2026-12-21
**Status:** approved by the operator — approach A and the calls below, in the session that collected the
context on 2026-12-21
**Size:** one increment of nine tasks on top of the trustworthy-mark increment; the second step of the
"rebase -i for the context" direction (`drop` shipped as `mark`; this is `reword`)

**Review:** builder check 2026-12-21, a fresh reader on the local `qwen4-35b-a3b-pi` with the plugin and
the runtime at hand. Its three questions — the channel of a call-time refusal, whether a fresh reword
alone can decline a compaction, and `formatInspect`'s parameter — are settled in the text below: The
answer, The guard, inspect.

## Intent and why

The operator's phrase for the missing lever is «подвести черту» — to draw the line. After a long
investigation the model has distilled a stretch of turns into a conclusion; the stretch itself is dead
weight in the window, yet dropping it (what `mark` does) leaves the conclusion without its "why". What is
missing is the replacement of a stretch of groups by the conclusion the model wrote from them.

The model writes the summary itself: it saw the turns and knows what in them matters. Summarization by
pi-vcc is parked by the operator ("давай компакцию через Pi-vcc пока отложим") and stays out. The
operator's picture of the finished extension — «модель сама актуализирует окно: вычёркивает ненужное и
подводит черту» — has its first half in `mark`; this increment is the second.

The operator's own picture of the interface, from the brainstorm: not a file the model edits (Freehand's
`transcript.json`) but *operations with addressing*, as git gives `rebase -i`: the model searches and
reads by entry id, so reword is addressed by entry id too. Pi Roam's transcript is an append-only durable
log, so the replacement is a projection, exactly as marks are: the transcript stays intact and recallable.

## Goals / non-goals

- Goal: `reword { entries?, from?, to?, summary }` replaces **one contiguous span of whole groups** with
  **one note** the model writes, in place, from the next request on.
- Goal: the answer is the observation channel, as `mark`'s is: the span (`#a–#b`, N entries, K groups),
  the span's weight and the note's weight by estimate, the net, the expansions, the unknown ids; and it
  closes the loop (`context_usage` after the next reply).
- Goal: refusals at call time, naming the cause — a gap inside the span, a protected group with its
  reason, nothing resolved, an empty or oversized summary, no layout yet, a span already reworded.
- Goal: reversible: `{ entries, revert: true }` lifts the reword whose span holds any of the entries; the
  groups return to the view.
- Goal: `inspect` shows `[reworded]` on the groups of a span and counts them in its summary.
- Goal: the visibility line says what the request reworded.
- Goal: the compaction guard counts a fresh reword's net as it counts fresh marks.
- Goal: a switch `reword` (the kind's version 6), its Settings row and label; the guidance section's
  paragraph.
- Goal: README — the reword section, and "mark, reword or prune — when which" (a named tail of the
  trustworthy-mark increment).
- Non-goal: **a durable store.** Marks and rewords stay in the worker facet's memory and fail open on a
  restart (the reworded groups return, the note goes). This is the next increment, for marks and rewords
  together — the operator's call, recorded here so it is not lost: *"durability is a separate problem and
  the marks have it too; close it in one following increment."*
- Non-goal: pi-vcc summarization of the span; `keep`; several spans in one call; rewording a protected
  group; anything written to the transcript; a change to the projection's mark semantics, guards or
  refusals.
- Non-goal: the transcript page's rendering of the plugin's tool calls (a separate investigation).
- Anti-goal: a request the provider refuses — the note replaces whole groups only, over the pair-complete
  partition, and the tail guarantee stays.
- Anti-goal: a group lost silently — a group with entries inside the span that is not in the set refuses
  the call, by name.
- Anti-goal: a number the model cannot trust — every weight is an estimate and says so; the measured
  reading is labelled as of the last reply.

## Mechanics, read from the plugin's source (what the change touches)

- **`projectMessages`** (`projection.ts`) is the single place the request list is rewritten: over
  `partitionGroups` (the pair-complete partition) and `protectedIndices` it drops the wholly-marked
  groups; a mark that cuts a group refuses the whole projection. Reword extends it: after the drops, each
  reword's span is replaced by the note. A refusal projects nothing, rewords included.
- **The hook** `projectionBeforeRequest` (`worker.ts`) builds the key map and the entry kinds from one
  scan of the entries, clears the store when the head marker changed (a reset, a handoff, a compaction —
  the new context starts clean), publishes the layout, projects, publishes the projected-out count, and
  tail-appends its lines as user notes (`note()`): the only channel a hook has to the model.
- **The store** (`marks.ts`, `createMarksStore`): facet memory, per conversation — the marks with the
  version each was added at, a monotone version bumped on every change, `clear` on a head change. The
  guard's "new since the reading" comparison reads that one version against the reading's stamp, so
  rewords must move the **same** counter.
- **The guard** (`compaction-guard.ts`, `decideDecline`): sums the wholly-marked, unprotected groups whose
  stamp is newer than the reading's and declines once per store version when the sum clears a whole
  background zone (with slack).
- **The layout** (`layout.ts`, `buildLayout`): the groups of the request's list, each with its entry ids
  (through the key map), `estTokens` (Durable's own rule, `estimate.ts`), a preview, its protection
  reason. `expandToGroups` is the mark tool's addressing; `formatInspect`'s range rule lists every group
  with an entry inside `[from, to]`.
- **The mark tool** (`worker.ts`, `markTool`): `defineTool`, `direct: true`, `callers: ["model"]`,
  `replay: "safe"`, `prepareArguments` checks the shape before Durable's coercion, the answer's text and
  structured output carry the same numbers.
- **The switches**: the kind's version 5 holds `prune`, `mark`, `inspect` (`CONTEXT_TOOLS_SWITCHES` in
  `contract.ts`); `server.ts` serves the older holders with a filter per version and stores the switches
  value at its own version; `web.tsx`'s `switchesPage` labels each; `messages.ts` holds the texts.
- **Harness tests**: the real plugin through p4's test harness with a spy plugin recording the message
  list the model would receive (`mark-groups.harness.test.ts`: `seen()`, `entriesOf`, explicit timestamps
  on the faux messages so the structural keys stay unique).

## The design

### Addressing

The tool's parameters: `{ entries?: number[], from?: number, to?: number, summary?: string, revert?: boolean }`.

- **Selection.** A group is selected when any of its entries is in `entries`, or lies inside `[from, to]`
  — the range rule of `inspect`, so what `inspect from/to` lists is what `reword from/to` replaces. Ids
  the layout does not resolve are reported (`Unknown to the layout: …`, as `mark`'s answer does); when
  nothing resolves, the call is refused.
- **One span.** The selected groups in list order, first to last. Every group in between must be selected
  or resolve no entry (a group with no entry ids has no transcript identity and goes with the span);
  otherwise the call is refused, naming the gap:
  `Reword refused: #x–#y lies inside the span and is not in it — include it, or narrow the span.`
- **Protection.** A selected group — or one inside the span — carrying a protection reason refuses the
  call: `Reword refused: #x is protected (last user message).` The trailing group is protected, so the
  current turn can never be reworded; neither can the context's head, the last user message or a system
  message.
- **Already reworded.** A span that intersects an existing reword's span is refused:
  `Reword refused: #a–#b is already reworded; revert it first.` A span identical to an existing one
  rewrites its summary (an interrupted call may rerun and land the same span — `replay: "safe"`).
- **The record** the store keeps: `{ entries: the selected groups' entry ids, ascending; summary; version }`.
- **The summary.** 1 to `REWORD_SUMMARY_MAX_CHARS` (4000) characters once trimmed; outside, refused:
  `Reword refused: the summary must be 1..4000 characters.`

### The note

One message, `user` role — the role the harness's own notes ride (the handoff note, this plugin's
lines) — with one text part and `timestamp: 0`: never an entry's, so the key map resolves nothing to it.
The text is pinned (the implementer does not reword it):

```
[context-control] reworded: N entries (#a–#b) are replaced by this note; the transcript stays intact and recallable — search and read still return them.

<summary>
```

`(#a)` and `1 entry` for a single-entry span. The note stands at the first message's position of the span;
the span's other messages leave the list. A mark inside the span is moot — the note replaces the span
whatever is marked in it; not refused, not reported.

### The projection

`projectMessages(request, keyMap, marks, entryKinds?, rewords?)`: as today through the drops and the mark
refusal; then, per reword in record order — the span's groups are those of the partition with an entry in
the record; when none resolve, the reword is stale and skipped (fail open: the groups stay visible); when
one is protected, skipped (defensive — the tool refused it at call time); the span is the index range from
the first group's start to the last group's end. The result gains
`reworded?: { spans: number; entries: number; spanEstTokens: number; noteEstTokens: number }` — `entries`
counts the messages the spans replaced, the weights are the replaced messages' estimate and the notes'.
`projected` keeps its meaning (messages dropped by marks); the hook publishes the projected-out count as
`projected + reworded.entries`, so `context_usage`'s "projected out" stays the count of what left the
request. The tail guarantee runs as today.

### The store

`MarksStore` gains `reword(conversationId, entries, summary)`, `unreword(conversationId, entries)` and
`rewords(conversationId): readonly Reword[]`, with `Reword = { entries: number[]; summary: string; version: number }`.
`reword` removes `entries` from the marks (moot: the note replaces them), adds the record stamped with the
new version and bumps the version once. `unreword` removes every record whose span holds any of `entries`
— the removed records' entries are not re-marked — and bumps the version when something changed. `clear`
empties the rewords with the marks: a restart starts clean.

### The guard

`decideDecline` takes `rewords`. A reword is new when its version is greater than the reading's stamp; its
net is the sum of its span groups' `estTokens` minus its note's estimate; a stale or protected span counts
nothing. The marked-group loop skips a group inside any reword's span, new or old: its weight is the
reword's, never the marks'. A fresh reword's net alone can decline: the gate (`newGroups === 0` → no
decline) counts fresh marks and fresh rewords together. A group inside an **old** reword's span that is
freshly marked contributes nothing — the note already replaced it, so marking it frees nothing; intended.

### The visibility line

`buildVisibilityLine(projected, groups, estTokens, reworded?)` — the drops clause as today when
`groups > 0`; a reword clause when `reworded.spans > 0`:
`reworded: S spans (E entries, ≈X tokens replaced by notes of ≈Y)`; the clauses joined with `; `, then the
fixed tail `the transcript stays intact and recallable — search and read still return them.` Undefined
when there is neither.

### The answer

- Reword: `Reworded: #193–#203, 11 entries in 3 groups (≈16.0k tokens by estimate) replaced by a note of
  ≈0.3k — ≈15.7k leave your requests from the next request on; call context_usage after your next reply for
  the real numbers.` Then, as `mark`'s: `Expanded 197 → [197, 198, 199].`, `Unknown to the layout: …`.
  When the note is heavier than the span: `The note is heavier than what it replaces.` Then
  `Transcript intact; revert with { entries: [...], revert: true }.`
- Revert: `Reverted: #193–#203 returned to your view. Reworded now: N entries in S spans. Transcript
  intact.` When nothing held the entries: `Nothing to revert: no reword holds #197.` — not an error.
- Structured output: `{ rewords: [{ entries, summary }] }` — the conversation's records after the call.
- A call-time refusal is a **normal answer, not an error**: the text is the refusal, `isError` stays false,
  and the structured output carries the records unchanged. The only throws are the argument-shape checks in
  `prepareArguments` (as `mark`'s `Pass { entries } …`): those are errors, before Durable's coercion.

### inspect

`formatInspect` takes the records (`rewords`) beside the marked set — the notes' weights need the summaries,
not just the ids — and returns the reworded entry ids beside its text: a group with an entry among them
carries `[reworded]`, and the summary gains
`Reworded: 11 entries in 1 span, ≈16.0k by estimate replaced by notes of ≈0.3k.` The structured output's
group gains `reworded: boolean`, drawn from the returned set.

### The switch

The kind's version 6 adds the switch `reword` the way version 5 added `inspect`: `CONTEXT_TOOLS_SWITCHES`
gains `reword` last, `CONTEXT_TOOLS_SWITCHES_V5` is the list version-5 things were made with,
`ContextToolsKindV6` re-declares the `disabled` state and `switchTool` over the wider schema, the input
migrates as it is; `server.ts` stores the switches value at version 4 and serves a version-5 holder with
the version-5 filter; `messages.ts` gains `toolReword` and its note mentions reword; `web.tsx` labels the
row; `plugin.json`'s description names the tool.

### The guidance

`pedagogyText`: a `reword` paragraph while the tool is offered — a contiguous span of whole groups
(`entries` ids or `from`/`to`) replaced by one note the model writes, the conclusion of a stretch in place
of the stretch; the transcript stays intact and recallable; the answer's estimates and
`context_usage` after the next reply; `revert: true`. The closing "act now" line, while `reword` is
offered: mark dead zones now, reword settled stretches, prune at the next boundary.

## Debatable decisions

1. **The range rule is `inspect`'s, not "whole groups inside the range".** A group with an entry inside
   `[from, to]` is replaced whole, so what the range lists in `inspect` is what the range replaces; the
   answer names the actual `#a–#b`, so an expansion at either end is visible.
2. **One span per call, one note.** Several spans in one call would need several summaries; a non-contiguous
   selection with one note would lose the order between the parts. The model calls again for another span.
3. **The note is a `user` message with `timestamp: 0`.** The harness's own notes ride as user messages, so
   the model reads it as a note, not as its own words; the timestamp is one no entry carries, so the key
   map never resolves the note to an entry.
4. **A mark inside a span is moot, not refused.** The projection replaces the span whatever is marked in
   it; refusing would make `mark` read the reword set for one edge nobody hits.
5. **A reword that does not save tokens is accepted and reported.** The answer says both weights; a
   reword that rewrites for clarity at the same weight is legitimate.
6. **`reword` removes the span's entries from the marks, and the guard skips spanned groups.** One weight
   counted once: the reword's net.
7. **The switch is a new one, not `mark`'s.** Rewording puts the model's own text into the request in the
   user's voice; a person withholding it is a reasonable call, as with `inspect`.

## Constraints

- Plugin-only change in `e4779.context-control`; `@earendil-works/p4` stays a peer dependency; no core
  (p4) changes.
- The pure modules (`marks.ts`, `projection.ts`, `layout.ts`, `visibility.ts`, the new `reword.ts`, the
  guard's decision) carry no runtime import of p4 — type-only at most — so their unit tests run on a clean
  checkout; the harness suites skip themselves when p4 is not linked, as the existing ones do.
- Build and test against the installed release (p4 1.10.0 plus unreleased drift), not against published npm.
- The public-repository rules of the repo apply to every committed file and commit message: no machine
  names, profile paths, addresses or the working identity.
- No version bump, no push, no publish from this increment; the operator publishes by hand when ready.
- Commits: Conventional Commits, English subject up to 72 characters, the why in the body, committed by
  path so nothing else staged rides along.
- The executor of the plan is a small local model (the operator's choice): the plan leaves nothing to its
  judgement — exact signatures, exact test assertions, exact commands.

## Approaches considered

- **A (chosen). Reword in the worker facet's memory, on the marks store.** The record beside the marks,
  one version counter for both (what the guard reads). The same fail-open-on-restart semantics marks have.
  Nine tasks, the size of the trustworthy-mark increment.
- **B. Reword and a durable plan in Chord at once.** Survives a restart, but it is a new document kind, a
  load on start, migrations and restart tests — twice the size, and two semantics in one branch, which the
  operator did not want last time. Durability is a separate problem and the marks have it too; it is the
  next increment, for both.
- **C. pi-vcc summarization instead of the model's text.** Parked by the operator; the model that saw the
  turns writes the better summary, and the vcc door can be a later source for the same note.
- **D. A file the model edits (Freehand's transcript).** Rejected in the brainstorm: the harness is
  functional, the model works by addressing (search, read, mark), and the transcript is an append-only log.

## Left to the builder

- The order of the checks in `resolveRewordSpan` beyond the ones the refusals name; the exact wording of
  the Settings note.
- The harness tests' faux rounds, modelled on `mark-groups.harness.test.ts`.
- The README's exact prose within the sections named above.

## Future increments (named, not in this change)

- **The durable plan.** The discard set and the rewords as one plan in a durable store (Chord), loaded on
  start, so they survive a restart. For marks and rewords together — the operator's call, 2026-12-21.
- `keep`; `mark` becoming the plan's drop.
- pi-vcc as a source of the note's text, on the model's call.
- A page badge showing the projection state; folding marks and rewords into the compaction summary through
  `beforeCompact`'s `summary` decision.
- `mark` without `discard` refused by the schema although `entries` alone means "mark": make `discard`
  optional, default `true` (found live on 2026-12-21).
- The transcript page's rendering of the plugin's tool calls (the "hanging" report).
