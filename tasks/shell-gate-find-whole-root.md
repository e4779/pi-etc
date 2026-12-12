---
status: done
---

# shell-gate: find must not root at the whole filesystem or home

## Objective

The gate's own rules layer blocks `find` whose first operand is `/`, `~` or
`$HOME` and which has no `-maxdepth`: a walk from the whole filesystem or the
whole home crosses media and app folders, slow and noisy. A specific root,
`-maxdepth N`, or a subtree passes. The rule has its own off-switch in the
config (`findWholeRoot`), not the shared `eslint` key.

## Origin

Live incident 2026-12-12: a skeptic subagent spun `find /` for over four
minutes; whole-home searches (`find ~`) hit media and app folders the same
way. Design agreed in session: rule on the syntax tree (quoted mentions pass),
own switch in the config.

## Checklist

- [x] Rule in `eslint-lint.ts`, on the `Command` node.
- [x] `findWholeRoot` config key in `index.ts` (header docs, interface, both call sites).
- [x] Tests: blocked forms, passing forms, quoted mention, `.sh` write, switch alone.
- [x] README updated (layers, escape hatches).
- [x] `tsk check .` clean; `npm test` and typecheck green.

## Decision

Rule `find-whole-root` in the ESLint layer: the first non-option operand that
is exactly `/`, `~`, `$HOME` or `${HOME}` (single word part on the tree) with
no `-maxdepth` anywhere is blocked; subtree roots and bounded walks pass,
quoted mentions never trip it. Own off-switch: `findWholeRoot: false` in the
config, tmux still blocks with it off. 266/266 tests, typecheck clean.

## Acceptance Criteria

- `find / -name x`, `find ~ -name x`, `find $HOME` blocked with the rule code.
- `find . -name x`, `find ~/projects`, `find / -maxdepth 2`, `echo "find /"` pass.
- `findWholeRoot: false` turns the rule off while tmux still blocks.