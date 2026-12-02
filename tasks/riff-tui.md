---
status: done
blocked-by: [riff-durable-agent-skeleton.md]
---

# riff — the input and the transcript on pi-tui

## Objective

Superseded on 2026-12-01 by riff-shell.md: three reviews of an editor that
stays up while the model works ended in the operator's ruling that a shell
is enough, and the editor of pi-tui and its tests are gone from the code.

On a real terminal, riff talks through the editor of
`@earendil-works/pi-tui`: several lines in one prompt, a paste that arrives
as one message, an editor that stays up while the model works. The line
loop of Node's readline stays for a pipe. The operator's ruling of
2026-12-01: take the library pi itself is built on, and do not reinvent.

## Checklist

- [x] `@earendil-works/pi-tui` pinned at 1.7.0, as the rest.
- [x] The terminal: the transcript as text blocks, one line between it and
      the editor, the editor. In the main screen, so the scrollback stays.
- [x] Enter sends. While a run works, what is sent waits its turn, and the
      footer counts it.
- [x] Ctrl-C stops the run, or clears the line when no run is on. Ctrl-D on
      an empty line, or `/q`, quits.
- [x] The footer names the model, the fill of its window, and what waits.
- [x] A pipe keeps plain lines, with the same commands and the same output
      as before.
- [x] The terminal path is tested headless: a fake terminal takes the keys
      the way a pty sends them.
- [x] What a run shows goes through one sink for both terminals; the pipe's
      e2e suite ran unchanged as the regression.

## Context (baked)

- Why the editor has to stay up, tried on 2026-12-01: a TUI that is
  stopped while the model works loses the keys typed meanwhile. So the
  output of a run goes into the TUI as well, which is how pi does it.
- pi itself and `apps/p2` both draw pi's footer next to the editor. The
  prompt line of `RIFF_PROMPT` went for that footer.
- Node cannot strip parameter properties from types at run time: the
  classes declare their fields. Type-check alone does not catch it.

## Notes

2026-12-01. Checked in a real terminal (a pty) against the live router:

- A prompt typed on two lines with Alt+Enter reached the model as one
  message, and the model counted its two lines.
- A three-line paste arrived as one message; a twelve-line paste too: the
  editor folds it into a marker and sends it whole.
- Typed while a run worked: a line with Enter waited and ran after it; a
  line without Enter stayed in the editor; Ctrl-C stopped the run and
  left what was typed.
- `/model` listed the models, the current one marked; Ctrl-D on the empty
  editor exited.

Tests: the line loop and the transcript's blocks are tested headless, and
seven mutations of them fail a test. The pty runs are not automated: `script`
differs between FreeBSD and Linux.

## The review, 2026-12-01

An independent review of the first commit found one critical defect and
four warnings; all fixed the same day.

- Critical: Ctrl-C could not stop a run that an earlier process left and
  the start resumed. The loop asked its own state, and a resumed run is
  not its own. Ctrl-C now asks the session, which knows every run. The
  reviewer's words: a raw-mode TUI with no way out.
- Ctrl-D during a run quit at once and cut the run. Decided: Ctrl-D quits
  at once and stops the run first, as Ctrl-C would, so `-c` finds nothing
  half-done; and the stopped run says so before the terminal is given back.
- The blank line between turns drew nothing: a text of spaces alone is
  skipped by the library. It is a spacer now.
- A latent race: a line that arrived while the footer was being read after a
  run could start a second run beside the next in line. The prompt in hand
  counts as work until the next one is taken on the same tick.
- The terminal path had no automated test: seven mutations survived. It
  has seven now, on a fake terminal; thirteen mutations of the whole fail a
  test.
- Smaller: the editor only when both stdin and stdout are a terminal; what
  a tool printed loses its escape sequences; footer reads are sequenced;
  the footer is there during a resumed run; a pipe's error line is as it was.

## The second review, 2026-12-01

A second independent review found two more critical defects of the first
commit, in the same family as the first one; all fixed the same day.

- Critical: a prompt sent while a start was resuming an interrupted run
  started beside that run. It was drawn twice, and when the resumed run
  ended it took the stop of the new run with it: nothing could stop that
  run, not Ctrl-C, not Ctrl-D. The resumed run now holds the session like a
  prompt in hand: what is sent waits and is counted. Every run goes
  through one chain, so two never go side by side, whatever asks.
- Critical: a terminal that speaks the kitty protocol (kitty, ghostty,
  WezTerm, foot, tmux 3.3 and later) reports a key as press and release.
  The release of Ctrl-C was taken for a second press: it found no run and
  wiped what was typed. A release is ignored now.
- The stop of a run is kept per run, not in one place: with two runs on,
  each takes only its own with it. On the way there a test of the loop
  caught a gap of the author's own: a key that landed between the start of
  the terminal and the hold was taken outside it, and two holds cleared
  each other. The hold is a count, and there is no await before it.
- Three mutations of the terminal path survived; the terminal's hand-back
  is asserted now, the choice of the editor is a function with a test, and
  the footer after a resumed run is covered.
- Smaller: a stop that fails is said, not dropped; every line of the
  transcript loses its escape sequences.

Tests after it: 66 in riff, 13 of them on the terminal path and the stop.
Sixteen mutations of the loop, the transcript, the terminal path and the
stop fail a test.

## The third review, 2026-12-01

A third independent review of a03fa40 found no critical defect: 1,200
randomized orders of submit, resume, close and Ctrl-C never put two runs
in flight, lost or doubled a line, or hung; the same in a real pty. It
passed the card, with four warnings; all closed right after.

- The footer counted a queued line one too many for the whole run of that
  line: it was read when a run ended, before the next line left the
  queue. It is read when that line starts, and counts nothing after a
  close.
- The line that breaks a prompt was not Alt+Enter on a terminal that speaks
  the kitty protocol (kitty, ghostty, WezTerm, foot, tmux 3.3 and later):
  the editor ignored the sequence, and the two halves came to the model
  joined. Alt+Enter is bound as a line break itself.
- The lines about tools had lost their dim style on the way; they have it
  back.
- "A stop that fails is said" had no test; it has one, and so does the
  stop of two runs with one Ctrl-C.

Tests after the three reviews: 72 in riff; 16 of them on the terminal path
(12) and the stop (4).

## The fourth review, 2026-12-01

A fourth independent review passed 46cb3c8: no critical defect. The four
follow-ups hold at file:line, in a 150-seed random run of the footer's
count and in a real pty. It left two gaps in the tests, closed at once:

- The regression test of the first review watched a window that had
  moved: the footer is read once more at a line's start, so the read
  after a run ended is the third, not the second. With the old number the
  race could come back and the test stayed green.
- The footer read at a close had no test: the count was checked only after
  the run had ended, which reads the footer anyway.

Also gone: a flag of the fake terminal that nothing read. The key
sequences of the kitty protocol are recognized whatever the protocol's
state, so the tests emulate no state and say so.
