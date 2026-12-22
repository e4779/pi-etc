# Vendored: fan56/pi-topic-memory @ 87cae58

Upstream: https://github.com/fan56/pi-topic-memory (Apache License 2.0, Copyright 2026 fliu56).
Pinned commit: `87cae58934053417f9f0dcb715283089690d41ec` ("chore: ignore local .proof verification artifacts").
Copied: 2026-12-21.

## Files (10)

`yaml.ts okf.ts paths.ts git.ts ilog.ts config.ts retrieval.ts store.ts embedding.ts digest.ts`

`digest.ts` is vendored as the 10th file: its import closure is within
{yaml, okf, paths, git, ilog, config, retrieval, store, embedding} (it imports
only `./okf` and `./retrieval`), so no extraction was needed — `assemblePointer`,
`POINTER_PER_TOPIC`, `POINTER_TOTAL`, `estimateTokens`, `DigestInput` come as-is.

## Deviations from byte-exact (resolution-only, no logic changes)

The vendored files use extensionless relative imports (`from "./okf"`), which
fail under this package's `moduleResolution: NodeNext` (TS2835). Each relative
import specifier gained an explicit `.ts` extension (12 specifiers across 6
files). No other byte differs — verified by `diff` against the pinned checkout
at copy time. Re-sync policy: re-apply the same mechanical extension fix after
any upstream re-sync (security fixes only, per the README).

## Deviation: flow-collection parsing in yaml.ts (functional, local)

`vendor/yaml.ts` no longer matches upstream 87cae58 in one functional way: flow mappings and
flow sequences now parse recursively wherever values and sequence items appear —
`- { resource: "x", title: "y" }`, `items: [{a: 1, b: [2, 3]}]`, `- [1, 2]` — with
quote- and escape-aware splitting inside flow (`splitInlineItems`), a new `isBalancedFlow`
bracket matcher, and a new recursive `parseFlowValue` replacing `parseInlineMap`. Upstream
handles only flat inline collections as map values; a flow map as a sequence item silently
misparsed there (garbage-keyed map), nested flow degraded to a plain string.

Why the deviation, beyond the security-fixes-only re-sync policy: the store this plugin reads
carried 11 legacy topics with flow-style `sources:` frontmatter. The data was repaired to block
style (kn@ed3d5389), but the trap is in the parser, not the data — any topic written with flow
style in future would still silently misparse. The fix is additive: block-style parsing is
unchanged (regression-tested in test/vendor.test.ts), and unbalanced/malformed flow text keeps
the old lenient scalar fallback. Re-sync note: when re-syncing yaml.ts from upstream,
re-apply this deviation; the "vendored yaml.ts flow style" tests are its specification.

## Continuity closure (7 files) — vendored for the plugin build + node

`vendor/continuity/{types,config,journal,notes,migrate,counters,inject}.ts`, copied from
`@e4779/pi-continuity` (packages/continuity, v0.7.0) on 2026-12-22.

Why vendored, not imported: the door's worker is a plugin script, and Chord's plugin build
**forbids dynamic `import()`** ("a plugin script has no dynamic import"). The continuity package's
`src/` uses `.js` relative specifiers that resolve under bun (production — pib runs pi on bun with
a node→bun shim) but **not under node**, and the harness test runs under node (B1 verdict quirk 2:
bun cannot load pi-roam's testing/worker subpaths). A static import of the package therefore fails at
node runtime, and a lazy import is illegal in the build. Vendoring the closure — static `.ts`
specifiers — is node-OK and plugin-legal, the same resolution B2 applied to the pi-topic core.

- `inject.ts` is the PURE view only (`selectForInjection`, `renderSelectedBlock`,
  `DEFAULT_INJECTION`, `InjectionConfig`, `modelKeyOf`, `renderContinuityBlock` + helpers). The
  upstream `registerInjection` entry point and its `recordInjections`/`currentSnapshot`/
  `pi-coding-agent` imports are dropped; the door calls the pure view and supplies the fold and
  counter itself (`continuity-view.ts`, `worker.ts`).
- `types/config/journal/notes/migrate/counters.ts` are byte-exact apart of the mechanical
  `./x.js` → `./x.ts` specifier fix (same policy as the pi-topic core). They keep their internal
  circular imports (journal ↔ notes ↔ migrate) — ESM handles the cycle as it does upstream.
- Re-sync policy: security fixes only, re-applying the same specifier fix; the pure `inject.ts`
  must be re-trimmed after any upstream re-sync (drop `registerInjection` + its imports).
