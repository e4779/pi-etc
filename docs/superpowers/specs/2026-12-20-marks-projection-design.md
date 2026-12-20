# Design: marks + projection — the agent curates what its requests see

**Date:** 2026-12-20
**Status:** revised after skeptic review (2026-12-20); awaiting operator approval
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
with a continuity note; projection is incremental curation between boundaries and
inside a run.

## Goals / non-goals

- Goal: the agent removes specific entries from what its requests see, addressed by
  entry id, at any moment — including inside a running turn, where the fat is.
- Goal: reversibility. Unmarking restores an entry to the view; the transcript is never
  written by this layer.
- Goal: hard guards against malformed provider requests and against cutting what the
  model structurally needs.
- Goal: the model knows what is projected, via a request-only line, so gaps in its own
  history do not confuse it.
- Non-goal: editing or rewriting the transcript (core product decision).
- Non-goal: folding marks into compaction summaries (the `beforeCompact` curation
  voice, track B) — separate increment, kept separate on purpose.
- Non-goal: deferring threshold compaction. Projection does not defer it; see
  Mechanics. Stated so nobody promises what this layer cannot do.
- Non-goal: a page UI for people to see or steer marks. The transcript page stays the
  audit view of mark calls; a badge is a future increment.
- Anti-goal: hiding content from the person; projection as amnesia (recall must keep
  working after any projection).

## Mechanics, read from the runtime source

- The seam: `beforeRequest` (`pi-durable/dist/harness/generation.js:143-148`) is the
  only hook that replaces the message list of one request, and the replacement lives
  through all its attempts and recoveries. Hooks chain: each later hook receives the
  already-replaced list. Inside this extension the projection handler runs before the
  meter handler, so the meter reads the projected list.
- The list is `view.messages` (`context.js:144`), built from the active entries with
  tool results ordered and missing results synthesized (`orderToolResults`,
  `context.js:262-296`): the list the hook receives is already pair-complete.
- Addressing: `beforeRequest` receives only `{ messages }` — no entry ids, and
  messages cannot be matched to entries by identity (entries come back as clones).
  Marks key on entry id model-side (search/read already hand out ids); the hook
  resolves marks to messages through structural keys (role + timestamp): a cached scan
  of `api.entries()` builds the entry→message-key map, tail-cached. Stale keys —
  entries whose messages edits replaced, entries that fell out of the log — are
  ignored: fail open.
- System messages: more than one can sit in the list. `planSystemEntry`
  (`prompt.js:57-71`) appends a patched system entry on every section or tool change,
  and the provider payload treats system messages as one leading baseline. Projection
  never drops any system message; dropping one would show the model a stale section
  value or tool set.
- Cut boundaries and guards (hard):
  - never project: the head marker entry (the previous summary), the handoff/reset note
    (the first message of the current context), any system message, the last user
    message, the trailing group (the last assistant message group through the end of
    the list), and assistant messages carrying `toolsAdded`/`toolsRemoved`.
  - drop whole message groups only: {assistant with toolCalls + its toolResults},
    {assistant text-only}, {single user message}. The view is pair-complete, so
    whole-group drops keep provider well-formedness. A range that cuts mid-group or
    mid-pair is refused whole, with a model-visible diagnostic; never partially
    applied.
  - the projected list must end in a user or toolResult message. The prepare-phase tail
    check (`generation.js:68-74`) runs before hooks and sees the unprojected list, so
    it is not a guard against bad projections; the hook guarantees the tail shape
    itself.
  - inside a run: groups between the last user message and the trailing group are
    projectable — that is where the fat is (old tool results of the current run). The
    earlier rule "last user message and everything after it" was rejected: it switched
    the feature off exactly where it is needed.
- Marks store: worker-facet memory, `Map<ConversationId, Set<EntryId>>`, with the
  marking tool and the hook in the same facet (closure). It does not survive a Pi
  restart: marks are lost and projection fails open (everything visible again; the
  visibility line disappears with them, so the model sees a consistent full context).
  Marks are cleared when the conversation resets or hands off (head change detected at
  the hook): the new context starts clean.
- Visibility line: tail-appended to the request's messages by the same `beforeRequest`
  hook, like the meter line — not a prompt section (a changing section would drop the
  prompt cache; `meter.ts` already says this for the meter). Rendered only while the
  projection is non-empty; its count is taken from the messages actually projected, not
  from the mark set (some marks may be stale or refused).
- Cache: with implicit-prefix providers (OpenAI, Gemini) a drop invalidates the prefix
  from the first dropped message; with explicit `cache_control` providers (Anthropic,
  Bedrock) a conversation change can invalidate more, their breakpoints sitting on
  system/last blocks. Both cost classes are accepted: projection is attention
  curation, not a cache strategy.
- Interaction with compaction: threshold compaction is computed on the unprojected view
  (`generation.js:89-92`, before hooks), so projection does not defer it; the meter
  (real usage of the projected request) and the threshold (unprojected estimate) will
  disagree — stated, accepted. `selectCut` works on the full log: marked entries below
  a later cut fall out anyway; marks above the cut stay projected.

## Debatable decisions (the skeptic's list, revised)

1. **Structural keys (role + timestamp) resolve marks to messages**, from a cached scan
   of entries, instead of identity. Fragile under edits that replace messages (new
   timestamps make a mark stale → fail open). Alternative: snapshot message keys at
   mark time — same staleness class, more machinery. Chosen: cached scan, fail open.
2. **Guard strictness: refuse malformed ranges whole** with a diagnostic the model can
   retry; partial application hides bugs.
3. **Fail open on restart** (marks lost) instead of a durable store; the visibility
   line disappears with the marks, so the model's view stays consistent.
4. **The visibility line is tail-appended**, not a section: orientation at the cost of
   tokens; the count comes from fact, not from the mark set.
5. **Trailing-group protection**: the last assistant group through the end stays. The
   earlier "everything after the last user message" was rejected as switching the
   feature off inside a run.
6. **Only the agent's own tool marks, in its own conversation;** a person grants or
   revokes via the kind's switch, as with the prune tool.
7. **Entry-level granularity**; structural keys map an entry to all of its messages.
8. **Projection complements prune, never replaces it.** Projection has no continuity
   note; prune carries one. Both live behind their own switches.
9. **Assistant messages carrying `toolsAdded`/`toolsRemoved` are never projected**
   (tool-set signals); conservative until the folding semantics are fully mapped.

## Skeptic review resolution (2026-12-20)

- Blocker 1 (entry-id addressing does not work as written): **accepted.** The hook
  receives only messages and identity matching is impossible; the design now specifies
  structural keys plus a tail-cached scan, with fail open on staleness.
- Blocker 2 (several system messages, one was guarded): **accepted.** The guard now
  covers every system message; `planSystemEntry` confirmed to append patched system
  entries per section/tool change.
- Blocker 3 ("current turn" rule switches the feature off where it is needed):
  **accepted.** Cut boundaries moved to whole message groups with the runtime's own
  pairing; trailing-group protection replaces the old rule.
- Blocker 4 (visibility line as a section contradicts this plugin's own meter):
  **accepted.** The line is tail-appended like the meter; the Cache section now covers
  both provider families.
- Important items: all folded in — projection does not defer threshold compaction
  (stated), marks cleared on reset/handoff, visibility count from fact, hook order
  defined, `generation.js:68-74` removed as a claimed guard.
- Testability: the skeptic's optimism accepted — `results()` reads tool results after
  hooks (a direct reader of the main object), and a spy plugin installed after the one
  under test catches the full list; nine-case plan in
  `~/.cache/pi-roam-projection-skeptic/report.md`.
- Privacy: the doc states the audit truth — the persistent trace is the mark tool calls
  in the transcript; per-request projection state is not persisted; `pi.context` and
  pi-vcc recall projected entries, so the model may cite them as recall; the visibility
  line keeps "saw" and "remembered" distinct.

## Constraints

- Plugin-only change in `e4779.context-control`; `@earendil-works/p4` stays a peer
  dependency; no core (p4) changes.
- `beforeRequest` substitution is the only seam; hooks are read-only; facet memory is
  per session worker.
- Build and test against the installed release (p4 1.10.0 plus unreleased drift), not
  against published npm.
- Public-repository rules of the repo apply to every committed file and commit.

## Approaches considered

- **A (chosen).** Projection: marks by entry id in facet memory, resolved through
  structural keys; whole-group `beforeRequest` substitution with hard guards;
  tail-appended visibility line; fail open.
- **B.** `beforeCompact` curation voice: marks folded into the compaction summary. No
  early curation; deferred as its own increment.
- **C.** Upstream core change: agent-reachable compaction or editable transcript.
  Cleanest product-wise; a philosophy change; out of plugin scope.
- Rejected: handoff-only curation (all-or-nothing; that is the prune track); filtering
  without marks (the model cannot address what to filter).

## Left to the builder

- Kind and tool ids, switch naming.
- Structural-key cache and its invalidation; reset detection; the whole-group projection
  function and its refusals; the tail-appended visibility line.
- Tests: unit tests for the projection function including malformed ranges and stale
  keys; harness tests for mark → project → unmark using `results()` and a spy plugin
  installed after this one (nine-case plan in the skeptic report).
- README section describing marks, projection, guards, fail-open behavior and the
  threshold-disagreement note.

## Future increments (named, not in this change)

- Durable marks store if restart loss proves harmful.
- Page badge showing the projection state to people.
- Folding marks into compaction summaries (track B).
- Persisting per-request projection state for a full audit trail.