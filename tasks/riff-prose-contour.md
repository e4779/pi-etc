---
status: pending
blocked-by: [riff-durable-agent-skeleton.md]
---

# riff — prose contour: the model gets no tools, the shell does the work

## Objective

The second slice of riff, after `riff-durable-agent-skeleton.md`. The
model is offered zero tools. Its only way to act is an `sh` fence as the
last block of its message: a riff extension runs that fence and returns
the output to the same run. What the old tools did is reached from the
shell as ordinary commands.

## Checklist

- [ ] An `onYield` hook: the last `sh` fence of the answer runs in the
      conversation's cwd and the run continues with its output
      (`{ kind: "continue", continue }`); no fence, and the answer stands.
- [ ] Zero tools offered: the conversation's `modelTools` filter selects
      none. A tool the fence may call stays enabled with
      `callers: ["tools"]` and is never offered to the model.
- [ ] Port from the pi-sh-prose archive, with its tests: the fence
      parser, bounded output, auto-detach of a long command into the
      background, the session-owner gate.
- [ ] The prompt states the contract: the fence is the last block.
- [ ] Verify (live): a session where the model's fence runs and the run
      continues with its output; a long command detaches and the session
      answers meanwhile.

## Context (baked)

- Why it is easy here and was hard on the pi CLI (2026-11-13, checked
  against the spec 2026-11-29): in pi-durable what the model may call is
  configuration — `modelTools` and a tool's `callers` — and a nested
  call is a library API (`executeTool`). On the pi CLI the contour had to
  arm its bus on the model's first tool call (`tools_call`); that warm-up
  is where it died (2026-11-11).
- `onYield` is upstream example 45 (`45-review-on-yield.ts`); a
  continuation carries a `UserInput`.
- The contour makes no function calls, so it does not depend on how well
  a local model calls tools.
- Not in this slice: a bridge from the shell back into the harness
  (subagents started from a fence). It needs a channel into a live
  conversation and is its own decision.
