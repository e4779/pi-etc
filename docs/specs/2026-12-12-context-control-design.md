# Context Control — design

Date: 2026-12-12 · Status: draft, builder check done, pending operator approval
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
an engine compresses. Engines: pi-vcc (algorithmic) and pi-native (LLM summary). The
package has no pi-fabric integration — see C6.

## Goals

- G1. Model-visible meter: context stats on every request, request-only — never saved
  to the session, appended at the tail so the cached prefix survives.
- G2. `prune_context` tool: agent-triggered compaction. The tool returns `terminate:
  true`, compaction runs at `agent_settled`, and the model resumes via a followUp user
  message carrying state. A pending prune is dropped on an aborted run; the resume fires
  whatever the compaction outcome (C2).
- G3. Engine routing: pi-vcc present → `__pi_vcc__` sentinel; otherwise pi-native
  `ctx.compact`. Overridable via settings. The sentinel matches by strict equality and
  carries no agent instructions.
- G4. Small and publishable: ~150–200 LOC plus tests; repo conventions (gate, OIDC
  publish, Conventional Commits).

## Non-goals

- N1. No new compaction engine — pi-vcc and pi-native do the compressing. pi-fabric may
  act as the compaction engine through its own hooks when present, but the package
  carries no fabric-specific code or claims.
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
- C6. The package has no connection to pi-fabric. The trigger pattern follows pi-fabric's
  `compact.request` (advisory request, commit at `agent_settled`, resume afterwards), but
  the implementation is plain pi and works without fabric. pi-fabric hides model tools by
  default (`fullCodeMode: true`: `fabric_exec` is the only declared tool unless
  `foreground.tools` names others), so under Fabric the tool is invisible unless the user
  surfaces it; if surfaced, it coexists — the owner-claim protocol
  (`pi-fabric:compaction-owner:v1`) is not touched. The meter still runs under Fabric (the
  `context` hook is engine-agnostic). Fabric users' native compaction path remains
  `compact.request`.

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
- No connection to pi-fabric: no dependency, no fabric-specific code. The tool's behavior
  is modeled on pi-fabric's `compact.request` — request time and instructions from the
  model, safe commit time from the host — but the package works without fabric.
- Under pi-fabric the tool coexists if the user surfaces it via `foreground.tools`; it
  never claims compaction ownership.
- The `instructions` parameter is removed: dead on the pi-vcc route (strict-equality
  sentinel), misleading elsewhere. The recall hint moved out of the tool result into
  the resume message and a post-compaction toast. No system-prompt injection: the tool
  description already carries the trigger.

## Left to the builder

- B1. Meter mechanism: request-only injection via the `context` hook (tail append,
  prefix preserved) versus appending to the last tool result (pi-freehand's pattern,
  which persists). Constraint either way: never persisted, cache-safe.
- B2. `prune_context` schema: parameters (instructions? keep? next_step?), result text
  (stats + recall hint), resume cap per session (pi-fuel-gauge uses five). Settled
  2026-12-12: `next_step` only; the result text stays model-facing (stats only); the
  recall hint lives in the resume message and a post-compaction toast. Settled later
  the same day: `handoff` (maxLength 600 — raised to 2000 on 2026-12-13 after a real
  session exceeded the cap on its first attempt; the cap still enforces note-not-transcript
  discipline, but 600 was below the natural size of a real handoff) — a model-authored note to its post-compaction
  self (Decided/Open/Avoid, no next steps), delivered in the resume as "Your note from
  before compaction"; one hop on the pi-vcc route (custom-role messages drop at the next
  cut), contract stated in the tool description; never fed to native customInstructions;
  dropped on the failure resume. Skeptic-reviewed (run 84e84094): right layer, the
  amendments above close the findings.
- B3. File layout: `packages/context-control/{index.ts,meter.ts,prune.ts}` plus tests
  in repo style.
- B4. Final package name and initial version.
- B5. Meter default: on by default with an off switch, or opt-in. Recommendation: on
  by default (the point is the model sees it), disable via settings.
