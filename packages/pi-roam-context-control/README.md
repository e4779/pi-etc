# Context control

`@earendil-works/pi-roam-context-control` — a Pi Roam plugin that shows the model its own context usage and lets it
curate what its requests see: inspect the conversation as the provider sees it, mark whole groups for discard and have
them projected out of its requests with the yield reported, replace a settled stretch of whole groups with one note
the model writes, prune its own context at a task boundary it names, or call `context_usage` for the exact numbers on
demand.

Curation is scriptable. `mark`, `reword`, `inspect` and `context_usage` sit in both surfaces — the model's tool
list and a codemode script's `tools` (`callers: ["model", "tools"]`) — so a script can see the layout, curate and
read the numbers in one run; a tool's signatures live behind `api("<tool>")`. `prune` alone stays model-only
(its section below).

Usage stays out of the way while the window is free. The advisory appears only once the window
crosses a configured threshold (default 65%):

```
[context-control] 71.2% full (142.4k / 200.0k).
```

Below the threshold the silence is deliberate — the model sees no usage numbers in its request,
and it is not missing anything. A system-prompt section teaches the plugin itself regardless of
usage.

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

The tail advisory also gates on the tools being offered, not only on the threshold: the state's
threshold keeps the last mirrored value while no thing of the kind is held, and a stale low one
must not append an advisory the usage section (which checks the offered tools) suppresses. The
meter-level gate is pinned by a unit test; the full choreography (hold, set a low threshold,
release, ask) is not pinned by a harness test — the kind seeds one thing per Pi, so removing the
session's thing falls back to the seeded default and the stale state is unreachable in the harness.

The plugin renders two system-prompt sections, kept separate so the stable text stays cacheable
while the numbers move:

- `context-control` — the pedagogy: a short guide to the plugin's own tools. It adapts to the
tools actually offered: a switched-off tool's paragraph is gone, and the section itself is absent
when none of mark, prune and `context_usage` is offered.
- `context-control-usage` — the gated usage line above: rendered only while one of the context
tools is offered, and absent below the threshold.

The sections render in the prepare phase, before the request hooks publish the reading, so the
usage section reflects the reading the previous request published — "from the last reply"
semantics, accepted.

The meter's `beforeRequest` hook tail-appends the same advisory to the request when it fires —
request-only, never committed to the transcript — and the red-zone warning rides the same hook.

## The context_usage tool

`e4779__context_control__tools__context_usage` — the on-demand path to the exact numbers, with no
arguments. It answers with the tokens in view (from the last reply, or "unknown"), the window,
the percent full, the projected-out count, the configured threshold, and whether the usage line is
shown; its structured output carries the same numbers (`tokens`, `contextWindow`, `fraction`,
`projectedOut`, `threshold`, `lineShown`). It is offered beside `prune` and `mark` whenever the
kind is held with Use — available below the threshold like both of them, and never gated on it.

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

## The inspect tool

`e4779__context_control__tools__inspect` — the conversation as the provider sees it, group by group, each group with
its estimated weight. No arguments for the ten heaviest groups, `from`/`to` for a range (truncated at 60 groups),
`top` (at most 50) to widen the default view. It is the model's way to find dead zones — heavy and old — and then
mark whole groups. It is direct and two-surfaced (`callers: ["model", "tools"]`), behind the kind's version-5
`inspect` switch; a switched-off inspect is not offered.

```
layout as of entry 42 (entries after it are not in the layout yet): 12 groups, ≈84.2k by estimate; measured at the last reply: 61.3k of 128.0k (47.9%).
Discard set: 0 entries in 0 groups, ≈0 of it.
#3–#4 assistant+results ≈21.4k (read, bash) "the first text of the group…"
#9 user ≈18.3k "a long pasted log…"
```

The layout is built per request from the exact message list the provider receives, through the same protection
predicate the projection uses, so an inspect group and a projection group are the same group; the weight is the
estimation rule (`≈`), an estimate, not a measurement.

## Marks and projection

`e4779__context_control__tools__mark` — the model marks entry ids (as the conversation's search and read tools hand
them out) for discard, or unmarks them again. From the next request on, a `beforeRequest` hook projects the marked
entries out of what the model sees, tail-appending a visibility line that names the groups, the entries and the weight
they project out:

```
[context-control] projected: 2 groups (6 entries, ≈18.3k tokens) out of the request; the transcript stays intact and
recallable — search and read still return them.
```

Nothing is ever deleted or rewritten: the transcript stays intact and recallable — search and read return the
projected entries whether or not they are marked. The line rides the request only, is absent when nothing is
projected, and its counts come from the messages actually projected — fact, not the mark set, which may carry stale
or refused marks.

**Whole-group marking and the yield.** A mark names one id of a group and marks the whole group: an assistant message
with its tool results, a text-only assistant message, or a single user message. The answer says what the marks are
worth by estimate, names each expansion, and tells the model where the real numbers come from:

```
Discard set: 3 entries in 1 groups, ≈12.1k tokens by estimate — they leave your requests from the next request on;
call context_usage after your next reply for the real numbers. Expanded 7 → [7, 8]. Transcript intact; unmark with
{ "discard": false }.
```

The estimate is the layout's own weight (`≈`), not a measurement: the model is taught to *measure, don't predict* —
never to conclude the tool did or did not help before the `context_usage` reading after the next reply.

**Whole-group drops.** A projection drops whole message groups — an assistant message with its tool results, a
text-only assistant message, or a single user message — so the projected list stays provider-well-formed. A mark
that cuts a group part-way is a malformed range: it is refused whole, with a model-visible diagnostic, never
partially applied.

**The guards.** Some entries are never projected, whatever is marked: system messages; any message carrying the
tool-set signals (`toolsAdded`/`toolsRemoved`); the context's head (`pi.compaction`) and a reset or handoff note
(`pi.reset`); the last user message; and the current turn's trailing group. A mark that lands on a protected
entry is ignored, never fatal. The projected list ends in a user or toolResult message — the hook guarantees the
shape the prepare-phase tail check wants, and the mark tool checks it at the call: a mark that would leave the list
ending on an assistant or system message is declined there, nothing is marked, and the refusal never repeats on
later requests.

**Fail open on restart.** Marks live in the worker facet's memory, with no persistence: a restart loses them, and
projection fails open — everything is visible again, and the visibility line is gone with them.

**Stale marks.** Marks resolve to messages through structural keys (role + timestamp). An edit that replaces the
messages, or an entry that fell out of the log, leaves the key unresolvable: the stale mark drops nothing and
refuses nothing, ignored rather than fatal.

**Reset and handoff clear the marks.** When the conversation's view head changes — a reset or a handoff wrote a new
head marker — the marks go with it, so the new context starts clean.

**Threshold disagreement (stated, accepted).** Threshold compaction is computed on the unprojected view, before
hooks, so projection does not defer it: the meter (real usage of the projected request) and the threshold
(unprojected estimate) will disagree. That is accepted — projection is attention curation, not a compaction
strategy. A cut takes the whole log: marked entries below a later cut fall out with it anyway; marks above the cut
stay projected.

## The reword tool

`e4779__context_control__tools__reword` — the model draws a line under a settled stretch of its own conversation: one
contiguous span of whole message groups is replaced by one note the model writes, the conclusion of a stretch of
investigation in place of the stretch. It is the replacement lever beside `mark` (drop dead weight outright) and
`prune` (the hard cut at a task boundary), and the transcript stays intact and recallable throughout — search and read
still return the replaced messages.

```
Reworded: #193–#203, 11 entries in 3 groups (≈16.0k tokens by estimate) replaced by a note of ≈0.3k — ≈15.7k leave
your requests from the next request on; call context_usage after your next reply for the real numbers.
```

**Addressing.** The span is named by entry ids (`entries` — any id of a group takes the whole group) or by a range
(`from`/`to` — the groups with an entry inside, the inspect tool's range rule, so what a range lists is what a range
replaces). Ids the layout does not resolve are reported, never fatal; when nothing resolves, the call is refused. The
selected groups in list order are the span: every group between the first and the last must be selected or resolve no
entry (a group with no entry ids has no transcript identity and rides with the span), or the call is refused, naming
the gap: `Reword refused: #x–#y lies inside the span and is not in it — include it, or narrow the span.`

**The note.** One user message — the role the harness's own notes ride — standing at the span's first message's
position, with `timestamp: 0`, which no entry carries, so the addressing never resolves to it. Its text is pinned:

```
[context-control] reworded: 11 entries (#193–#203) are replaced by this note; the transcript stays intact and
recallable — search and read still return them.

<the summary the model wrote>
```

A mark inside the span is moot — the note replaces the span whatever is marked in it; not refused, not reported.

**The refusals, at call time and by name.** A selected group — or one inside the span — carrying a protection reason
(the system message, the context's head, the last user message, the current turn's trailing group) refuses the call;
a span intersecting an existing reword's span refuses (`… is already reworded; revert it first`), while a span
identical to an existing one rewrites its summary (an interrupted call may rerun and land the same span); a summary
outside 1..4000 characters once trimmed refuses; a selection that resolves nothing — `from` greater than `to`
included — refuses. A refusal is a normal answer, not an error: `isError` stays false, nothing is changed, and the
structured output carries the records unchanged.

**The revert.** `{ entries: [...], revert: true }` lifts every reword whose span holds any of the entries — the
groups return to the view, and the removed records' entries are not re-marked. A revert of an id no span holds
answers `Nothing to revert: no reword holds 197.` — not an error.

**The request side.** From the next request on the span's messages leave the request and one note stands in their
place; the visibility line gains a reword clause (`reworded: 3 spans (33 entries, ≈48.0k tokens replaced by notes of
≈0.9k)`), and `inspect` flags the span's groups `[reworded]` and counts them in its summary. A reword that does not
save tokens is accepted and reported — the answer names both weights; a rewrite for clarity at the same weight is
legitimate.

**Fail open on restart.** The rewords live in the worker facet's memory beside the marks, with no persistence: a
restart loses them and the reworded groups return — the marks' own semantics; a durable store for both is a named
following increment.

It is direct and two-surfaced (`callers: ["model", "tools"]`), behind the kind's version-6 `reword` switch; a
switched-off reword is not offered.

### mark, reword or prune — when which

The three levers divide by what the material is:

- **mark** — dead weight as it forms: a group the model will never read again, projected out whole, the transcript
  intact. Drop, don't replace.
- **reword** — a settled stretch: the investigation is over and the model knows its conclusion; the stretch leaves
  the request and the conclusion stands in its place. Replace, don't drop.
- **prune** — a task boundary: the run hands over to a fresh context with a recovery note of its own. The hard cut,
  for when the window is full of needed material.

## The restart line

After a context restart — a compaction wrote a new head marker, or a handoff/prune wrote a `pi.reset` — the usage
number in the model's prompt was read from the context the restart replaced. The first request after the restart
tail-appends the restart line, and the meter publishes no reading until a reply lands:

```
[context-control] the context restarted (a compaction or a handoff) since the usage number in your prompt was read:
that number is stale, ignore it. Marks are cleared. Call context_usage after your next reply.
```

`context_usage` answers the restart wording while the reading is unknown (`usage unknown (the context restarted since
the last reading); …`), and numbers again once the next reply publishes. The restart flag is cleared only by a defined
reading — an `undefined` publication (no reply after the head marker) leaves it set. Marks go with the restart: the
new context starts clean.

## The switches

The tools live in their own agent-tools kind (`e4779.context-control.tools`),
seeded in Pi, so every session has them unless a place hides it or a nearer one
overrides it. One switch per tool — `prune`, `mark`, `inspect` and `reword` (all default on),
beside the kind's `manage`: Settings shows the kind under "Agent tools", one row per
switch; a flip applies
from the next request, and a call the model emitted before the harness dropped a
switched-off tool is refused. `context_usage` has no switch of its own — it rides
the kind unconditionally, and the switches gate `prune`, `mark`, `inspect` and
`reword`. The version-3 meter threshold (`meterThreshold`, set through `setMeterThreshold`)
lives beside the switches and is not switch-gated either. The `inspect` switch
arrived with the kind's version 5; things made before version 5 read no `inspect`
in their disabled list and are answered the switches they know. The `reword` switch
arrived with the kind's version 6; things made before version 6 read no `reword` in
their disabled list and are answered the switches they know.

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

## The compaction guard

A threshold compaction is declined once when the marks made since the measured reply would bring the context a whole
background zone below the background threshold — the model has just marked the dead zones that were filling the
window, so the compaction would cut material the model is actively projecting out. The decline is pure arithmetic the
harness can reproduce (`decideDecline`): with the reading's basis (`totalTokens`, else `tokens + output`), the new
marks' estimated weight, and `room = contextWindow - reserveTokens - 2 * backgroundTokens` (the two-zone slack), it
declines when `basis - newEst <= room`. The request after a decline tail-appends the decline line, once:

```
[context-control] a threshold compaction was declined: marks made since the last reply leave ≈50.0k out of the
request. If usage stays high, mark more, or prune at a boundary.
```

The guard never declines for `reason: "manual"` — a person asked — nor for `"overflow"` — the provider already
refused the request; those two proceed always. Nor twice for the same mark-set version: the worker records the version
it declined at, and a second threshold compaction for that version proceeds. Nor without a reading, without new marks
(stamps not newer than the reading's), or with fewer marks than one whole group; protected groups are excluded from
the new marks' weight.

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
node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register \
  --test "test/*.test.ts"
```

The unit suites (`prune.test.ts`, `meter.test.ts`, `marks.test.ts`, `projection.test.ts`,
`guidance.test.ts`) need no pi-roam at runtime and run on a clean checkout; the harness suites
(`*.harness.test.ts`) and the kind-server suite (`threshold.test.ts`) skip themselves when pi-roam is
not installed.
