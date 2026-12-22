# Design: scripted curation — codemode scripts curate the context, connected to compaction

**Date:** 2026-12-22
**Status:** reviewed by a skeptic 2026-12-22 — sound-with-warnings; the warnings are folded in below. Applied
per the operator's go-ahead ("сделай дизайн-документ и попроси скептика оценить. А потом примени").
**Size:** small — one field per tool on four tools, plus tests, docs and a live check

## Intent and why

The operator's idea (2026-12-21): «через кодмод можно было сделать reword через Pi-vcc чего-то» — through
codemode, do a reword via pi-vcc. A beautiful scheme: curation scripted, compaction deterministic, recall the
safety net.

What was found when the idea took shape (2026-12-22, verified against the harness source, not memory):

- The curation tools (`mark`, `reword`, `inspect`, `context_usage`) are model-only by a deliberate stance:
  `callers: ["model"]`, with the comment "marking is the model's own decision, not a script's"
  (`worker.ts`, the four tool definitions).
- The harness splits the two surfaces by the `callers` field alone: the model's list takes tools whose
  `callers` is unset or includes `"model"`; the script list takes tools whose `callers` is unset or includes
  `"tools"` (pi-durable's harness agent, the `callableBy` filter). **Unset is the documented default for both
  surfaces** — pi-roam's harness part says so: scripts may call a tool too, unless its `callers` says otherwise,
  `["model"]` being the opt-out for the model alone (as for the built-in `handoff`). So the flip is not a new
  shape: it reverts the four tools to the default, and the codemode section computes the two lists'
  intersection, so a two-surface tool is supported by the harness itself.
- So the gap is one field per tool — not an architectural wall. The stance was a choice; the operator now
  chooses the other way for the curate family.
- `prune` stays model-only, and not by stance: a nested call's `{ handoff }` control is dropped by Durable
  (only model settlements carry control), so a script's prune could never apply (`prune-tool.ts` head comment).
  Its description already says "Call this tool directly, not from a Code Mode script."

## What I take the idea to be

The operator's phrase is vague («чего-то»); this is my reading, stated for correction:

1. **Scripted curation**: a codemode script can perform the curation operations — reword above all, with the
   family around it (`mark`, `inspect`, `context_usage`) so a script can see, decide and act in one run. The
   model keeps its interactive door; the script gets the same operations with the same guards and the same
   structured answers.
2. **Connected to compaction**: now, through the compaction guard, which already counts fresh rewords and marks
   whatever their caller — a script's curation feeds it exactly as the model's does. Forward, a separate
   increment: Durable's `beforeCompact` hook can answer `{ kind: "summary", summary }`, a plugin-supplied
   summary that overrides the LLM summarizer (pi-durable's harness types, `CompactionHooks`) — the door for an
   LLM-free, pi-vcc-style compaction at the threshold. **That is not the same thing as «reword через pi-vcc»**:
   the slot replaces the compaction summary, it never produces a reword. The other reading of the operator's
   phrase — the reword note itself produced by an extractor — is blocked by there being no extractor reachable
   from a Pi Roam script (pi-vcc lives in the pi-CLI world); an extractor door for scripts would be its own
   increment. Both futures are named here so they have addresses; neither is built here.

The operator's question, still open: does «reword через pi-vcc» mean the *note text* comes from an extractor
(then the blocker is an extractor door for scripts), or an LLM-free compaction at the threshold (then the
`beforeCompact` slot is right, but it is not a reword)?

## Goals

- `mark`, `reword`, `inspect`, `context_usage`: `callers: ["model", "tools"]` — offered to the model as now,
  callable from codemode scripts as `tools.<name>(args)`.
- The stance comments retired for the four (the "not a script's" line), kept for `prune` with its mechanical
  reason.
- The live check is the pin: a real codemode script inspects, rewords a settled span, reverts it, reads the
  numbers. Done 2026-12-22 — all four answered from the script; the revert lifted the span and inspect confirms
  it. There is no unit-test seam for `callers`: `worker.ts` needs pi-roam at runtime, and the harness suite
  skips on a clean checkout (on this box's bun, pi-roam's testing entry imports a `node:module` API it lacks).
- One line in the README: curation is scriptable; signatures live behind `api("<tool>")` (the section's
  offered line carries output shapes, not argument schemas). `prune`'s exclusion is already written in its own
  description — not duplicated.

## Non-goals

- An LLM-free compaction at the threshold (the `beforeCompact` summary slot) — a named future increment.
- An extractor door for scripts (a reword note produced by an extractor) — a named future increment.
- Making `prune` script-callable — mechanically impossible (nested control dropped), and a prune must be the
  model's own decision at a boundary it names.
- The pi-CLI world (`@e4779/pi-context-control` + `@sting8k/pi-vcc`): its architecture is settled (meter →
  prune trigger → pi-vcc compaction → vcc_recall), and the operator's verdict stands: no upstream changes.
- New tools, new switches, new surfaces: the family rides the existing kind, its switches and its guards.

## Approaches considered

- **A (picked): flip `callers`.** One field per tool; the harness does the rest; guards, switches, structured
  answers, the compaction guard all unchanged. Cheapest change that delivers the scheme; unset-`callers`
  (both surfaces) is the harness's documented default, so the flip reverts to it.
- **B: parallel script-only registrations** (CodeModeTool façades wrapping the same operations). Rejected:
  duplicates the registration and the semantics for no gain — the same tool in both lists is the supported
  shape, and two surfaces would drift.
- **C: one `curate` batch tool.** Rejected: less flexible than the family; the family composes (inspect →
  reword → context_usage) and each tool's guards stay per-tool.
- **D: the pi-CLI-world reading.** Rejected: the hole was found and reported in the Pi Roam codemode; reword
  lives in the Pi Roam plugin; the pi-CLI architecture is settled and untouched by verdict.

## Risks and open questions

1. **The stance was deliberate.** "Marking is the model's own decision, not a script's" — the skeptic checked:
   taste, not mechanics. The guards are caller-agnostic (protected groups, gaps and refusals live in the
   execute path); the compaction guard is a pure function of marks/rewords with no caller concept.
2. **A script curating without attention — and invisibly.** A script can reword spans the model did not
   sanction in the moment, and the answer is the observation channel: a nested call's answer goes to the
   script, not the model, so the model's picture of its context goes stale until the next projection.
   Mitigations: the script exists because the model wrote or ran it; the guards still apply; reword is
   reversible; the transcript stays intact. **A script should log the structured answer (`console.log`) so the
   model can read it back**, and `context_usage` closes the loop.
3. **The codemode section's shape changes.** With the four in both lists, the section lists them on its
   compact offered line (output shapes) instead of full `### name` declarations — a mechanical documentation
   loss, not a pedagogy question. Scripts discover signatures through `api("<tool>")`; the README says so.
4. **Replay and restart.** All four tools are `replay: "safe"` with idempotence comments; facet memory fails
   open on a restart — a pre-existing property the model's calls share, so scripted curation adds no new
   failure mode. The live check exercises the nested-call path for real.
5. **First exercise of the shape.** No shipped tool in this build uses `callers: ["model", "tools"]` yet (the
   built-ins use `["tools"]`); the live check is its first exercise — watch for surprises in the section text
   and the nested-call plumbing.

## What's left to the builder

- Done: the four `callers` fields, the comment updates, the README line (plus its usage example, two reworks
  stale), the live check.
- Open: the two future increments (the `beforeCompact` summary slot; an extractor door for scripts) — cards or
  notes, the operator's call.