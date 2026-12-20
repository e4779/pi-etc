# Context control

`@earendil-works/pi-roam-context-control` — a Pi Roam plugin that shows the model its own context usage and lets it
prune its own context at a task boundary it names.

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

## The switch

The tool lives in its own agent-tools kind (`e4779.context-control.tools`),
seeded in Pi, so every session has it unless a place hides it or a nearer one
overrides it. One switch, `prune` (default on), beside the kind's `manage`:
Settings shows the kind under "Agent tools", one row per switch; a flip applies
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

The unit suites (`prune.test.ts`, `meter.test.ts`) need no p4 at runtime and run
on a clean checkout; the harness suites (`*.harness.test.ts`) skip themselves
when p4 is not linked.
