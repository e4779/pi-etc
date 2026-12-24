# Design: continuity_note — writing lessons from pi-roam

Close the continuity loop in pi-roam: the memory door already PUSHES the folded
journal into the system prompt (`continuity` PromptSection), but nothing in
pi-roam can WRITE a new lesson — the journal is only fed by the legacy
pi-agent's `packages/continuity` extension (autoRefine), which is winding down.
`continuity_note` is the write half: one direct tool that appends a behavioral
lesson to the same global journal the section reads.

## Intent

The model reads the settled lessons of past sessions in its system prompt and,
when a new durable lesson crystallizes (a discipline that paid off, a pitfall,
a verified recipe), writes it with `continuity_note`. No scheduler, no refine
proposer: the model itself decides when a lesson is worth a note — the operator
called the timed grooming overengineering ("разбирать заметки по вызову — не
проблема") and autoRefine is out of scope for now.

The domain split stays: continuity notes = behavioral lessons ("how the agent
works"), kb topics = knowledge ("what is true"). The tool writes notes, not
topics; `kb_save` stays the topics door.

## What exists (no rewrite)

The vendored continuity engine in `vendor/continuity/` already carries the full
mutation layer, not only the view:

- `notes.ts`: `writeNotesDir(dir, writes, preHeadPins)` — validates the whole
  batch first, allocates seqs per host, writes canonical tmp+fsync+rename note
  files, hash-widens on collision, idempotent same-name re-delivery.
- `journal.ts`: `validateDelta`, `foldDir`, `KINDS` (`prompt | memory | skill |
  subagent`), `appendDeltas` (config-dependent path resolution).
- `counters.ts`: `recordInjections` — already wired; new notes earn injection
  counts the moment the section selects them.

The tool is a thin door over `writeNotesDir`, exactly like `kb_save` is a thin
door over the vendored pi-topic core.

## Tool surface

One direct tool, `callers: ["model"]`, `scope: "main"` (like the kb tools: the
harness refuses it in a subagent's conversation; not gated by the topics
injection switch).

`continuity_note` — write one behavioral lesson to the global journal.

| Field | Type | Default | Notes |
|---|---|---|---|
| `text` | string, required | — | The lesson, one self-contained sentence or short paragraph. Trimmed; 1..2000 chars after trim (the inject budget is 800 tokens total, so a 2000-char note is already oversized — the cap is generosity, not the target). |
| `evidence` | string, required | — | Where the lesson comes from: a quote or a precise trajectory reference. The engine REQUIRES it on create (`validateDelta`); it is what keeps notes grounded, not invented. Trimmed; 1..1000 chars. |
| `kind` | `prompt \| memory \| skill \| subagent`, optional | `memory` | The journal's component kinds (`KINDS`); `memory` is the catch-all behavioral lesson. |
| `importance` | number 0..1, optional | 0.6 | Clamped (`clamp01`); the engine's default for unset is 0.6, made explicit. |

The delta is a plain `create` (`{ op: "create", kind, content, importance, evidence }`).
No `evidenceCmds` (certify is not ported and stays disabled by design), no
`models` targeting (the section renders with `modelKey: undefined`), no
`supersedesFile` (a new note never pins a predecessor).

## Write path

- **Directory**: `path.join(storeRoot(), "continuity", "global")` — the door's
  `storeRoot()` (`PI_TOPICS_HOME` else `~/kn`), NOT the vendored `noteDir()`,
  which resolves through the pi-agent config (`~/.pi/agent/continuity/
  config.json`) and falls back to `~/.pi/agent/continuity` when that file is
  gone. The door writes the shared store directly, independent of the
  retiring pi-agent config; the pi-agent's pi-continuity still points at the
  same directory via its repointed config, so both writers land in one
  journal (atomic per-note files, host-scoped names, fork detection make the
  interleave clean — the engine's rail-safety contract).
- **Commit**: write-through git, like `kb_save`: refuse when the store has
  uncommitted changes (never clobber another writer's work-in-flight), then
  `git add` + commit with the actor `pi-roam-memory-door` in the message
  (`continuity: <slug-ish>`). Same-store commit machinery as the kb tools.
- **Answers**: text, success or error; a tool call never throws into the
  session (kb-tools discipline). Success line carries the note's id, kind and
  the store digest8, so the model sees the note landed.

## Behavior rules

- Empty/whitespace text or evidence: refusal with the reason, no write.
- Text over the cap: refusal naming the cap (not silent truncation — a
  truncated lesson is a corrupted lesson; the model rewrites it shorter).
- Bad kind / out-of-range importance: `validateDelta` refusal; importance is
  clamped before validation, a bad kind is refused.
- A gated conversation has no tool at all (`scope: "main"`), so no further
  gate inside the handler.

## The prompt line

The section's kb hint gains one sentence (the loop's other half): write new
behavioral lessons with `continuity_note`. The hint is added together with the
tool, never before it — a hint naming a missing tool would be a trap.

## Non-goals

- No `continuity_read` / `continuity_write` / `certify` port (the read side is
  the push section; the journal stays readable via kb-free git).
- No `/refine`, no autoRefine, no cadence (operator: "пока давай без него").
- No decay changes: decay fires only from the refine proposer, which does not
  exist here, so notes stay stable at their importance — accepted.
- No revert (journaled undo stays a pi-continuity surface; a wrong note is
  superseded by a corrective one, ADR-style, like the engine intends).
- No project scope: the section renders global; the tool writes global.
- No `models` targeting, no `evidenceCmds`.

## Risks / open questions

1. **Note spam.** Nothing stops the model from writing a note every turn. The
   injection budget (800 tokens, 8 per kind) bounds the prompt cost, and the
   section's importance ordering keeps the best on top; but the journal grows
   unboundedly. Accepted for v1 — the operator already grooms notes by call
   ("раз в неделю разобрать заметки — не проблема"); a cap or a
   `continuity_note` rate-limit would be premature.
2. **Two writers, one journal** (pi-agent's autoRefine still on). Safe by the
   engine's file-per-note design; but the pi-agent should eventually stop
   autoRefine to end the double feed — a separate decision, not this change.
3. **Store lock.** `writeNotesDir` locks under
   `~/.pi/agent/continuity/locks/` (machine-local, outside the store) — if the
   pi-agent tree is removed one day, the lock anchor moves to a recreated
   directory; harmless (mkdir -p), but noted.
