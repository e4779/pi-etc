---
name: pi-recall
description: Cross-session memory over raw pi session transcripts — BM25-ranked recall, full-entry expand, session catalog — via the pi-recall CLI (park output to a file, then grep/slice — no context guard needed). Use before domain work on a known topic (past decisions, prior failures, "did we already try X", what other sessions concluded). Never for facts derivable from the repo or git history — read those directly.
---

# pi-recall — cross-session memory

## Primary door: CLI, park-then-slice

Recall output is plain text. Park it in a file and work it with ordinary
shell reflexes — grep to navigate, sed/head to read slices. The file is the
offload; no context guard, no digest discipline. Re-grep when the question
changes; the bytes stay on disk.

Park in one directory per session. Fixed names such as `/tmp/r.md` were
shared by every concurrent session on the machine, so one session's recall
overwrote another's. Every bash call is a fresh shell, so each block below
sets `d` again. pi passes `PI_SESSION_ID` to bash (on by default in 1.5): it
is stable for the whole session and differs per session and subagent, so the
directory below is one per session and needs no path copying between calls.

    d=/tmp/pi-recall/$PI_SESSION_ID; mkdir -p "$d"   # first line of every block that parks files
    pi-recall recall 'pi-durable chord WP8' --scope global --limit 20 > "$d/r.md"
    grep -E '^\[' "$d/r.md" | head            # ranked hits: id=, score, snippet
    sed -n '12,40p' "$d/r.md"                 # read any slice on demand, from any later call too
    pi-recall outline session=<sid> | head -30    # foreign session skeleton (0.3.0+)
    pi-recall outline session=<sid> role=user     # the jq select(role==user) idiom, encoded

Where `PI_SESSION_ID` is empty (the exposeSessionEnvironment option is off),
fall back to `d=$(mktemp -d)` per block and never read a parked file from a
later call.

## Two-step idiom: recall navigates, expand reads

    d=/tmp/pi-recall/$PI_SESSION_ID; mkdir -p "$d"
    pi-recall recall 'contour guard vitest' --scope global --limit 5 > "$d/r.md"
    grep -E '^\[' "$d/r.md" | head             # pick a hit; the next call opens with the same first line
    pi-recall expand id=<8-hex id from a hit> > "$d/e.md"
    wc -c "$d/e.md"; sed -n '1,60p' "$d/e.md"  # long entries — read in chunks

expand is the sanctioned full read (lossless; long texts page via the
textOffset hint it prints). Never grep session JSONL by hand.

## Recipe 1 — topic dig before domain work

    d=/tmp/pi-recall/$PI_SESSION_ID; mkdir -p "$d"
    pi-recall recall 'shell-lab fabric-exec выкорчёвывание' --scope global --limit 20 > "$d/r.md"
    grep -E '^\[' "$d/r.md" | head            # pick hits by score + snippet
    pi-recall expand id=<hex> > "$d/e.md"     # full entries for the chosen ones

## Recipe 1b — open a foreign session by id (the "look at session X" case)

    d=/tmp/pi-recall/$PI_SESSION_ID; mkdir -p "$d"
    pi-recall outline session=<sid> | head -30     # ordered skeleton: index/type/role/tool/preview
    pi-recall outline session=<sid> role=user      # only user rows — the jq select idiom, encoded
    pi-recall expand session=<sid> idx=<picked indices> > "$d/e.md"   # full entries at the picked points

## Recipe 2 — read a known long entry in chunks

    d=/tmp/pi-recall/$PI_SESSION_ID; mkdir -p "$d"
    pi-recall expand session=<path|sid> idx=146 maxChars=20000 > "$d/e.md"
    wc -c "$d/e.md"                           # total size, then slice:
    sed -n '1,80p' "$d/e.md"                  # head, continue with next ranges

## Other doors

The package also registers four tools — `memory_recall`, `memory_expand`,
`memory_sessions`, `memory_outline` — with the same behavior. Whether a
session sees them is the machine's setting (a `defaultTools` minus-list
hides them); the CLI above works everywhere and parks hits in a file
instead of flowing into context.
- Structural questions (role filter, session discovery) →
  `pi-recall outline session=<sid> role=user` — a deterministic view
  that ranked search does not provide.
- Multi-machine: the engine's portable sources / fs adapters index other
  machines' archives. A store sync script is machine setup, not part of
  this package: rsync the session stores by hand.

## Subagent runs and forks

`--scope global|project` searches top-level session files only. `--scope
session:<sid>` does reach a nested run: the CLI resolves the id to its file
first. Subagent runs (`<session dir>/<parent session>/<agent
uuid>/run-N/session.jsonl`) and forks (`<parent session>/forks/…`) sit one
level deeper. What works:

- `outline` and `expand session=<sid>` find them by session id.
- `recall --scope session:<sid|path>` searches one of them.
- To search all of them, register the sessions directory as an fs source in
  `fabric.json` and query it with `--source`:

      {"memory": {"sources": [{"id": "nested", "kind": "fs",
                               "root": "/home/<you>/.pi/agent/sessions"}]}}

      d=/tmp/pi-recall/$PI_SESSION_ID; mkdir -p "$d"
      pi-recall recall <terms> --source nested --limit 20 > "$d/r.md"
      pi-recall expand session=<sid from a hit> idx=<idx from the hit> > "$d/e.md"

  Costs: that path has no index cache, so every call reads the listed files
  again; it also lists hidden `.fabric/` sessions and
  `subagent-artifacts/*_transcript.jsonl`, and it repeats the top-level
  sessions. `expand <id>` does not resolve source hits — use `session=<sid>
  idx=<n>`.

## Scope intuition

- global — default for recall; run it before domain work on a known topic.
- project — sessions stored for this exact directory (a subdirectory is a
  different project).
- session — the newest session file for this exact directory, not this
  session's own lineage (`sessions` default); `session:<sid|path>` names one.
- `--branches all` — also abandoned off-lineage tree siblings.

The first line of a recall echoes what was searched: `scope=<scope>` at the
end of the header.

## Query shape and paging

Default matches any term (OR); `--phrase` = adjacency, `--regex` = pattern,
`--all` = every term in one entry. A term with a single leading dash is a
term (`ls -la`), except a lone `-h`: that is the help flag — write `-- -h`
to search for it. A term that starts with `--` is a flag to the parser — end
the flags first: `pi-recall recall -- git commit --amend`. Cold sessions cannot
prove adjacency —
probe a cold session with one rare literal term first. Page with
`--limit`/`--offset` (the output names the next offset).

`--regex` is bounded: it scans hot entry text, then cold vocabularies, and
stops at a fixed number of terms and bytes within a short time budget — on a
large store that is a fraction of the corpus, and the partial-coverage line
says so. Prefer literal or phrase mode unless a pattern is really needed.

## Exit codes and stderr

    0  answered. stderr may carry one diagnostic line:
       `pi-recall: partial coverage: <reasons>` — whole session files were
       skipped (max_sync_source_bytes, source_unavailable,
       source_changed_during_index, …) or a cap stopped a --regex query
       (regex_max_haystack_bytes, regex_max_haystack_terms): the page may be
       missing matches. Entry truncation (max_entry_chars in the header
       `reasons=`) is routine and stays silent.
       `pi-recall: <path>: fabric.json ignored, defaults in effect (…)` —
       a fabric.json exists but is not usable JSON; its settings were NOT
       applied this call.
    1  error or a query that could not run: `no session file matches <id>`,
       `no sessions directory at <path>`, `recall failed (invalid_regex)`,
       `recall failed (regex_timeout)`, or an unknown flag for outline.
    2  usage error: unknown command or flag, a flag the command does not
       support, `--scope` outside session | project | global | session:<target>,
       recall without terms, a flag without a valid value.

## Liveness and trust

The current session indexes on the fly. The index is a disposable cache;
session JSONL is truth — stale or corrupt index state is refused and rebuilt,
never silently served. `expand <id>` looks the entry up by its id in the
session as it is now, so it keeps working while the session is appended to;
a session that no longer carries that entry is refused. Read the coverage
header line: stale/incomplete counts or listed reasons mean an empty page is
NOT a no-match proof — narrow the query, or browse `pi-recall sessions
--scope global` by cwd/mtime and expand the picked session directly.

## Boundaries

Not for anything derivable from code or git — read the repo instead. Not for
one-off dialog details: recall is for durable cross-session decisions and
failures, not chit-chat retrieval.
