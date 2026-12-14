# context-control

Shows the model its own context usage on every request and lets it trigger
compaction on demand. Freehand's insight in one line: the model should curate
its own context — the harness only supplies the meter.

## What it does

**The meter.** Every model request gets one tail-appended custom message:

```
[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool
results may not be counted.
```

It rides pi's `context` hook, so it is request-only — never written to the
session file, and the cached prompt prefix survives. The note says where the
model stands. When usage is unknown (right after a compaction, before the
next reply) the note says so.

**The red-zone warning.** When usage enters the warning zone — within 64k
tokens of the forced-compaction threshold (`contextWindow - reserveTokens`,
resolved from pi's runtime settings for the active model; the margin clamps
to half the free space on small windows) — the same note grows a second line:

```
⚠ [context-control] ~61.3k tokens left before forced compaction (threshold
311.3k). On a natural boundary call prune_context with a handoff.
```

Past the threshold the wording gets louder. When the resume cap is spent the
tool instruction is dropped and the note points at `/compact` instead. The
warning is suppressed when compaction is disabled or usage is unknown.

Two stated limits:

- The warning assumes pi-vcc's own threshold is unset or ≥ pi's. If pi-vcc
  cuts earlier, the warning may not fire first; pi-vcc's compaction is also
  a clean boundary, so this is accepted rather than handled.
- On small windows (≤128k) the red zone is a larger fraction of the cycle,
  so the warning shows up more often. Accepted: small windows are honestly
  near the cliff, and pruning more often is the point.

### Caching note

Providers with implicit prefix caching (OpenAI, Gemini) keep their cache hits
with the tail-appended note. Providers with explicit `cache_control`
breakpoints (Anthropic, Bedrock) place their sole conversation breakpoint on
the last message — the note — so the conversation prefix cache misses every
turn: a full cache write per turn, no reads. If that trade-off is not worth
it on Anthropic-family providers, silence the meter with
`PI_CONTEXT_CONTROL=off`.

**`prune_context`.** A tool the model calls at task boundaries. It queues a
prune, ends the batch with `terminate: true`, and compaction runs at
`agent_settled` — the one moment where `ctx.compact()` is safe, because
mid-run it would abort the task. Parameters:

- `next_step` — what the model should do after the compaction.
- `handoff` — a short note the model writes for its post-compaction self: decisions
  with reasons, open blockers, rejected approaches (default cap 4000 chars, set via
  `handoffMaxChars`). A pointer, not a
  transcript. One hop: on the pi-vcc route it drops out of context at the next cut, so
  the tool description tells the model to carry forward what still matters.

After compaction the model resumes via a followUp carrying its next step, and
the user sees a short toast with the before/after token counts. The resume also
carries a three-question self-interview — Q1 big picture, Q2 right now, Q3
exhaustive — answered from `vcc_recall` with citations on the pi-vcc route, from
the preserved summary on the native route; Q3 is judged from the recall output
(thin, empty or uncited → No → reconstruct from the note or ask the operator).
The resume
rides an invisible custom message (`display: false`): the model sees it in
context, the terminal stays free of a highlighted block. The resume fires whatever the
compaction outcome. An aborted run drops the pending prune. Known gap: a pi-vcc
proactive threshold (opt-in, per-model) can cut before the settle and lose the
handoff; pi-core's post-run cut and plain aborts are handled. At most five
resumes per session; after that the tool points at `/compact`.

## Engine routing

Compaction is routed, not owned:

1. **pi-vcc present** (the `/pi-vcc` command is registered) → pi-vcc takes
   the compaction via its `__pi_vcc__` sentinel. Algorithmic, no LLM calls,
   and the pruned content stays searchable.
2. **Otherwise** → pi-native `ctx.compact` with an LLM summary; the custom
   instructions say what to preserve and carry the model's `next_step`.

The settings `engine` field overrides detection: `"auto"` (default),
`"pi-vcc"` (native fallback when pi-vcc is absent), `"pi-native"` (never the
sentinel).

## Settings

`~/.pi/agent/context-control.json`:

```json
{ "enabled": true, "engine": "auto", "handoffMaxChars": 4000 }
```

`handoffMaxChars` caps the `handoff` note. It is read once when the extension loads,
so restart the session after changing it. Missing or malformed file → defaults
(on, auto, 4000 chars). Environment:

- `PI_CONTEXT_CONTROL_CONFIG` — alternate config path.
- `PI_CONTEXT_CONTROL=off` — kill switch; silences the meter.

## Recall

With pi-vcc, pruned content stays searchable via `vcc_recall` — compaction is
not deletion. The post-compaction toast tells the operator the content is
recoverable; the resume message turns that into an active self-interview: the
model answers three questions (big picture, right now, exhaustive?) from
`vcc_recall` with citations, and a thin or empty recall is a visible signal to
reconstruct or ask, not to assume. The tool result stays terse and model-facing.

## pi-fabric

No integration, by design. The tool is plain pi and works without fabric.
pi-fabric hides model tools by default (`fullCodeMode: true`), so under
Fabric the tool is invisible unless the user surfaces it via
`foreground.tools`; if surfaced, it coexists — the compaction owner-claim
protocol is not touched. The meter still runs under Fabric (the `context`
hook is engine-agnostic). Fabric users' native compaction path remains
`compact.request`.

## Install

An entry in the `packages` list of the agent's `settings.json`:

```json
"npm:@e4779/pi-context-control@0.10.0"
```

From this repository: `pi install ./packages/context-control`, or as a git
dependency: `@e4779/pi-context-control` from `github.com/e4779/pi-etc`.