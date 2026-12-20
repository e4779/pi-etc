# Design: marks + projection — the agent curates what its requests see

**Date:** 2026-12-20
**Status:** proposed (skeptic review ordered by operator 2026-12-20; then operator approval)
**Size:** small-to-medium change, one increment on top of the prune-tool design

## Intent and why

Freehand's insight: the model curates its own context; its transcript is editable.
Pi Roam's transcript is an append-only durable log — the record people see and recall
stands on — so an editable log is a core product decision, not a plugin seam. The
plugin-level analog is **projection**: the agent marks entries discard/keep; a
`beforeRequest` hook projects the marked entries out of the model request. The
transcript stays intact and recallable (`pi.context` search/read, pi-vcc), so this is
not amnesia but a curated view — and it is reversible.

It complements the approved prune-tool design
(`2026-12-20-agent-prune-pi-roam-design.md`): prune is the hard cut at a task boundary
with a continuity note; projection is incremental curation between boundaries.

## Goals / non-goals

- Goal: the agent removes specific entries from what its requests see, addressed by
  entry id, at any moment — not only at task boundaries.
- Goal: reversibility. Unmarking restores an entry to the view; the transcript is never
  written by this layer.
- Goal: hard guards against malformed provider requests and against cutting what the
  model structurally needs.
- Goal: the model knows what is projected, via a compact request-only line, so gaps in
  its own history do not confuse it.
- Non-goal: editing or rewriting the transcript (core product decision).
- Non-goal: folding marks into compaction summaries (the `beforeCompact` curation
  voice, track B) — separate increment, kept separate on purpose.
- Non-goal: a page UI for people to see or steer marks. The transcript page stays the
  audit view; a badge is a future increment.
- Anti-goal: hiding content from the person; projection as amnesia (recall must keep
  working after any projection).

## Mechanics, read from the runtime source

- The seam: `beforeRequest` (`pi-durable/dist/harness/generation.js:143-148`) is the
  only hook that replaces the message list of one request, and the replacement lives
  through all its attempts and recoveries. Hooks chain: each later hook receives the
  already-replaced list.
- The list is `view.messages` (`pi-durable/dist/harness/context.js:144`), built from
  the active entries. Entries carry ids, and search/read already hand those ids to the
  model, so marks key on entry id; no new addressing mechanism is needed.
- Message shapes (`pi-ai/dist/types.d.ts`): `UserMessage`, `AssistantMessage`
  (content: text / thinking / toolCall), `ToolResultMessage` (carries `toolCallId`).
- Invariants the guards protect, all read from source rather than assumed:
  - `generation.js:68-74`: the model owes an answer only to a context ending in a user
    message or tool results; otherwise the run fails with "nothing to answer".
  - an `AssistantMessage` toolCall must keep its matching `ToolResultMessage`, or go
    with it.
  - `context.js:186-198`: one system message (the sections baseline) leads the list;
    projection never touches it.
- Guard rules (hard):
  - never project: the head marker entry (the previous summary), the handoff/reset note
    (the first message of the current context), the current turn (the last user message
    and everything after it), the system message, and any range that would leave an
    open tool pair at a cut edge.
  - drop in whole turns. A range that would break pairing is refused whole, with a
    model-visible diagnostic; it is never partially applied.
- Marks store: worker-facet memory, `Map<ConversationId, Set<EntryId>>`, with the
  marking tool and the hook in the same facet (closure over the map). It does not
  survive a Pi restart: marks are lost and projection fails open (everything visible
  again). A durable per-conversation thing was considered and deferred; see debatable
  decision 3.
- Visibility line: a prompt section rendered only while the projection is non-empty,
  listing projected ranges compactly ("N entries out of the request; recall still sees
  them"). Sections are request-only system messages, so the line never pollutes the
  transcript; it changes only when the projection set changes.
- Cache: substitution invalidates the prefix cache from the first dropped message —
  the same cost class as any compaction cut. Accepted.
- Interaction with compaction: `selectCut` works on the full log, so marked entries
  below a later cut fall out of context anyway; marks above the cut stay projected.
  Mark ids that no longer exist in the view are filtered by the hook (stale after a
  compaction).

## Debatable decisions (the skeptic's list)

1. **Marks key on entry id only.** The model addresses marks with ids from
   search/read. Alternative: semantic ranges the model names ("everything before the
   decision about X"), which still resolves to ids; or content hashes, which are
   fragile. Trade: precision now against a search/read hop before marking.
2. **Guard strictness: refuse malformed ranges whole** rather than drop best-effort
   with a diagnostic. A malformed request fails the run anyway; partial application
   would hide the bug. Trade: the model retries vs. a silently degraded projection.
3. **Fail open on restart** (marks lost, everything visible again) instead of
   persisting marks in a durable thing. The projection is an attention optimization,
   not a correctness mechanism; losing it degrades gracefully. Counter-case the
   skeptic may raise: the model expected old content gone and sees it return; the
   visibility line disappears with the marks, so the model sees a full context again,
   consistently.
4. **The visibility line goes to the model.** It orients the model about gaps, but
   costs prompt tokens and a cache miss on change. Alternative: no line (gaps silently)
   or a diagnostic only at mark time (orientation lost later).
5. **"Current turn" = last user message and everything after.** Alternative: last
   assistant message only. Cutting into in-flight tool results is dangerous; the wider
   guard is the safe one.
6. **Only the agent's own tool marks, in its own conversation;** a person grants or
   revokes via the kind's switch, as with the prune tool. No cross-agent or person
   marking in this increment.
7. **Entry-level granularity, not message-level.** One entry may carry several
   messages (edits, replacements); a mark drops all of them. Message-level marks are
   finer but search/read ids are entry-level.
8. **Projection complements prune, never replaces it.** Projection has no continuity
   note; prune carries one. Both live behind their own switches.

## Constraints

- Plugin-only change in `e4779.context-control`; `@earendil-works/p4` stays a peer
  dependency; no core (p4) changes.
- `beforeRequest` substitution is the only seam; hooks are read-only; facet memory is
  per session worker.
- Build and test against the installed release (p4 1.10.0 plus unreleased drift), not
  against published npm.
- Public-repository rules of the repo apply to every committed file and commit.

## Approaches considered

- **A (chosen).** Projection: marks by entry id in facet memory, `beforeRequest`
  substitution with hard guards, request-only visibility line, fail open.
- **B.** `beforeCompact` curation voice: marks folded into the compaction summary. No
  early curation; deferred as its own increment.
- **C.** Upstream core change: agent-reachable compaction or editable transcript.
  Cleanest product-wise; a philosophy change; out of plugin scope.
- Rejected: handoff-only curation (all-or-nothing; that is the prune track); filtering
  without marks (the model cannot address what to filter).

## Left to the builder

- Kind and tool ids, switch naming, section key.
- Guard implementation and stale-id filtering.
- Tests: unit tests for the projection function including malformed ranges; harness
  tests for mark → project → unmark, with observation of substituted messages indirect
  (testHarness has no direct reader of them).
- README section describing marks, projection, guards and fail-open behavior.

## Future increments (named, not in this change)

- Durable marks store if restart loss proves harmful.
- Page badge showing the projection state to people.
- Folding marks into compaction summaries (track B).