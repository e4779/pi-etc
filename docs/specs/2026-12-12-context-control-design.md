# Context Control — design

Date: 2026-12-12 · Status: draft, builder check pending
Target: new package `packages/context-control` in this repo, published as `@e4779/pi-context-control`

## Intent and why

Freehand (Microsoft Research, arXiv 2612.02442) returns three decisions to the model;
one of them is memory: the model curates its own context, the harness only supplies a
meter. The paper's numbers: self-management is a cost lever on long-horizon tasks
(TB-Science, Opus: 24.54M → 8.92M cumulative input tokens, −64%); the ablation that
removes it keeps accuracy unchanged and raises cost (+19%, +7% on two benchmarks).

pi today: the model never sees context usage; compaction fires at a fixed threshold, so
the harness decides when. Ecosystem state:

- `pi-freehand`: model-visible meter, but context management deliberately left out
  (transcript editing breaks the prompt-cache prefix).
- `pi-fuel-gauge` (`context-awareness`): model-visible note on every request plus a
  `compact_now` tool — but the note is prescriptive (hardcoded 75%/80% thresholds,
  "requires immediate compaction") and compaction is pi-native only.
- `pi-vcc`: algorithmic compactor (no LLM calls, deterministic, 35–99% reduction,
  history stays searchable via `vcc_recall`), but agent-facing trigger is missing —
  compaction is user-command (`/pi-vcc`) or threshold-driven.

Goal: give the agent signal and means — the agent decides when and whether to compress;
an engine compresses. Engine-agnostic: pi-vcc (algorithmic), pi-native (LLM summary),
pi-fabric.

## Goals

- G1. Model-visible meter: context stats on every request, request-only — never saved
  to the session, appended at the tail so the cached prefix survives.
- G2. `prune_context` tool: agent-triggered compaction. The tool returns `terminate:
  true`, compaction runs at `agent_settled`, and the model resumes via a followUp user
  message carrying state. A pending prune is dropped on an aborted run; the resume fires
  whatever the compaction outcome (C2).
- G3. Engine routing: pi-vcc present → `__pi_vcc__` sentinel; otherwise pi-native
  `ctx.compact`. Overridable via settings. The sentinel matches by strict equality and
  carries no agent instructions: the `keep`/`instructions` parameters feed the resume
  text and the pi-native path only.
- G4. Small and publishable: ~150–200 LOC plus tests; repo conventions (gate, OIDC
  publish, Conventional Commits).

## Non-goals

- N1. No new compaction engine — pi-vcc, pi-native, pi-fabric do the compressing.
- N2. No git checkpoint / resume verification (pi-fuel-gauge's extra layer; add later
  if the resume pattern proves it necessary).
- N3. No selective folding / unfold (Accordion's territory).
- N4. No changes to pi-vcc, pi-fabric, or pi-fuel-gauge.
- N5. No `/tree` bridge (see Approaches).

## Anti-goals

- A1. Prescriptive thresholds in the note ("compact NOW at 80%"). The harness decides;
  we signal, the model decides.
- A2. Editing the session file (Freehand-style transcript editing). It fights the
  session manager; pi-freehand deliberately avoids it.
- A3. Coupling to one engine.

## Constraints

- C1. pi 1.10 API: `ctx.getContextUsage()` and `ctx.compact({customInstructions,
  onComplete, onError})` exist in tool context. `ctx.navigateTree` is command-context
  only and rejects while an agent response is active → a model-driven `/tree` bridge is
  not available from a tool.
- C2. pi 1.10's `AgentSession.compact()` begins with `await this.abort()` and never
  retries the interrupted turn: called mid-run it kills the task, it is not ignored
  (pi-fuel-gauge's "pi ignores it" note is outdated for 1.10). The trigger must end its
  batch and compact at `agent_settled` — pi's documented tool-to-settle pattern.
- C3. pi-vcc sentinel `__pi_vcc__` (`PI_VCC_COMPACT_INSTRUCTION`) is an established
  convention between pi-vcc and pi-fabric (pi-fabric docs/compaction.md#pi-vcc-precedence).
  pi-vcc also has an `overrideDefaultCompaction` setting that makes it take all
  compactions; both paths must keep working.
- C4. This repo is public: no machine names, paths, addresses, proxies, or working
  identities in files or commit messages.
- C5. Peer dependency `@earendil-works/pi-coding-agent: *`; Node ≥ 22.19.
- C6. pi-fabric hides model tools by default (`fullCodeMode: true`: `fabric_exec` is the
  only declared tool unless `foreground.tools` names others), ships its own compaction
  primitive (`fabric_exec compact.request`) at the same `agent_settled` boundary, and has
  an owner-claim protocol (`pi-fabric:compaction-owner:v1`). Under Fabric the meter still
  runs (the `context` hook is engine-agnostic); the tool's relationship to Fabric is an
  open operator decision.

## Approaches

1. **pi-fuel-gauge as-is** — rejected. Prescriptive hardcoded thresholds (A1), pi-native
   compaction only, heavier machinery (workspace checkpoint, resume verification). Its
   philosophy is the opposite of the goal.
2. **PR into pi-vcc** (meter + prune inside pi-vcc) — rejected for now. Couples agent
   control to a single engine, excludes pi-fabric and plain-pi users, and needs a
   third-party maintainer to carry it. Kept as fallback if the maintainer prefers it.
3. **Standalone package beside the engines** — chosen. Signal + trigger on top of any
   engine; pi-vcc stays untouched (the sentinel is the interface); the package is
   neutral and publishable. Precedent: pi-fabric adopted `@e4779/pi-recall` the same
   way — standalone package, offered upstream, embedded by the host.
4. **`/tree` bridge** (`summarize_and_fork` via `navigateTree`) — rejected. Command-only
   (C1), unofficial cast, fragile for a public package. Compaction is append-only
   anyway: old entries stay in the session file and remain visible in `/tree`, so the
   auditability the bridge promised comes free.

## What the operator decided

- pi-vcc is the preferred compaction owner when present: algorithmic, free,
  deterministic, and its output stays recallable.
- Standalone package (pi-recall pattern), not embedded into pi-vcc.
- Meter is signal-only, Freehand-style: tell the model where it stands, never what to
  do about it.

## Left to the builder

- B1. Meter mechanism: request-only injection via the `context` hook (tail append,
  prefix preserved) versus appending to the last tool result (pi-freehand's pattern,
  which persists). Constraint either way: never persisted, cache-safe.
- B2. `prune_context` schema: parameters (instructions? keep? next_step?), result text
  (stats + recall hint), resume cap per session (pi-fuel-gauge uses five).
- B3. File layout: `packages/context-control/{index.ts,meter.ts,prune.ts}` plus tests
  in repo style.
- B4. Final package name and initial version.
- B5. Meter default: on by default with an off switch, or opt-in. Recommendation: on
  by default (the point is the model sees it), disable via settings.
