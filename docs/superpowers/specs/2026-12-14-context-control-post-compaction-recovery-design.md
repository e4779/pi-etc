# Design: post-compaction context recovery for context-control

**Date:** 2026-12-14
**Status:** approved (2026-12-14, operator)
**Size:** small change

## Intent and why

After compaction the model cannot tell that it lost context — amnesia feels like
orientation. It resumes on a thin handoff and confidently acts on assumptions that
are not there. The current resume message carries a conditional directive ("if you
need context lost in compaction, restore it via vcc_recall"), but that assumes the
model can detect a need it cannot detect. This change replaces the conditional
directive with an active self-interview protocol, so recovery does not depend on the
model feeling a gap.

## Goals / non-goals

- Goal: recovery triggered by the harness (the resume message), not by the model's
  self-detection; grounded in recalled content with citations; an "empty recall"
  signal that is visible without introspection.
- Goal: the handoff stays a state pointer only — no prediction of future recall needs.
- Non-goal: a ground-truth verifier subagent. Considered and rejected as excessive
  for the base path; may be revisited later as an opt-in for high-stakes tasks.
- Non-goal: harness (pi-durable) changes. Extension-only.
- Anti-goal: per-message recall overhead. Recovery runs at compaction boundaries only.

## Constraints

- pi-durable is the fixed base harness; the change lives in the context-control
  extension (it owns `prune_context` and the resume message).
- `vcc_recall` requires pi-vcc routed; on the pi-native route the protocol degrades.
- Local (non-frontier) models must be able to follow it: one tool call plus message
  structure, no deep reasoning.

## Approaches considered

- **(a) recall-grounding alone** — Q3 becomes "did recall return solid content?".
  Rejected as a standalone checker: it is still self-assessment; BM25 can return
  plausible-but-wrong content, and an amnesic model can misread its own recall or
  confabulate that recall was solid.
- **(b) extension audits the answers** — rejected: the extension has no hook on the
  model's reply, so it cannot judge content post-hoc. Structural guardrail only.
- **(c) verifier subagent with a pre-compaction snapshot** — the only true
  ground-truth check, but heavyweight and it needs a harness snapshot. Rejected for
  the base path as excessive; candidate opt-in for high-stakes later.
- **(d) citation-forcing** — the model must cite the recall hit behind each Q1/Q2
  claim; an uncited claim is a visible gap. Adopted together with (a).
- **Chosen: (a)+(d)** — recall-grounding plus citation-forcing. Closes the dominant
  failure (empty / ungrounded answers) cheaply. Residual accepted risk: a
  confidently-wrong model can cite plausible-but-wrong recall, and no extension-side
  check catches that (it would need (c)).

## The protocol

**Handoff** — state pointer only: Decided / Open / Avoid. No recall predictions.

**Resume message** (invisible followUp, model-facing), on the pi-vcc route:

- compaction note (before → after tokens);
- "Before continuing, run a self-interview."
  - **Q1 Big picture** — what were we doing, what is the long-term goal? Answer from
    `vcc_recall`; cite the hits.
  - **Q2 Right now** — what specifically am I working on? Answer from `vcc_recall`;
    cite.
  - **Q3 Exhaustive?** — is my context exhaustive enough to continue? Answer from the
    recall output: did it return solid, citable content for Q1/Q2? If thin, empty, or
    uncited, answer No — do not assume; reconstruct from your note or ask the
    operator.
- the handoff (state pointer);
- `next_step`.

**pi-native route** (no `vcc_recall`): Q1/Q2 are answered from the preserved summary
plus the handoff; Q3 is stricter (assume context may be incomplete; ask if unsure).
Degrades gracefully, not a failure.

**Cadence** — the interview is delivered once per compaction via the resume, bounded
by the existing resume cap (5/session). It is not a per-message skill. The operator's
separate idea — "ask Q3 often" as a general habit — is a skill/instruction concern,
out of scope for this extension change.

## What the builder does

- `prune.ts` (`buildResumeMessage`): replace the conditional recall directive with
  the three-question self-interview block; the recall directive and citation rule
  appear only when pi-vcc is routed.
- `index.ts` tool description: the handoff is a pointer, not a transcript; details the
  next step needs are recalled after compaction, not crammed into the note.
- Tests: the resume message carries the three questions; the native route omits the
  recall directive; the failure path is unchanged.
- README: document the protocol.

## Open / deferred

- (c) verifier subagent as an opt-in for high-stakes tasks — deferred, not built.
- The general "ask Q3 often" habit — a separate skill/instruction, out of scope here.
