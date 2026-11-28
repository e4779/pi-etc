# pi-recall

Cross-session memory for pi, read from the shell: ranked search over
past session transcripts, the full text of any entry, the skeleton of
a session. Plain text out, so the output can be parked in a file and
sliced with `grep` and `sed`.

## Install

An entry in the `packages` list of the agent's `settings.json`:

```json
"npm:@e4779/pi-recall@0.5.1"
```

The package carries the `pi-recall` CLI (it runs under bun), an
extension that registers the same calls as tools, and a skill.

## Use

The skill text, `skills/pi-recall/SKILL.md`, is the usage guide.

```sh
pi-recall recall 'shell lint valve' --scope global --limit 20
pi-recall expand id=<8-hex id from a hit>
pi-recall outline session=<sid> role=user
pi-recall sessions --scope global
```

`recall` navigates, `expand` reads. Exit codes:

- `0` — answered; a `partial coverage` line on stderr means whole session files were skipped.
- `1` — an error or a query that could not run: no session file matches the id, an invalid regex.
- `2` — a usage error: an unknown command or flag, a flag the command does not support, recall without terms, a bad `--scope`.

Not for anything the repository or its git history already answers.
