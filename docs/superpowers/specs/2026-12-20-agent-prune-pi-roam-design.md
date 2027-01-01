# Design: agent-initiated context prune in pi-roam (pi-roam-context-control)

**Date:** 2026-12-20
**Status:** proposed (awaiting operator approval)
**Size:** small change

## Intent and why

The pi-agent extension (`packages/context-control`) lets the model curate its own
context: at a task boundary it calls `prune_context` with a handoff note, compaction
runs at settle, and it resumes with its next step and a self-interview answered from
recall. A meter shows usage on every request.

The same idea in Pi Roam hit a wall. The built-in `handoff` tool is model-callable but
its description gates it to person-initiated use, and Pi Roam has no plugin-reachable
compaction trigger: `ToolControl` is `addTools` / `terminate` / `handoff`,
`Conversation.compact()` is host-only, and hooks (including `beforeCompact`) are
read-only. So the agent's only context cuts are the harness's threshold compaction and
the person's `/compact`.

This change gives the agent a sanctioned, person-switchable self-prune: a tool it calls
at a boundary it names, whose note is what survives the cut.

## Goals / non-goals

- Goal: the agent decides when a task boundary justifies cutting its own context, and
  writes what must survive — decisions with reasons, open blockers, `next_step`,
  rejected approaches.
- Goal: the cut is one control hop: the tool returns control `{ handoff: note }`; the
  run continues with the note as its first message; the transcript stays intact and
  recallable (`pi.context` search/read; pi-vcc keeps compaction searchable).
- Goal: a person can grant or revoke the lever — the tool lives in its own agent-tools
  kind with a switch, like the built-in context tools.
- Goal: resume protocol — the note carries `next_step` plus three control questions
  (big picture / right now / exhaustive), answered from search/read after the cut, so
  recovery does not depend on the model feeling a gap (port of the 2026-12-14
  self-interview design).
- Non-goal: entry-level editing of the transcript (freehand's editable log). No plugin
  seam exists for it; it is a core product decision. A projection layer (marks plus
  `beforeRequest` message substitution) is named as a possible second increment.
- Non-goal: curation of automatic compaction (a `beforeCompact` voice). Separate
  increment; it interacts with pi-vcc's first-decision-wins slot.
- Non-goal: changing the built-in handoff tool or its description.
- Anti-goal: pruning mid-task (the tool description says task boundaries only); silent
  pruning (the person sees the handoff marker).

## Constraints

- Plugin-only change in `packages/pi-roam-context-control`; no core (p4) changes;
  `@earendil-works/p4` stays a peer dependency.
- Agent tools come only through an agent-tools kind; `HarnessPlugins` contributions
  carry no tools.
- `ToolControl` is a closed union; the cut rides `handoff`.
- Hooks are read-only; per-conversation state lives in worker-facet memory and does not
  survive a Pi restart.
- Spike first: confirm Durable accepts control `{ handoff }` from a third-party tool
  (`testHarness`: faux tool call, then assert the reset entry through a durable
  snapshot).

## Approaches

- **A (chosen).** A `prune` tool in `e4779.context-control`, own agent-tools kind and
  switch; the tool returns control `{ handoff: note }`; resume protocol lives in the
  note; the meter's red zone nudges toward it. Complete today, person opts in with the
  switch, no core change.
- **B.** Curation voice: the agent's note becomes the compaction summary via a
  `beforeCompact` hook. The harness keeps the timing. Deferred: no early cut, and it
  collides with pi-vcc's decision slot (install order, first decision wins).
- **C.** Upstream: a real prune tool in the `pi.context` kind, or a relaxed handoff
  policy. Cleanest as a product (switch beside the other context tools); slow loop; a
  core philosophy change. Revisit if A proves the product need.
- Rejected: overriding the built-in handoff gate with a prompt section — it fights the
  tool's own description, has no switch, and is fragile.

## What the operator decided

- Approach A (2026-12-20, in conversation).
- The lever is agent-initiated at task boundaries, behind a person-switchable gate.

## Left to the builder

- Kind and tool ids, and the switch naming as the page shows it beside context tools.
- Note template and control-question wording, ported from the pi-side resume protocol.
- Coupling with the meter's red-zone warning.
- Tests: `testHarness` faux tool call → the reset observed through durable entries;
  switch off → the tool is absent from the agent's tools.

## Later increments (state as of 2026-12-21)

The projection layer this design named is built, increment by increment, each with its own spec beside
this one: the meter and its guidance (`2026-12-20-context-control-meter-guidance-design.md`), the
compaction door (`2026-12-20-context-control-compaction-door-design.md`), then the trustworthy mark
(`2026-12-21-context-control-trustworthy-mark-design.md`): the layout with weights, `inspect`, the
whole-group `mark` that projects marked groups out of the request with the yield reported, the restart
line, and the guard that declines a threshold compaction once when fresh marks would clear the
background zone. The transcript stays intact and recallable throughout.

Still named, not built:

- `reword`: a contiguous span of groups replaced in the request by one note the model writes (the
  "draw the line" operation: a stretch of investigation replaced by its conclusion).
- `keep`, and the discard set with the summaries as one plan in a durable store, so they survive a
  restart (today the marks live in worker memory and fail open on restart).
- A page badge showing the projection state; folding the marks into the compaction summary through
  `beforeCompact`.