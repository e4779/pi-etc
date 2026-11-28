---
status: pending
---

# pi-recall: rank nested sessions in recall

## Objective

`pi-recall recall --scope global|project` ranks every session of the
store, not only the top-level ones. A nested subagent run or a fork is
found by relevance, the way `outline` and `expand` already address it by
id.

## Origin

Finding 5 of the audit of 2026-11-28
([audit-fixes-2026-11-28.md](audit-fixes-2026-11-28.md)). The enumeration
is upstream code, in the `pi-fabric` dependency this package pins:
`src/memory/discovery.ts` keeps files only (`listJsonlInDir`) and
`enumerateAllSessions` walks one directory level under
`<agentDir>/sessions/<projectDir>/`. Read in 0.140.2: on the audit store,
336 top-level session files were ranked and 446 nested `session.jsonl`
files below them were not.

## Deliverable

An upstream change in fabric-runtime/pi-fabric, carried as a pull request
from the operator's fork, then an exact pin bump and a release of
`@e4779/pi-recall`.

## Checklist

- [ ] Upstream: the enumeration descends into nested run directories; a
      test there ranks a nested session.
- [ ] Upstream: lineage and branches stay right for a nested session (its
      parent, its own forks), and no entry is ranked twice.
- [ ] Here: the pin moves to the first upstream release that carries it.
- [ ] Here: a regression test in `tests/audit-regressions.test.ts`
      returns a nested session by relevance; the file already pins them
      by id.
- [ ] Here: the README and the skill say which sessions `recall` covers.

## Acceptance Criteria

- A query whose only match is inside a nested run returns that entry
  under `--scope global` and under the project's scope.
- `indexed=` in the header equals the number of session files in the
  store, top-level and nested.
