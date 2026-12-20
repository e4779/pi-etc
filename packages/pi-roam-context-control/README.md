# Context control

`@earendil-works/pi-roam-context-control` — a Pi Roam plugin that shows the model its own context usage and lets it
curate what its requests see: prune its own context at a task boundary it names, or mark entries for discard and have
them projected out of its requests.

```
[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool
results may not be counted.
```

Right after a compaction, or before the first reply, the line says usage is
unknown:

```
[context] usage unknown (just compacted or no reply yet).
```

## The meter

The line reads `used / window (percent)`: the token usage of the newest committed
reply against the model's context window. Tokens are `input + cache read +
cache write`.

The reading is the newest committed assistant message, hence "from the last
reply": the very newest tool results may not be counted yet, so treat the number
as a slight lower bound rather than an exact total. Right after a compaction, or
before the first reply, there is no reading to report and the line says usage is
unknown.

The line rides a `beforeRequest` hook: request-only — never written to the
transcript, and the cached prompt prefix is untouched.

## The red-zone warning

When usage enters the warning zone — within 64k tokens of the forced-compaction
threshold (`contextWindow - reserveTokens`; the margin clamps to half the free
space on small windows) — the same note grows a second line:

```
⚠ [context-control] ~61.3k tokens left before forced compaction (threshold
311.3k). On a natural boundary call e4779__context_control__tools__prune with a
handoff.
```

Past the threshold the wording gets louder. The warning is suppressed when
compaction is off or usage is unknown.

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

## Marks and projection

`e4779__context_control__tools__mark` — the model marks entry ids (as the conversation's search and read tools hand
them out) for discard, or unmarks them again. From the next request on, a `beforeRequest` hook projects the marked
entries out of what the model sees, tail-appending a visibility line:

```
[context-control] projected: 6 entries out of the request; the transcript stays intact and recallable — search and
read still return them.
```

Nothing is ever deleted or rewritten: the transcript stays intact and recallable — search and read return the
projected entries whether or not they are marked. The line rides the request only, is absent when nothing is
projected, and its count comes from the messages actually projected — fact, not the mark set, which may carry stale
or refused marks.

**Whole-group drops.** A projection drops whole message groups — an assistant message with its tool results, a
text-only assistant message, or a single user message — so the projected list stays provider-well-formed. A mark
that cuts a group part-way is a malformed range: it is refused whole, with a model-visible diagnostic, never
partially applied.

**The guards.** Some entries are never projected, whatever is marked: system messages; any message carrying the
tool-set signals (`toolsAdded`/`toolsRemoved`); the context's head (`pi.compaction`) and a reset or handoff note
(`pi.reset`); the last user message; and the current turn's trailing group. A mark that lands on a protected
entry is ignored, never fatal. The projected list ends in a user or toolResult message — the hook guarantees the
shape the prepare-phase tail check wants.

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

## The switches

The tools live in their own agent-tools kind (`e4779.context-control.tools`),
seeded in Pi, so every session has them unless a place hides it or a nearer one
overrides it. One switch per tool, `prune` and `mark` (both default on), beside
the kind's `manage`: Settings shows the kind under "Agent tools", one row per
switch; a flip applies
from the next request, and a call the model emitted before the harness dropped a
switched-off tool is refused.

## Install

```
pi-roam plugin install <folder>
```

Turn it off with `pi-roam plugin off e4779.context-control`.

## Development note

`@earendil-works/p4` is not published on npm yet. During development, link the
installed Pi Roam release's `@earendil-works` packages into this package's
`node_modules` (gitignored) so `tsc` and the tests resolve them; re-link after
any root `npm install` prunes the link. When p4 lands on npm, drop the optional
peer meta and use a real devDependency.

Tests:

```sh
node --disable-warning=ExperimentalWarning \
  --import @earendil-works/p4/v1/testing/register \
  --test "test/*.test.ts"
```

The unit suites (`prune.test.ts`, `meter.test.ts`, `marks.test.ts`, `projection.test.ts`) need no p4 at runtime
and run on a clean checkout; the harness suites (`*.harness.test.ts`) skip themselves when p4 is not linked.
