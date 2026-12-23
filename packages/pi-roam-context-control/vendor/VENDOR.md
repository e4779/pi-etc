# Vendored: pi-vcc compile core

**Source:** https://github.com/e4779/pi-vcc, commit
`9fffc058fb88faa2e79121bcc96105847dc447e3` ("fix: follow the host API rename
from p4 to pi-roam"), `src/` tree. Copied 2026-12-23.

## What was copied

The transitive closure of relative imports from `src/core/summarize.ts`,
core + extract modules only, structure preserved:

- `core/`: `summarize.ts`, `normalize.ts`, `filter-noise.ts`,
  `build-sections.ts`, `brief.ts`, `content.ts`, `format.ts`, `rank.ts`,
  `sanitize.ts`, `skill-collapse.ts`, `nested-calls.ts`, `tool-args.ts`
- `extract/`: `user-messages.ts`, `files.ts`, `commits.ts`,
  `tracked-commands.ts`
- top level: `types.ts`, `sections.ts`

Stripped: everything pi-CLI-shaped — `commands/`, `hooks/`, tools, tests,
settings, recall/search machinery, `load-messages.ts` (session-JSONL loading),
`global-indices.ts` (callers pass `sourceIndices` directly). Nothing in the
copied closure imports them; the closure is self-contained.

## Facade

`pi-vcc/compile.ts` re-exports `compile` with the contract
`compile(messages: Message[], input?) -> string`, `Message` from
`@earendil-works/pi-ai`, the second argument `CompileInput`-shaped minus
`messages` (`previousSummary`, `fileOps`, `sourceIndices`, `trackCommands`).
Upstream `compile` takes a single `CompileInput` object; the facade adapts.
Deterministic: no LLM calls, no clock, no randomness — same input twice
gives byte-identical output (pinned by `test/vendor.test.ts`).

## Deviations from upstream

1. **Import extensions.** Every relative import gained an explicit `.ts`
   suffix (upstream is extensionless, bun-style). Required by this repo's
   `tsconfig.plugin.json` (NodeNext resolution). No semantics change.
2. **`core/normalize.ts` message type.** Upstream imports
   `SessionMessageEntry` from `@earendil-works/pi-coding-agent` and uses
   `SessionMessageEntry["message"]`, which is `AgentMessage` from
   `@earendil-works/pi-agent-core`. The vendored copy imports
   `AgentMessage` from `@earendil-works/pi-agent-core` directly (the plugin
   declares that devDependency instead of the heavier pi-coding-agent) and
   adds a local `BashExecutionMessage` member to the union: the engine reads
   the `"bashExecution"` role at runtime, but no installed pi-ai /
   pi-agent-core version declares it in its type union (upstream shipped
   unchecked, no tsconfig). Runtime behavior unchanged.
3. All `@earendil-works/pi-ai` imports kept as-is; all are type-only.

## Re-syncing

Diff against the upstream commit above; deviations 1–2 are the only expected
deltas. The closure rule (trace relative imports from
`src/core/summarize.ts`, skip commands/hooks/tools/tests) decides membership.
