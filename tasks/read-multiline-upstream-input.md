---
status: in-progress
---

# read-multiline upstream — read keys, not chunks

## Objective

A pull request to `toiroakr/read-multiline`: its reader handles several
keys that come in one read, and one sequence that a read cuts in two, in
its own raw mode. Found on the way to `riff-shell.md`, but it is the
library's own defect, so it is a track of its own: nothing in riff waits
for the merge.

## Checklist

- [x] The fork (`e4779/read-multiline`) is cloned at
      `~/projects/read-multiline`, `upstream` is set.
- [x] A branch from `upstream/main`: tests that fail on main for the five
      cases below, the fix, a changeset (patch). Every check of the CI
      passes locally. The first review confirmed both; its own finding was
      in the tests, see the next item.
- [x] The skeptic's review is passed: mutations are caught, and what
      follows a submit inside one read is kept for the next read. On the
      fourth review; see Notes.
- [ ] The operator reads the text of the PR before it is sent.
- [ ] The PR is open upstream.
- [ ] A release carries it: the pin of `apps/riff` moves, and the
      typed-ahead sentences of the README and the tests are read again.

## Context (baked)

- The rule at fault: `onData` hands a whole `data` chunk to
  `processInput` as one sequence. Not found in the key map, it inserts
  only the characters of code 32 and up: Enter, Backspace and ESC are
  dropped. Between reads only a lone ESC is buffered.
- Measured on `upstream/main` at `3665003` with streams, 2026-12-02:

  | One read holds | Expected | Came out |
  |---|---|---|
  | text and Enter | submitted | not submitted |
  | text, Backspace, Enter | `a` | `ab` |
  | three pasted lines, no bracketed paste | `one\ntwo\nthree` | `onetwothree` |
  | an arrow, cut in two by the read | `yx` | `x[Ay` |
  | a CJK character, cut in two by the read | `あ` | garbage |

- Not a defect of that rule, though it looks like one: a Tab is not
  inserted, alone or in company. It is in no key map and under code 32.
- The design, from the review of 2026-12-02 (a cut of each chunk with no
  state failed its own first test: the line after the first Enter was
  lost and wrote over the first read's output): a streaming tokenizer by
  the grammar of the terminal (the markers of a paste first, then CSI,
  SS3, ESC with one character, one character), a `StringDecoder` for
  UTF-8, a stop after every key once the read is over, and the rest kept
  for the next read on the same stream. About 55 lines in `src/input.ts`
  and `src/index.ts`.
- What stays as it is: `\r` submits and `\n` is Ctrl+J (a decision of
  March, `02d8f95`), the public API, zero dependencies.
- How the project takes PRs: one author, no CONTRIBUTING.md; the rules
  are its CI (typecheck, lint, format, knip, build, publint, tests) and a
  pre-commit hook that formats and sorts imports. Conventional Commits,
  small commits, branches `fix/...`. The PRs from outside came in April
  and May 2026: five, from two people, all merged. No human issue is
  open. Read it again before the PR is written:
  `gh pr list -R toiroakr/read-multiline --state merged`.
- Every PR gets a preview build:
  `npm i https://pkg.pr.new/@toiroakr/read-multiline@<number>`.

## Notes

2026-12-02, four reviews with fresh eyes, each after a round of fixes:

- The first found no defect in the fix, and failed the branch on its
  tests: two that lied, and two rules of the grammar without a test. All
  fixed.
- The second found two defects, both reproduced. The ESC grammar ran
  inside a bracketed paste, so an unterminated reply, or a lone ESC before
  the end marker, left the reader in paste mode for good. The key map was
  a plain object, so a word such as `valueOf` was looked up on
  `Object.prototype`. Now a string reply is one token, dropped whole;
  inside a paste the tokenizer knows the markers only; the key map has no
  prototype.
- The third found the rule of the deadline breaking on two torn
  sequences in one chunk, and lines to delete.
- The fourth passed: no CRITICAL, 23 mutations caught, 446 tests. Two
  tests said more than they checked; both are corrected, and each guard
  is caught by its test.

The branch is at `b21ff05`, not pushed. 56 tests are new, and 40 of them
fail on `3665003`. Checked on a pty by the reviews, 8 of 8, and by the
parent, 8 of 8. The texts of the issue and of the pull request are
written and wait for the operator's reading.

## Known limits

- This gives riff no type-ahead that submits by itself, and riff wants
  none: since `riff-three-keys.md` riff holds the keyboard during a run
  and drops what is typed (the operator's ruling of 2026-12-02). While
  that card is open, the limit of `riff-shell.md` stands: the lines typed
  during a run come back as one text.
