---
status: done
---

# Audit fixes 2026-11-28

## Objective

Close the 20 findings of the 2026-11-28 audit of this repository.

## Checklist

Ticked means closed here: fixed on main, or handed to its own card (5, 14, 18).

- [x] 1 leak in a public repo — tree neutralized (25ac56e, 1d0b72b), machine wiring moved to the private machine profile; the history was rewritten and force-pushed on 2026-11-28 (see Notes). The operator accepted the two residuals the same day: the npm tarballs published before the rewrite, and the rewritten-away commits both hosts still serve by full hash until they collect garbage.
- [x] 2 type-check — the root tsconfig covers the extension packages, `npm run typecheck` adds pi-recall, `npm test` runs every suite (fcd5cdc); the CLI body moved under src so tsc reads it (95dcb81).
- [x] 3 shell-gate retry valve — keyed on the whole command (0dd16a5), pinned by a test (073c364).
- [x] 4 shell-gate info-level blocks — noisy notes suppressed for commands only (fc8ae34); SC2164 keeps blocking (e3e7c7c); the wasm engine runs in a child process, one per lint (073c364); it reports every severity like the host binary, and an engine that answers nothing is no answer (c7e5106, f354e83, 94529c3, 2616dcd, 705e27e).
- [x] 5 pi-recall nested sessions — outline and expand address nested runs and forks by id (6bd3895). Recall itself still ranks top-level sessions only: that enumeration is upstream code, handed to [pi-recall-nested-sessions.md](pi-recall-nested-sessions.md).
- [x] 6 pi-recall maxEntryChars — default 100 000 (085d949).
- [x] 7 pi-recall --regex — an invalid pattern exits 1, a capped run says so on stderr (947dba8).
- [x] 8 layout-check — pastes as a function body, cap of 30 elements, bounded markdown and TOON output (3e63c77, ea765a7, 2988ae8, ef9108f).
- [x] 9 sobesednik journal — under the agent dir; grounding through the CLI (a5ada5d, 0db90cb).
- [x] 10 README / AGENTS.md / TODO.md / docs / package READMEs — rewritten for the current tree (962067a, 8135c15, 10ab8c1).
- [x] 11 skills speaking the retired fabric contour — mcporter, chrome-devtools, gh-cli, mindmap, grill (6a54b7e, 47b2caa, d5b79dc, 0a06660, e062214); zai-mcp (dda8091, 3418475, 1ebea8d, 6f8c059).
- [x] 12 skill texts naming flags and values that do not exist — mcpls, zai-mcp, skill-author, layout-check, pi-recall (ff42177, 90bce7b, ab0f690, 2ddcf4f, 048c93a, 039e8d1, 1159ddd, e5f3e8f, 339c2e7); the mcpls scripts went with the operator's ruling that a skill carries none (63b7d32, fe06c2b), and the skill's prose was corrected against the live tool (fe6a0b6).
- [x] 13 pi-recall silently smaller corpus with exit 0 — scope validated; an unknown target and a missing root exit 1 for recall and sessions; an unparsable fabric.json says so; usage errors exit 2 and unsupported flags are refused (947dba8, ed7dbc4, 9c7b526, f609d64, 34fb79b, 68ef270, 42764e6).
- [x] 14 pi-recall speed — every call re-reads and re-hashes the store; that is upstream code in the `pi-fabric` dependency (about 2.1 s and 0.85 GiB per call on the audit machine), handed to [pi-recall-engine-speed.md](pi-recall-engine-speed.md).
- [x] 15 gates that do not gate — the validator is pinned and skips an unmatched glob; the data gates read packages/skills; the manifest is checked against the disk; gate.sh runs bash -n, node --check, typecheck and tests; publish.yml checks before packing (70a088e, fda281f, a68e03d, dc62bc2, e5d5cdf, 72b8486).
- [x] 16 whoami profiles — dead entries and the catch-all gone, the registry name wins (9aa0ad0, 861df71), pinned by a test (6f1a319).
- [x] 17 co-author — trailer after the matched commit, no shell text from the model id (4d20852, 9f64f80, 9788281), the handler pinned by a test (6f1a319).
- [x] 18 shell-taste handbook without exemplar code — the skill no longer names the location of the private repository on one machine, and the generated index was corrected by hand (59d45f8); the generator is that repository's, handed to [shell-taste-handbook-exemplars.md](shell-taste-handbook-exemplars.md).
- [x] 19 fixed scratch names shared by concurrent sessions — per-session directories in the pi-recall, zai-mcp and chrome-devtools recipes (effccdd, 039e8d1, 90c4697, 1ae714b, b8d1118, fcbc279).
- [x] 20 dead code — pi-recall's dead class and functions, the orphaned pi-session tool, root dependencies nothing imports, the phantom card cancelled (215f79f, 3222ec8, 1785fdd, 65488fb, fbb1015).

## Notes

- An independent review of the first pass refused it: one critical finding
  (mcpls-apply corrupting a file on a stale edit range) and five warnings
  (a wasm engine that failed open periodically, unpinned fixes, public docs
  contradicting the code, an unbounded TOON rendering, scratch names left in
  two references). They are addressed in 073c364 to 9a8fb0d.
- The second review refused that pass too: one regression of the round (a
  query term with a leading dash was refused as a flag), a stale range inside
  the file still written by mcpls-apply, an engine that answered nothing read
  as clean, 19 shared scratch names left in the zai-mcp references, SC2115
  unpinned. Addressed in c7e5106 to e183b44.
- The third review found a regression of that pass (mcpls-apply wrote an edit
  on the line after the last one) and three weak pins. Addressed in f4a6ee1
  to fcbc279.
- The fourth review refused that pass: the language server counts a lone CR
  as a line break and mcpls-apply did not, so a real rename rewrote the wrong
  line; and f4a6ee1 applied an edit listed twice. Addressed in 9f797a2 to
  125beef.
- The fifth review refused that pass on one finding, and the fix-and-review
  loop was stopped there, as promised to the operator after two rounds in
  which a fix carried a regression: report first, not another pass.
- The operator's ruling on that report (2026-11-28): a skill tells how to
  use the tool and carries no scripts. mcpls-apply and mcpls-call left the
  skill (63b7d32); an edit a tool returns is applied by the agent with the
  `edit` tool. That closed the three mcpls-apply points; the two test pins
  the fifth review had named beside them closed with f181608.
- A sixth review of the prose-only skill found its text ahead of the tool
  (how a write reaches the session, code actions on TypeScript, two missing
  steps for applying edits, a tsconfig condition that is none) and an owner
  path in shell-taste that made `lint:skills` fail on any other machine.
  Addressed in fe6a0b6 and 59d45f8. Its re-check found two sentences still
  imprecise (what keeps a file stale after a write; which position answers
  which code) and a machine path still defaulted in the lint — corrected in
  38a3fc5 and 72b8486. Its final pass at d9a8612 passed the round; the one
  warning it left (which tools re-sync a changed file) is corrected in
  8c6099b.
- The operator's decisions after that passed review (2026-11-28). The
  history was rewritten with `git filter-branch` (env, tree and message
  filters): machine names, the work identity, a work address in six commits
  reachable only through the `pre-fabric-cleanup` tag, a placeholder domain
  and the proxy-evasion phrases of the old chrome-devtools skill became
  neutral tokens; a vendored file that happens to contain the same letters
  was left as it was. Every hash before this bullet changed with it, and the
  card carries the new ones. Then the five packages were bumped — 0.2.0,
  pi-recall 0.5.0 — for the publish that a push to main runs.
- The release of 2026-11-28. The first publish run refused four names
  with `ENEEDAUTH`: their trusted-publisher registrations had been made
  on 2026-11-20 but never validated by a publish, so npm expired them;
  `skills` was validated the day it was registered. The workflow now
  publishes each package on its own and lists what npm refused. After the
  operator re-registered the four, one run published them all — 0.2.0 for
  skills, shell-gate, whoami and co-author, 0.5.0 for pi-recall, each with
  provenance — and the pins moved in the machine profiles. For the next
  release: re-register right before publishing. One harness quirk met on
  the way: `pi update` skips exact versions by design, so it reports a
  changed pin as already up to date; `pi install <source>` applies it, and
  a plain start installs it too.
- pi-recall depends on upstream `pi-fabric` 0.140.2 since c73b639 and
  ships it as 0.5.1. The fork's one change for pi-recall went upstream as
  PR #448 (2026-11-20, first in 0.139.0); 43 import specifiers in 10
  files changed with the dependency line. Checked after a real install of
  the workspaces and again on an installed machine: the whole suite, the
  type-check, a recall probe with the same hits and scores as the
  fork-backed build, and the four CLI doors. The two limits above (5 and 14) are
  upstream code and did not move. Measured cost on a host that runs Pi
  1.5: the package directory grew by 73 MB, of which 72 MB are nested Pi
  1.6.0 SDK packages and their dependencies, which the memory module
  never loads.
- Closed on 2026-11-28 by the operator's decision. Seventeen findings are
  fixed on main and were verified by an independent review (its final
  pass preceded the history rewrite; every hash in this card is the
  rewritten one). Three findings live outside this repository and got a
  card each: [pi-recall-nested-sessions.md](pi-recall-nested-sessions.md),
  [pi-recall-engine-speed.md](pi-recall-engine-speed.md) and
  [shell-taste-handbook-exemplars.md](shell-taste-handbook-exemplars.md).
  The packages were published from this state: 0.2.0, pi-recall 0.5.1.
- The wasm fallback of shell-gate was unsafe inside the agent process: it
  crashed after back-to-back lints, and a dropped crashed instance left an
  unhandled rejection that ended the process. It now runs one lint per child
  process.

## Resolution: the mcpls scripts

Five review rounds each found a new way for mcpls-apply to write the wrong
bytes (a stale range, a line past the end, a lone CR, U+2028, a duplicate
edit). The fifth left five items open: its three mcpls-apply points closed
with the script (63b7d32); the two test pins it named elsewhere closed with
f181608. The skill now documents one door — `mcporter call
mcpls.<tool>` with the project-level entry that keeps a session (the
operator's own setup: a mcporter config in the project) — and how to apply
edits by hand; the door and the hand-applied flow were run against the
TypeScript language server.

Outside this repository: the operator removed the toolbelt's `mcpls-apply`
and `mcpls-call` on 2026-11-28. `mcpls-ensure`, an HTTP-daemon starter the
skill never used, is still there.
