# pi-roam-recall Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `pi-roam-recall` CLI (recall / expand / sessions) over the read-only Pi Roam `server/search.sqlite` FTS5 index, mirroring pi-recall's door, plus a skill.

**Architecture:** TypeScript, Node shebang, `node:sqlite` `DatabaseSync` opened with `mode=ro`. One module per command; rendering is plain text. No dependencies, no index of its own, no writes.

**Tech Stack:** Node 26 (`node:sqlite`), TypeScript, bun:test.

**Spec:** `docs/superpowers/specs/2026-12-28-pi-roam-recall-design.md`

## Global Constraints

- Default DB: `~/.local/share/pi/pis/default/server/search.sqlite`; override: `PI_ROAM_RECALL_DB` (full path).
- Read-only always: open with `file:<path>?mode=ro` and `readOnly: true`.
- Exit codes: 0 answered, 1 runtime error, 2 usage error.
- No `--regex`, `--branches`, `--scope`; index has no cwd/branches/tool results.
- Not published: version `0.1.0`, no publish checklist entry.
- Tests build their own fixture DB (messages + FTS5 `message_search` with the plugin's insert/delete triggers).

## Review Focus

- A term with FTS5 special syntax (`pi-recall`, `a & b`, quotes) must be quoted, not parsed as operators — test in Task 2.
- Missing DB / DB without `message_search` must exit 1 with a clear line, never a stack trace or an empty green answer — test in Task 1.
- A query with no hits exits 0 with a header and a `no matches` line, not 1 — test in Task 2.
- `expand` for an unknown session/entry exits 1 — test in Task 3.
- Opening the live DB must not create `-wal`/`-shm` writes or a journal: read-only URI, test asserts file mtime unchanged — Task 1.

---

### Task 1: Scaffold, read-only DB open, fixture

**Files:**
- Create: `packages/pi-roam-recall/package.json`, `tsconfig.json`, `bin/pi-roam-recall`
- Create: `packages/pi-roam-recall/src/db.ts`, `tests/fixture.ts`, `tests/db.test.ts`
- Modify: root `package.json` (`typecheck` gains `-p packages/pi-roam-recall/tsconfig.json`)

**Interfaces:**
- Produces: `resolveDbPath(env: NodeJS.ProcessEnv): string`
- Produces: `openRecallDb(path: string): RecallDb` where `RecallDb = { db: DatabaseSync; close(): void }`; throws `RecallError(message: string, exitCode: 1)` when the file is missing or the schema probe fails.
- Produces: `corpusStats(db: DatabaseSync): { sessions: number; messages: number; newestAt: number | null }`
- Produces (tests): `makeFixtureDb(dir: string): string` — creates `search.sqlite` with the plugin's `messages` + `message_search` schema and three seeded rows (two sessions, one user / one assistant, one repeated term).

- [ ] **Step 1:** Write `tests/db.test.ts`: missing path throws `RecallError` exit 1; fixture opens, `corpusStats` returns `{ sessions: 2, messages: 3, newestAt: <max seeded> }`; opening does not change the fixture file's mtime.
- [ ] **Step 2:** Run `bun test packages/pi-roam-recall/tests/db.test.ts` — expect FAIL (module missing).
- [ ] **Step 3:** Implement `src/db.ts` + fixture + scaffold files; `package.json` bin `pi-roam-recall`, `pi.skills: ["./skills/pi-roam-recall"]`, version `0.1.0`.
- [ ] **Step 4:** Run the test — PASS. Run `npm run typecheck` — PASS.
- [ ] **Step 5:** Commit: `feat(pi-roam-recall): read-only index door and fixture`.

### Task 2: Query escaping + recall

**Files:**
- Create: `packages/pi-roam-recall/src/query.ts`, `src/cli/recall.ts`, `tests/recall.test.ts`

**Interfaces:**
- Consumes: `openRecallDb`, `corpusStats` (Task 1).
- Produces: `buildMatchExpr(terms: string[], mode: "or" | "all" | "phrase"): string` — every term double-quoted with embedded `"` doubled; `or` joins with ` OR `, `all` with ` AND `, `phrase` joins raw terms inside one quoted phrase.
- Produces: `runRecall(db, args: { terms: string[]; all?: boolean; phrase?: boolean; session?: string; role?: "user" | "assistant"; limit: number; offset: number }): RecallPage` — rows `{ session, conversation, entry, role, messageAt, score, snippet }` ordered by `bm25(message_search) ASC`, `LIMIT/OFFSET` applied, filters via `messages` join on rowid.
- Produces: `renderRecall(page, header): string` — header line `# pi-roam-recall recall corpus=<path> sessions=N messages=M newestAt=<iso|none> query=<terms joined>` then `[i] session=… entry=… role=… ts=<iso> score=…` + snippet, then `next offset=<n>` when a full page returned.

- [ ] **Step 1:** Tests: `buildMatchExpr(["pi-recall"], "or") === '"pi-recall"'`; phrase joins; `runRecall` on fixture finds the repeated term in both sessions ranked; `--all` excludes a row missing one term; unknown term exits-0 empty page (`hits: []`); bad role rejected by CLI layer (Task 3).
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement `query.ts` + `recall.ts` (SQL: `SELECT m.*, snippet(message_search, 0, '[', ']', '…', 8) AS snippet, bm25(message_search) AS score FROM message_search JOIN messages m ON m.rowid = message_search.rowid WHERE message_search MATCH ? [AND m.session = ?] [AND m.role = ?] ORDER BY score ASC LIMIT ? OFFSET ?`).
- [ ] **Step 4:** Run — PASS. `npm run typecheck` — PASS.
- [ ] **Step 5:** Commit: `feat(pi-roam-recall): ranked recall over the search index`.

### Task 3: expand, sessions, CLI main

**Files:**
- Create: `src/cli/expand.ts`, `src/cli/sessions.ts`, `src/cli/main.ts`
- Create: `tests/cli.test.ts` (spawns `node bin/pi-roam-recall` with `PI_ROAM_RECALL_DB` pointing at a fixture; asserts stdout shapes and exit codes)

**Interfaces:**
- Consumes: Task 1–2 modules.
- Produces: `runExpand(db, { session, entry }): { session, conversation, entry, role, messageAt, text }` — throws `RecallError` exit 1 when no row matches.
- Produces: `runSessions(db, { limit }: { limit: number }): { session, messages, firstAt, lastAt }[]` sorted by `lastAt` DESC.
- Produces: CLI `recall` / `expand session=… entry=…` / `sessions [--limit n]`, flag parsing with exit 2 on unknown flags/commands/missing values, exit 1 on runtime errors, usage text on `--help`.

- [ ] **Step 1:** Tests: expand returns full seeded text; expand unknown entry exits 1; `sessions` lists both fixture sessions newest-first; `recall` with no terms exits 2; unknown flag exits 2; `--help` exits 0.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement the three modules; `bin/pi-roam-recall` is a Node launcher importing `../src/cli/main.js` (mirror pi-recall's launcher-only bin).
- [ ] **Step 4:** Run — PASS; `npm run typecheck`, `npm test` — PASS.
- [ ] **Step 5:** Commit: `feat(pi-roam-recall): expand, sessions and the CLI`.

### Task 4: Skill + README + live smoke

**Files:**
- Create: `packages/pi-roam-recall/skills/pi-roam-recall/SKILL.md`, `packages/pi-roam-recall/README.md`
- Modify: `packages/skills/package.json` — add `"./pi-roam-recall"` to `pi.skills` (the shared skills pack) — **only if** the skill is meant to ship with the pack; otherwise register only under the package's own `pi.skills`. Default: package-local only, no shared-pack edit.

- [ ] **Step 1:** Write the skill: park-then-slice recipes mirroring pi-recall's, `PI_ROAM_RECALL_DB` override, the ACL-bypass warning and "explicit person-asked only" boundary, `incomplete`/stale note (index lags closed workers).
- [ ] **Step 2:** Run `npm run lint:skills` — PASS.
- [ ] **Step 3:** Live smoke against the real index: `PI_ROAM_RECALL_DB=~/.local/share/pi/pis/default/server/search.sqlite node packages/pi-roam-recall/bin/pi-roam-recall recall 'pi-recall' --limit 3` returns hits; `sessions --limit 3` lists sessions; record counts in the README.
- [ ] **Step 4:** Commit: `docs(pi-roam-recall): skill, README and live smoke`.
