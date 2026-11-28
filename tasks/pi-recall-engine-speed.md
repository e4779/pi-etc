---
status: pending
---

# pi-recall: stop re-reading the store on every call

## Objective

A `pi-recall` call on an unchanged store does not read and hash every
session file again. Warm calls get fast and small, and the results stay
the same.

## Origin

Finding 14 of the audit of 2026-11-28
([audit-fixes-2026-11-28.md](audit-fixes-2026-11-28.md)): about 2.1 s and
0.85 GiB per call on the audit store. Measured again on 0.140.2: a warm
call, right after a cold one had written every cache file, still took
2.3 s. The cost is upstream code in the `pi-fabric` dependency:
`src/memory/index.ts` (`fingerprintSource` reads and hashes the whole
file, `isCacheFresh` requires an equal hash, `loadShard` fingerprints on
every call) and `src/memory/lineage.ts`
(`reconstructSessionLineage` reads and parses the file again for the
default branches). The on-disk cache saves normalisation, not the reads.
No upstream issue or pull request addresses it (searched 2026-11-28).

## Deliverable

An upstream change in fabric-runtime/pi-fabric, carried as a pull request
from the operator's fork, then an exact pin bump and a release of
`@e4779/pi-recall`.

## Checklist

- [ ] Upstream: an unchanged file is neither read nor hashed on a warm
      call, and a changed file is still re-indexed. Whatever signal
      replaces the hash (size and mtime, or another), the staleness it
      accepts is written down.
- [ ] Upstream: lineage reuses what the index read, instead of parsing
      the file a second time.
- [ ] Here: the pin moves to the first upstream release that carries it.
- [ ] Here: a test pins that a changed session is picked up on the next
      call.

## Acceptance Criteria

- For one store, every CLI door prints the same output before and after
  the change.
- A warm call opens no session file. Proposed wall-time target, to be
  confirmed when the task starts: under 0.5 s on the audit store
  (baseline 2.3 s).
