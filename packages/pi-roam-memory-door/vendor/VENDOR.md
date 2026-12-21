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
