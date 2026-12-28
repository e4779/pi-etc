# pi-roam-recall

Cross-session recall over Pi Roam transcripts, read-only over the
`pi.search` index (`server/search.sqlite`, FTS5): ranked `recall`,
lossless `expand`, and a `sessions` catalog. The Pi Roam sibling of
[pi-recall](../pi-recall/README.md), which searches pi-agent JSONL.

## Status

Not published to npm. It reads a derived index upstream serves only
to people with a Read tick, bypassing that check by design — a
single-user-machine escape hatch, kept as a public-instrument-shaped
package until its use proves itself. Use it only when a person
explicitly asks to search other Pi Roam sessions; for durable memory
use `kb_*` / continuity, for the current conversation use
`pi__context__tools__search`.

## Install (local)

    npm install          # workspace install from the pi-etc root
    bun packages/pi-roam-recall/bin/pi-roam-recall --help

An entry in the agent's `settings.json` for the skill:

```json
"npm:@e4779/pi-roam-recall@0.1.0"
```

## Use

The skill text, `skills/pi-roam-recall/SKILL.md`, is the usage guide.

```sh
pi-roam-recall recall 'shell lint valve' --limit 20
pi-roam-recall expand session=<sid> entry=<n>
pi-roam-recall sessions --limit 20
```

Default DB: `~/.local/share/pi/pis/default/server/search.sqlite`
(override with `PI_ROAM_RECALL_DB`). Exit codes: `0` answered (an
empty page prints `no matches`), `1` runtime error, `2` usage error.

## What it does not do

No `--regex`, `--branches`, `--scope`: the index has no cwd, no
branches, no tool results and no thinking text — committed user and
assistant text only, indexed while a session's worker is open.
Sessions are listed without names; the index carries none.
