---
status: done
---

# riff — three keys: Esc stops, Ctrl-C ends, Ctrl-D ends

## Objective

On a real terminal riff has three keys, and no draft while the model
works. Esc stops the run and the prompt returns. Ctrl-C ends riff. Ctrl-D
on an empty prompt ends riff. While the model works riff holds the
keyboard itself: every other key is dropped.

The operator's ruling of 2026-12-02 on the third of three designs
(`riff-shell.md`). Not the Unix convention, and chosen knowing it.

## Checklist

- [x] While a run is on, riff sets raw mode on the input, resumes it, and
      reads it with one listener of its own.
- [x] A write that is only Esc (`\x1b`) stops the run: `unanswered:
      aborted` is said, and the prompt returns.
- [x] A write that is only Ctrl-C (`\x03`) stops the run and ends the
      session with exit code 130. A write that is only Ctrl-D (`\x04`)
      stops the run and ends it with 0.
- [x] Any other write during a run reaches no editor and no model: text,
      Enter, an arrow, an Alt-combo, a paste. The next prompt is empty.
- [x] When the run is over, whatever its end, the listener is gone, the
      input is paused and raw mode is off. The next read of the reader
      works as before.
- [x] A run that a start resumes has the same keys.
- [x] Ctrl-C at the prompt ends the session with 130. Ctrl-D on an empty
      prompt ends it with 0; with text in the editor it deletes forward,
      as before.
- [x] On every way out of the process with riff's raw mode on, the exit
      hook and a fatal signal, raw mode is put back before the process
      ends, with the reader's resets.
- [x] The help line and the README say the three keys. The help of a pipe
      keeps its words.
- [x] A pipe and a one-shot keep what they had: the same commands, the
      same output, the same exit codes.
- [x] A SIGINT from outside keeps its meaning on a terminal: it stops the
      run; with none on, the shell asks again.
- [x] Checked on a pty, without tmux, against the stub server of the e2e
      kind.

## Context (baked)

- Why riff holds the keyboard. In a cooked terminal a program cannot see
  a lone Esc. The terminal can be told to make Esc a signal character
  (`stty susp '^[`); measured on a pty on 2026-12-02: then an arrow or an
  Alt-combo stops the run too, and Ctrl-Z no longer suspends. The
  operator rejected that.
- What raw mode gives. Measured on a pty, as Node sets it
  (`-icanon -echo -isig`): a lone Esc is one chunk of 1 byte, an arrow
  one chunk of 3, `Alt+x` one of 2; typed text is not echoed; Ctrl-C is
  the byte `0x03` and no signal. So a key is told by the whole chunk, and
  an arrow is no trap.
- What it costs. Keys typed during a run vanish: there is no draft. This
  replaces the ruling of the same day that they stay a draft (`b12331b`).
- The three designs. A, the Unix REPL (bash, python, gdb): the terminal
  buffers what is typed, Ctrl-C interrupts, and there is no Esc: zero
  lines, and what riff had. C, this card: the keys of pi without an
  editor. D, rlwrap and the editor of pi-tui: an input line under the
  output, edited while the model works. The man page of rlwrap: in its
  readline mode keys go to readline's buffer, Ctrl-C is passed to the
  command as SIGINT, and Esc is readline's Meta.
- Where the keys come from. The key bindings of pi: `app.interrupt` is
  `escape`; `app.clear` is `ctrl+c`, the editor first and the exit on the
  second press. riff takes one press.
- SIGINT is not the key. In raw mode the terminal makes no signal of
  Ctrl-C, at the prompt and during a run. On a terminal a SIGINT can only
  come from outside, so it keeps what it meant (`sigint` in
  `console.ts`). The reader hands Ctrl-C at the prompt back as a cancel
  (`reading[1].kind === "cancel"`).
- The exit codes are main's. `shell()` says how the session ended, and
  `main.ts` sets 130 for Ctrl-C. A pipe and a one-shot register their 130
  before the session opens, as before.
- The commands of the model never see these keys: pi-durable starts each
  in a process group of its own, on a terminal of its own.
- An exit costs one command. The session is durable, and `riff -c`
  returns to it. What was in the editor is lost with a Ctrl-C at the
  prompt.
- Baseline on `main` at `b12331b`: `tsc --noEmit` clean;
  `bun test apps/riff` 76 pass, 0 fail, 5 files.

## Verification (2026-12-02, by the worker)

Commands, from the root of the repository:

- `node_modules/.bin/tsc --noEmit -p apps/riff/tsconfig.json`: exit 0.
- `bun test apps/riff`: 85 pass, 0 fail, 5 files, three runs in a row with
  the same count. The baseline had 76; the nine new tests of the keys are
  in.
- `npm run lint:skills`: clean.
- `tsk check .`: 0 findings.
- The pre-commit hook (lint:skills, the gate on the staged files, tsk):
  passed on the commit.

Tests: the suite went from 76 to 85. New: Ctrl-C at the prompt ends the
session; Esc during a run; Ctrl-C during a run (the 130 is main's line,
pinned by reading); Ctrl-D during a run; text, Enter, an arrow, an
Alt-combo and a paste during a run reach nothing; the listener and raw
mode after the run, and the order at the start; a run that a start resumes
has the same keys; Ctrl-D with text in the editor; the exit hook; a fatal
signal while a run is on. Changed: the help line (a terminal names its
keys, a pipe keeps "Ctrl-C stops the run", pinned in console.test.ts);
Ctrl-D on an empty prompt now says `eof`. Removed: the two tests that
described what changed (the line dropped by Ctrl-C at the prompt, the
typed-ahead line kept as a draft).

Mutations, one at a time in a scratch copy, each caught by its test:

- the listener never attached: "Esc during a run stops it".
- raw mode never set: "when the run is over the listener is gone and raw
  mode is off".
- the finally removed: the same test.
- the listener left on after the run: the same test.
- the order at the start swapped: the same test (`raw:true` before
  `on:data`).
- Esc mapped to nothing: "Esc during a run stops it".
- Ctrl-C during a run mapped to stop only: "Ctrl-C during a run stops it
  and ends the session".
- the cancel at the prompt ignored: "Ctrl-C at the prompt ends the
  session".
- the exit hook not restoring raw mode: "the exit hook puts riff's raw
  mode back while a run is on".
- the fatal handler raising before the restore: "a fatal signal puts the
  reader's modes back first".

(A failed test leaks its shell into the next one, so the fatal-signal test
fails a second time as a shadow; the first name in each row is the
catcher.)

The pty check is the next section. The run of it by the worker could not
follow a Ctrl-C in a run to the exit, and read a slowness of the shell
path's requests that the run by the parent does not show.

## Verification (2026-12-02, on a pty, by the parent)

python3's `pty` module; a stub server of the e2e kind (the `stubServer` of
`src/e2e.test.ts` as a process of its own, which writes down every request
with its time); riff as `node apps/riff/bin/riff` in a scratch project with
a home and a riff directory of its own. Eighteen checks, all passed:

- The start names the three keys.
- The prompt reaches the stub as it was typed, and nothing else does.
- Keys typed during a run (text, Enter, an arrow, `Alt+x`, a paste) echo
  nothing, and the arrow and Alt stop nothing.
- Esc during a run says `unanswered: aborted`, and the prompt returns.
- The next editor is empty: an Enter there sends nothing.
- A run goes on after an arrow and Alt: the answer comes.
- Ctrl-C during a run stops it and ends riff with 130. The shell that ran
  riff finds the terminal cooked again (`stty -a`: `icanon isig iexten
  echo`).
- Ctrl-C at the prompt ends with 130; Ctrl-D at an empty prompt with 0.
- A start with `-c` resumes the run a killed process left. Esc stops it,
  the keys typed before it echo nothing, and Ctrl-C at the prompt ends
  with 130.

Every chat request reached the stub within a second of its Enter: no retry,
no delay.

Two facts of the harness, for whoever repeats it. Text and Enter go as two
writes: in one write the reader of 0.4.3 loses the Enter, which
`read-multiline-upstream-input.md` fixes, and the prompt is never sent.
The port of the stub is read from a file that must not be left over from
an earlier run.

## Verification (2026-12-02, the review)

An independent review, with fresh eyes, of the commit as the worker left
it: no CRITICAL; 19 mutations, 11 of the brief caught and 4 more that
survived; 8 of 8 checks on a real pty, on a harness of its own. What it
found was fixed the same day:

- Raw mode stayed on after a fatal signal at the prompt. The restore
  looked at riff's own raw mode only, and at the prompt the reader holds
  it. Now raw mode comes off on every way out, whoever asked for it; the
  flag that told whose it was is gone.
- Four mutations survived: the end of a resumed run not returned, the
  input not paused after a run, a failed stop not said, and that flag.
  Each has its test now.
- The test of a fatal signal during a run could pass on another shell's
  raise. It asks now that every raise has the restore before it.
- The limits below say when Ctrl-C is a signal, exactly.

After the fixes: `tsc --noEmit` clean; `bun test apps/riff` 89 pass,
0 fail (85 and 4 new), three times in a row; the five mutations caught,
each by the test meant for it; the pty check of the parent 21 of 21,
with SIGTERM at the prompt: riff ends with 143, and the shell that ran
it finds the terminal cooked.

Not tested by any suite, and said so in its name: the line of `main.ts`
that turns the end into 130. `main.ts` runs in no test with a terminal.

## Known limits

- Keys typed during a run vanish in silence: raw mode does not echo.
- An escape sequence torn between two reads reads as Esc. A local pty,
  tmux and SSH deliver a sequence in one write; a serial line may not.
- Ctrl-C is a signal, and not a key, in three places. While the session
  is being opened, before the shell listens for anything: the default
  action ends riff. Around `/model`, and in the moment before each
  prompt: the shell hears it and asks again, and nothing stops. Elsewhere
  the key is read: by riff during a run and the start, by the reader at
  the prompt.
