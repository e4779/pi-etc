---
status: pending
blocked-by: [riff-durable-agent-skeleton.md]
---

# riff — what the skeleton left

## Objective

Four items that an independent review of the skeleton left as nits or
follow-ups. None of them blocks using riff.

## Checklist

- [ ] Thinking levels. riff does not read whether a model reasons, so a
      thinking model's reasoning is dropped and no level can be chosen.
      Upstream reads it from a loaded model's chat template
      (`extensions/llama/provider.ts`, MIT).
- [ ] Two processes on one session. pi-durable has no cross-process lock;
      a second `riff -c` on a live session kills the first. Decide: a lock
      file, or the README's one-line warning is enough.
- [ ] Ctrl-C in the window between creating a session file and its first
      commit exits with 130 and leaves the empty file, which `-c` then
      continues.
- [ ] Tests for two cleanups in `session.ts`: a file whose harness fails
      to open is removed, and `close()` closes the harness when the
      transcript cannot be read.

## Context (baked)

- Origin: the three review passes on the skeleton, 2026-11-29
  (`riff-durable-agent-skeleton.md`). The last pass passed the skeleton
  and named these four as what remains.
