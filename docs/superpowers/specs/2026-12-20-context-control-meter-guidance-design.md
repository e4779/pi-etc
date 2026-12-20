# Context control: threshold meter + self-guidance section

Status: draft for approval, 2026-12-20. Follows `2026-12-20-marks-projection-design.md`.

## Intent and why

A fresh agent boots seeing only a per-request usage line and nothing else: it is not told what the
plugin offers or when to act. Two complaints from live use: the always-on meter competes for
attention even while the window is free (model reasoning shows it distracting the models), and the
plugin's own capabilities are undiscoverable without prior knowledge. This increment teaches the
plugin to itself in the system prompt and stops the meter from nagging: the usage line appears only
at/above a configured fill threshold (default 65%), and a `context_usage` tool answers on demand.

## Goals

- A pedagogy section rendered into the system prompt (durable `pi.system` entry), adaptive to the
  kind's switches: off switches are not mentioned.
- The usage line gated by a threshold: section render returns `undefined` below the threshold, so
  below it the model sees silence by design; at/above it, an advisory line ("consider mark / prune").
- A `context_usage` tool: tokens in view, window size, fraction, projected-out count, threshold.
- The threshold is a kind config field (Settings face), default `0.65`.
- `mark` and `prune` semantics unchanged; both tools stay available below the threshold.

## Non-goals

- No runtime compaction changes. Per-model forced-compaction settings survive in pi-durable as
  `CompactionSettings.modelOverrides`, keyed by exact `"provider/modelId"`
  (`pi-durable/dist/harness/types.d.ts:684-688`, per-conversation override at `:583,632`,
  resolution at `harness/compaction.js:202-209`). Porting the old pi-agent's per-model values is an
  operator migration of numbers into Pi Roam settings, not code; the old config is not on this
  machine, so values are not recoverable from disk.
- No change to projection/mark semantics, guards, or the visibility line.
- No publish in this increment; publish (0.1.0, first ever) follows its approval.

## Anti-goals

- Never re-introduce the always-on meter line.
- No usage numbers in every request's message tail (cost and distraction); the system-prompt
  section is the carrier, the tool is the on-demand path.
- Never gate the `mark`/`prune` tools themselves on the threshold.

## Constraints

- Injection channel: `Extension.sections` with `section(key, render)`; `render` returns
  `string | undefined` (`pi-durable/dist/harness/types.d.ts:458-467`), `undefined` omits the
  section; sections render in order before each request and land as a durable `pi.system` entry
  (`harness/prompt.js:57`). Reachable from `@earendil-works/p4/v1/worker`.
- Config: the kind's own fields edited on its Settings face is the default path (writing-plugins
  §5); seeding via `pi.json` `kinds.<kind>.value` through a `thingServer` policy hook is a later
  option, not in this increment.
- Plugin-only changes; public repo hygiene (no machine names, paths, addresses).

## Approaches

1. **Prompt sections (chosen).** Durable, system-prompt channel; gating via `undefined`; render is
   a function called per request, so switch-adaptivity is free; cache-friendly as a system entry.
2. **`beforeRequest` tail block.** Per-request cost at the attention edge, but request-only (not a
   system entry) and not the system prompt the operator asked for; rejected as the carrier.
3. **Tool descriptions only.** Zero new tokens, but the indicator↔tools↔policy link stays weak;
   kept as a supplement (descriptions carry call semantics), rejected as the primary carrier.

## Decided here (operator, then builder settles names)

- Threshold default `0.65`; kind config field (name left to the builder, e.g. `meterThreshold`).
- Two sections: pedagogy (stable per switch state) and usage (dynamic, gated) — separate so the
  stable text stays cacheable while numbers move.
- Tool name `context_usage`; schema returns fraction, tokens in view, window size, projected-out,
  threshold, and whether the line is shown.
- Instruction draft in the appendix is the starting text; wording polish is in scope.

## What the builder settles

- Field and section key names; exact render wording; harness tests: section present when switches
  on, absent when the kind switch off, usage line gated below/above threshold, tool schema and
  numbers; gates (suite, tsc, biome, plugin check).

## Acceptance

- Suite green with new tests; a fresh session's agent, asked "what do you see about your context?",
  names the threshold behavior, both tools, and the on-demand query; operator publishes 0.1.0 after.

## Appendix: instruction draft (English, rendered by the pedagogy section)

> Context control (this plugin): you manage your own context window.
> - Usage: call `context_usage` any time for exact numbers (tokens in view, window size, percent
>   full, projected-out count). A usage line also appears in your prompt once the window crosses the
>   configured threshold (default 65%); below it, silence is intentional — you are not missing
>   anything.
> - `mark`: projects marked entries out of your requests. Reversible: the transcript stays intact,
>   and marked entries remain searchable — when you need something you no longer see, search the
>   transcript (`pi__context__tools` search/read) before re-deriving it; searching is cheap and
>   models underuse it by default. Use mark on dead zones as they form, whole groups (both ids of a
>   pair); protected entries are never dropped.
> - `prune`: hands the run to a fresh context at a boundary you name, with a recovery note of your
>   own (decisions, blockers, next step, rejected approaches). Use it at task boundaries or when the
>   window is full of needed material.
> - When the usage line appears, act: mark dead zones now, prune at the next boundary. When in
>   doubt, don't cut; when you need lost ground, search the transcript for it — it is intact.