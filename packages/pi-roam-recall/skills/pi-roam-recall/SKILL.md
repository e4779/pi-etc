---
name: pi-roam-recall
description: Cross-session recall over Pi Roam transcripts — read-only FTS5 search over server/search.sqlite, full-entry expand, session catalog — via the pi-roam-recall CLI. Use only when a person explicitly asks to search other Pi Roam sessions; for durable memory use kb_* and continuity, for the current conversation use pi__context__tools__search.
---

# pi-roam-recall — cross-session recall (escape hatch)

## Boundary — read first

This is a local escape hatch, not a sanctioned door. `server/search.sqlite`
is the `pi.search` plugin's derived index; upstream serves it only to
people with a Read tick. This CLI reads it read-only and bypasses that
check — single-user machines only. Use it only when a person explicitly
asks to search other Pi Roam sessions. For durable conclusions use
`kb_save` / `continuity_note`; for the current conversation use
`pi__context__tools__search` / `__read`. Never use it as a default
before domain work.

The index holds committed user and assistant text only (no tool
results, thinking or summaries), and only while a session's worker is
open — a closed session's newest messages may be missing until it
opens again. The header's `messages` count is the index's, not the
transcripts'.

## Primary door: CLI, park-then-slice

Recall output is plain text. Park it in a file and work it with
`grep` / `sed` — the file is the offload.

    d=/tmp/pi-roam-recall/$PI_SESSION_ID; mkdir -p "$d"
    pi-roam-recall recall 'pi-roam-recall design' --limit 20 > "$d/r.md"
    grep -E '^\[' "$d/r.md" | head            # ranked hits: session, entry, role, ts, score
    sed -n '1,40p' "$d/r.md"                   # read a slice on demand

Default DB is `~/.local/share/pi/pis/default/server/search.sqlite`;
override with `PI_ROAM_RECALL_DB=<path>` (full path).

## recall / expand / sessions

    pi-roam-recall recall 'shell lint valve' --limit 20
    pi-roam-recall recall 'pi-roam recall' --all        # every term in one entry
    pi-roam-recall recall 'pi-roam-recall design' --phrase
    pi-roam-recall recall 'memory' --session <sid> --role user
    pi-roam-recall recall 'x' --offset 20              # page through
    pi-roam-recall expand session=<sid> entry=<n>       # full indexed text
    pi-roam-recall sessions --limit 20                 # id, counts, first/last

`expand` returns the whole indexed `text` of the entry (the index
stores it intact). Sessions are listed without names — the index has
none; open the session in the page to see its name and path.

## Query shape

Default matches any term (OR). `--phrase` = adjacency, `--all` =
every term in one entry. Terms are quoted for FTS5, so hyphens and
punctuation are literal. No `--regex`, no `--scope`, no `--branches`.

## Exit codes

- `0` — answered; an empty page prints `no matches` (that is a
  no-match answer, not an error).
- `1` — runtime error: no search index at the path, unusable schema,
  unknown session/entry.
- `2` — usage error: unknown command or flag, recall without terms,
  bad `--role` / `--limit` / `--offset`.

## Liveness

The header echoes the corpus (`sessions=`, `messages=`, `newestAt=`)
and the mode. An empty page over a stale index proves nothing about
the transcripts — say so, and narrow the query or open the session
directly.
