---
status: in-progress
---

# Audit fixes 2026-11-28

## Objective

Close the 20 findings of the 2026-11-28 audit of this repository.

## Checklist

Ticked means closed on main. Unticked means still open, with the reason.

- [ ] 1 leak in a public repo — tree neutralized (f1d44cd, fb446c5), machine wiring moved to the private machine profile. OPEN: the strings stay in earlier commits until the history is rewritten, and in the npm tarballs already published.
- [x] 2 type-check — the root tsconfig covers the extension packages, `npm run typecheck` adds pi-recall, `npm test` runs every suite (404740a); the CLI body moved under src so tsc reads it (cf86b81).
- [x] 3 shell-gate retry valve — keyed on the whole command (966ea22), pinned by a test (3baa0e1).
- [x] 4 shell-gate info-level blocks — noisy notes suppressed for commands only (12e2d47); SC2164 keeps blocking (7fe08d7); the wasm engine runs in a child process, one per lint (3baa0e1); it reports every severity like the host binary, and an engine that answers nothing is no answer (d9746c5, b472fe4, 30d9de5, a167da6).
- [ ] 5 pi-recall nested sessions — outline and expand address nested runs and forks by id (8f1f465). OPEN: `recall --scope global|project` still ranks top-level sessions only; that enumeration lives in the @e4779/pi-fabric dependency.
- [x] 6 pi-recall maxEntryChars — default 100 000 (f81d8ca).
- [x] 7 pi-recall --regex — an invalid pattern exits 1, a capped run says so on stderr (eca38d0).
- [x] 8 layout-check — pastes as a function body, cap of 30 elements, bounded markdown and TOON output (824c763, 6665a20, ef1efc1, 85bc989).
- [x] 9 sobesednik journal — under the agent dir; grounding through the CLI (359c1cc, b7dccc9).
- [x] 10 README / AGENTS.md / TODO.md / docs / package READMEs — rewritten for the current tree (5c6e3dd, a86f324, 89c0e8a).
- [x] 11 skills speaking the retired fabric contour — mcporter, chrome-devtools, gh-cli, mindmap, grill (aa7eba9, fff9206, f48a772, 7d23d15, ae6cb5c); zai-mcp (2098d9d, 1ff4d6a, 617e751, b41ab26).
- [x] 12 skill texts naming flags and values that do not exist — mcpls, zai-mcp, skill-author, layout-check, pi-recall (54e8536, 1de0005, d336b69, 2944eec, aca6ba3, 13ab13a, 045167a, 83661e9, 9a33a1c, 2712c16, 457d987).
- [x] 13 pi-recall silently smaller corpus with exit 0 — scope validated; an unknown target and a missing root exit 1 for recall and sessions; an unparsable fabric.json says so; usage errors exit 2 and unsupported flags are refused (eca38d0, efd3e5d, a6d19ac, d2e4426, 1ae9ae4, 2c64df6).
- [ ] 14 pi-recall speed — OPEN: every call re-reads and re-hashes the store; that lives in the @e4779/pi-fabric dependency (about 2.1 s and 0.85 GiB per call on the audit machine).
- [x] 15 gates that do not gate — the validator is pinned and skips an unmatched glob; the data gates read packages/skills; the manifest is checked against the disk; gate.sh runs bash -n, node --check, typecheck and tests; publish.yml checks before packing (43ed290, 0ce5bc5, 68a9096, c6cbaed, 736d331).
- [x] 16 whoami profiles — dead entries and the catch-all gone, the registry name wins (56645c7, cd2d30a), pinned by a test (7d7c805).
- [x] 17 co-author — trailer after the matched commit, no shell text from the model id (6fa5ea8, 3aa4d13, a042178), the handler pinned by a test (7d7c805).
- [ ] 18 shell-taste handbook without exemplar code — OPEN: the generator lives in a private repository and needs its owner's go there.
- [x] 19 fixed scratch names shared by concurrent sessions — per-session directories in the pi-recall, zai-mcp and chrome-devtools recipes (c56fa5c, 13ab13a, ea1adb8, 973028e, c9b67d4, 4baa3fd).
- [x] 20 dead code — pi-recall's dead class and functions, the orphaned pi-session tool, root dependencies nothing imports, the phantom card cancelled (e55ba2a, 8f3241e, 9b4bffc, 823d74d, 90d903f).

## Notes

- An independent review of the first pass refused it: one critical finding
  (mcpls-apply corrupting a file on a stale edit range) and five warnings
  (a wasm engine that failed open periodically, unpinned fixes, public docs
  contradicting the code, an unbounded TOON rendering, scratch names left in
  two references). They are addressed in 3baa0e1 to 444eb27.
- The second review refused that pass too: one regression of the round (a
  query term with a leading dash was refused as a flag), a stale range inside
  the file still written by mcpls-apply, an engine that answered nothing read
  as clean, 19 shared scratch names left in the zai-mcp references, SC2115
  unpinned. Addressed in d9746c5 to 436115c.
- The third review found a regression of that pass (mcpls-apply wrote an edit
  on the line after the last one) and three weak pins. Addressed in 457d987
  to 4baa3fd.
- The wasm fallback of shell-gate was unsafe inside the agent process: it
  crashed after back-to-back lints, and a dropped crashed instance left an
  unhandled rejection that ended the process. It now runs one lint per child
  process.
