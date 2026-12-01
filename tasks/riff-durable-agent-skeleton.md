---
status: done
blocked-by: [new-repo-structure.md]
---

# riff — durable-agent skeleton on local llama.cpp

## Objective

First app of the umbrella: a personal console coding agent on
pi-durable, no pi-harness, talking to the operator's live llama-server.
Package `@e4779/riff`, bin `riff`. The name is the architecture: chord
is their runtime, riff is our improvisation over it.

Ruling 2026-11-17: NOT a revival of durable-homelab (stays frozen as the
pi-durable 1.0.0 reference); NOT on p2/p3 (upstream owns the web lane);
this is the console/local-models niche.

riff is built in three slices (operator 2026-11-29). Scope for the
skeleton = upstream example 25 plus prompt and provider. Next:
`riff-prose-contour.md`, the shell as the model's only way to act. Last
and optional: `riff-web-face.md`.

## Checklist

- [x] Workspace `apps/riff`: `package.json` (bin riff, EXACT pin
      `@earendil-works/pi-durable@1.7.0` — no `^`: since 1.6.0 a store
      written by a newer Harness is not meant to be opened by an older
      one (`pi.tool` v4, `pi.generation` v3), so the version moves only
      deliberately),
      `@earendil-works/pi-ai` pinned likewise.
- [x] Prompt extension: `~/.pi/agent/AGENTS.md` (global) + AGENTS.md
      walk-up from conversation cwd (pattern: p2 `plugins/prompt/
      context-files.ts`). pi-durable ships NO AGENTS.md machinery —
      the loader is ours (verified against upstream 2026-11-17).
- [x] llama.cpp provider against the running llama-server first
      (built on pi-ai's `createProvider`, see Notes); router statuses
      (loaded/sleeping/unloaded, copy of upstream
      `extensions/llama/client.ts`, MIT) deferred behind a follow-up.
      The server answers `401 Invalid API Key` without a key (live
      2026-11-29): base URL and key come from the environment, never
      from a flag or a file in the repository.
- [x] Model selection: `models.setProvider()` + per-conversation
      `agent.model`; mid-session switch via `conversation.configure()`.
- [x] Storage `~/.pi/riff/`: one SQLite file per session, a directory
      per launch dir; `-c` continues the newest.
- [x] Console loop: streaming answer, tool lines, `/model`, Ctrl-C.
- [x] Verify (live): real session on the operator's llama-server, real
      cwd, CodingTools read/write/bash round-trip, crash-kill resume
      (SQLite reopen picks up mid-turn).

## Context (baked)

- Blueprints: upstream `packages/durable/test/examples/25-coding-agent.ts`
  (canonical skeleton) and `daya0576/pi-imessage` (smallest real agent
  wiring). AGENTS.md loading + llama provider are coding-agent
  extensions, NOT library features — copy patterns, not imports.
- API culture warning stands: "changes without notice" — every dep
  exact-pinned, upgrades deliberate.
- Upstream 2026-11-29: 1.6.0 (2026-11-20) brought parking tools, signals
  and gates; 1.6.1 (2026-11-25) tagged unions in hooks, parks and
  storage results; 1.7.0 (2026-11-27) lists no durable change. Examples
  14, 16 and 25 are unchanged since v1.5.2, so the blueprints read the
  same; there are 48 examples now (38 at v1.5.2).
- p3, upstream's web lane, is "headless (no page yet)" and needs Node
  26.3.1 or newer (2026-11-29); p2 is "a prototype, it will be gone
  soon". Nothing there to build on: see `riff-web-face.md`.

## Notes

2026-11-29, built and checked in one session; the operator confirmed
the pin at 1.7.0 ("raise to the latest").

- The provider is pi-ai's `createProvider` with `openAICompletionsApi`,
  not the `compat` entrypoint this card first named: upstream marks
  `compat` temporary. A catalog entry is read as upstream's llama.cpp
  extension reads it (MIT); the context window is the preset's
  `--ctx-size`.
- Not done, for a follow-up: the reasoning flag (upstream reads it from
  a loaded model's chat template). A thinking model's reasoning blocks
  are left out of the terminal, which works, but no thinking level can
  be chosen. `@e4779/riff` stays `private` until the operator decides
  to publish.
- Live, on the operator's router, in a scratch project: a 9B model read,
  edited and ran `cat` (the file checked on disk); `qwen3.8-27b` wrote a
  script and ran it twice in 32 s, and the script ran again by hand.
- Crash-kill resume: `kill -9` during a `bash` call, then `riff -c`: the
  call comes back as `[error] Tool bash was interrupted and may have
  partially run`, the model runs it again, the run answers. `kill -9`
  mid-answer, then `riff -c`: the answer is generated whole.
- `/model` lists and switches mid-session; Ctrl-C aborts the run and the
  session stays; the answer streams (stdout grew on every poll, no
  duplicated text).
- Offline: `src/e2e.test.ts` runs the whole command against a stub
  llama.cpp: a bash round trip, the key header, the answer once, a
  server that does not answer. No GPU, no network.
- An independent review of the first commit found two defects, both fixed
  the same day. Every new prompt re-printed the earlier answers: each run
  printed the transcript window of the watch's first view. And a start
  that could not run left an empty session that `-c` then continued.
  The live checks were repeated with two prompts in one session on both
  models, and with `riff -c "prompt"` after a `kill -9`.
- The review's second pass passed the fixes and left two warnings, fixed
  the same day. A failure with the text of an earlier one lost its
  reason: failures are now told apart by the run they belong to. And the
  tests could not see a replay on the resume path: a crash after a
  finished turn, then `riff -c`, is now checked.
- The catalog of the operator's router lists its embedding presets as text
  models (`output_modalities` is `["text"]`). riff leaves out a preset
  started with `--embedding`; one the catalog describes as a text model
  is still listed, and `RIFF_MODEL` keeps a session off it.
- The review's third pass passed the same day: no critical, no warning.
  Its timing checks hold (the kill lands inside the tool call, Ctrl-C
  inside the resumed run) and nothing flickered in ten serial runs and
  nine under parallel load. What it left is in `riff-after-the-skeleton.md`.
- Commits: `e70dd9a` the skeleton, `4fb2b5c` the two criticals of the
  first pass, `21c8563` the two warnings of the second.
- First use, 2026-11-30: on a 24K model one command's output ended the
  run with the server's overflow error. The library bounds a tool result
  at 50 KB and a run cannot compact a result away. riff now bounds each
  result by the model's window, sizes the tools again when the model
  changes, and prints the way out on an overflow. Checked live on a 24K
  model: a 53 KB output and two prompts in one session both end well.
- The prompt line, 2026-11-30: it names the model and how much of its
  window the conversation holds (`gemma-31b-heretic 38% › `), by the
  server's count of the last request plus an estimate of what came after
  it; `RIFF_PROMPT` replaces the line. The operator chose the look and
  dropped the directory field that was proposed with it.
- The host's model ids were renamed on 2026-12-01. A session keeps the
  model it ran on, so `riff -c` on an older one ended with `no_model`,
  and `RIFF_MODEL` could not help. On `-c` a session whose model is not
  served now follows `-m`, else a served `RIFF_MODEL`, and the start
  says so with both ids; the tools take their size from the session's
  model. Gone through with the agent that did the rename (NiceGrove):
  four remarks, all taken. No table of old and new names lives in riff.
