---
status: done
blocked-by: [riff-durable-agent-skeleton.md]
---

# riff — the terminal as a shell

## Objective

On a real terminal, riff talks like a shell: the prompt on the line of the
input, naming the model and how full its window is; the model's answer
under it; and no input line while the model works. Scrolling and selection
stay with the terminal and its multiplexer. The operator's ruling of
2026-12-01, after three reviews of the editor of pi-tui: a line is enough,
and a web face is where this ends.

## Checklist

- [x] `@toiroakr/read-multiline` pinned at 0.4.3; `@earendil-works/pi-tui`
      is gone from the dependencies.
- [x] The prompt stands on the line of the input:
      `gemma-4-31b-heretic 38% > `. The sent line stays on its line, with
      the answer under it.
- [x] Enter sends. Alt+Enter or Ctrl+J breaks the line. A paste arrives as
      one message.
- [x] Prompts are remembered across sessions, in `<riff dir>/history.json`;
      the commands and the blank lines are not.
- [x] While the model works there is no input line. Ctrl-C stops the run
      and the prompt returns.
- [x] Nothing reaches the screen while the prompt is up: it would land on
      the input line.
- [x] An error the pipe survives says `error: ...` and the session goes on.
- [x] Ctrl-C at the prompt drops the line and asks again. Ctrl-D on an
      empty prompt, or `/q`, quits.
- [x] A pipe keeps what it had: the same commands, the same output, the
      same exit codes.
- [x] The terminal path is tested without a terminal: streams stand in for
      it.

## Context (baked)

- Why not the editor of pi-tui (`riff-tui.md`): four rounds of review
  went into the semantics of an input line that stays up while the model
  works, a queue, holds and a chain. The operator wanted a shell from the
  start: prompt, answer, prompt. The editor of pi-tui stays in the history
  of `apps/riff/src/tui.ts`.
- Why this library: it is 2448 lines of TypeScript with no dependencies,
  and does exactly this: reads one prompt with the prompt on the line of
  the input, several lines, a history kept in a file, undo and redo, wide
  characters. It was tried in a real terminal and without one. What it
  lacks: Tab completion (riff has two commands), a search through history,
  and Shift+Enter outside terminals that speak the kitty protocol.
- What else was tried and set aside: `node:readline` (a strict single
  line), `bare-readline` and `@cli-prompts/multiline` (less than that),
  `node:repl` (runs answers one over another), a wrapper process in the
  manner of rlwrap (right, for the web face), linenoise under WASM (a
  bridge of our own for a single-line editor).
- Two things the library does not do, so riff does: it writes nothing to
  the screen while the prompt is up, and a line typed ahead during a run
  comes back as text, without its Enter.
- The library ships no LICENSE file: `MIT` is declared in `package.json`
  and in its README only.
- Two answers of this card were replaced the same day by
  `riff-three-keys.md`: what Ctrl-C does, at the prompt and during a run,
  and what becomes of the keys typed during a run. What the operator
  ruled twice on 2026-12-02, first that they stay a draft, then that riff
  drops them: the second ruling wins.
- What was weighed on the way, and set aside: a steer and a queue of
  prompts on the terminal. A line that waits to be sent asks for a way to
  be taken back, and that is not a shell. The queue has its place on a
  pipe, where lines are sent to run unwatched (`repl` in `loop.ts`). A
  steer is pi-durable's to give (`whenBusy: "steer"`): it lands after the
  current round of tools, never inside a request, and it waits in the
  library's inbox until then.

## Known limits

- The keys typed while the model works are the terminal's own: what was
  typed comes back as one text without its Enters, and two lines arrive
  glued into one. An arrow typed ahead is read as its own key when the
  prompt returns: Up recalls the previous prompt, and Enter sends it
  again. With other keys before it, the arrow turns into letters like
  `[A`.
- The continuation lines follow the prompt's character count, not its
  display width: a model id with wide characters would leave them out of
  line (model ids are plain ASCII here).
- The model's answer reaches the terminal as it is: escape sequences in
  its text are not filtered. The lines about what a tool printed are.
- A Ctrl-D typed while the model works, on a line of its own, ends the
  session once the prompt returns, with exit code 0.
- The reader can refuse a prompt only at the call, before anything is held
  (a model id with a newline in it): the flush on a refusal has no test of
  its own.
- A fatal signal (SIGHUP, SIGTERM, SIGQUIT) at the first prompt of a new
  session leaves an empty session behind: `close()` removes a session that
  was never used, a death by signal does not, and `riff -c` then
  continues the empty one. Not a regression: a crash did the same.
- `main.ts` runs in no test with a terminal. That the shell has its own
  SIGINT listener there, and no exit of 130, was checked by reading and in
  a real terminal only.
- A Ctrl-C before the shell's listener is in place, while the catalog is
  still being read at a start, ends riff by the signal, with the terminal
  untouched: the reader has not started.

## Verification (2026-12-01, after the first review)

- `node_modules/.bin/tsc --noEmit -p apps/riff/tsconfig.json`: clean.
- `bun test apps/riff`: 71 pass, 0 fail, 219 expect calls, 5 files —
  `shell.test.ts` 18 tests, `console.test.ts` 5, `loop.test.ts` 20,
  `riff.test.ts` 12, `e2e.test.ts` 16 (the stub server only). The
  existing suites pass unedited.
- `npm run lint:skills`, `tsk check .`: clean.
- Mutations, one at a time, in a scratch copy under /tmp, full suite each:
  - `screen.hold()` removed — 1 fail: the screen holds what a settled run
    writes late, until the prompt is gone.
  - the idle branch made to exit — 1 fail: SIGINT with no run on does not
    end the session; /q does.
  - the preserve theme removed — 2 fail: the sent line stays on its line;
    a prompt of two lines reaches the model as one message.
  - the catch around `command` and `ask` removed — 2 fail: a command that
    fails says the error; a run that fails says the error.
  - `isPrompt` made true for blanks — 1 fail: a prompt is written to the
    history file and is recalled with the Up arrow in a later run.
- Fixed from the first review: the sent line stays (the reader is called
  with `theme: { submitRender: "preserve" }`); errors around `command`,
  `ask` and the prompt read are caught like the pipe's; blank lines are no
  longer remembered; the screen filter of the old editor is back for
  `say` and `note`; `sigint` says a stop that fails; the shell carries its
  own SIGINT listener and `main.ts` registers 130 before the session is
  opened; the reader's modes are reset on the way out.
- Real terminal (tmux, 80 columns by 12 rows, a stub llama.cpp server of
  the e2e kind on the loopback, a scratch riff directory): the sent line
  stays on its line with the note and the answer under it and the next
  prompt after; a two-line prompt stays with its second line aligned under
  the first; Ctrl-C during a run keeps the sent line, prints
  `^C  unanswered: aborted` and returns the prompt; Ctrl-D quits with
  exit 0. Earlier round: no input line during a run; typed ahead echoes by
  the terminal; Alt+Enter buffer aligned; a paste of three lines as one
  message; an 83-character line wraps; resizes redraw; the fill showed
  `-%` throughout (the stub streams no usable usage; the `38%` shape is
  covered by the tests).

## Verification (2026-12-02, after the second review)

The second review found the code right and two tests loose: they passed
with the shell's own SIGINT listener deleted or made inert. Fixed, and
what it warned about is in the code or in Known limits.

- `node_modules/.bin/tsc --noEmit -p apps/riff/tsconfig.json`: clean.
- `bun test apps/riff`: 75 pass, 0 fail, 5 files, three times in a row:
  `shell.test.ts` 22 tests, `console.test.ts` 5, `loop.test.ts` 20,
  `riff.test.ts` 12, `e2e.test.ts` 16. `npm run lint:skills` and
  `tsk check .`: clean.
- What changed: the tests of Ctrl-C meet the shell's own listener, and
  count it; `main.ts` registers the exit of 130 only for a pipe and a
  one-shot, before the session is opened, so there is no hand-over; a
  fatal signal (SIGHUP, SIGQUIT, SIGTERM) puts the reader's modes back and
  is raised again; `isCommand` in `loop.ts` says what a command is, for
  both paths; the README tells what typed-ahead keys become.
- Mutations, one at a time, in a scratch copy, each caught by a test: the
  shell's SIGINT listener not installed; inert; made to exit with 130;
  the exit hook never registered; no listener for the fatal signals; the
  resets never written; the fatal signal not raised again; its handler
  left in place after it ran; the fatal listeners not removed at the end;
  a prompt that starts like a command forgotten.
- Real terminal, on a private tmux socket (`-L`), a stub llama.cpp server
  on the loopback, a scratch riff directory: the sent line stays with the
  answer and the next prompt after; Ctrl-C during a run prints
  `^C  unanswered: aborted` and returns the prompt; Ctrl-C at the prompt
  drops the draft and the process lives; SIGTERM with the prompt up
  writes the reader's resets, then the process ends with 143; the history
  file holds the two prompts and no command.
- A note on harnesses: a non-interactive zsh around riff, without
  `exec`, ends by its own SIGINT once riff ends, and runs nothing after
  it; sh and bash wait and run on. The wrapper of this machine hands the
  process over with `exec`, and an interactive shell gives riff a process
  group of its own: there Ctrl-C is riff's alone.

## Verification (2026-12-02, after the third review)

The third review ran without a terminal (tmux was forbidden to it; a pty
through `script(1)` instead) and found the code right and three sentences
wrong. The sentences are changed, and the two tests it wanted are in.

- `bun test apps/riff`: 76 pass, 0 fail: `shell.test.ts` 22,
  `console.test.ts` 5, `loop.test.ts` 21, `riff.test.ts` 12,
  `e2e.test.ts` 16; three times in a row. The typecheck,
  `npm run lint:skills` and `tsk check .`: clean.
- The test of a fatal signal sees the order now: the mocked raise
  remembers what the terminal held, and the resets must be there before
  it. Each of the three signals is raised again as itself.
- `/quit` is typed on both paths: it closes there, and is not remembered.
- Mutations that survived the third review, each caught now: the raise
  before the resets; every signal raised again as SIGTERM; `/quit` made
  no command.
- What the review saw and the texts say now: an arrow typed ahead recalls
  the previous prompt; a Ctrl-D typed ahead ends the session only on a
  line of its own; the zsh of a harness without `exec`.
- Of the first round, not said before: `loop.test.ts` changed in one
  place. The test of a close during a run waits for the run to be in
  flight before it releases it, because `step()` now awaits `command()`
  a tick later. No coverage was removed.
- The reviewer's own runs, on a pty under node and under bun: SIGTERM
  ended riff with 143, SIGHUP with 129, SIGQUIT with 131; after the
  prompt the terminal got the reader's reset, then riff's, and nothing
  more.
