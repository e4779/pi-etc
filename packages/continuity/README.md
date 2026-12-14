# @e4779/pi-continuity

A pi extension: a self-improving journal of behavioral notes that rides into
every system prompt, with a refine loop that keeps them honest.

Continuity is the identity/behavior layer of a pi setup:

- **continuity** (this package) — distilled *behavioral* lessons ("how the agent
  works": discipline, tool pitfalls, verification habits). Injected into the
  system prompt each turn, importance-ordered and token-budgeted.
- **topic memory** — a *knowledge* base ("what is true"), queried on demand.
- **pi-recall** — cross-session transcript search.

The three are deliberately separate: continuity pushes short rules, the others
pull knowledge. They do not duplicate each other.

## How it works

- An append-only journal of notes (one immutable, content-addressed JSON note
  per transition; ADR-style supersession, never in-place edits). State is derived
  by folding the journal, so torn tails are impossible and the store is rail-safe
  (rsync/git/syncthing).
- `before_agent_start` injects active notes into the system prompt, importance-
  ordered, capped per kind and by a total token budget. Emission order is
  cache-stable (sorted by `(createdAt, id)`), so the prompt prefix stays
  prompt-cacheable.
- A refine loop (`/refine`, or opt-in auto) reads the recent trajectory, proposes
  evidence-backed deltas, and journals them. Notes earn their tokens: injection
  and confirm counters drive a two-sided decay — unconfirmed notes lose
  importance, re-confirmed ones are bumped.
- Every mutation is journaled; nothing happens outside the audit trail. `revert`
  undoes the last mutation of an item.

## Tools

- `continuity_read` — status / list / read / search / history / audit / stats.
  Read-only.
- `continuity_write` — mutate (structured deltas) / revert. Write-risk; journaled.
- `continuity_certify` — runs each active item's `evidenceCmds` fail-closed.
  **Executes shell commands stored in the journal, so it is disabled by default**
  (`certify.enabled: false`). Enable only if you trust the journal.

## Commands

```
/refine [lookback] [instructions]
```

Trajectory evidence -> LLM proposer -> journaled deltas. `/refine 50` reviews the
last 50 turns. Free text after the number focuses the proposer.

## Config

`~/.pi/agent/continuity/config.json` (all optional):

```json
{
  "autoRefine": { "enabled": false, "everyTurns": 50 },
  "decayAfterInjections": 20,
  "vccEvidence": false,
  "certify": { "timeoutMs": 10000, "enabled": false },
  "store": { "dir": "~/.pi/agent/continuity" }
}
```

`store.dir` overrides where the journal lives (keep it outside a public repo if
the notes are private). `vccEvidence: true` feeds the refine proposer a bounded
`vcc_recall` section when pi-vcc is present; it degrades gracefully when absent.

## Scopes

`project` (per working directory, default) and `global` (cross-project). Global
items inject into every project.

## Known gaps

- Decay lowers importance but never retires a note; items sink to a fixed point
  and stay active. A prune/deactivate policy is intentionally not implemented.
- `move` is delete-then-create in two transactions; a crash in between is
  recoverable with `revert`.

## License

ISC