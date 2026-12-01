# riff

A console coding agent on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable)
for a local llama.cpp server. It reads and edits files and runs commands
with the library's coding tools; its system prompt is its own preamble, every
`AGENTS.md` from `~/.pi/agent/AGENTS.md` down to the working directory's, and
the directory itself. On a real terminal it is
[pi-tui](https://www.npmjs.com/package/@earendil-works/pi-tui)'s editor over
the transcript, in the terminal's own scrollback.

## Run

Needs Node 24 or newer, or bun. From the repository root:

```sh
node apps/riff/bin/riff                  # talk
node apps/riff/bin/riff -c               # continue the newest session of this directory
node apps/riff/bin/riff -m <id> "prompt"  # one prompt, this model, the answer on stdout
node apps/riff/bin/riff "summarize src"  # one prompt, the answer on stdout
```

`/model` lists the server's models and `/model <id>` switches in the middle
of a session; `/q` quits.

The editor takes several lines: Enter sends, Alt+Enter breaks the line, and
a paste arrives as one message. It stays up while the model works: what is
typed then waits, and Enter puts it in line. The run a start resumes counts
the same way. The line between the transcript and the editor names the
model, says how much of its window the conversation holds (by the server's
own count of the last request), and counts what
waits: `gemma-4-31b-heretic 38% · 1 waiting`. Ctrl-C stops the run, or
clears the line when no run is on. Ctrl-D on an empty line quits at once,
and stops a run in flight first, so `-c` finds nothing half-done; what
waited is not run.

Without a terminal on both sides, as with a pipe or `riff | tee log`, riff
uses plain lines instead of the editor: `printf 'prompt\n/q\n' | riff`.

A continued session keeps its model. When the server no longer serves
it, as after a rename, `-m <id>` moves it, else `RIFF_MODEL` when it
names a served model; the start says so in one line. With neither, the
first prompt ends `no_model`, and `/model <id>` names another.

`riff -c "prompt"` finishes the run the last process left before it asks
the prompt. If that run ends without an answer, it exits with 1 and the
prompt is not asked.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `LLAMA_BASE_URL` | `http://127.0.0.1:8080` | the llama.cpp server, with or without `/v1` |
| `LLAMA_API_KEY` | unset | the key of a server started with `--api-key` |
| `RIFF_MODEL` | the model in memory, else the first | the model a new session starts with; where `-c` moves a session whose model the server no longer serves |
| `RIFF_DIR` | `~/.pi/riff` | where sessions live |

A server started with `--api-key` answers `401` to a request without its
key; riff then says whether `LLAMA_API_KEY` is missing or is not the
server's key.

A session is one SQLite file under `<riff dir>/sessions/`, in a directory per
working directory. One process writes a session at a time.

A model the server has given up on, and a preset started with
`--embedding` or `--rerank` (either spelling), are left out of the catalog.

A tool result is bounded by the model's window: two fifths of it in bytes,
at least 4 KB and at most the library's 50 KB. A run cannot compact a
result away, so on a small-window model an unbounded one would end the run.

When nothing of the server is in memory, a new session takes the first
model of the catalog and says so; `-m` or `RIFF_MODEL` names another.

Every dependency is pinned exactly: pi-durable changes its API and its store
format without notice, so a version moves only deliberately.
