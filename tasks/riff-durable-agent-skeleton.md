---
status: pending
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

- [ ] Workspace `apps/riff`: `package.json` (bin riff, EXACT pin
      `@earendil-works/pi-durable@1.7.0` — no `^`: since 1.6.0 a store
      written by a newer Harness is not meant to be opened by an older
      one (`pi.tool` v4, `pi.generation` v3), so the version moves only
      deliberately),
      `@earendil-works/pi-ai` pinned likewise.
- [ ] Prompt extension: `~/.pi/agent/AGENTS.md` (global) + AGENTS.md
      walk-up from conversation cwd (pattern: p2 `plugins/prompt/
      context-files.ts`). pi-durable ships NO AGENTS.md machinery —
      the loader is ours (verified against upstream 2026-11-17).
- [ ] llama.cpp provider: pi-ai compat (`@earendil-works/pi-ai/compat`,
      `stream`) against the running single-model llama-server first;
      router statuses (loaded/sleeping/unloaded, copy of upstream
      `extensions/llama/client.ts`, MIT) deferred behind a follow-up.
      The server answers `401 Invalid API Key` without a key (live
      2026-11-29): base URL and key come from the environment, never
      from a flag or a file in the repository.
- [ ] Model selection: `models.setProvider()` + per-conversation
      `agent.model`; mid-session switch via `conversation.configure()`.
- [ ] Storage `~/.pi/riff/` (p2/p3 family precedent); conversation cwd
      = launch dir.
- [ ] Console loop: submit + transcript tail. Nothing else in v0.
- [ ] Verify (live): real session on the operator's llama-server, real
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
