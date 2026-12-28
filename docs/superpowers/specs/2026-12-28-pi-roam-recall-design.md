# pi-roam-recall — design

## Intent

`pi-recall` searches pi-agent JSONL transcripts via the pi-fabric memory
engine. Pi Roam sessions live in Durable SQLite and never reach that
corpus, so agents working in Pi Roam have no cross-session recall.
`pi-roam-recall` is the same door over the index Pi Roam already keeps:
`server/search.sqlite` (FTS5, maintained by the `pi.search` plugin over
committed user and assistant text, indexed while a session's worker is
open).

It is a deliberate local escape hatch, not an upstream feature: the
index is derived data the server code serves only to people with a
Read tick. This tool reads it read-only and bypasses that check. It is
therefore a single-user-machine tool, and it is not published to npm
for now — it lives in this repo as a public-instrument-shaped package
until its use proves itself.

## Goals

- `recall <terms…>` — ranked FTS5 search (bm25) over `search.sqlite`,
  park-then-slice plain text, like pi-recall.
- `expand session=<sid> entry=<n>` — the full indexed `text` of one
  entry (the index stores it intact; no hot/cold truncation).
- `sessions` — catalog: session id, message count, first/last
  message time. The index carries no session names, locations or
  owners; the tool invents none.
- Query shape mirrors pi-recall where the index allows it: default
  OR over terms, `--all` = AND, `--phrase` = adjacency, `--session`,
  `--role user|assistant`, `--limit` / `--offset`.
- Exit codes like pi-recall: 0 answered, 1 runtime error (missing or
  unusable index, bad query, unknown session/entry), 2 usage error.
- No new dependencies: `node:sqlite` (`DatabaseSync`, read-only URI)
  under the same bun launcher pi-recall uses (verified: bun 1.4.5
  resolves `node:sqlite` and the `.js` → `.ts` imports).

## Non-goals / anti-goals

- No `--regex`, `--branches`, `--scope` project/global: the index has
  no cwd, no branches, no tool results and no thinking text.
- No write access to the index, ever. No indexing of its own.
- No pi-agent extension and no Pi Roam plugin: the door is the CLI +
  skill, so output parks in files instead of flowing into context.
- Never a default before domain work: it is an explicit, person-asked
  escape hatch. `kb_*` / continuity remain the sanctioned memory path.
- No ACL emulation: hits are returned as the index holds them. The
  header states the bypass plainly on every call.

## Approaches considered

1. **TypeScript package `packages/pi-roam-recall` + skill (chosen).**
   Mirror of pi-recall's surface, testable against a fixture
   `search.sqlite`, FTS5 syntax hidden behind the CLI flags.
2. Shell script + skill over `sqlite3` — faster to write, but leaks
   FTS5 `MATCH` syntax to the caller, untested, and harder to evolve.
3. Pi Roam plugin tool — heavyweight (apply/restart), and a tool's
   output flows into context against the park-then-slice discipline.
4. Extending pi-recall — its engine (pi-fabric) expects JSONL; a
   SQLite adapter is not this repo's to add.

## Parts

- `packages/pi-roam-recall/bin/pi-roam-recall` — Node launcher only;
  logic in `src/cli/main.ts` so typecheck covers it.
- `src/db.ts` — read-only open, schema probe (`messages` +
  `message_search`), header corpus stats.
- `src/cli/recall.ts`, `expand.ts`, `sessions.ts` — one module per
  command, plain-text rendering.
- `src/query.ts` — term/phrase escaping into FTS5 expressions.
- `skills/pi-roam-recall/SKILL.md` — usage guide, registered in
  `packages/skills/package.json` `pi.skills` and in the package's
  `pi.skills`; `PI_ROAM_RECALL_DB` env override documented.
- Tests under `tests/` with a fixture database built by the tests
  themselves (create `messages` + FTS5 virtual table with the same
  triggers the plugin uses).
- `package.json` `publishConfig` left out / version `0.1.0`; the
  root publish workflow skips anything whose version is already on
  npm — until a version is deliberately raised and published, it
  stays unpublished. Do not add it to any release checklist.

## Open calls (builder's, recorded)

- Default DB path: `~/.local/share/pi/pis/default/server/search.sqlite`,
  override with `PI_ROAM_RECALL_DB` (full path).
- bm25 sign: FTS5 returns negative scores, most relevant first; the
  header prints scores as-is, sorted ascending.
- `--offset` pages like pi-recall; `more` is signalled by printing
  the next offset when the page is full.
