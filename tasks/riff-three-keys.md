---
status: in-progress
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

- [ ] While a run is on, riff sets raw mode on the input, resumes it, and
      reads it with one listener of its own.
- [ ] A write that is only Esc (`\x1b`) stops the run: `unanswered:
      aborted` is said, and the prompt returns.
- [ ] A write that is only Ctrl-C (`\x03`) stops the run and ends the
      session with exit code 130. A write that is only Ctrl-D (`\x04`)
      stops the run and ends it with 0.
- [ ] Any other write during a run reaches no editor and no model: text,
      Enter, an arrow, an Alt-combo, a paste. The next prompt is empty.
- [ ] When the run is over, whatever its end, the listener is gone, the
      input is paused and raw mode is off. The next read of the reader
      works as before.
- [ ] A run that a start resumes has the same keys.
- [ ] Ctrl-C at the prompt ends the session with 130. Ctrl-D on an empty
      prompt ends it with 0; with text in the editor it deletes forward,
      as before.
- [ ] On every way out of the process with riff's raw mode on, the exit
      hook and a fatal signal, raw mode is put back before the process
      ends, with the reader's resets.
- [ ] The help line and the README say the three keys. The help of a pipe
      keeps its words.
- [ ] A pipe and a one-shot keep what they had: the same commands, the
      same output, the same exit codes.
- [ ] A SIGINT from outside keeps its meaning on a terminal: it stops the
      run; with none on, the shell asks again.
- [ ] Checked on a pty, without tmux, against the stub server of the e2e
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

## Known limits

- Keys typed during a run vanish in silence: raw mode does not echo.
- An escape sequence torn between two reads reads as Esc. A local pty,
  tmux and SSH deliver a sequence in one write; a serial line may not.
- In the moments the terminal is cooked (before the first read, around
  `/model`), Ctrl-C is a signal with its old meaning: nothing stops, and
  the shell asks again.
