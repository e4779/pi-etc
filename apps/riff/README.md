# riff

A console coding agent on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable)
for a local llama.cpp server. It reads and edits files and runs commands
with the library's coding tools; its system prompt is its own preamble, every
`AGENTS.md` from `~/.pi/agent/AGENTS.md` down to the working directory's, and
the directory itself. On a real terminal it is a shell, on
[@toiroakr/read-multiline](https://www.npmjs.com/package/@toiroakr/read-multiline):
the prompt stands on the line of the input, the model's answer is printed
under it, and scrolling and selection stay with the terminal and its
multiplexer.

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

On a real terminal the prompt names the model and says how much of its
window the conversation holds (by the server's own count of the last
request; a dash until the first answer): `gemma-4-31b-heretic 38% > `.
Enter sends, and the sent line stays on its line, so the scrollback holds
the questions with the answers under them. Alt+Enter or Ctrl+J breaks the
line; a paste arrives as one message. An error thrown by a command or by a
run says `error: ...` and the session goes on; a run the model or the
server fails says `unanswered: ...`, and goes on too. Prompts are remembered in
`<riff dir>/history.json`, a thousand of them, the commands and the blank
lines left out; the Up arrow brings the last ones back, the Down arrow
goes forward again.

While the model works there is no input line at all. What is typed then is
held by the terminal and lands, once the prompt returns, as one text
without its Enters: two lines typed then come back glued into one, and the
editing keys are the terminal's own while the model works. An arrow typed
ahead is read as its own key when the prompt returns: Up recalls the
previous prompt, and Enter sends it again. With other keys before it, the
arrow turns into letters like `[A`. A Ctrl-D typed then, on a line of its
own, ends the session. While the prompt is up,
riff itself writes nothing to the screen, or it would land on the input
line. Ctrl-C at the prompt drops the line and asks again; while a run is
on it is a real signal: the run stops and the prompt returns. `/q` quits,
and so does Ctrl-D on an empty prompt; with text in the editor, Ctrl-D
deletes forward instead. When the process ends with the prompt up, on
SIGHUP, SIGTERM or SIGQUIT included, the terminal gets back what the
reader asked of it.
A run a start resumes settles before the first prompt.

Without a terminal on both sides, as with a pipe or `riff | tee log`, riff
uses plain lines instead of the shell: `printf 'prompt\n/q\n' | riff`. A
pipe keeps its line loop: the same commands, the same output, the same
exit codes. Ctrl-C stops the run in progress; with none on, it ends the
pipe, as any command, with 130.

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
| `RIFF_DIR` | `~/.pi/riff` | where sessions and the history of prompts live |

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
